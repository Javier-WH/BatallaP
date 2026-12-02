import { Request, Response } from 'express';
import { Op, Transaction, QueryTypes, literal, fn, col } from 'sequelize';
import { Inscription, Person, Role, Subject, PeriodGrade, PeriodGradeSection, InscriptionSubject, SchoolPeriod, Grade, Section, Contact, PersonRole, PersonResidence, StudentGuardian, Matriculation, GuardianProfile, StudentPreviousSchool, Plantel, EnrollmentAnswer, EnrollmentQuestion, EnrollmentDocument, Term, SubjectTermGrade, InscriptionGroupTermChoice, SubjectGroup } from '../models';
import { changeGroupSubjectFromTerm, setGroupSubjectForTerm as setGroupSubjectForTermSvc } from '@/services/groupSubjectChoiceService';
import {
  getSubjectOrderMapByGradeAndPeriod,
  getSubjectNotRepairableMapByGradeAndPeriod,
  sortSubjectsByOrder,
} from '@/services/subjectOrderService';
import sequelize from '../config/database';
import { saveEnrollmentAnswers } from '@/services/enrollmentAnswerService';
import { GuardianDocumentType } from '@/models/GuardianProfile';
import { GuardianRelationship } from '@/models/StudentGuardian';
import { GuardianProfilePayload } from '@/services/guardianProfileService';
import { alignSubjectSections } from '@/services/inscriptionSubjectSectionService';
import { assignGuardians, buildEditGuardianAssignments, GuardianAssignment, GuardianInputError } from '@/services/studentGuardianService';
import { EscolaridadStatus } from '@/types/enrollment';
import { registerAndEnrollStudent, EnrollmentValidationError, GUARDIAN_FIELD_LABELS } from '@/services/studentEnrollmentService';
import { generateEnrollmentReport } from '@/services/enrollmentReportService';
import { sortInscriptions, canonicalInscriptionOrder, numericDocumentSQL, fieldExpr, quoteQualified, lower } from '@/services/studentSortService';
import { renumberSectionRoster, renumberRosters, rosterScopeOf } from '@/services/rosterNumberService';
import { safeGenerateCharges, resolveInscriptionEntryMonth, deactivateUnpaidScheduledCharges } from '@/services/chargeScheduleService';
import { inscriptionDebtSummary } from '@/services/debtBalanceService';
import { parsePagination, buildPaginatedResponse } from '@/services/paginationService';

const ESCOLARIDAD_VALUES: EscolaridadStatus[] = ['regular', 'repitiente', 'materia_pendiente'];

type RepresentativeTypeResponse = 'mother' | 'father' | 'sibling' | 'grandparent' | 'uncle_aunt' | 'other';

const deriveRepresentativeType = (guardians: Array<{ relationship?: unknown; isRepresentative?: unknown }> = []): RepresentativeTypeResponse => {
  const assignment = guardians.find(g => g.isRepresentative === true || g.isRepresentative === 1);
  const relationship = String(assignment?.relationship ?? '').trim().toLowerCase();
  if (relationship === 'mother' || relationship === 'madre') return 'mother';
  if (relationship === 'father' || relationship === 'padre') return 'father';
  if (relationship === 'sibling' || relationship === 'hermano') return 'sibling';
  if (relationship === 'grandparent' || relationship === 'abuelo') return 'grandparent';
  if (relationship === 'uncle_aunt' || relationship === 'tio') return 'uncle_aunt';
  return 'other';
};

/**
 * Business rule: "matricular" = assign an inscribed student to a section.
 * A matriculated student (Matriculation.status === 'completed') can never
 * exist without a section, and the section must be configured for that
 * grade in that school period.
 */
const isSectionValidForGrade = async (
  schoolPeriodId: number,
  gradeId: number,
  sectionId: number | null | undefined,
  transaction?: Transaction
): Promise<boolean> => {
  if (!sectionId) return false;
  const periodGrade = await PeriodGrade.findOne({ where: { schoolPeriodId, gradeId }, transaction });
  if (!periodGrade) return false;
  const link = await PeriodGradeSection.findOne({
    where: { periodGradeId: periodGrade.id, sectionId },
    transaction
  });
  return !!link;
};

const normalizeEscolaridad = (value?: unknown): EscolaridadStatus => {
  if (typeof value !== 'string') return 'regular';
  const normalized = value.trim().toLowerCase() as EscolaridadStatus;
  if (ESCOLARIDAD_VALUES.includes(normalized)) {
    return normalized;
  }
  throw new Error('Valor de escolaridad inválido. Debe ser regular, repitiente o materia_pendiente.');
};

// "Notas certificadas" is only required when the student has school years
// below their current grade that were NOT studied in this institution —
// catalog grade orders below the current one with no in-system inscription.
// A certificate delivered at grade K covers every external year below K, so
// the flag stays on only when an external year exists at or after the
// highest grade at which a certificate was ever delivered.
const computeNotasCertificadasPending = async (
  rows: Array<{ personId: number | null | undefined; gradeOrder: number | null | undefined }>
): Promise<boolean[]> => {
  const personIds = [...new Set(rows.map(r => r.personId).filter((id): id is number => typeof id === 'number'))];
  if (personIds.length === 0) return rows.map(() => false);

  const [coveredRows, certDocs, gradeRows] = await Promise.all([
    Inscription.findAll({
      attributes: ['personId', 'gradeId'],
      where: { personId: { [Op.in]: personIds } },
      include: [{ model: Grade, as: 'grade', attributes: ['order'] }],
    }),
    EnrollmentDocument.findAll({
      where: { receivedNotasCertificadas: true },
      attributes: ['id'],
      include: [{
        model: Matriculation,
        as: 'matriculation',
        required: true,
        where: { personId: { [Op.in]: personIds } },
        attributes: ['personId', 'gradeId'],
        include: [{ model: Grade, as: 'grade', attributes: ['order'] }],
      }],
    }),
    Grade.findAll({ attributes: ['id', 'order'] }),
  ]);

  const orderByGradeId = new Map(gradeRows.map(g => [g.id, (g as any).order as number | null]));
  const coveredOrdersByPerson = new Map<number, Set<number>>();
  for (const row of coveredRows as any[]) {
    const order = row.grade?.order ?? orderByGradeId.get(row.gradeId) ?? null;
    if (row.personId == null || order == null) continue;
    if (!coveredOrdersByPerson.has(row.personId)) coveredOrdersByPerson.set(row.personId, new Set());
    coveredOrdersByPerson.get(row.personId)!.add(order);
  }
  const maxCertOrderByPerson = new Map<number, number>();
  for (const doc of certDocs as any[]) {
    const matriculation = doc.matriculation;
    const order = matriculation?.grade?.order ?? (matriculation ? orderByGradeId.get(matriculation.gradeId) ?? null : null);
    if (matriculation?.personId == null || order == null) continue;
    maxCertOrderByPerson.set(matriculation.personId, Math.max(maxCertOrderByPerson.get(matriculation.personId) ?? -Infinity, order));
  }
  const catalogOrders = [...new Set(
    gradeRows.map(g => (g as any).order).filter((o): o is number => typeof o === 'number')
  )];

  return rows.map(({ personId, gradeOrder }) => {
    if (personId == null || gradeOrder == null || gradeOrder < 2) return false;
    const covered = coveredOrdersByPerson.get(personId) ?? new Set<number>();
    const maxCertOrder = maxCertOrderByPerson.get(personId);
    return catalogOrders.some(order =>
      order < gradeOrder &&
      !covered.has(order) &&
      (maxCertOrder === undefined || order >= maxCertOrder)
    );
  });
};

type GuardianInput = {
  firstName?: string;
  lastName?: string;
  documentType?: GuardianDocumentType;
  document?: string;
  residenceState?: string;
  residenceMunicipality?: string;
  residenceParish?: string;
  address?: string;
  phone?: string;
  phone2?: string;
  whatsapp?: string;
  email?: string;
  occupation?: string;
  birthdate?: string; // Expecting string (YYYY-MM-DD) from body
  id?: number;
};

export const quickRegister = async (req: Request, res: Response) => {
  if (!canEnrollStudent(req)) {
    return res.status(403).json({ error: 'No tiene permisos para inscribir estudiantes' });
  }
  const t = await sequelize.transaction();
  try {
    const {
      schoolPeriodId,
      gradeId,
      sectionId,
      firstName,
      lastName,
      documentType,
      document,
      gender,
      birthdate,
      escolaridad
    } = req.body;

    if (!gradeId) {
      await t.rollback();
      return res.status(400).json({ error: 'El grado es obligatorio' });
    }

    const targetPeriodId = schoolPeriodId
      ? schoolPeriodId
      : (
        await SchoolPeriod.findOne({
          where: { status: 'activo' },
          attributes: ['id'],
          transaction: t
        })
      )?.id;

    if (!targetPeriodId) {
      await t.rollback();
      return res.status(400).json({ error: 'No se encontró un periodo escolar activo' });
    }

    if (!firstName || !lastName || !documentType || !document || !gender || !birthdate) {
      await t.rollback();
      return res.status(400).json({ error: 'Datos básicos del estudiante incompletos' });
    }

    const person = await Person.create({
      firstName,
      lastName,
      documentType,
      document,
      gender,
      birthdate,
      userId: null
    }, { transaction: t });

    let studentRole = await Role.findOne({ where: { name: 'Alumno' }, transaction: t });
    if (!studentRole) {
      studentRole = await Role.create({ name: 'Alumno' }, { transaction: t });
    }
    await PersonRole.create({ personId: person.id, roleId: studentRole.id }, { transaction: t });

    const matriculation = await Matriculation.create({
      personId: person.id,
      schoolPeriodId: targetPeriodId,
      gradeId,
      sectionId: sectionId || null,
      status: 'pending',
      escolaridad: normalizeEscolaridad(escolaridad)
    }, { transaction: t });

    await t.commit();
    res.status(201).json({
      message: 'Estudiante matriculado exitosamente',
      person,
      matriculation
    });
  } catch (error: any) {
    if (t) await t.rollback();
    console.error('Error en quickRegister:', error);
    res.status(500).json({ error: 'Error al matricular estudiante', details: error.message || error });
  }
};

type CompleteGuardianInput = Required<GuardianInput>;

const guardianRequiredFields: (keyof GuardianInput)[] = [
  'firstName',
  'lastName',
  'documentType',
  'document',
  'residenceState',
  'residenceMunicipality',
  'residenceParish',
  'address',
  'phone'
];

const isEmptyValue = (value: unknown) => {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  return false;
};

const hasGuardianData = (data?: GuardianInput | null) => {
  if (!data) return false;
  return Object.values(data).some((value) => !isEmptyValue(value));
};

const validateGuardianPayload = (
  label: string,
  data: GuardianInput | null | undefined,
  required: boolean
): CompleteGuardianInput | null => {
  const hasData = hasGuardianData(data);

  if (!hasData) {
    if (required) {
      throw new EnrollmentValidationError(`Los datos de ${label} son obligatorios.`);
    }
    return null;
  }

  if (!required) {
    const hasIdentity = !isEmptyValue(data?.firstName) || !isEmptyValue(data?.lastName) || !isEmptyValue(data?.document);
    if (!hasIdentity) {
      return null;
    }
  }

  const missingFields = guardianRequiredFields.filter((field) => isEmptyValue(data?.[field]));
  if (missingFields.length > 0) {
    const labels = missingFields.map((field) => GUARDIAN_FIELD_LABELS[field as keyof typeof GUARDIAN_FIELD_LABELS]);
    throw new EnrollmentValidationError(`Faltan campos obligatorios para ${label}: ${labels.join(', ')}`);
  }

  return data as CompleteGuardianInput;
};

const mapToGuardianProfilePayload = (data: CompleteGuardianInput): GuardianProfilePayload => ({
  id: data.id,
  firstName: data.firstName,
  lastName: data.lastName,
  documentType: data.documentType,
  document: data.document,
  phone: data.phone,
  phone2: data.phone2,
  whatsapp: data.whatsapp,
  email: data.email ?? '',
  residenceState: data.residenceState,
  residenceMunicipality: data.residenceMunicipality,
  residenceParish: data.residenceParish,
  address: data.address,
  occupation: data.occupation,
  birthdate: data.birthdate ? new Date(data.birthdate) : null
});

export const getMatriculations = async (req: Request, res: Response) => {
  try {
    const { status, schoolPeriodId, gradeId, sectionId, q, gender, escolaridad, hidden } = req.query;

    const where: any = {};
    if (status) where.status = status; // Solo filtrar si se especifica
    // NO filtrar por schoolPeriodId por defecto - mostrar todos los períodos
    if (schoolPeriodId) where.schoolPeriodId = schoolPeriodId;
    if (gradeId) where.gradeId = gradeId;
    if (sectionId) where.sectionId = sectionId;
    if (escolaridad) where.escolaridad = escolaridad;

    // Exclude withdrawn matriculations by default (use status=withdrawn to see them)
    if (!status) {
      where.status = { [Op.ne]: 'withdrawn' };
    }

    // Hide hidden students from non-admin roles
    const userRoles: string[] = (req.session as any).user?.roles || [];
    const isPrivileged = userRoles.includes('Master') || userRoles.includes('Administrador');
    if (!isPrivileged) {
      where.hiddenFromControlEstudios = false;
    } else if (hidden !== undefined) {
      where.hiddenFromControlEstudios = hidden === 'true' || hidden === '1';
    }

    const studentWhere: any = {};
    let hasStudentFilter = false;
    if (q) {
      const like = `%${q}%`;
      studentWhere[Op.or] = [
        { firstName: { [Op.like]: like } },
        { lastName: { [Op.like]: like } },
        { document: { [Op.like]: like } }
      ];
      hasStudentFilter = true;
    }
    if (gender) {
      studentWhere.gender = gender;
      hasStudentFilter = true;
    }

    // Pagination is opt-in: when page/pageSize are absent, behavior is identical
    // to the legacy flow (return a flat array, no limit/offset).
    const pagination = parsePagination(req.query as Record<string, unknown>);

    // "IDs first, then hydrate" pattern (see getInscriptions for rationale).
    // Note: the canonical order for Matriculation uses the same comparator as
    // Inscription (documentType → document → lastName → firstName → grade → section),
    // but the primary key is Matriculation.id, so we build the order inline.
    const orderInclude: any[] = [
      {
        model: Person,
        as: 'student',
        where: hasStudentFilter ? studentWhere : undefined,
        required: hasStudentFilter,
        attributes: ['id', 'documentType', 'document', 'firstName', 'lastName'],
      },
      { model: Grade, as: 'grade', attributes: ['id', 'order', 'name'] },
      { model: Section, as: 'section', attributes: ['id', 'name'] },
    ];

    const canonicalOrder: any[] = [
      [literal(fieldExpr(quoteQualified('student', 'documentType'), ['Venezolano', 'Cedula Escolar', 'Pasaporte', 'Extranjero'])), 'ASC'],
      [literal(numericDocumentSQL(quoteQualified('student', 'document'))), 'ASC'],
      [literal(lower(quoteQualified('student', 'lastName'))), 'ASC'],
      [literal(lower(quoteQualified('student', 'firstName'))), 'ASC'],
      [literal(`COALESCE(${quoteQualified('grade', 'order')}, 9999)`), 'ASC'],
      [literal(lower(quoteQualified('grade', 'name'))), 'ASC'],
      [literal(lower(quoteQualified('section', 'name'))), 'ASC'],
      ['id', 'ASC'],
    ];

    const idRows = await Matriculation.findAll({
      where,
      include: orderInclude,
      attributes: ['id'],
      order: canonicalOrder,
      limit: pagination.isPaginated ? pagination.limit : undefined,
      offset: pagination.isPaginated ? pagination.offset : undefined,
      subQuery: false,
      raw: true,
    });
    const ids = idRows.map((r: any) => r.id);

    let total = ids.length;
    if (pagination.isPaginated) {
      total = await Matriculation.count({
        where,
        include: orderInclude,
        distinct: true,
        col: 'id',
      }) as unknown as number;
    }

    let matriculations: Matriculation[];
    if (ids.length > 0) {
      matriculations = await Matriculation.findAll({
        where: { id: { [Op.in]: ids } },
        include: [
          {
            model: Person,
            as: 'student',
            include: [
              { model: Contact, as: 'contact' },
              { model: PersonResidence, as: 'residence' },
              {
                model: StudentGuardian,
                as: 'guardians',
                include: [{ model: GuardianProfile, as: 'profile' }]
              },
              { model: StudentPreviousSchool, as: 'previousSchools' },
              {
                model: EnrollmentAnswer,
                as: 'enrollmentAnswers',
                include: [{ model: EnrollmentQuestion, as: 'question' }]
              }
            ]
          },
          { model: SchoolPeriod, as: 'period' },
          { model: Grade, as: 'grade' },
          { model: Section, as: 'section' },
          { model: EnrollmentDocument, as: 'documents' },
          { model: Inscription, as: 'inscription' }
        ],
        order: [literal(fieldExpr(quoteQualified('Matriculation', 'id'), ids.map(String)))],
      });
    } else {
      matriculations = [];
    }

    const result = matriculations.map(matriculation => {
      const json = matriculation.toJSON() as any;
      if (json.student) {
        json.student.representativeType = deriveRepresentativeType(json.student.guardians);
      }
      return json;
    });

    const pendingFlags = await computeNotasCertificadasPending(
      result.map((json: any) => ({ personId: json.personId, gradeOrder: json.grade?.order }))
    );
    result.forEach((json: any, i: number) => { json.notasCertificadasPending = pendingFlags[i]; });

    // When paginated, order is already canonical from step 1.
    // When unpaginated, preserve the exact legacy behavior (JS sort) so
    // existing consumers see no difference.
    if (!pagination.isPaginated) {
      sortInscriptions(result);
    }

    res.json(buildPaginatedResponse(result, total, pagination));
  } catch (error) {
    console.error('Error fetching matriculations:', error);
    res.status(500).json({ error: 'Error obteniendo matriculados' });
  }
};

export const getMatriculationById = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const matriculation = await Matriculation.findByPk(id, {
      include: [
        {
          model: Person,
          as: 'student',
          include: [
            { model: Contact, as: 'contact' },
            { model: PersonResidence, as: 'residence' },
            { model: StudentGuardian, as: 'guardians' },
            { model: StudentPreviousSchool, as: 'previousSchools' }
          ]
        },
        { model: SchoolPeriod, as: 'period' },
        { model: Grade, as: 'grade' },
        { model: Section, as: 'section' },
        { model: Inscription, as: 'inscription' }
      ]
    });

    if (!matriculation) {
      return res.status(404).json({ error: 'Matriculación no encontrada' });
    }

    res.json(matriculation);
  } catch (error) {
    console.error('Error fetching matriculation:', error);
    res.status(500).json({ error: 'Error obteniendo la matriculación' });
  }
};

type MatriculationWithStudent = Matriculation & { student?: Person | null };

export const enrollMatriculatedStudent = async (req: Request, res: Response) => {
  if (!canManageEnrollment(req)) {
    return res.status(403).json({ error: 'No tiene permisos para matricular estudiantes' });
  }
  const t = await sequelize.transaction();
  try {
    const { id } = req.params;
    const {
      firstName,
      lastName,
      documentType,
      document,
      gender,
      birthdate,
      birthState,
      birthMunicipality,
      birthParish,
      residenceState,
      residenceMunicipality,
      residenceParish,
      address,
      phone1,
      phone2,
      email,
      whatsapp,
      previousSchoolIds,
      gradeId,
      sectionId,
      schoolPeriodId,
      mother,
      father,
      representative,
      representativeType,
      enrollmentAnswers,
      escolaridad,
      entryMonth,
    } = req.body;

    const matriculation = (await Matriculation.findByPk(id, {
      include: [{ model: Person, as: 'student' }],
      transaction: t,
      lock: t.LOCK.UPDATE
    })) as MatriculationWithStudent | null;

    if (!matriculation) {
      await t.rollback();
      return res.status(404).json({ error: 'Matriculación no encontrada' });
    }

    if (matriculation.status === 'completed') {
      await t.rollback();
      return res.status(400).json({ error: 'El estudiante ya está matriculado' });
    }
    if (matriculation.status === 'withdrawn') {
      await t.rollback();
      return res.status(400).json({ error: 'El estudiante está retirado; debe ser reactivado por Administración antes de matricularlo' });
    }

    // Matricular = asignar a una sección. Sin sección válida no hay matrícula.
    {
      const periodForCheck = req.body.schoolPeriodId || matriculation.schoolPeriodId;
      const gradeForCheck = req.body.gradeId || matriculation.gradeId;
      const sectionForCheck = req.body.sectionId ?? matriculation.sectionId;
      if (!sectionForCheck) {
        await t.rollback();
        return res.status(400).json({ error: 'Debe asignar una sección para matricular al estudiante' });
      }
      if (!(await isSectionValidForGrade(periodForCheck, gradeForCheck, sectionForCheck, t))) {
        await t.rollback();
        return res.status(400).json({ error: 'La sección seleccionada no pertenece al grado del estudiante en este período' });
      }
    }

    const person = matriculation.student;
    if (!person) {
      await t.rollback();
      return res.status(400).json({ error: 'No se encontró el estudiante asociado' });
    }

    if (!firstName || !lastName || !documentType || !gender || !birthdate) {
      await t.rollback();
      return res.status(400).json({ error: 'Datos básicos del estudiante incompletos' });
    }

    person.firstName = firstName;
    person.lastName = lastName;
    person.documentType = documentType;
    person.document = document || null;
    person.gender = gender;
    person.birthdate = birthdate;
    await person.save({ transaction: t });

    // Inherit phone from the representative if not explicitly provided.
    const repSource = representative || (representativeType === 'mother' ? mother : representativeType === 'father' ? father : null);
    const inheritedPhone = (repSource as any)?.phone || '';
    const inheritedWhatsapp = (repSource as any)?.whatsapp || (repSource as any)?.phone || '';
    const inheritedPhone2 = (repSource as any)?.phone2 || '';

    // Contact
    const finalPhone1 = phone1 || inheritedPhone;
    const finalWhatsapp = whatsapp || inheritedWhatsapp;
    const finalPhone2 = phone2 || inheritedPhone2;
    if (finalPhone1 || finalPhone2 || email || address || finalWhatsapp) {
      const contactPayload = { phone1: finalPhone1, phone2: finalPhone2, email, address, whatsapp: finalWhatsapp, personId: person.id };
      const existingContact = await Contact.findOne({ where: { personId: person.id }, transaction: t, lock: t.LOCK.UPDATE });
      if (existingContact) {
        await existingContact.update(contactPayload, { transaction: t });
      } else {
        await Contact.create(contactPayload, { transaction: t });
      }
    }

    // Previous Schools
    if (Array.isArray(previousSchoolIds)) {
      // 1. Clear old
      await StudentPreviousSchool.destroy({ where: { personId: person.id }, transaction: t });
      // 2. Map and add new
      const schoolRecords = [];
      for (const item of previousSchoolIds) {
        // Find plantel to get details
        const plantel = await Plantel.findOne({
          where: {
            [Op.or]: [{ code: item }, { name: item }]
          },
          transaction: t
        });

        schoolRecords.push({
          personId: person.id,
          plantelCode: plantel?.code || (typeof item === 'string' ? item : null),
          plantelName: plantel?.name || (typeof item === 'string' ? item : 'Desconocido'),
          state: plantel?.state || null,
          dependency: plantel?.dependency || null
        });
      }
      if (schoolRecords.length > 0) {
        await StudentPreviousSchool.bulkCreate(schoolRecords, { transaction: t });
      }
    }

    // Residence
    if (!birthState || !birthMunicipality || !birthParish || !residenceState || !residenceMunicipality || !residenceParish) {
      await t.rollback();
      return res.status(400).json({ error: 'Datos de nacimiento y residencia son obligatorios.' });
    }

    const residencePayload = {
      birthState,
      birthMunicipality,
      birthParish,
      residenceState,
      residenceMunicipality,
      residenceParish,
      personId: person.id
    };
    const existingResidence = await PersonResidence.findOne({ where: { personId: person.id }, transaction: t, lock: t.LOCK.UPDATE });
    if (existingResidence) {
      await existingResidence.update(residencePayload, { transaction: t });
    } else {
      await PersonResidence.create(residencePayload, { transaction: t });
    }

    // Guardians
    const validRepresentativeTypes = ['mother', 'father', 'sibling', 'grandparent', 'uncle_aunt', 'other'];
    const representativeSelection = typeof representativeType === 'string' && validRepresentativeTypes.includes(representativeType)
      ? representativeType
      : 'mother';
    const motherIsRepresentative = representativeSelection === 'mother';
    const fatherIsRepresentative = representativeSelection === 'father';
    const representativeDataRequired = !motherIsRepresentative && !fatherIsRepresentative;
    const motherDataRequired = motherIsRepresentative || (documentType === 'Cedula Escolar' && (!document || !document.trim()));
    const fatherDataRequired = fatherIsRepresentative;

    const motherData = validateGuardianPayload('la madre', mother, motherDataRequired);
    const fatherData = validateGuardianPayload('el padre', father, fatherDataRequired);
    const representativeData = validateGuardianPayload('el representante', representative, representativeDataRequired);

    if (!motherIsRepresentative && !fatherIsRepresentative && !representativeData) {
      throw new EnrollmentValidationError('Debe registrar un representante si la madre o el padre no lo son.');
    }

    await StudentGuardian.destroy({ where: { studentId: person.id }, transaction: t });

    const guardiansToCreate = [];
    const assignments: GuardianAssignment[] = [];
    if (motherData) {
      assignments.push({
        payload: mapToGuardianProfilePayload(motherData),
        relationship: 'mother',
        isRepresentative: motherIsRepresentative
      });
    }
    if (fatherData) {
      assignments.push({
        payload: mapToGuardianProfilePayload(fatherData),
        relationship: 'father',
        isRepresentative: fatherIsRepresentative
      });
    }
    if (representativeData) {
      const repRelationship = (representativeSelection === 'sibling' || representativeSelection === 'grandparent' || representativeSelection === 'uncle_aunt')
        ? (representativeSelection as GuardianRelationship)
        : 'representative';
      assignments.push({
        payload: mapToGuardianProfilePayload(representativeData),
        relationship: repRelationship,
        isRepresentative: true
      });
    }
    if (assignments.length > 0) {
      await assignGuardians(person.id, assignments, t);
    }

    if (Array.isArray(enrollmentAnswers)) {
      await saveEnrollmentAnswers(person.id, enrollmentAnswers, { transaction: t });
    }

    const targetPeriodId = schoolPeriodId || matriculation.schoolPeriodId;
    const targetGradeId = gradeId || matriculation.gradeId;
    const targetSectionId = sectionId ?? matriculation.sectionId ?? null;
    const rawGroupSubjectIds = Array.isArray(req.body.subjectIds) ? req.body.subjectIds : [];
    const selectedGroupSubjectIds = Array.from(new Set(
      rawGroupSubjectIds
        .map((subjectId: number | string) => Number(subjectId))
        .filter((subjectId: number) => Number.isFinite(subjectId))
    ));

    const escolaridadValue = normalizeEscolaridad(escolaridad ?? matriculation.escolaridad);

    const existingInscription = await Inscription.findOne({
      where: { schoolPeriodId: targetPeriodId, personId: person.id },
      transaction: t,
      lock: t.LOCK.UPDATE
    });
    if (existingInscription) {
      // The student already has an inscription in this period (e.g. was previously
      // matriculated then "un-matriculated"). Reuse it instead of blocking — just
      // update the section and clear any withdrawn state.
      const prevScope = rosterScopeOf(existingInscription as any);
      existingInscription.sectionId = targetSectionId;
      existingInscription.escolaridad = escolaridadValue;
      (existingInscription as any).withdrawnAt = null;
      if (entryMonth) {
        existingInscription.entryMonth = await resolveInscriptionEntryMonth(targetPeriodId, entryMonth, new Date(), t);
      }
      await existingInscription.save({ transaction: t });

      matriculation.escolaridad = escolaridadValue;
      matriculation.status = 'completed';
      matriculation.sectionId = targetSectionId;
      matriculation.inscriptionId = existingInscription.id;
      await matriculation.save({ transaction: t });

      // Update InscriptionSubject sectionId references
      await InscriptionSubject.update(
        { sectionId: targetSectionId },
        { where: { inscriptionId: existingInscription.id }, transaction: t }
      );

      await renumberRosters([
        prevScope,
        { schoolPeriodId: targetPeriodId, gradeId: targetGradeId, sectionId: targetSectionId },
      ], t);
      await safeGenerateCharges(existingInscription.id, t);

      await t.commit();
      const result = await Matriculation.findByPk(matriculation.id, {
        include: [{ model: Person, as: 'student' }, { model: Grade, as: 'grade' }, { model: Section, as: 'section' }]
      });
      return res.json(result);
    }

    matriculation.escolaridad = escolaridadValue;
    await matriculation.save({ transaction: t });

    const inscription = await Inscription.create({
      schoolPeriodId: targetPeriodId,
      gradeId: targetGradeId,
      sectionId: targetSectionId,
      personId: person.id,
      escolaridad: escolaridadValue,
      entryMonth: await resolveInscriptionEntryMonth(targetPeriodId, entryMonth, (matriculation as any).createdAt ?? new Date(), t),
    }, { transaction: t });

    const periodGrade = await PeriodGrade.findOne({
      where: { schoolPeriodId: targetPeriodId, gradeId: targetGradeId },
      include: [{ model: Subject, as: 'subjects', through: { where: { active: true } } }],
      transaction: t
    });

    if (periodGrade?.subjects?.length) {
      console.log(`[Enrollment] Processing ${periodGrade.subjects.length} subjects for grade ${targetGradeId}`);

      // 1. Core subjects (no group)
      const coreSubjects = periodGrade.subjects
        .filter((s: any) => !s.subjectGroupId)
        .map((s: any) => ({
          inscriptionId: inscription.id,
          subjectId: s.id,
          schoolPeriodId: targetPeriodId,
          gradeId: targetGradeId,
          sectionId: targetSectionId
        }));

      // 2. Selected group subjects
      const groupSubjects = periodGrade.subjects
        .filter((s: any) => s.subjectGroupId && selectedGroupSubjectIds.includes(s.id))
        .map((s: any) => ({
          inscriptionId: inscription.id,
          subjectId: s.id,
          schoolPeriodId: targetPeriodId,
          gradeId: targetGradeId,
          sectionId: targetSectionId
        }));

      const subjectsToAdd = [...coreSubjects, ...groupSubjects];

      console.log(`[Enrollment] Enrolling in ${subjectsToAdd.length} subjects (${coreSubjects.length} core, ${groupSubjects.length} group)`);

      if (subjectsToAdd.length > 0) {
        await InscriptionSubject.bulkCreate(subjectsToAdd, { transaction: t });
      }
    }

    matriculation.gradeId = targetGradeId;
    matriculation.sectionId = targetSectionId;
    matriculation.schoolPeriodId = targetPeriodId;
    matriculation.status = 'completed';
    matriculation.inscriptionId = inscription.id;
    await matriculation.save({ transaction: t });

    let reportUuid: string | undefined;
    try {
      const report = await generateEnrollmentReport(matriculation.id, t);
      reportUuid = report.uuid;
    } catch (reportError) {
      console.warn('[enrollMatriculated] No se pudo generar reporte:', reportError);
    }

    await renumberSectionRoster(targetPeriodId, targetGradeId, targetSectionId, t);
    await safeGenerateCharges(inscription.id, t);

    await t.commit();
    const result = await Matriculation.findByPk(id, {
      include: [
        { model: Person, as: 'student' },
        { model: Inscription, as: 'inscription' }
      ]
    });
    res.status(201).json({
      message: 'Estudiante matriculado exitosamente',
      matriculation: result,
      reportUuid
    });
  } catch (error: any) {
    if (t) await t.rollback();
    if (error instanceof EnrollmentValidationError) {
      return res.status(400).json({ error: error.message });
    }
    const errMsg = error?.message || (typeof error === 'string' ? error : JSON.stringify(error));
    const errStack = error?.stack;
    console.error('Error al inscribir matriculado:', errMsg, '\n', errStack);
    res.status(500).json({ error: 'Error al inscribir estudiante matriculado', details: errMsg });
  }
};

export const getInscriptions = async (req: Request, res: Response) => {
  try {
    const { schoolPeriodId, gradeId, sectionId, q, gender, escolaridad, hidden, includeAuxiliary, includeWithdrawn } = req.query;
    const where: any = {};
    // NO filtrar por schoolPeriodId por defecto - mostrar todos los períodos
    if (schoolPeriodId) where.schoolPeriodId = schoolPeriodId;
    if (gradeId) where.gradeId = gradeId;
    if (sectionId) where.sectionId = sectionId;
    if (escolaridad) where.escolaridad = escolaridad;

    // Hide hidden students from non-admin roles
    const userRoles: string[] = (req.session as any).user?.roles || [];
    const isPrivileged = userRoles.includes('Master') || userRoles.includes('Administrador');

    // Move the hidden-student filter into the SQL WHERE (was a post-query JS filter).
    // For non-privileged users, always exclude hidden. For privileged users, allow
    // explicit filtering via the `hidden` query param (used by MatriculationEnrollment's
    // "inscrito/no_inscrito" filter).
    const andConditions: any[] = [];
    const hiddenCol = quoteQualified('matriculation', 'hiddenFromControlEstudios');
    if (!isPrivileged) {
      andConditions.push(literal(`${hiddenCol} = false`));
    } else if (hidden !== undefined) {
      const hiddenBool = hidden === 'true' || hidden === '1';
      andConditions.push(literal(`${hiddenCol} = ${hiddenBool ? 'true' : 'false'}`));
    }

    // Exclude auxiliary "Materia Pendiente" inscriptions by default.
    // These are separate inscriptions created during period closure for students
    // who need to retake subjects from a previous grade. They should NOT appear
    // in the normal enrollment list — the student's real inscription is in their
    // current grade with a regular section.
    // Use includeAuxiliary=true to include them (e.g. for the pending subjects module).
    if (includeAuxiliary !== 'true' && sectionId === undefined) {
      const mpSection = await Section.findOne({ where: { isMateriaPendiente: true } });
      if (mpSection) {
        // Exclude Materia Pendiente section, but keep null sectionIds (e.g. withdrawn students)
        andConditions.push({
          [Op.or]: [
            { sectionId: { [Op.ne]: mpSection.id } },
            { sectionId: null }
          ]
        });
      }
    }

    // Filter by matriculation status:
    // - Default: only 'completed' (active students)
    // - includeWithdrawn=true: only 'withdrawn' (retired students)
    // - 'pending' students never appear here (they're in "No Matriculados")
    const matStatusCol = quoteQualified('matriculation', 'status');
    if (req.query.includeWithdrawn === 'true') {
      andConditions.push(literal(`${matStatusCol} = 'withdrawn'`));
    } else {
      andConditions.push(literal(`${matStatusCol} = 'completed'`));
    }

    if (andConditions.length > 0) {
      where[Op.and] = andConditions;
    }

    const personWhere: any = {};
    let hasPersonFilter = false;

    if (gender) {
      personWhere.gender = gender;
      hasPersonFilter = true;
    }

    // Search by name, last name or document
    if (q) {
      personWhere[Op.or] = [
        { firstName: { [Op.like]: `%${q}%` } },
        { lastName: { [Op.like]: `%${q}%` } },
        { document: { [Op.like]: `%${q}%` } }
      ];
      hasPersonFilter = true;
    }

    // Pagination is opt-in: when page/pageSize are absent, behavior is identical
    // to the legacy flow (return a flat array, no limit/offset).
    const pagination = parsePagination(req.query as Record<string, unknown>);

    // The "IDs first, then hydrate" pattern avoids the Sequelize pitfall where
    // `limit` + hasMany includes produce duplicated/truncated rows.
    //
    // Step 1: find the ordered IDs (and total count) with a lightweight query
    //         that only includes the filters needed for WHERE and ORDER.
    // Step 2: hydrate those IDs with the full include tree (no limit).
    const orderInclude: any[] = [
      {
        model: Person,
        as: 'student',
        where: hasPersonFilter ? personWhere : undefined,
        required: hasPersonFilter,
        attributes: ['id', 'documentType', 'document', 'firstName', 'lastName'],
      },
      { model: Grade, as: 'grade', attributes: ['id', 'order', 'name'] },
      { model: Section, as: 'section', attributes: ['id', 'name'] },
      { model: Matriculation, as: 'matriculation', attributes: ['id', 'hiddenFromControlEstudios'] },
    ];

    const idRows = await Inscription.findAll({
      where,
      include: orderInclude,
      attributes: ['id'],
      order: canonicalInscriptionOrder(),
      limit: pagination.isPaginated ? pagination.limit : undefined,
      offset: pagination.isPaginated ? pagination.offset : undefined,
      subQuery: false,
      raw: true,
    });
    const ids = idRows.map((r: any) => r.id);

    // Total count for the paginated envelope. Computed with a separate count
    // query that mirrors the WHERE/includes used above (without order/limit).
    let total = ids.length;
    if (pagination.isPaginated) {
      total = await Inscription.count({
        where,
        include: orderInclude,
        distinct: true,
        col: 'id',
      }) as unknown as number;
    }

    // Step 2: hydrate the IDs with the full include tree.
    // When unpaginated, ids is the full set so behavior is identical to before.
    let inscriptions: Inscription[];
    if (ids.length > 0) {
      inscriptions = await Inscription.findAll({
        where: { id: { [Op.in]: ids } },
        include: [
          {
            model: Person,
            as: 'student',
            include: [
              { model: Contact, as: 'contact' },
              { model: PersonResidence, as: 'residence' },
              {
                model: StudentGuardian,
                as: 'guardians',
                include: [{ model: GuardianProfile, as: 'profile' }]
              },
              {
                model: EnrollmentAnswer,
                as: 'enrollmentAnswers',
                include: [{ model: EnrollmentQuestion, as: 'question' }]
              }
            ]
          },
          { model: SchoolPeriod, as: 'period' },
          { model: Grade, as: 'grade' },
          { model: Section, as: 'section' },
          { model: Subject, as: 'subjects', through: { attributes: [] } },
          { model: Matriculation, as: 'matriculation', include: [{ model: EnrollmentDocument, as: 'documents' }] }
        ],
        // Preserve the canonical order from step 1 (Inscription.findAll with
        // where id IN (...) would otherwise return rows in PK order).
        order: [literal(fieldExpr(quoteQualified('Inscription', 'id'), ids.map(String)))],
      });
    } else {
      inscriptions = [];
    }

    // Apply canonical subject order per inscription
    const orderMapCache = new Map<string, Map<number, number>>();
    const resolveOrderMap = async (gradeId: number | null, schoolPeriodId: number | null) => {
      const key = `${gradeId}:${schoolPeriodId}`;
      if (orderMapCache.has(key)) return orderMapCache.get(key)!;
      const m = await getSubjectOrderMapByGradeAndPeriod(gradeId, schoolPeriodId);
      orderMapCache.set(key, m);
      return m;
    };

    const activeTermByPeriod = new Map<number, number>();
    const activePeriods = [...new Set(inscriptions.map(ins => ins.schoolPeriodId))];
    if (activePeriods.length > 0) {
      const activeTerms = await Term.findAll({
        where: { schoolPeriodId: activePeriods, isActive: true },
        attributes: ['id', 'schoolPeriodId'],
      });
      activeTerms.forEach(term => activeTermByPeriod.set(term.schoolPeriodId, term.id));
    }

    const result = await Promise.all(
      inscriptions.map(async (ins) => {
        const json = ins.toJSON() as any;
        const activeTermId = activeTermByPeriod.get(ins.schoolPeriodId);
        if (activeTermId && Array.isArray(json.subjects)) {
          const choices = await InscriptionGroupTermChoice.findAll({
            where: { inscriptionId: ins.id, termId: activeTermId },
            attributes: ['subjectGroupId', 'subjectId'],
          });
          const chosenByGroup = new Map(choices.map(choice => [choice.subjectGroupId, choice.subjectId]));
          if (chosenByGroup.size > 0) {
            json.subjects = json.subjects.filter((subject: any) =>
              subject.subjectGroupId == null || chosenByGroup.get(subject.subjectGroupId) === subject.id
            );
          }
        }
        if (json.student) {
          json.student.representativeType = deriveRepresentativeType(json.student.guardians);
        }
        if (Array.isArray(json.subjects) && json.subjects.length) {
          const orderMap = await resolveOrderMap(json.gradeId, json.schoolPeriodId);
          json.subjects = sortSubjectsByOrder(
            json.subjects,
            (s: any) => s.id,
            (s: any) => s.name,
            orderMap
          );
        }
        return json;
      })
    );

    const pendingFlags = await computeNotasCertificadasPending(
      result.map((json: any) => ({ personId: json.personId, gradeOrder: json.grade?.order }))
    );
    result.forEach((json: any, i: number) => { json.notasCertificadasPending = pendingFlags[i]; });

    // When paginated, the hidden filter is already in SQL and the order is
    // already canonical from step 1, so we skip the in-memory sort/filter.
    // When unpaginated, preserve the exact legacy behavior (JS sort + JS filter
    // for non-privileged) so existing consumers see no difference.
    let finalResult = result;
    if (!pagination.isPaginated) {
      const filtered = isPrivileged
        ? result
        : result.filter((ins: any) => !ins.matriculation?.hiddenFromControlEstudios);
      sortInscriptions(filtered);
      finalResult = filtered;
    }

    res.json(buildPaginatedResponse(finalResult, total, pagination));
  } catch (error) {
    console.error('Error en getInscriptions:', error);
    res.status(500).json({ error: 'Error obteniendo inscripciones' });
  }
};

/**
 * GET /api/inscriptions/stats
 *
 * Returns aggregate counts for the same filter set accepted by
 * getInscriptions, so the frontend can show "N registros" and coverage
 * badges WITHOUT downloading the full row set.
 *
 * Response: { total, byGrade?: { gradeId, gradeName, count }[] }
 */
export const getInscriptionsStats = async (req: Request, res: Response) => {
  try {
    const { schoolPeriodId, gradeId, sectionId, q, gender, escolaridad, hidden, includeAuxiliary } = req.query;
    const where: any = {};
    if (schoolPeriodId) where.schoolPeriodId = schoolPeriodId;
    if (gradeId) where.gradeId = gradeId;
    if (sectionId) where.sectionId = sectionId;
    if (escolaridad) where.escolaridad = escolaridad;

    const userRoles: string[] = (req.session as any).user?.roles || [];
    const isPrivileged = userRoles.includes('Master') || userRoles.includes('Administrador');

    const andConditions: any[] = [];
    const hiddenCol = quoteQualified('matriculation', 'hiddenFromControlEstudios');
    if (!isPrivileged) {
      andConditions.push(literal(`${hiddenCol} = false`));
    } else if (hidden !== undefined) {
      const hiddenBool = hidden === 'true' || hidden === '1';
      andConditions.push(literal(`${hiddenCol} = ${hiddenBool ? 'true' : 'false'}`));
    }

    // Exclude auxiliary "Materia Pendiente" inscriptions (same logic as getInscriptions)
    if (includeAuxiliary !== 'true' && sectionId === undefined) {
      const mpSection = await Section.findOne({ where: { isMateriaPendiente: true } });
      if (mpSection) {
        andConditions.push({ sectionId: { [Op.ne]: mpSection.id } });
      }
    }

    if (andConditions.length > 0) {
      where[Op.and] = andConditions;
    }

    const personWhere: any = {};
    let hasPersonFilter = false;
    if (gender) {
      personWhere.gender = gender;
      hasPersonFilter = true;
    }
    if (q) {
      personWhere[Op.or] = [
        { firstName: { [Op.like]: `%${q}%` } },
        { lastName: { [Op.like]: `%${q}%` } },
        { document: { [Op.like]: `%${q}%` } }
      ];
      hasPersonFilter = true;
    }

    const include: any[] = [
      {
        model: Person,
        as: 'student',
        where: hasPersonFilter ? personWhere : undefined,
        required: hasPersonFilter,
        attributes: [],
      },
      { model: Matriculation, as: 'matriculation', attributes: [] },
    ];

    const total = await Inscription.count({
      where,
      include,
      distinct: true,
      col: 'id',
    }) as unknown as number;

    // Optional breakdown by grade (used by coverage badges).
    let byGrade: { gradeId: number | null; gradeName: string | null; count: number }[] | undefined;
    if (!gradeId) {
      const rows = await Inscription.findAll({
        where,
        attributes: [
          [fn('COALESCE', col('grade.id'), literal('NULL')), 'gradeId'],
          [col('grade.name'), 'gradeName'],
          [fn('COUNT', fn('DISTINCT', col('Inscription.id'))), 'count'],
        ],
        include: [...include, { model: Grade, as: 'grade', attributes: [] }],
        group: ['grade.id', 'grade.name'],
        raw: true,
        subQuery: false,
      }) as unknown as { gradeId: number | null; gradeName: string | null; count: string }[];
      byGrade = rows.map(r => ({ gradeId: r.gradeId, gradeName: r.gradeName, count: Number(r.count) }));
    }

    return res.json({ total, ...(byGrade ? { byGrade } : {}) });
  } catch (error) {
    console.error('[getInscriptionsStats] Error:', error);
    return res.status(500).json({ error: 'Error obteniendo estadísticas de inscripciones' });
  }
};

/**
 * GET /api/matriculations/stats
 *
 * Same as above for matriculations.
 */
export const getMatriculationsStats = async (req: Request, res: Response) => {
  try {
    const { status, schoolPeriodId, gradeId, sectionId, q, gender, escolaridad, hidden } = req.query;
    const where: any = {};
    if (status) where.status = status;
    if (schoolPeriodId) where.schoolPeriodId = schoolPeriodId;
    if (gradeId) where.gradeId = gradeId;
    if (sectionId) where.sectionId = sectionId;
    if (escolaridad) where.escolaridad = escolaridad;

    const userRoles: string[] = (req.session as any).user?.roles || [];
    const isPrivileged = userRoles.includes('Master') || userRoles.includes('Administrador');
    if (!isPrivileged) {
      where.hiddenFromControlEstudios = false;
    } else if (hidden !== undefined) {
      where.hiddenFromControlEstudios = hidden === 'true' || hidden === '1';
    }

    const studentWhere: any = {};
    let hasStudentFilter = false;
    if (q) {
      const like = `%${q}%`;
      studentWhere[Op.or] = [
        { firstName: { [Op.like]: like } },
        { lastName: { [Op.like]: like } },
        { document: { [Op.like]: like } }
      ];
      hasStudentFilter = true;
    }
    if (gender) {
      studentWhere.gender = gender;
      hasStudentFilter = true;
    }

    const total = await Matriculation.count({
      where,
      include: [{
        model: Person,
        as: 'student',
        where: hasStudentFilter ? studentWhere : undefined,
        required: hasStudentFilter,
        attributes: [],
      }],
      distinct: true,
      col: 'id',
    }) as unknown as number;

    return res.json({ total });
  } catch (error) {
    console.error('[getMatriculationsStats] Error:', error);
    return res.status(500).json({ error: 'Error obteniendo estadísticas de matriculaciones' });
  }
};

export const getInscriptionById = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const inscription = await Inscription.findByPk(id, {
      include: [
        { model: Person, as: 'student' },
        { model: SchoolPeriod, as: 'period' },
        { model: Grade, as: 'grade' },
        { model: Section, as: 'section' },
        { model: Subject, as: 'subjects', through: { attributes: ['notTaken'] } }
      ]
    });
    if (!inscription) return res.status(404).json({ error: 'Inscripción no encontrada' });

    // Apply canonical subject order
    const json = inscription.toJSON() as any;
    if (Array.isArray(json.subjects) && json.subjects.length) {
      // "No cursada" state per subject + which subjects can never be flagged (No Reparable always get retaken)
      const notRepairable = await getNotRepairableSubjectIds(json.schoolPeriodId, json.gradeId);
      json.subjects = json.subjects.map((s: any) => {
        const { InscriptionSubject: join, ...rest } = s;
        return { ...rest, notTaken: !!join?.notTaken, notRepairable: notRepairable.has(s.id) };
      });
      const orderMap = await getSubjectOrderMapByGradeAndPeriod(json.gradeId, json.schoolPeriodId);
      json.subjects = sortSubjectsByOrder(
        json.subjects,
        (s: any) => s.id,
        (s: any) => s.name,
        orderMap
      );
    }

    res.json(json);
  } catch (error) {
    res.status(500).json({ error: 'Error obteniendo inscripción', details: error });
  }
};

export const createInscription = async (req: Request, res: Response) => {
  if (!canEnrollStudent(req)) {
    return res.status(403).json({ error: 'No tiene permisos para inscribir estudiantes' });
  }
  const t = await sequelize.transaction();
  try {
    const { schoolPeriodId, gradeId, personId, sectionId, enrollmentAnswers, escolaridad, documents } = req.body;

    // 1. Verify Role Student
    const person = await Person.findByPk(personId, {
      include: [{ model: Role, as: 'roles' }]
    });

    if (!person) {
      await t.rollback();
      return res.status(404).json({ error: 'Persona no encontrada' });
    }

    // Check if user has 'student' role (case insensitive)
    const isStudent = person.roles?.some((r: any) =>
      r.name.toLowerCase() === 'student' ||
      r.name.toLowerCase() === 'estudiante' ||
      r.name.toLowerCase() === 'alumno'
    );

    if (!isStudent) {
      await t.rollback();
      return res.status(400).json({ error: 'La persona seleccionada no tiene el rol de estudiante' });
    }

    // 2. Check existence (student can only be enrolled once per period)
    const existing = await Inscription.findOne({
      where: { schoolPeriodId, personId },
      transaction: t
    });

    if (existing) {
      await t.rollback();
      return res.status(400).json({ error: 'El estudiante ya está inscrito en este periodo escolar' });
    }

    // 3. Create Matriculation (PENDING)
    if (Array.isArray(enrollmentAnswers)) {
      await saveEnrollmentAnswers(personId, enrollmentAnswers, { transaction: t });
    }

    const matriculation = await Matriculation.create({
      schoolPeriodId,
      gradeId,
      sectionId: sectionId || null,
      personId,
      status: 'pending',
      escolaridad: normalizeEscolaridad(escolaridad)
    }, { transaction: t });

    // Documents
    if (documents) {
      await EnrollmentDocument.create({
        matriculationId: matriculation.id,
        ...documents
      }, { transaction: t });
    }

    let reportUuid: string | undefined;
    try {
      const report = await generateEnrollmentReport(matriculation.id, t);
      reportUuid = report.uuid;
    } catch (reportError) {
      console.warn('[createInscription] No se pudo generar reporte:', reportError);
    }

    await t.commit();

    res.status(201).json({
      message: 'Solicitud de inscripción registrada exitosamente',
      matriculation,
      reportUuid
    });


  } catch (error: any) {
    await t.rollback();
    res.status(500).json({ error: 'Error al inscribir', details: error.message || error });
  }
};

export const updateInscription = async (req: Request, res: Response) => {
  if (!canManageEnrollment(req)) {
    return res.status(403).json({ error: 'No tiene permisos para modificar inscripciones' });
  }
  const t = await sequelize.transaction();
  try {
    const { id } = req.params;
    const {
      firstName,
      lastName,
      documentType,
      document,
      gender,
      birthdate,
      birthState,
      birthMunicipality,
      birthParish,
      residenceState,
      residenceMunicipality,
      residenceParish,
      address,
      phone1,
      phone2,
      email,
      whatsapp,
      previousSchoolIds,
      gradeId,
      sectionId,
      mother,
      father,
      representative,
      benefactor,
      representativeType,
      enrollmentAnswers,
      escolaridad,
      subjectIds,
      fromTermId,
      documents,
    } = req.body;

    const inscription = await Inscription.findByPk(id, {
      include: [{ model: Person, as: 'student' }],
      transaction: t,
      lock: t.LOCK.UPDATE
    });

    if (!inscription) {
      await t.rollback();
      return res.status(404).json({ error: 'Inscripción no encontrada' });
    }

    const person = inscription.student;
    if (!person) {
      await t.rollback();
      return res.status(400).json({ error: 'No se encontró el estudiante asociado' });
    }

    console.log('[updateInscription] Person antes de actualizar:', {
      id: person.id,
      firstName: person.firstName,
      lastName: person.lastName
    });

    // Update Person Data if provided
    if (firstName) person.firstName = firstName;
    if (lastName) person.lastName = lastName;
    if (documentType) person.documentType = documentType;
    if (document !== undefined) person.document = document || null;
    if (gender) person.gender = gender;
    if (birthdate) person.birthdate = birthdate;

    console.log('[updateInscription] Person después de cambios (antes de save):', {
      id: person.id,
      firstName: person.firstName,
      lastName: person.lastName
    });

    await person.save({ transaction: t });

    console.log('[updateInscription] Person guardado en BD');

    // Contact
    if (phone1 || phone2 || email || address || whatsapp) {
      const contactPayload: any = { personId: person.id };
      if (phone1 !== undefined) contactPayload.phone1 = phone1;
      if (phone2 !== undefined) contactPayload.phone2 = phone2;
      if (email !== undefined) contactPayload.email = email;
      if (address !== undefined) contactPayload.address = address;
      if (whatsapp !== undefined) contactPayload.whatsapp = whatsapp;

      const existingContact = await Contact.findOne({ where: { personId: person.id }, transaction: t, lock: t.LOCK.UPDATE });
      if (existingContact) {
        await existingContact.update(contactPayload, { transaction: t });
      } else {
        await Contact.create(contactPayload, { transaction: t });
      }
    }

    // Residence
    if (birthState || birthMunicipality || birthParish || residenceState || residenceMunicipality || residenceParish) {
      const residencePayload: any = { personId: person.id };
      if (birthState) residencePayload.birthState = birthState;
      if (birthMunicipality) residencePayload.birthMunicipality = birthMunicipality;
      if (birthParish) residencePayload.birthParish = birthParish;
      if (residenceState) residencePayload.residenceState = residenceState;
      if (residenceMunicipality) residencePayload.residenceMunicipality = residenceMunicipality;
      if (residenceParish) residencePayload.residenceParish = residenceParish;

      const existingResidence = await PersonResidence.findOne({ where: { personId: person.id }, transaction: t, lock: t.LOCK.UPDATE });
      if (existingResidence) {
        await existingResidence.update(residencePayload, { transaction: t });
      } else {
        await PersonResidence.create(residencePayload, { transaction: t });
      }
    }

    // Previous Schools
    if (Array.isArray(previousSchoolIds)) {
      await StudentPreviousSchool.destroy({ where: { personId: person.id }, transaction: t });
      const schoolRecords = [];
      for (const item of previousSchoolIds) {
        const plantel = await Plantel.findOne({
          where: {
            [Op.or]: [{ code: item }, { name: item }]
          },
          transaction: t
        });
        schoolRecords.push({
          personId: person.id,
          plantelCode: plantel?.code || (typeof item === 'string' ? item : null),
          plantelName: plantel?.name || (typeof item === 'string' ? item : 'Desconocido'),
          state: plantel?.state || null,
          dependency: plantel?.dependency || null
        });
      }
      if (schoolRecords.length > 0) {
        await StudentPreviousSchool.bulkCreate(schoolRecords, { transaction: t });
      }
    }

    // Guardians
    const { assignments, benefactorSpecified } = buildEditGuardianAssignments({ mother, father, representative, benefactor, representativeType });
    if (assignments.length > 0) {
      await assignGuardians(person.id, assignments, t, { preserveBenefactor: !benefactorSpecified });
    }

    // Enrollment Answers
    if (Array.isArray(enrollmentAnswers)) {
      await saveEnrollmentAnswers(person.id, enrollmentAnswers, { transaction: t });
    }

    // Escolaridad
    if (escolaridad !== undefined) {
      inscription.escolaridad = normalizeEscolaridad(escolaridad);
    }

    const oldGradeId = inscription.gradeId;
    const prevScope = rosterScopeOf(inscription as any);

    // A matriculated student can't lose their section here (only via "Sacar de
    // Matrícula") and any new grade/section combo must be valid.
    if (sectionId !== undefined || gradeId !== undefined) {
      const linkedMatriculation = await Matriculation.findOne({ where: { inscriptionId: id }, transaction: t });
      if (linkedMatriculation?.status === 'completed') {
        const nextGradeId = gradeId !== undefined ? gradeId : inscription.gradeId;
        const nextSectionId = sectionId !== undefined ? sectionId : inscription.sectionId;
        if (!nextSectionId) {
          await t.rollback();
          return res.status(400).json({ error: 'Un estudiante matriculado debe tener sección. Use "Sacar de Matrícula" para desasignarlo.' });
        }
        if (!(await isSectionValidForGrade(inscription.schoolPeriodId, nextGradeId, nextSectionId, t))) {
          await t.rollback();
          return res.status(400).json({ error: 'La sección seleccionada no pertenece al grado del estudiante en este período' });
        }
        linkedMatriculation.gradeId = nextGradeId;
        linkedMatriculation.sectionId = nextSectionId;
        await linkedMatriculation.save({ transaction: t });
      }
    }

    // Update basic fields
    if (gradeId !== undefined) inscription.gradeId = gradeId;
    if (sectionId !== undefined) inscription.sectionId = sectionId;

    await inscription.save({ transaction: t });
    // Grade lists and actas find the marks through the subjects' own section: move them along.
    if (sectionId !== undefined) await alignSubjectSections({ inscriptionId: inscription.id }, t);

    // If grade changed, we MUST sync subjects
    if (gradeId !== undefined && Number(gradeId) !== Number(oldGradeId)) {
      // 1. Remove old subjects
      await InscriptionSubject.destroy({
        where: { inscriptionId: id },
        transaction: t
      });

      // 2. Add subjects from the NEW grade structure
      const periodGrade = await PeriodGrade.findOne({
        where: {
          schoolPeriodId: inscription.schoolPeriodId,
          gradeId: gradeId
        },
        include: [{ model: Subject, as: 'subjects', through: { where: { active: true } } }],
        transaction: t
      });

      if (periodGrade && periodGrade.subjects && periodGrade.subjects.length > 0) {
        console.log(`[UpdateInscription] Processing ${periodGrade.subjects.length} subjects for new grade ${gradeId}`);
        // Filter out subjects that belong to a group
        const subjectsToAdd = periodGrade.subjects
          .filter((s: any) => {
            const hasGroup = s.subjectGroupId !== null && s.subjectGroupId !== undefined;
            if (hasGroup) {
              console.log(`[UpdateInscription] Skipping subject ${s.name} (ID: ${s.id}) because it belongs to group ${s.subjectGroupId}`);
            }
            return !hasGroup;
          })
          .map((s: any) => ({
            inscriptionId: inscription.id,
            subjectId: s.id,
            schoolPeriodId: inscription.schoolPeriodId,
            gradeId: gradeId,
            sectionId: inscription.sectionId
          }));

        console.log(`[UpdateInscription] Enrolling in ${subjectsToAdd.length} subjects`);

        if (subjectsToAdd.length > 0) {
          await InscriptionSubject.bulkCreate(subjectsToAdd, { transaction: t });
        }
      }
    }

    // Handle group subject updates (when subjectIds is provided).
    //
    // Per-term choice semantics:
    //  - The change applies from the active term onwards.
    //  - Notes for the old subject are NEVER destroyed. They remain in the
    //    database and reappear if the student switches back. The professor
    //    manually enters notes for the new subject.
    //  - Terms before the active term are never touched.
    if (Array.isArray(subjectIds)) {
      console.log(`[UpdateInscription] Updating group subjects:`, subjectIds);

      const periodGrade = await PeriodGrade.findOne({
        where: {
          schoolPeriodId: inscription.schoolPeriodId,
          gradeId: inscription.gradeId
        },
        include: [{ model: Subject, as: 'subjects', through: { where: { active: true } } }],
        transaction: t
      });

      if (periodGrade && periodGrade.subjects) {
        const groupSubjects = periodGrade.subjects.filter(
          (s: any) => s.subjectGroupId != null
        );

        const selectedFromTerm = fromTermId != null
          ? await Term.findOne({
              where: { id: Number(fromTermId), schoolPeriodId: inscription.schoolPeriodId },
              transaction: t,
            })
          : await Term.findOne({
              where: { schoolPeriodId: inscription.schoolPeriodId, isActive: true },
              transaction: t,
            });

        if (selectedFromTerm) {
          for (const subjectId of subjectIds) {
            const subj = groupSubjects.find((s: any) => s.id === Number(subjectId));
            if (!subj || subj.subjectGroupId == null) continue;
            await changeGroupSubjectFromTerm(
              inscription.id,
              subj.subjectGroupId,
              subj.id,
              selectedFromTerm.id,
              { transaction: t }
            );
          }
        } else if (subjectIds.length > 0) {
          // No active term — just ensure InscriptionSubject rows exist.
          for (const subjectId of subjectIds) {
            await InscriptionSubject.findOrCreate({
              where: { inscriptionId: inscription.id, subjectId: Number(subjectId) },
              defaults: {
                inscriptionId: inscription.id,
                subjectId: Number(subjectId),
                schoolPeriodId: inscription.schoolPeriodId,
                gradeId: inscription.gradeId,
                sectionId: inscription.sectionId,
              },
              transaction: t,
            });
          }
        }
      }
    }

    // Documents checklist lives on the linked Matriculation (if any)
    if (documents) {
      const linkedMatriculation = await Matriculation.findOne({ where: { inscriptionId: inscription.id }, transaction: t });
      if (linkedMatriculation) {
        const docRecord = await EnrollmentDocument.findOne({ where: { matriculationId: linkedMatriculation.id }, transaction: t });
        if (docRecord) {
          await docRecord.update(documents, { transaction: t });
        } else {
          await EnrollmentDocument.create({ matriculationId: linkedMatriculation.id, ...documents }, { transaction: t });
        }
      }
    }

    // Grade/section moves and student data edits can shift the canonical
    // order — renumber the affected rosters (previous and current).
    await renumberRosters([prevScope, rosterScopeOf(inscription as any)], t);

    await t.commit();
    res.json({ message: 'Datos actualizados correctamente', inscription });
  } catch (error: any) {
    if (t) await t.rollback();
    if (error instanceof GuardianInputError) return res.status(error.status).json({ error: error.message });
    console.error('Error updating inscription:', error);
    res.status(500).json({ error: 'Error actualizando inscripción', details: error.message || error });
  }
};

export const deleteInscription = async (req: Request, res: Response) => {
  if (!canEnrollStudent(req)) {
    return res.status(403).json({ error: 'No tiene permisos para eliminar inscripciones' });
  }
  const t = await sequelize.transaction();
  try {
    const { id } = req.params;
    const inscription = await Inscription.findByPk(id);
    if (!inscription) {
      await t.rollback();
      return res.status(404).json({ error: 'Inscripción no encontrada' });
    }

    // Remove subjects first (cascade might handle this, but explicit is safe)
    await InscriptionSubject.destroy({ where: { inscriptionId: id }, transaction: t });
    await inscription.destroy({ transaction: t });

    await t.commit();
    res.json({ message: 'Inscripción eliminada' });
  } catch (error) {
    await t.rollback();
    res.status(500).json({ error: 'Error eliminando inscripción', details: error });
  }
};

// Additional methods for manual subject management
export const addSubjectToInscription = async (req: Request, res: Response) => {
  if (!canManageEnrollment(req)) {
    return res.status(403).json({ error: 'No tiene permisos para modificar inscripciones' });
  }
  try {
    const { id } = req.params; // inscription id
    const { subjectId } = req.body;

    const inscription = await Inscription.findByPk(id);
    if (!inscription) return res.status(404).json({ error: 'Inscripción no encontrada' });

    await InscriptionSubject.create({
      inscriptionId: Number(id),
      subjectId,
      schoolPeriodId: inscription.schoolPeriodId,
      gradeId: inscription.gradeId,
      sectionId: inscription.sectionId,
    });
    res.json({ message: 'Materia agregada a la inscripción' });
  } catch (error: any) {
    res.status(500).json({ error: 'Error agregando materia', details: error.message });
  }
};

/** Subjects of a grade flagged "No Reparable" in the period: they are always retaken, so never "no cursada". */
export const getNotRepairableSubjectIds = async (schoolPeriodId: number, gradeId: number): Promise<Set<number>> => {
  const map = await getSubjectNotRepairableMapByGradeAndPeriod(gradeId, schoolPeriodId);
  return new Set([...map.entries()].filter(([, flagged]) => flagged).map(([subjectId]) => subjectId));
};

/**
 * PUT /inscriptions/:id/subjects/:subjectId/not-taken   body { notTaken: boolean }
 * Flags (or unflags) a subject as "no cursada" for this student. Grades already loaded are kept — the
 * services that compute averages and approval just ignore them while the flag is on.
 * Subjects flagged "No Reparable" cannot be flagged: a repeater always retakes them.
 */
export const setSubjectNotTaken = async (req: Request, res: Response) => {
  if (!canManageEnrollment(req)) {
    return res.status(403).json({ error: 'No tiene permisos para modificar inscripciones' });
  }
  try {
    const { id, subjectId } = req.params;
    const notTaken = req.body?.notTaken === true;

    const inscription = await Inscription.findByPk(id, { attributes: ['id', 'schoolPeriodId', 'gradeId'] });
    if (!inscription) return res.status(404).json({ error: 'Inscripción no encontrada' });
    const row = await InscriptionSubject.findOne({ where: { inscriptionId: inscription.id, subjectId: Number(subjectId) } });
    if (!row) return res.status(404).json({ error: 'Materia no encontrada en esta inscripción' });

    if (notTaken) {
      const notRepairable = await getNotRepairableSubjectIds(inscription.schoolPeriodId, inscription.gradeId);
      if (notRepairable.has(Number(subjectId))) {
        return res.status(400).json({ error: 'Esta materia está marcada como "No Reparable": el estudiante siempre debe cursarla' });
      }
    }
    await row.update({ notTaken });
    res.json({ subjectId: Number(subjectId), notTaken });
  } catch (error: any) {
    console.error('[setSubjectNotTaken] Error:', error);
    res.status(500).json({ error: 'Error actualizando la materia', details: error.message });
  }
};

export const removeSubjectFromInscription = async (req: Request, res: Response) => {
  if (!canManageEnrollment(req)) {
    return res.status(403).json({ error: 'No tiene permisos para modificar inscripciones' });
  }
  try {
    const { id, subjectId } = req.params; // inscription id, subject id

    const deleted = await InscriptionSubject.destroy({
      where: { inscriptionId: id, subjectId }
    });

    if (!deleted) return res.status(404).json({ error: 'Materia no encontrada en esta inscripción' });

    res.json({ message: 'Materia removida de la inscripción' });
  } catch (error: any) {
    res.status(500).json({ error: 'Error removiendo materia', details: error.message });
  }
};

// Register a new student (Person without User) and enroll them
export const registerAndEnroll = async (req: Request, res: Response) => {
  if (!canEnrollStudent(req)) {
    return res.status(403).json({ error: 'No tiene permisos para inscribir estudiantes' });
  }
  try {
    const { person, matriculation, reportUuid } = await registerAndEnrollStudent(req.body);
    res.status(201).json({
      message: 'Solicitud de inscripción registrada exitosamente',
      person,
      matriculation,
      reportUuid
    });
  } catch (error: any) {
    if (error instanceof EnrollmentValidationError) {
      return res.status(400).json({ error: error.message });
    }
    console.error('[registerAndEnroll] Error:', error);
    res.status(500).json({ error: 'Error al registrar e inscribir', details: error.message || error });
  }
};

export const updateMatriculation = async (req: Request, res: Response) => {
  if (!canManageEnrollment(req)) {
    return res.status(403).json({ error: 'No tiene permisos para modificar matrículas' });
  }
  const t = await sequelize.transaction();
  try {
    const { id } = req.params;
    const {
      firstName,
      lastName,
      documentType,
      document,
      gender,
      birthdate,
      birthState,
      birthMunicipality,
      birthParish,
      residenceState,
      residenceMunicipality,
      residenceParish,
      address,
      phone1,
      phone2,
      email,
      whatsapp,
      previousSchoolIds,
      gradeId,
      sectionId,
      mother,
      father,
      representative,
      benefactor,
      representativeType,
      enrollmentAnswers,
      escolaridad,
      pathology,
      livingWith,
      documents,
      subjectIds
    } = req.body;

    const matriculation = (await Matriculation.findByPk(id, {
      include: [
        { model: Person, as: 'student' },
        { model: Inscription, as: 'inscription' }
      ],
      transaction: t,
      lock: t.LOCK.UPDATE
    })) as MatriculationWithStudent | null;

    if (!matriculation) {
      await t.rollback();
      return res.status(404).json({ error: 'Matriculación no encontrada' });
    }

    const person = matriculation.student;
    if (!person) {
      await t.rollback();
      return res.status(400).json({ error: 'No se encontró el estudiante asociado' });
    }

    // A withdrawn student can't be placed in a section until Administración
    // reactivates them (reactivation sends them to "No Matriculados").
    if (matriculation.status === 'withdrawn' && sectionId) {
      await t.rollback();
      return res.status(400).json({ error: 'El estudiante está retirado; debe ser reactivado antes de asignarle sección' });
    }

    // A matriculated student can't lose their section here (only via "Sacar de
    // Matrícula") and any new grade/section combo must be valid.
    if (matriculation.status === 'completed' && (sectionId !== undefined || gradeId !== undefined)) {
      const nextGradeId = gradeId !== undefined ? gradeId : matriculation.gradeId;
      const nextSectionId = sectionId !== undefined ? sectionId : matriculation.sectionId;
      if (!nextSectionId) {
        await t.rollback();
        return res.status(400).json({ error: 'Un estudiante matriculado debe tener sección. Use "Sacar de Matrícula" para desasignarlo.' });
      }
      if (!(await isSectionValidForGrade(matriculation.schoolPeriodId, nextGradeId, nextSectionId, t))) {
        await t.rollback();
        return res.status(400).json({ error: 'La sección seleccionada no pertenece al grado del estudiante en este período' });
      }
    }

    console.log('[updateMatriculation] Person antes de actualizar:', {
      id: person.id,
      firstName: person.firstName,
      lastName: person.lastName
    });

    // Update Person Data if provided
    if (firstName) person.firstName = firstName;
    if (lastName) person.lastName = lastName;
    if (documentType) person.documentType = documentType;
    if (document !== undefined) person.document = document || null;
    if (gender) person.gender = gender;
    if (birthdate) person.birthdate = birthdate;
    if (pathology !== undefined) person.pathology = pathology;
    if (livingWith !== undefined) person.livingWith = livingWith;

    console.log('[updateMatriculation] Person después de cambios (antes de save):', {
      id: person.id,
      firstName: person.firstName,
      lastName: person.lastName
    });

    await person.save({ transaction: t });

    console.log('[updateMatriculation] Person guardado en BD');

    // Contact
    if (phone1 || phone2 || email || address || whatsapp) {
      const contactPayload: any = { personId: person.id };
      if (phone1 !== undefined) contactPayload.phone1 = phone1;
      if (phone2 !== undefined) contactPayload.phone2 = phone2;
      if (email !== undefined) contactPayload.email = email;
      if (address !== undefined) contactPayload.address = address;
      if (whatsapp !== undefined) contactPayload.whatsapp = whatsapp;

      const existingContact = await Contact.findOne({ where: { personId: person.id }, transaction: t, lock: t.LOCK.UPDATE });
      if (existingContact) {
        await existingContact.update(contactPayload, { transaction: t });
      } else {
        await Contact.create(contactPayload, { transaction: t });
      }
    }

    // Residence
    if (birthState || birthMunicipality || birthParish || residenceState || residenceMunicipality || residenceParish) {
      const residencePayload: any = { personId: person.id };
      if (birthState) residencePayload.birthState = birthState;
      if (birthMunicipality) residencePayload.birthMunicipality = birthMunicipality;
      if (birthParish) residencePayload.birthParish = birthParish;
      if (residenceState) residencePayload.residenceState = residenceState;
      if (residenceMunicipality) residencePayload.residenceMunicipality = residenceMunicipality;
      if (residenceParish) residencePayload.residenceParish = residenceParish;
      if (address) residencePayload.address = address;

      const existingResidence = await PersonResidence.findOne({ where: { personId: person.id }, transaction: t, lock: t.LOCK.UPDATE });
      if (existingResidence) {
        await existingResidence.update(residencePayload, { transaction: t });
      } else {
        await PersonResidence.create(residencePayload, { transaction: t });
      }
    }

    // Previous Schools
    if (Array.isArray(previousSchoolIds)) {
      await StudentPreviousSchool.destroy({ where: { personId: person.id }, transaction: t });
      const schoolRecords = [];
      for (const item of previousSchoolIds) {
        const plantel = await Plantel.findOne({
          where: {
            [Op.or]: [{ code: item }, { name: item }]
          },
          transaction: t
        });
        schoolRecords.push({
          personId: person.id,
          plantelCode: plantel?.code || (typeof item === 'string' ? item : null),
          plantelName: plantel?.name || (typeof item === 'string' ? item : 'Desconocido'),
          state: plantel?.state || null,
          dependency: plantel?.dependency || null
        });
      }
      if (schoolRecords.length > 0) {
        await StudentPreviousSchool.bulkCreate(schoolRecords, { transaction: t });
      }
    }

    // Guardians - Simplified for partial updates
    const { assignments, benefactorSpecified } = buildEditGuardianAssignments({ mother, father, representative, benefactor, representativeType });
    if (assignments.length > 0) {
      await assignGuardians(person.id, assignments, t, { preserveBenefactor: !benefactorSpecified });
    }

    // Enrollment Answers
    if (Array.isArray(enrollmentAnswers)) {
      await saveEnrollmentAnswers(person.id, enrollmentAnswers, { transaction: t });
    }

    // Grade, Section, Escolaridad
    if (escolaridad !== undefined) {
      const escolaridadValue = normalizeEscolaridad(escolaridad);
      matriculation.escolaridad = escolaridadValue;
      if (matriculation.inscription) {
        matriculation.inscription.escolaridad = escolaridadValue;
        await matriculation.inscription.save({ transaction: t });
      }
    }

    if (gradeId !== undefined) matriculation.gradeId = gradeId;
    if (sectionId !== undefined) matriculation.sectionId = sectionId;

    await matriculation.save({ transaction: t });

    // Sync Inscription if it exists (completed status)
    let inscriptionPrevScope: ReturnType<typeof rosterScopeOf> | null = null;
    let syncedInscription: typeof matriculation.inscription | null = null;
    if (matriculation.status === 'completed' && matriculation.inscription) {
      const inscription = matriculation.inscription;
      const oldGradeId = inscription.gradeId;
      inscriptionPrevScope = rosterScopeOf(inscription as any);
      syncedInscription = inscription;

      if (gradeId !== undefined) inscription.gradeId = gradeId;
      if (sectionId !== undefined) inscription.sectionId = sectionId;

      await inscription.save({ transaction: t });
      if (sectionId !== undefined) await alignSubjectSections({ inscriptionId: inscription.id }, t);

      // If grade changed, sync subjects
      if (gradeId !== undefined && Number(gradeId) !== Number(oldGradeId)) {
        await InscriptionSubject.destroy({
          where: { inscriptionId: inscription.id },
          transaction: t
        });

        const periodGrade = await PeriodGrade.findOne({
          where: {
            schoolPeriodId: inscription.schoolPeriodId,
            gradeId: gradeId
          },
          include: [{ model: Subject, as: 'subjects', through: { where: { active: true } } }],
          transaction: t
        });

        if (periodGrade && periodGrade.subjects && periodGrade.subjects.length > 0) {
          const subjectsToAdd = periodGrade.subjects
            .filter((s: any) => !s.subjectGroupId)
            .map((s: any) => ({
              inscriptionId: inscription.id,
              subjectId: s.id,
              schoolPeriodId: inscription.schoolPeriodId,
              gradeId: gradeId,
              sectionId: inscription.sectionId
            }));

          if (subjectsToAdd.length > 0) {
            await InscriptionSubject.bulkCreate(subjectsToAdd, { transaction: t });
          }
        }
      }

      // Handle group subject updates (when subjectIds is provided).
      // Same per-term logic as updateInscription: change applies from the
      // active term onwards. Notes are never destroyed.
      if (Array.isArray(subjectIds)) {
        const periodGrade = await PeriodGrade.findOne({
          where: {
            schoolPeriodId: inscription.schoolPeriodId,
            gradeId: inscription.gradeId
          },
          include: [{ model: Subject, as: 'subjects', through: { where: { active: true } } }],
          transaction: t
        });

        if (periodGrade && periodGrade.subjects) {
          const groupSubjects = periodGrade.subjects.filter(
            (s: any) => s.subjectGroupId != null
          );

          const activeTerm = await Term.findOne({
            where: { schoolPeriodId: inscription.schoolPeriodId, isActive: true },
            transaction: t,
          });

          if (activeTerm) {
            for (const subjectId of subjectIds) {
              const subj = groupSubjects.find((s: any) => s.id === Number(subjectId));
              if (!subj || subj.subjectGroupId == null) continue;
              await changeGroupSubjectFromTerm(
                inscription.id,
                subj.subjectGroupId,
                subj.id,
                activeTerm.id,
                { transaction: t }
              );
            }
          } else if (subjectIds.length > 0) {
            for (const subjectId of subjectIds) {
              await InscriptionSubject.findOrCreate({
                where: { inscriptionId: inscription.id, subjectId: Number(subjectId) },
                defaults: {
                  inscriptionId: inscription.id,
                  subjectId: Number(subjectId),
                  schoolPeriodId: inscription.schoolPeriodId,
                  gradeId: inscription.gradeId,
                  sectionId: inscription.sectionId,
                },
                transaction: t,
              });
            }
          }
        }
      }
    }

    // Documents
    if (documents) {
      const docRecord = await EnrollmentDocument.findOne({ where: { matriculationId: matriculation.id }, transaction: t });
      if (docRecord) {
        await docRecord.update(documents, { transaction: t });
      } else {
        await EnrollmentDocument.create({ matriculationId: matriculation.id, ...documents }, { transaction: t });
      }
    }

    if (syncedInscription) {
      await renumberRosters(
        [inscriptionPrevScope, rosterScopeOf(syncedInscription as any)].filter(Boolean) as any,
        t
      );
    }

    await t.commit();
    res.json({ message: 'Datos actualizados correctamente', matriculation });

  } catch (error: any) {
    if (t) await t.rollback();
    if (error instanceof GuardianInputError) return res.status(error.status).json({ error: error.message });
    console.error('Error updating matriculation:', error);
    res.status(500).json({ error: 'Error actualizando datos', details: error.message || error });
  }
};

const isPrivilegedUser = (req: Request): boolean => {
  const roles: string[] = (req.session as any).user?.roles || [];
  return roles.includes('Master') || roles.includes('Administrador');
};

const canEnrollStudent = (req: Request): boolean => {
  const roles: string[] = (req.session as any).user?.roles || [];
  return roles.includes('Master') || roles.includes('Administrador');
};

// Enrollment management (matricular, sacar de matrícula, editar datos de
// inscripción/matrícula, asignar materias) is also allowed for Control de
// Estudios — unlike withdraw/reactivate which stay Admin/Master-only.
const canManageEnrollment = (req: Request): boolean => {
  const roles: string[] = (req.session as any).user?.roles || [];
  return roles.includes('Master') || roles.includes('Administrador') || roles.includes('Control de Estudios');
};

export const toggleMatriculationVisibility = async (req: Request, res: Response) => {
  try {
    if (!isPrivilegedUser(req)) {
      return res.status(403).json({ error: 'Solo Administradores y Master pueden cambiar la visibilidad' });
    }

    const { id } = req.params;
    const { hidden } = req.body;

    if (typeof hidden !== 'boolean') {
      return res.status(400).json({ error: 'El campo "hidden" debe ser booleano' });
    }

    const matriculation = await Matriculation.findByPk(id);
    if (!matriculation) {
      return res.status(404).json({ error: 'Matrícula no encontrada' });
    }

    await matriculation.update({ hiddenFromControlEstudios: hidden });
    res.json({ message: hidden ? 'Estudiante ocultado de Control de Estudios' : 'Estudiante visible para Control de Estudios', hiddenFromControlEstudios: hidden });
  } catch (error: any) {
    console.error('Error toggling visibility:', error);
    res.status(500).json({ error: 'Error al cambiar visibilidad', details: error.message || error });
  }
};

export const bulkToggleMatriculationVisibility = async (req: Request, res: Response) => {
  try {
    if (!isPrivilegedUser(req)) {
      return res.status(403).json({ error: 'Solo Administradores y Master pueden cambiar la visibilidad' });
    }

    const { ids, hidden } = req.body;

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Se requiere un array de ids no vacío' });
    }
    if (typeof hidden !== 'boolean') {
      return res.status(400).json({ error: 'El campo "hidden" debe ser booleano' });
    }

    const [updatedCount] = await Matriculation.update(
      { hiddenFromControlEstudios: hidden },
      { where: { id: ids } }
    );

    res.json({
      message: hidden
        ? `${updatedCount} estudiante(s) ocultado(s) de Control de Estudios`
        : `${updatedCount} estudiante(s) visible(s) para Control de Estudios`,
      updatedCount
    });
  } catch (error: any) {
    console.error('Error bulk toggling visibility:', error);
    res.status(500).json({ error: 'Error al cambiar visibilidad masiva', details: error.message || error });
  }
};

// ─── Per-term group subject choices ──────────────────────────────────────

/**
 * GET /api/inscriptions/:id/group-choices
 * Returns the per-term subject choices for every group the student is
 * enrolled in, plus the list of terms and available subjects per group.
 */
export const getGroupSubjectChoices = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const inscription = await Inscription.findByPk(id);
    if (!inscription) return res.status(404).json({ error: 'Inscripción no encontrada' });

    const [terms, choices, periodGrade] = await Promise.all([
      Term.findAll({
        where: { schoolPeriodId: inscription.schoolPeriodId },
        order: [['order', 'ASC']],
      }),
      InscriptionGroupTermChoice.findAll({ where: { inscriptionId: Number(id) } }),
      PeriodGrade.findOne({
        where: { schoolPeriodId: inscription.schoolPeriodId, gradeId: inscription.gradeId },
        include: [{
          model: Subject,
          as: 'subjects',
          through: { where: { active: true } },
          include: [{ model: SubjectGroup, as: 'subjectGroup' }],
        }],
      }),
    ]);

    const groupSubjects = (periodGrade?.subjects || []).filter((s: any) => s.subjectGroupId != null) as any[];
    const groups: { id: number; name: string; subjects: { id: number; name: string }[] }[] = [];
    const seen = new Map<number, { id: number; name: string; subjects: { id: number; name: string }[] }>();
    for (const s of groupSubjects) {
      const gid: number = s.subjectGroupId;
      let g = seen.get(gid);
      if (!g) {
        g = { id: gid, name: s.subjectGroup?.name || `Grupo ${gid}`, subjects: [] };
        seen.set(gid, g);
        groups.push(g);
      }
      g.subjects.push({ id: s.id, name: s.name });
    }

    res.json({
      terms: terms.map(t => ({ id: t.id, name: t.name, order: t.order, isActive: t.isActive })),
      groups,
      choices: choices.map(c => ({
        termId: c.termId,
        subjectGroupId: c.subjectGroupId,
        subjectId: c.subjectId,
      })),
    });
  } catch (error: any) {
    console.error('[getGroupSubjectChoices] Error:', error);
    res.status(500).json({ error: 'Error al obtener elecciones de grupo', details: error.message });
  }
};

/**
 * PUT /api/inscriptions/:id/group-choices
 * Body: { subjectGroupId, termId, subjectId }
 * Explicitly sets the subject for a single term (backfill UI).
 */
export const setGroupSubjectForTerm = async (req: Request, res: Response) => {
  if (!canManageEnrollment(req)) {
    return res.status(403).json({ error: 'No tiene permisos para modificar inscripciones' });
  }
  const t = await sequelize.transaction();
  try {
    const { id } = req.params;
    const { subjectGroupId, termId, subjectId } = req.body;
    if (!subjectGroupId || !termId || !subjectId) {
      await t.rollback();
      return res.status(400).json({ error: 'subjectGroupId, termId y subjectId son obligatorios' });
    }
    await setGroupSubjectForTermSvc(Number(id), Number(subjectGroupId), Number(termId), Number(subjectId), { transaction: t });
    await t.commit();
    res.json({ message: 'Elección de materia guardada correctamente' });
  } catch (error: any) {
    if (t) await t.rollback();
    console.error('[setGroupSubjectForTerm] Error:', error);
    res.status(500).json({ error: 'Error al guardar la elección', details: error.message });
  }
};

/**
 * POST /api/inscriptions/:id/group-choices/check
 * Body: { subjectId }
 * Pre-flight check: tells the frontend whether the student already has notes
 * for their current group subject in the active term. Notes are NEVER
 * destroyed by a switch — this endpoint exists only so the UI can inform the
 * user that the old notes exist and will be hidden (but preserved) until the
 * student switches back.
 */
export const checkGroupSubjectChangeImpact = async (req: Request, res: Response) => {
  if (!canManageEnrollment(req)) {
    return res.status(403).json({ error: 'No tiene permisos para modificar inscripciones' });
  }
  try {
    const { id } = req.params;
    const { subjectId } = req.body;
    if (!subjectId) return res.status(400).json({ error: 'subjectId es obligatorio' });

    const inscription = await Inscription.findByPk(id);
    if (!inscription) return res.status(404).json({ error: 'Inscripción no encontrada' });

    const activeTerm = await Term.findOne({
      where: { schoolPeriodId: inscription.schoolPeriodId, isActive: true },
    });
    if (!activeTerm) {
      return res.json({ hasNotesInActiveTerm: false, activeTermId: null, currentSubjectId: null });
    }

    const currentChoice = await InscriptionGroupTermChoice.findOne({
      where: { inscriptionId: Number(id), termId: activeTerm.id },
    });
    if (!currentChoice || currentChoice.subjectId === Number(subjectId)) {
      return res.json({ hasNotesInActiveTerm: false, activeTermId: activeTerm.id, currentSubjectId: currentChoice?.subjectId ?? null });
    }

    const oldInsSubj = await InscriptionSubject.findOne({
      where: { inscriptionId: Number(id), subjectId: currentChoice.subjectId },
    });
    let hasNotes = false;
    if (oldInsSubj) {
      const tg = await SubjectTermGrade.findOne({
        where: { inscriptionSubjectId: oldInsSubj.id, termId: activeTerm.id },
      });
      hasNotes = !!tg;
    }

    res.json({
      hasNotesInActiveTerm: hasNotes,
      activeTermId: activeTerm.id,
      currentSubjectId: currentChoice.subjectId,
    });
  } catch (error: any) {
    console.error('[checkGroupSubjectChangeImpact] Error:', error);
    res.status(500).json({ error: 'Error al verificar impacto', details: error.message });
  }
};

/**
 * Un-matriculate a student: send them back from "Matriculados" to "No Matriculados".
 * Sets matriculation status back to 'pending' and clears sectionId on both
 * the inscription and the matriculation. The inscription and ALL academic data
 * (subjects, grades, etc.) are preserved — the student simply disappears from
 * the "Matriculados" list and reappears in "No Matriculados".
 */
export const unmatriculateInscription = async (req: Request, res: Response) => {
  if (!canManageEnrollment(req)) {
    return res.status(403).json({ error: 'No tiene permisos para realizar esta acción' });
  }
  const t = await sequelize.transaction();
  try {
    const { id } = req.params;
    const inscription = await Inscription.findByPk(id, { transaction: t });
    if (!inscription) {
      await t.rollback();
      return res.status(404).json({ error: 'Inscripción no encontrada' });
    }

    const matriculation = await Matriculation.findOne({
      where: { inscriptionId: id },
      transaction: t
    });
    if (!matriculation) {
      await t.rollback();
      return res.status(404).json({ error: 'Matrícula no encontrada' });
    }
    if (matriculation.status === 'withdrawn') {
      await t.rollback();
      return res.status(400).json({ error: 'El estudiante está retirado, no se puede sacar de matrícula' });
    }

    // Clear section on inscription (keep the inscription itself!)
    const prevScope = rosterScopeOf(inscription as any);
    (inscription as any).sectionId = null;
    (inscription as any).rosterNumber = null;
    await inscription.save({ transaction: t });
    await renumberSectionRoster(prevScope.schoolPeriodId, prevScope.gradeId, prevScope.sectionId, t);

    // Set matriculation back to pending so the student reappears in "No Matriculados"
    matriculation.status = 'pending';
    (matriculation as any).sectionId = null;
    await matriculation.save({ transaction: t });

    await t.commit();
    res.json({ message: 'Estudiante enviado a No Matriculados correctamente' });
  } catch (error: any) {
    await t.rollback();
    console.error('[unmatriculateInscription] Error:', error);
    res.status(500).json({ error: 'Error al sacar de matrícula', details: error.message });
  }
};

class EnrollmentStateError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * Retirar (Admin): removes the student from the academic system without
 * deleting anything. Works for both inscribed-only ("No Matriculados") and
 * matriculated students. Clears the section; academic data is preserved.
 */
export type WithdrawDebtAction = 'cancel_all' | 'keep_until' | 'keep_all';

const withdrawMatriculationCore = async (
  matriculation: Matriculation,
  t: Transaction,
  debtOptions: { debtAction?: WithdrawDebtAction; debtUntilMonth?: string | null } = {}
) => {
  if (matriculation.status === 'withdrawn') {
    throw new EnrollmentStateError(400, 'El estudiante ya está retirado');
  }
  const { debtAction = 'cancel_all', debtUntilMonth = null } = debtOptions;
  let papersHold = false;
  let pendingDebt: Record<string, number> | null = null;
  if (matriculation.inscriptionId) {
    const inscription = await Inscription.findByPk(matriculation.inscriptionId, { transaction: t });
    if (inscription) {
      const prevScope = rosterScopeOf(inscription as any);
      (inscription as any).sectionId = null;
      (inscription as any).withdrawnAt = new Date();
      (inscription as any).rosterNumber = null;
      await inscription.save({ transaction: t });
      // The student leaves the section list — the rest renumber.
      await renumberSectionRoster(prevScope.schoolPeriodId, prevScope.gradeId, prevScope.sectionId, t);
      // What happens with the debt is the administrator's choice:
      //  - cancel_all: unpaid scheduled debts no longer count (default, legacy behavior).
      //  - keep_until: keeps debts through debtUntilMonth plus all non-monthly
      //    and manual debts; only later months are cancelled.
      //  - keep_all: every debt stays.
      if (debtAction === 'cancel_all') {
        await deactivateUnpaidScheduledCharges(inscription.id, { transaction: t });
      } else if (debtAction === 'keep_until') {
        await deactivateUnpaidScheduledCharges(inscription.id, { transaction: t, untilMonth: debtUntilMonth });
      }
      // The school may not release the student's documents while debt remains.
      const summary = await inscriptionDebtSummary(inscription.id, { transaction: t });
      papersHold = summary.hasDebt;
      pendingDebt = Object.fromEntries(Object.entries(summary.totals).map(([cur, v]) => [cur, v.remaining]));
      (inscription as any).papersHold = papersHold;
      await inscription.save({ transaction: t });
    }
  }
  matriculation.status = 'withdrawn';
  (matriculation as any).sectionId = null;
  await matriculation.save({ transaction: t });
  return { papersHold, pendingDebt };
};

/**
 * Reactivar (Admin): brings a withdrawn student back to "No Matriculados"
 * (inscribed, without section). Control de Estudios then decides which
 * section to matriculate them into. Only allowed within the same (active)
 * school period; otherwise the student must be re-inscribed.
 */
const reactivateMatriculationCore = async (matriculation: Matriculation, t: Transaction) => {
  if (matriculation.status !== 'withdrawn') {
    throw new EnrollmentStateError(400, 'El estudiante no está retirado');
  }
  const activePeriod = await SchoolPeriod.findOne({ where: { status: 'activo' }, transaction: t });
  if (!activePeriod || activePeriod.id !== matriculation.schoolPeriodId) {
    throw new EnrollmentStateError(400, 'No se puede reactivar: el período escolar ha cambiado. El estudiante debe reinscribirse.');
  }
  if (matriculation.inscriptionId) {
    const inscription = await Inscription.findByPk(matriculation.inscriptionId, { transaction: t });
    if (inscription) {
      (inscription as any).sectionId = null;
      (inscription as any).withdrawnAt = null;
      (inscription as any).papersHold = false;
      await inscription.save({ transaction: t });
      await safeGenerateCharges(inscription.id, t);
    }
  }
  matriculation.status = 'pending';
  (matriculation as any).sectionId = null;
  await matriculation.save({ transaction: t });
};

const runEnrollmentTransition = async (
  res: Response,
  logPrefix: string,
  fallbackError: string,
  successMessage: string,
  findMatriculation: (t: Transaction) => Promise<Matriculation | null>,
  action: (m: Matriculation, t: Transaction) => Promise<object | void>
) => {
  const t = await sequelize.transaction();
  try {
    const matriculation = await findMatriculation(t);
    if (!matriculation) throw new EnrollmentStateError(404, 'Matrícula no encontrada');
    const extra = await action(matriculation, t);
    await t.commit();
    return res.json({ message: successMessage, ...(extra ?? {}) });
  } catch (error: any) {
    await t.rollback();
    if (error instanceof EnrollmentStateError) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error(`[${logPrefix}] Error:`, error);
    return res.status(500).json({ error: fallbackError, details: error.message });
  }
};

/** POST /inscriptions/:id/withdraw — legacy entry point keyed by inscription id. */
export const withdrawInscription = async (req: Request, res: Response) => {
  if (!canEnrollStudent(req)) {
    return res.status(403).json({ error: 'No tiene permisos para retirar estudiantes' });
  }
  const { debtAction, debtUntilMonth } = req.body ?? {};
  return runEnrollmentTransition(res, 'withdrawInscription', 'Error al retirar estudiante', 'Estudiante retirado correctamente',
    (t) => Matriculation.findOne({ where: { inscriptionId: req.params.id }, transaction: t, lock: t.LOCK.UPDATE }),
    (m, t) => withdrawMatriculationCore(m, t, { debtAction, debtUntilMonth }));
};

/** POST /inscriptions/:id/reactivate — legacy entry point keyed by inscription id. */
export const reactivateInscription = async (req: Request, res: Response) => {
  if (!canEnrollStudent(req)) {
    return res.status(403).json({ error: 'No tiene permisos para reactivar estudiantes' });
  }
  return runEnrollmentTransition(res, 'reactivateInscription', 'Error al reactivar estudiante', 'Estudiante reactivado; quedó en No Matriculados',
    (t) => Matriculation.findOne({ where: { inscriptionId: req.params.id }, transaction: t, lock: t.LOCK.UPDATE }),
    reactivateMatriculationCore);
};

/** POST /matriculations/:id/withdraw — works for matriculated and not-yet-matriculated students. */
export const withdrawMatriculation = async (req: Request, res: Response) => {
  if (!canEnrollStudent(req)) {
    return res.status(403).json({ error: 'No tiene permisos para retirar estudiantes' });
  }
  const { debtAction, debtUntilMonth } = req.body ?? {};
  return runEnrollmentTransition(res, 'withdrawMatriculation', 'Error al retirar estudiante', 'Estudiante retirado correctamente',
    (t) => Matriculation.findByPk(req.params.id as string, { transaction: t, lock: t.LOCK.UPDATE }),
    (m, t) => withdrawMatriculationCore(m, t, { debtAction, debtUntilMonth }));
};

/** POST /matriculations/:id/reactivate — sends the student back to "No Matriculados". */
export const reactivateMatriculation = async (req: Request, res: Response) => {
  if (!canEnrollStudent(req)) {
    return res.status(403).json({ error: 'No tiene permisos para reactivar estudiantes' });
  }
  return runEnrollmentTransition(res, 'reactivateMatriculation', 'Error al reactivar estudiante', 'Estudiante reactivado; quedó en No Matriculados',
    (t) => Matriculation.findByPk(req.params.id as string, { transaction: t, lock: t.LOCK.UPDATE }),
    reactivateMatriculationCore);
};
