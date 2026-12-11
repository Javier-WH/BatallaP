import { Request, Response } from 'express';
import { Op, literal } from 'sequelize';
import sequelize from '@/config/database';
import { parsePagination, buildPaginatedResponse } from '@/services/paginationService';
import { AcademicContextError, assertRequestedContext, resolveAcademicContext } from '@/services/academicContextService';
import ExcelJS from 'exceljs';
import fs from 'fs';
import path from 'path';
import {
  Person,
  TeacherAssignment,
  PeriodGradeSubject,
  Subject,
  SubjectGroup,
  Grade,
  Section,
  PeriodGrade,
  SchoolPeriod,
  EvaluationPlan,
  Qualification,
  Inscription,
  InscriptionSubject,
  Term,
  CouncilPoint,
  PendingSubject,
  SubjectFinalGrade,
  SubjectTermGrade,
  GradeEditPermission,
  GradeEditAudit,
  User,
  Plantel,
  QualificationAudit,
  GradeChangeLog,
  QualificationEditRequest,
  Setting,
  EvaluationCriteria,
  ThematicComponent,
  ThematicContent,
  EvaluationIndicator,
  EvaluationCatalog,
  ExpectedLearning
} from '@/models/index';
import {
  getSubjectOrderMapByGradeAndPeriod,
  sortSubjectsWithPendingAtEnd,
  sortSubjectsByOrder,
} from '@/services/subjectOrderService';
import { filterActiveGroupSubjects, filterActiveGroupSubjectsForTerm, resolveActiveGroupSubjectIds } from '@/services/subjectGroupService';
import { resolveGradeStatus, MIN_FINAL_GRADE, roundFinalGrade, contributionScore } from '@/services/gradeEvaluationService';
import { parseLetterGrades, numericToLetter } from '@/services/letterGradeService';
import { resolveContentTeacherId } from '@/services/thematicScopeService';
import { mapThematicIdsByTitle, ThematicIdMaps } from '@/services/thematicCopyService';
import { sanitizeText } from '@/utils/sanitizeText';
import type { Transaction } from 'sequelize';

interface CriterionInput {
  name: string;
  points: number;
  indicators?: { name: string; points: number }[];
}

// Inserts the criteria + indicators of an evaluation inside the caller's
// transaction, so a failing row never leaves a half-built evaluation behind.
const createCriteria = async (evaluationPlanId: number, criteria: CriterionInput[], transaction: Transaction) => {
  for (const c of criteria) {
    const criterion = await EvaluationCriteria.create({
      evaluationPlanId,
      name: sanitizeText(c.name),
      points: c.points,
    }, { transaction });
    if (Array.isArray(c.indicators) && c.indicators.length > 0) {
      await EvaluationIndicator.bulkCreate(
        c.indicators.map(ind => ({
          evaluationCriteriaId: criterion.id,
          name: sanitizeText(ind.name),
          points: ind.points,
        })),
        { transaction }
      );
    }
  }
};
import { TermSectionClosureService } from '@/services/termSectionClosureService';
import { TermGradeSyncService, TermOverrideError, overrideKey } from '@/services/termGradeSyncService';
import { sortInscriptions, fieldExpr, quoteQualified } from '@/services/studentSortService';
import { alignSubjectSections } from '@/services/inscriptionSubjectSectionService';
import { logGradeChange } from '@/services/gradeChangeLogService';

export const getMyAssignments = async (req: Request, res: Response) => {
  try {
    const user = (req.session as any).user;
    if (!user) return res.status(401).json({ message: 'No autorizado' });

    const person = await Person.findOne({ where: { userId: user.id } });
    if (!person) return res.status(404).json({ message: 'Perfil de profesor no encontrado' });

    // Allow filtering by a specific schoolPeriodId (for historical read-only views).
    // When not provided, default to the active period.
    const schoolPeriodId = req.query.schoolPeriodId
      ? Number(req.query.schoolPeriodId)
      : undefined;

    const assignments = await TeacherAssignment.findAll({
      where: { teacherId: person.id },
      include: [
        {
          model: PeriodGradeSubject,
          as: 'periodGradeSubject',
          required: true, // Force inner join
          include: [
            { model: Subject, as: 'subject' },
            {
              model: PeriodGrade,
              as: 'periodGrade',
              required: true, // Force inner join
              include: [
                { model: Grade, as: 'grade' },
                {
                  model: SchoolPeriod,
                  as: 'schoolPeriod',
                  required: true, // Force inner join
                  where: schoolPeriodId
                    ? { id: schoolPeriodId }
                    : { status: 'activo' } // Only active period by default
                }
              ]
            }
          ]
        },
        {
          model: Section,
          as: 'section',
          required: true,
          where: { isMateriaPendiente: false },
        },
        { model: Person, as: 'teacher' }
      ],
    });

    // Sort by PeriodGradeSubject.order (canonical subject order), then by grade name, then by section name
    const sorted = assignments.sort((a: any, b: any) => {
      const orderA = a.periodGradeSubject?.order ?? Number.MAX_SAFE_INTEGER;
      const orderB = b.periodGradeSubject?.order ?? Number.MAX_SAFE_INTEGER;
      if (orderA !== orderB) return orderA - orderB;
      const gradeA = a.periodGradeSubject?.periodGrade?.grade?.name || '';
      const gradeB = b.periodGradeSubject?.periodGrade?.grade?.name || '';
      if (gradeA !== gradeB) return gradeA.localeCompare(gradeB, 'es');
      const secA = a.section?.name || '';
      const secB = b.section?.name || '';
      return secA.localeCompare(secB, 'es');
    });

    res.json(sorted);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Error al obtener asignaciones' });
  }
};

export const getEvaluationPlan = async (req: Request, res: Response) => {
  try {
    const { periodGradeSubjectId } = req.params;
    const { term, sectionId } = req.query;

    const where: any = { periodGradeSubjectId };
    if (term) where.termId = term;
    if (sectionId) where.sectionId = sectionId;

    const plan = await EvaluationPlan.findAll({
      where,
      include: [
        { model: EvaluationCriteria, as: 'criteria', include: [
          { model: EvaluationIndicator, as: 'indicators' }
        ] },
        { model: ThematicComponent, as: 'thematicComponent' },
        { model: EvaluationCatalog, as: 'tecnicaCatalog' },
        { model: EvaluationCatalog, as: 'instrumentoCatalog' },
        { model: EvaluationCatalog, as: 'estrategiaCatalog' },
      ],
      order: [['date', 'ASC']]
    });

    // Resolve thematicContentIds to content objects
    const allContentIds = plan.flatMap((p: any) =>
      Array.isArray(p.thematicContentIds) ? p.thematicContentIds : []
    );
    let contentMap = new Map<number, any>();
    if (allContentIds.length > 0) {
      const contents = await ThematicContent.findAll({
        where: { id: allContentIds },
        include: [{ model: ThematicComponent, as: 'thematicComponent', attributes: ['id', 'title'] }]
      });
      contents.forEach((c: any) => contentMap.set(c.id, c.toJSON()));
    }

    const planWithContents = plan.map((p: any) => {
      const j = p.toJSON();
      j.thematicContents = (Array.isArray(j.thematicContentIds) ? j.thematicContentIds : [])
        .map((id: number) => contentMap.get(id))
        .filter(Boolean);
      return j;
    });

    res.json(planWithContents);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Error al obtener plan de evaluación' });
  }
};

export const createEvaluationItem = async (req: Request, res: Response) => {
  try {
    const { termId, periodGradeSubjectId, sectionId, percentage, date, thematicComponentId, thematicContentIds, evaluationType, criteria, tecnicaId, instrumentoId, estrategiaId } = req.body;
    const description = sanitizeText(req.body.description);
    const shortDescription = sanitizeText(req.body.shortDescription);
    const normalizedThematicContentIds = Array.isArray(thematicContentIds)
      ? [...new Set(thematicContentIds.map(Number).filter(Number.isInteger))]
      : null;

    const validTypes = ['intra', 'inter', 'trans'];
    const typesArray = Array.isArray(evaluationType)
      ? evaluationType.filter((t: string) => validTypes.includes(t))
      : (typeof evaluationType === 'string' && evaluationType ? evaluationType.split(',').filter((t: string) => validTypes.includes(t.trim())) : []);
    if (typesArray.length === 0) {
      return res.status(400).json({ message: 'Debe seleccionar al menos un tipo de evaluación' });
    }
    const evaluationTypeStr = typesArray.join(',');

    if (termId) {
      const term = await Term.findByPk(termId);
      if (!term) {
        return res.status(404).json({ message: 'Lapso no encontrado' });
      }
      // grade_lock_mode hook point: with the "Bloqueo Inteligente" feature,
      // also treat as closed when now is outside term.openDate/closeDate.
      let sectionClosed = term.isBlocked;
      if (sectionId && !sectionClosed) {
        // Derive gradeId from PeriodGradeSubject → PeriodGrade
        const pgs = await PeriodGradeSubject.findByPk(periodGradeSubjectId, { attributes: ['id', 'periodGradeId'] });
        if (pgs) {
          const pg = await PeriodGrade.findByPk(pgs.periodGradeId, { attributes: ['id', 'gradeId'] });
          if (pg) {
            sectionClosed = await TermSectionClosureService.isSectionClosed(termId, sectionId, pg.gradeId);
          }
        }
      }
      if (sectionClosed) {
        return res.status(403).json({ message: 'Lapso bloqueado para esta sección; no se puede modificar el plan de evaluación' });
      }
    }

    // Double-submit guard: an identical item created within the last seconds is
    // a duplicate click during network lag — return it instead of inserting again.
    const duplicate = await EvaluationPlan.findOne({
      where: {
        periodGradeSubjectId,
        sectionId,
        termId,
        description,
        percentage,
        createdAt: { [Op.gte]: new Date(Date.now() - 5000) },
      },
    });
    if (duplicate) return res.json(duplicate);

    // Validate percentage sum does not exceed 100
    const currentSum = await EvaluationPlan.sum('percentage', {
      where: { periodGradeSubjectId, sectionId, termId },
    }) as number || 0;
    if (Number(currentSum) + Number(percentage) > 100) {
      return res.status(400).json({ message: 'La suma de los porcentajes para este lapso no puede superar el 100%' });
    }

    // Evaluation + criteria + indicators are created atomically: if any row
    // fails, nothing is kept, so retrying after an error can't duplicate it.
    const item = await sequelize.transaction(async (transaction) => {
      const created = await EvaluationPlan.create({
        periodGradeSubjectId,
        sectionId,
        termId,
        description,
        percentage,
        date,
        thematicComponentId: thematicComponentId || null,
        thematicContentIds: normalizedThematicContentIds,
        evaluationType: evaluationTypeStr,
        tecnicaId: tecnicaId || null,
        instrumentoId: instrumentoId || null,
        estrategiaId: estrategiaId || null,
        shortDescription: shortDescription || null,
      }, { transaction });

      if (Array.isArray(criteria) && criteria.length > 0) {
        await createCriteria(created.id, criteria, transaction);
      }
      return created;
    });

    // Return with criteria included
    const fullItem = await EvaluationPlan.findByPk(item.id, {
      include: [
        { model: EvaluationCriteria, as: 'criteria', include: [
          { model: EvaluationIndicator, as: 'indicators' }
        ] },
        { model: ThematicComponent, as: 'thematicComponent' },
        { model: EvaluationCatalog, as: 'tecnicaCatalog' },
        { model: EvaluationCatalog, as: 'instrumentoCatalog' },
        { model: EvaluationCatalog, as: 'estrategiaCatalog' },
      ],
    });
    res.json(fullItem);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
};

export const updateEvaluationItem = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const item = await EvaluationPlan.findByPk(id);
    if (!item) return res.status(404).json({ message: 'Item no encontrado' });

    const targetTermId = req.body.termId ?? item.termId;
    const targetSectionId = req.body.sectionId ?? item.sectionId;
    const term = await Term.findByPk(targetTermId);
    if (!term) {
      return res.status(404).json({ message: 'Lapso no encontrado' });
    }
    // grade_lock_mode hook point: see Term.openDate/closeDate.
    let sectionClosed = term.isBlocked;
    if (targetSectionId && !sectionClosed) {
      // Derive gradeId from PeriodGradeSubject → PeriodGrade
      const pgs = await PeriodGradeSubject.findByPk(item.periodGradeSubjectId, { attributes: ['id', 'periodGradeId'] });
      if (pgs) {
        const pg = await PeriodGrade.findByPk(pgs.periodGradeId, { attributes: ['id', 'gradeId'] });
        if (pg) {
          sectionClosed = await TermSectionClosureService.isSectionClosed(targetTermId, targetSectionId, pg.gradeId);
        }
      }
    }
    if (sectionClosed) {
      return res.status(403).json({ message: 'Lapso bloqueado para esta sección; no se puede modificar el plan de evaluación' });
    }

    // Validate percentage sum if percentage is being updated
    if (req.body.percentage !== undefined) {
      const currentSum = await EvaluationPlan.sum('percentage', {
        where: {
          periodGradeSubjectId: item.periodGradeSubjectId,
          sectionId: item.sectionId,
          termId: item.termId,
          id: { [Op.ne]: Number(id) }
        }
      }) as number || 0;
      if (Number(currentSum) + Number(req.body.percentage) > 100) {
        return res.status(400).json({ message: 'La suma de los porcentajes para este lapso no puede superar el 100%' });
      }
    }

    const { criteria, evaluationType, ...updateFields } = req.body;

    if (evaluationType !== undefined) {
      const validTypes = ['intra', 'inter', 'trans'];
      const typesArray = Array.isArray(evaluationType)
        ? evaluationType.filter((t: string) => validTypes.includes(t))
        : (typeof evaluationType === 'string' && evaluationType ? evaluationType.split(',').filter((t: string) => validTypes.includes(t.trim())) : []);
      if (typesArray.length === 0) {
        return res.status(400).json({ message: 'Debe seleccionar al menos un tipo de evaluación' });
      }
      updateFields.evaluationType = typesArray.join(',');
    }

    if (updateFields.description !== undefined) updateFields.description = sanitizeText(updateFields.description);
    if (updateFields.shortDescription !== undefined) updateFields.shortDescription = sanitizeText(updateFields.shortDescription);

    // Update + criteria replacement are atomic: a failing insert must not leave
    // the evaluation with its previous criteria already deleted.
    await sequelize.transaction(async (transaction) => {
      // termId/percentage changes move or reweight existing scores, so the
      // persisted term-grade snapshots of affected students must be recalculated
      // (mirrors the cleanup done when an evaluation is deleted).
      const affectsTermGrades =
        (updateFields.termId !== undefined && Number(updateFields.termId) !== Number(item.termId)) ||
        (updateFields.percentage !== undefined && Number(updateFields.percentage) !== Number(item.percentage));

      await item.update(updateFields, { transaction });

      if (Array.isArray(criteria)) {
        const oldCriteria = await EvaluationCriteria.findAll({ where: { evaluationPlanId: Number(id) }, attributes: ['id'], transaction });
        if (oldCriteria.length > 0) {
          await EvaluationIndicator.destroy({ where: { evaluationCriteriaId: oldCriteria.map(c => c.id) }, transaction });
        }
        await EvaluationCriteria.destroy({ where: { evaluationPlanId: Number(id) }, transaction });
        if (criteria.length > 0) {
          await createCriteria(Number(id), criteria, transaction);
        }
      }

      if (affectsTermGrades) {
        const quals = await Qualification.findAll({
          where: { evaluationPlanId: Number(id) },
          attributes: ['inscriptionSubjectId'],
          transaction,
        });
        await TermGradeSyncService.resyncAfterEvaluationRemoval(
          quals.map(q => q.inscriptionSubjectId),
          { transaction },
        );
      }
    });

    const fullItem = await EvaluationPlan.findByPk(id, {
      include: [
        { model: EvaluationCriteria, as: 'criteria', include: [
          { model: EvaluationIndicator, as: 'indicators' }
        ] },
        { model: ThematicComponent, as: 'thematicComponent' },
        { model: EvaluationCatalog, as: 'tecnicaCatalog' },
        { model: EvaluationCatalog, as: 'instrumentoCatalog' },
        { model: EvaluationCatalog, as: 'estrategiaCatalog' },
      ],
    });
    res.json(fullItem);
  } catch (error: any) {
    res.status(400).json({ message: error.message });
  }
};

export const deleteEvaluationItem = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const item = await EvaluationPlan.findByPk(id);
    if (!item) {
      return res.status(404).json({ message: 'Item no encontrado' });
    }

    const term = await Term.findByPk(item.termId);
    if (!term) {
      return res.status(404).json({ message: 'Lapso no encontrado' });
    }
    // grade_lock_mode hook point: see Term.openDate/closeDate.
    let sectionClosed = term.isBlocked;
    if (item.sectionId && !sectionClosed) {
      const pgs = await PeriodGradeSubject.findByPk(item.periodGradeSubjectId, { attributes: ['id', 'periodGradeId'] });
      if (pgs) {
        const pg = await PeriodGrade.findByPk(pgs.periodGradeId, { attributes: ['id', 'gradeId'] });
        if (pg) {
          sectionClosed = await TermSectionClosureService.isSectionClosed(item.termId, item.sectionId, pg.gradeId);
        }
      }
    }
    if (sectionClosed) {
      return res.status(403).json({ message: 'Lapso bloqueado para esta sección; no se puede modificar el plan de evaluación' });
    }

    // Deleting the plan must also remove its qualifications, criteria and
    // the persisted term-grade snapshots — otherwise historical views keep
    // showing ghost grades after the evaluation is gone.
    const t = await sequelize.transaction();
    try {
      const quals = await Qualification.findAll({
        where: { evaluationPlanId: id },
        attributes: ['id', 'inscriptionSubjectId'],
        transaction: t,
      });
      const qualificationIds = quals.map(q => q.id);
      const inscriptionSubjectIds = [...new Set(quals.map(q => q.inscriptionSubjectId))];

      if (qualificationIds.length > 0) {
        await QualificationEditRequest.destroy({ where: { qualificationId: { [Op.in]: qualificationIds } }, transaction: t });
        await Qualification.destroy({ where: { evaluationPlanId: id }, transaction: t });
      }

      const criteria = await EvaluationCriteria.findAll({
        where: { evaluationPlanId: id },
        attributes: ['id'],
        transaction: t,
      });
      if (criteria.length > 0) {
        await EvaluationIndicator.destroy({ where: { evaluationCriteriaId: { [Op.in]: criteria.map(c => c.id) } }, transaction: t });
        await EvaluationCriteria.destroy({ where: { evaluationPlanId: id }, transaction: t });
      }

      await EvaluationPlan.destroy({ where: { id }, transaction: t });
      await TermGradeSyncService.resyncAfterEvaluationRemoval(inscriptionSubjectIds, { transaction: t });
      await t.commit();
    } catch (error) {
      await t.rollback();
      throw error;
    }
    res.json({ message: 'Item eliminado' });
  } catch (error) {
    res.status(500).json({ message: 'Error al eliminar item' });
  }
};

export const getStudentsForAssignment = async (req: Request, res: Response) => {
  try {
    const { assignmentId } = req.params;
    const requestedTermId = Number(req.query.termId);
    if (!Number.isInteger(requestedTermId)) {
      return res.status(400).json({ message: 'termId es requerido y debe ser válido' });
    }
    const assignment = await TeacherAssignment.findByPk(assignmentId, {
      include: [
        {
          model: PeriodGradeSubject,
          as: 'periodGradeSubject'
        }
      ]
    });

    if (!assignment) return res.status(404).json({ message: 'Asignación no encontrada' });

    const { periodGradeSubject, sectionId, teacherId } = assignment as any;

    // Determine the assigned professor's user id to detect edits by other users
    let professorUserId: number | null = null;
    if (teacherId) {
      const teacherPerson = await Person.findByPk(teacherId, { attributes: ['userId'] });
      professorUserId = (teacherPerson as any)?.userId ?? null;
    }

    // Get period and grade from the periodGrade record
    const pg = await PeriodGrade.findByPk(periodGradeSubject.periodGradeId);
    if (!pg) return res.status(404).json({ message: 'Estructura no encontrada' });

    const requestedTerm = await Term.findByPk(requestedTermId);
    if (!requestedTerm) return res.status(404).json({ message: 'Lapso no encontrado' });
    if (Number(requestedTerm.schoolPeriodId) !== Number(pg.schoolPeriodId)) {
      return res.status(400).json({ message: 'El lapso no pertenece al período de la asignación' });
    }

    // Withdrawn students lose their sectionId on withdrawal, so they are
    // matched through the InscriptionSubject's denormalized sectionId — the
    // section where they actually took the subject. They only stay listed
    // for a term that officially finished (council done / section closed)
    // BEFORE their withdrawal; a mid-term withdrawal removes them from the
    // roster entirely since incomplete grades cannot transfer.
    const lapsoFinishedAt = await TermSectionClosureService.getTermFinishTimestamp(
      requestedTermId,
      sectionId,
      pg.gradeId
    );

    // The list matches the marks through the subjects' own section: make sure none is out of step with the nómina.
    await alignSubjectSections({ schoolPeriodId: pg.schoolPeriodId, gradeId: pg.gradeId, sectionId });

    const inscriptions = await Inscription.findAll({
      where: {
        schoolPeriodId: pg.schoolPeriodId,
        gradeId: pg.gradeId,
        ...(lapsoFinishedAt
          ? {
              [Op.or]: [
                { sectionId },
                { withdrawnAt: { [Op.gte]: lapsoFinishedAt } },
              ],
            }
          : { sectionId }),
      },
      include: [
        { model: Person, as: 'student' },
        {
          model: InscriptionSubject,
          as: 'inscriptionSubjects',
          where: { subjectId: periodGradeSubject.subjectId, sectionId },
          required: true, // Changed to true to filter only those enrolled in the subject
          include: [
            {
              model: Qualification,
              as: 'qualifications',
              required: false,
              where: { termId: requestedTermId },
              include: [
                { model: EvaluationPlan, as: 'evaluationPlan', include: [{ model: EvaluationCriteria, as: 'criteria' }] },
              ]
            }
          ]
        }
      ]
    });

    // A group subject is active per student and term. Keep the old
    // InscriptionSubject rows (they contain historical notes), but include
    // only the students whose resolved group subject for this term is this
    // one. Resolution is deterministic even when choice rows are missing
    // (e.g. promoted inscriptions holding every subject of the group).
    const assignedSubject = await Subject.findByPk(periodGradeSubject.subjectId, {
      attributes: ['id', 'subjectGroupId'],
    });
    if (assignedSubject?.subjectGroupId != null) {
      const resolved = await resolveActiveGroupSubjectIds(
        (inscriptions as any[]).map(ins => ins.id),
        assignedSubject.subjectGroupId,
        requestedTermId
      );
      const filteredInscriptions = (inscriptions as any[]).filter(
        ins => resolved.get(ins.id) === periodGradeSubject.subjectId
      );
      inscriptions.splice(0, inscriptions.length, ...filteredInscriptions);
    }

    // Collect all qualification IDs for batch audit lookup from GradeChangeLog
    const allQualificationIds: number[] = [];
    for (const ins of inscriptions as any[]) {
      const j = ins.toJSON();
      if (j.inscriptionSubjects) {
        for (const is of j.inscriptionSubjects) {
          if (is.qualifications) {
            for (const q of is.qualifications) {
              if (q.id) allQualificationIds.push(q.id);
            }
          }
        }
      }
    }

    // Batch query GradeChangeLog for all qualifications in this assignment
    const auditMap = new Map<number, any[]>();
    if (allQualificationIds.length > 0) {
      const audits = await GradeChangeLog.findAll({
        where: {
          entityType: 'qualification',
          entityId: { [Op.in]: allQualificationIds },
        },
        include: [
          {
            model: User,
            as: 'editor',
            attributes: ['id', 'username'],
            include: [{ model: Person, as: 'person', attributes: ['firstName', 'lastName'] }],
          },
        ],
        order: [['editedAt', 'DESC']],
      });
      for (const a of audits) {
        const arr = auditMap.get(a.entityId) || [];
        arr.push(a.toJSON());
        auditMap.set(a.entityId, arr);
      }
    }

    // Read grade edit grace hours setting (default 24h)
    const graceSetting = await Setting.findOne({ where: { key: 'grade_edit_grace_hours' } });
    const graceHours = graceSetting ? Number(graceSetting.value) : 24;
    const graceMs = graceHours * 60 * 60 * 1000;
    const nowMs = Date.now();

    // Read-only flag for this assignment's (term, section): blocked term,
    // per-section closure or completed course council. Frontends use it to
    // disable editing (including the long-press edit request overlay).
    const sectionReadOnly = await TermSectionClosureService.isSectionReadOnly(requestedTermId, sectionId, pg.gradeId);

    // Lapso grades typed by hand by Control de Estudios (boletín of a mid-year transfer): the grid shows
    // them instead of the total computed from the evaluations.
    const overrideMap = await TermGradeSyncService.loadOverrides(
      (inscriptions as any[]).flatMap(ins => (ins.inscriptionSubjects || []).map((is: any) => is.id)),
      { termId: requestedTermId },
    );

    // Process audit flags and timer locks in nested qualifications using GradeChangeLog data
    const parsed = (inscriptions as any[]).map(ins => {
      const j = ins.toJSON() as any;
      j.sectionReadOnly = sectionReadOnly;
      if (j.inscriptionSubjects) {
        j.inscriptionSubjects.forEach((is: any) => {
          const override = overrideMap.get(overrideKey(is.id, requestedTermId));
          is.termOverride = override ? { score: override.score, overriddenAt: override.overriddenAt } : null;
          if (is.qualifications) {
            is.qualifications.forEach((q: any) => {
              const allAudits = auditMap.get(q.id) || [];
              const foreignAudits = allAudits.filter(
                (a: any) => a.editedBy !== professorUserId || a.editorRole === 'control_estudios'
              );
              q.editedByOther = foreignAudits.length > 0;
              if (q.editedByOther) {
                const last = foreignAudits[0]; // already sorted DESC by editedAt
                const editorPerson = last?.editor?.person;
                q.lastEditDate = last?.editedAt ?? null;
                q.lastEditUser = editorPerson
                  ? `${editorPerson.firstName || ''} ${editorPerson.lastName || ''}`.trim()
                  : last?.editor?.username || '';
              }

              // Compute timer lock for score and remedialScore independently
              if (q.scoreSetAt) {
                q.isLockedByTimer = (nowMs - new Date(q.scoreSetAt).getTime()) > graceMs;
              } else {
                q.isLockedByTimer = false;
              }
              if (q.remedialScoreSetAt) {
                q.isRemedialLockedByTimer = (nowMs - new Date(q.remedialScoreSetAt).getTime()) > graceMs;
              } else {
                q.isRemedialLockedByTimer = false;
              }
            });
          }
        });
      }
      return j;
    });

    res.json(parsed);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Error al obtener estudiantes' });
  }
};

export const getQualifications = async (req: Request, res: Response) => {
  try {
    const { inscriptionSubjectId } = req.params;
    const { termId } = req.query;
    const where: any = { inscriptionSubjectId: Number(inscriptionSubjectId) };
    if (termId) where.termId = Number(termId);
    const qualifications = await Qualification.findAll({ where });
    res.json(qualifications);
  } catch (error) {
    res.status(500).json({ message: 'Error al obtener calificaciones' });
  }
};

export const saveQualification = async (req: Request, res: Response) => {
  const t = await sequelize.transaction();
  try {
    const {
      evaluationPlanId,
      inscriptionSubjectId,
      score,
      remedialScore,
      isAbsent,
      observations,
      inscriptionId,
      schoolPeriodId,
      gradeId,
      sectionId,
      termId,
      subjectId,
    } = req.body;

    let finalInscriptionSubjectId = inscriptionSubjectId;

    // Validate term state: if the associated term is blocked, forbid changes
    const evalPlan = await EvaluationPlan.findByPk(evaluationPlanId);
    if (!evalPlan) {
      await t.rollback();
      return res.status(404).json({ message: 'Plan de evaluación no encontrado' });
    }
    const term = await Term.findByPk(evalPlan.termId);
    if (!term) {
      await t.rollback();
      return res.status(404).json({ message: 'Lapso no encontrado' });
    }
    // grade_lock_mode hook point: see Term.openDate/closeDate.
    let sectionClosed = term.isBlocked;
    if (evalPlan.sectionId && !sectionClosed) {
      const pgs = await PeriodGradeSubject.findByPk(evalPlan.periodGradeSubjectId, { attributes: ['id', 'periodGradeId'] });
      if (pgs) {
        const pg = await PeriodGrade.findByPk(pgs.periodGradeId, { attributes: ['id', 'gradeId'] });
        if (pg) {
          sectionClosed = await TermSectionClosureService.isSectionReadOnly(evalPlan.termId, evalPlan.sectionId, pg.gradeId);
        }
      }
    }
    if (sectionClosed) {
      await t.rollback();
      return res.status(403).json({ message: 'El lapso está bloqueado o el consejo de curso está completado; no se pueden modificar calificaciones' });
    }

    // Robust handling: If inscriptionSubjectId is missing but we have inscriptionId, we can resolve it
    if (!finalInscriptionSubjectId && inscriptionId) {
      const ep = await EvaluationPlan.findByPk(evaluationPlanId, {
        include: [{ model: PeriodGradeSubject, as: 'periodGradeSubject' }],
        transaction: t,
      });

      const evalPlanWithSubject = ep as any;
      if (evalPlanWithSubject && evalPlanWithSubject.periodGradeSubject) {
        // Fetch inscription to denormalize context into InscriptionSubject
        const ctxInscription = await Inscription.findByPk(inscriptionId, { attributes: ['id', 'schoolPeriodId', 'gradeId', 'sectionId'], transaction: t });
        const [insSub] = await InscriptionSubject.findOrCreate({
          where: {
            inscriptionId,
            subjectId: evalPlanWithSubject.periodGradeSubject.subjectId
          },
          defaults: {
            inscriptionId,
            subjectId: evalPlanWithSubject.periodGradeSubject.subjectId,
            schoolPeriodId: ctxInscription?.schoolPeriodId ?? null,
            gradeId: ctxInscription?.gradeId ?? null,
            sectionId: ctxInscription?.sectionId ?? null,
          },
          transaction: t,
        });
        finalInscriptionSubjectId = insSub.id;
      }
    }

    if (!finalInscriptionSubjectId) {
      await t.rollback();
      return res.status(400).json({ message: 'No se pudo determinar el enlace del estudiante con la materia' });
    }

    const academicContext = await resolveAcademicContext(
      Number(evaluationPlanId),
      Number(finalInscriptionSubjectId),
      t,
    );
    if (inscriptionId && academicContext.inscriptionId !== Number(inscriptionId)) {
      throw new AcademicContextError('La inscripción no coincide con la materia del estudiante');
    }
    assertRequestedContext(academicContext, {
      schoolPeriodId,
      gradeId,
      sectionId,
      termId,
      subjectId,
    });

    // Check if exists to update, else create
    const now = new Date();
    const [qualification, created] = await Qualification.findOrCreate({
      where: { evaluationPlanId, inscriptionSubjectId: finalInscriptionSubjectId },
      defaults: {
        evaluationPlanId,
        inscriptionSubjectId: finalInscriptionSubjectId,
        score: score !== undefined ? score : 0,
        remedialScore: remedialScore !== undefined ? remedialScore : null,
        isAbsent: isAbsent || false,
        observations,
        schoolPeriodId: academicContext.schoolPeriodId,
        termId: academicContext.termId,
        subjectId: academicContext.subjectId,
        gradeId: academicContext.gradeId,
        sectionId: academicContext.sectionId,
        date: academicContext.date,
        scoreSetAt: score !== undefined ? now : null,
        remedialScoreSetAt: remedialScore !== undefined ? now : null,
      },
      transaction: t,
    });

    if (!created) {
      const previousScore = qualification.score;
      const previousIsAbsent = !!qualification.isAbsent;

      const updateData: any = {
        observations,
        schoolPeriodId: academicContext.schoolPeriodId,
        termId: academicContext.termId,
        subjectId: academicContext.subjectId,
        gradeId: academicContext.gradeId,
        sectionId: academicContext.sectionId,
        date: academicContext.date,
      };
      if (score !== undefined) {
        updateData.score = score;
        // Only set the timer when the score is first placed (scoreSetAt is null)
        // Do NOT reset on subsequent edits — the timer is fixed from the first entry
        if (!qualification.scoreSetAt) {
          updateData.scoreSetAt = now;
        }
      }
      if (remedialScore !== undefined) {
        updateData.remedialScore = remedialScore;
        // Only set the remedial timer when first placed
        if (!qualification.remedialScoreSetAt) {
          updateData.remedialScoreSetAt = now;
        }
      }
      if (isAbsent !== undefined) updateData.isAbsent = isAbsent;

      await qualification.update(updateData, { transaction: t });

      // Record audit if score changed (or if isAbsent was toggled)
      const sessionUser = (req.session as any).user;
      const wasAbsent = previousIsAbsent && isAbsent === false;
      const scoreChanged = score !== undefined && Number(previousScore) !== Number(score);
      if (sessionUser && (scoreChanged || wasAbsent)) {
        const userRoles: string[] = sessionUser.roles || [];
        const editorContext = userRoles.includes('Control de Estudios') ? 'control_estudios' : 'teacher';
        await logGradeChange({
          entityType: 'qualification',
          entityId: qualification.id,
          // NP convention: the previous numeric value is meaningless when the
          // grade was displayed as NP — log null with previousStatus 'NP'
          previousScore: wasAbsent ? null : (previousScore != null ? Number(previousScore) : null),
          newScore: score != null ? Number(score) : null,
          previousStatus: wasAbsent ? 'NP' : null,
          editedBy: sessionUser.id,
          editorRole: editorContext,
          reason: typeof req.body.comment === 'string' && req.body.comment.trim() !== '' ? req.body.comment.trim() : null,
          metadata: { inscriptionSubjectId: qualification.inscriptionSubjectId, evaluationPlanId: qualification.evaluationPlanId },
        }, t);
      }
    }

    // Sync term grades so that boletines and planillas stay consistent
    await TermGradeSyncService.syncForInscriptionSubject(finalInscriptionSubjectId, { transaction: t });

    await t.commit();
    res.json(qualification);
  } catch (error) {
    // Safe rollback: ignore errors if transaction was already finished by timeout
    try {
      await t.rollback();
    } catch (rbErr) {
      // Transaction may have been auto-rolled back by connection timeout
    }
    if (error instanceof AcademicContextError) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    console.error('Error in saveQualification:', error);
    return res.status(500).json({ message: 'Error al guardar calificación' });
  }
};

export const getStudentFullAcademicRecord = async (req: Request, res: Response) => {
  try {
    const { personId } = req.params;
    const { termId } = req.query;

    const records = await Inscription.findAll({
      where: { personId },
      include: [
        { model: SchoolPeriod, as: 'period' },
        { model: Grade, as: 'grade' },
        { model: Section, as: 'section' },
        {
          model: InscriptionSubject,
          as: 'inscriptionSubjects',
          include: [
            {
              model: Subject,
              as: 'subject',
              include: [{ model: SubjectGroup, as: 'subjectGroup', attributes: ['id', 'name'] }]
            },
            {
              model: Qualification,
              as: 'qualifications',
              required: false,
              where: termId ? { termId: Number(termId) } : undefined,
              include: [{ model: EvaluationPlan, as: 'evaluationPlan' }]
            },
            {
              model: CouncilPoint,
              as: 'councilPoints'
            },
            {
              model: SubjectTermGrade,
              as: 'termGrades'
            },
            {
              model: SubjectFinalGrade,
              as: 'finalGrade',
              where: { gradeType: 'regular' },
              required: false
            }
          ]
        },
        {
          model: PendingSubject,
          as: 'pendingSubjects',
          required: false
        }
      ],
      order: [
        [{ model: SchoolPeriod, as: 'period' }, 'id', 'DESC'],
      ]
    });

    // Log to verify usesLiteralGrades is being returned
    // Apply canonical subject order per inscription (PeriodGradeSubject.order)
    // with pendings appended at the end. See subjectOrderService for rules.
    const recordsWithPendingFlag = await Promise.all(
      records.map(async (record) => {
        const recordAny = record as any;
        const pendingSubjectIds = new Set(
          recordAny.pendingSubjects?.map((ps: any) => ps.subjectId) ?? []
        );
        const recordJson = record.toJSON() as any;

        if (recordJson.inscriptionSubjects) {
          const withFlags = filterActiveGroupSubjects(recordJson.inscriptionSubjects).map((is: any) => ({
            ...is,
            isPending: pendingSubjectIds.has(is.subjectId),
          }));

          const orderMap = await getSubjectOrderMapByGradeAndPeriod(
            recordJson.gradeId,
            recordJson.schoolPeriodId
          );

          recordJson.inscriptionSubjects = sortSubjectsWithPendingAtEnd(
            withFlags,
            (is: any) => is.subjectId,
            (is: any) => is.subject?.name,
            (is: any) => !!is.isPending,
            orderMap
          );
        }

        return recordJson;
      })
    );

    res.json(recordsWithPendingFlag);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Error al obtener historial' });
  }
};

export const updateFinalGrade = async (req: Request, res: Response) => {
  try {
    const sessionUser = (req.session as any).user;
    if (!sessionUser) {
      return res.status(401).json({ message: 'No autorizado' });
    }

    // Check if user has Control de Estudios role
    const userRoles = sessionUser.roles || [];
    if (!userRoles.includes('Control de Estudios')) {
      return res.status(403).json({ message: 'Solo Control de Estudios puede modificar notas finales' });
    }

    const { id } = req.params;
    const { finalScore, status, reason, permissionId, actCode, plantelId, gradeType } = req.body;

    let normalizedPlantelId: number | null | undefined = undefined;
    if (plantelId !== undefined) {
      if (plantelId === null) {
        normalizedPlantelId = null;
      } else {
        const plantel = await Plantel.findByPk(Number(plantelId));
        if (!plantel) {
          return res.status(400).json({ message: 'Plantel no encontrado' });
        }
        normalizedPlantelId = plantel.id;
      }
    }

    if (!reason) {
      return res.status(400).json({ message: 'La razón de la modificación es obligatoria' });
    }

    if (!permissionId) {
      return res.status(400).json({ message: 'Se requiere el ID del permiso que autoriza la modificación' });
    }

    // If id is null or 'new-', create a new record instead of updating
    if (!id || id.toString().startsWith('new-')) {
      // Extract inscriptionSubjectId from the id
      const inscriptionSubjectId = id?.toString().replace('new-', '') || req.body.inscriptionSubjectId;

      if (!inscriptionSubjectId) {
        return res.status(400).json({ message: 'Se requiere inscriptionSubjectId para crear nota final' });
      }

      // Check if SubjectFinalGrade already exists for this inscriptionSubject (regular grade)
      const existingGrade = await SubjectFinalGrade.findOne({
        where: { inscriptionSubjectId: Number(inscriptionSubjectId), gradeType: 'regular' }
      });

      if (existingGrade) {
        // Update existing grade instead of creating new one
        // Store previous values for audit
        const previousScore = existingGrade.finalScore;
        const previousStatus = existingGrade.status;

        // Verify permission
        const permission = await GradeEditPermission.findOne({
          where: { id: permissionId, isActive: true }
        });

        if (!permission) {
          return res.status(404).json({ message: 'Permiso no encontrado o inactivo' });
        }

        if (permission.grantedTo !== sessionUser.id) {
          return res.status(403).json({ message: 'El permiso no pertenece al usuario actual' });
        }

        const previousPlantelId = existingGrade.plantelId;

        // Update the final grade
        await existingGrade.update({
          finalScore: finalScore !== undefined ? finalScore : existingGrade.finalScore,
          status: status || existingGrade.status,
          ...(normalizedPlantelId !== undefined ? { plantelId: normalizedPlantelId } : {})
        });

        // Create audit record
        await logGradeChange({
          entityType: 'subject_final_grade',
          entityId: existingGrade.id,
          previousScore: previousScore != null ? Number(previousScore) : null,
          newScore: finalScore != null ? Number(finalScore) : null,
          previousStatus: previousStatus || null,
          newStatus: existingGrade.status,
          gradeType: existingGrade.gradeType || null,
          editedBy: sessionUser.id,
          editorRole: 'control_estudios',
          reason,
          actCode,
          metadata: { permissionId: permission.id, previousPlantelId, newPlantelId: existingGrade.plantelId, inscriptionSubjectId: existingGrade.inscriptionSubjectId },
        });

        return res.json({ message: 'Nota final actualizada correctamente', finalGrade: existingGrade });
      }

      // Get inscription subject to verify period
      const inscriptionSubject = await InscriptionSubject.findByPk(Number(inscriptionSubjectId), {
        include: [
          {
            model: Inscription,
            as: 'inscription',
            include: [
              {
                model: SchoolPeriod,
                as: 'period'
              }
            ]
          }
        ]
      });

      if (!inscriptionSubject) {
        return res.status(404).json({ message: 'Inscripción de materia no encontrada' });
      }

      const schoolPeriod = (inscriptionSubject as any).inscription?.period;
      if (!schoolPeriod) {
        return res.status(400).json({ message: 'No se pudo determinar el período escolar' });
      }

      if (schoolPeriod.status === 'activo') {
        return res.status(403).json({ message: 'No se pueden modificar notas de períodos activos' });
      }

      // Verify permission
      const permission = await GradeEditPermission.findOne({
        where: { id: permissionId, isActive: true }
      });

      if (!permission) {
        return res.status(404).json({ message: 'Permiso no encontrado o inactivo' });
      }

      if (permission.grantedTo !== sessionUser.id) {
        return res.status(403).json({ message: 'El permiso no pertenece al usuario actual' });
      }

      if (permission.schoolPeriodId && permission.schoolPeriodId !== schoolPeriod.id) {
        return res.status(403).json({ message: 'El permiso no cubre este período escolar' });
      }

      // Create new final grade
      const passingGradeSetting = await Setting.findOne({ where: { key: 'passing_grade' } });
      const passingGrade = Number(passingGradeSetting?.value) || 10;

      const insRecord = (inscriptionSubject as any).inscription;
      const newFinalGrade = await SubjectFinalGrade.create({
        inscriptionSubjectId: Number(inscriptionSubjectId),
        finalScore,
        status: status || resolveGradeStatus(finalScore, passingGrade),
        gradeType: 'regular',
        plantelId: normalizedPlantelId ?? null,
        schoolPeriodId: insRecord?.schoolPeriodId ?? null,
        subjectId: inscriptionSubject.subjectId ?? null,
        gradeId: insRecord?.gradeId ?? null,
      });

      // Create audit record
      await logGradeChange({
        entityType: 'subject_final_grade',
        entityId: newFinalGrade.id,
        previousScore: null,
        newScore: finalScore != null ? Number(finalScore) : null,
        previousStatus: null,
        newStatus: newFinalGrade.status,
        gradeType: newFinalGrade.gradeType || null,
        editedBy: sessionUser.id,
        editorRole: 'control_estudios',
        reason,
        actCode,
        metadata: { permissionId: permission.id, newPlantelId: newFinalGrade.plantelId, inscriptionSubjectId: newFinalGrade.inscriptionSubjectId },
      });

      return res.json({ message: 'Nota final creada correctamente', finalGrade: newFinalGrade });
    }

    // Get the final grade record
    const finalGrade = await SubjectFinalGrade.findByPk(Number(id), {
      include: [
        {
          model: InscriptionSubject,
          as: 'inscriptionSubject',
          include: [
            {
              model: Inscription,
              as: 'inscription',
              include: [
                {
                  model: SchoolPeriod,
                  as: 'period'
                }
              ]
            }
          ]
        }
      ]
    });

    if (!finalGrade) {
      return res.status(404).json({ message: 'Nota final no encontrada' });
    }

    // Verify that the school period is inactive
    const schoolPeriod = (finalGrade as any).inscriptionSubject?.inscription?.period;
    if (!schoolPeriod) {
      return res.status(400).json({ message: 'No se pudo determinar el período escolar' });
    }

    // TEMPORARY BYPASS: allow editing active periods during UI overhaul.
    // TODO: Re-enable the active-period check once the new UI is finalized.
    // if (schoolPeriod.status === 'activo') {
    //   return res.status(403).json({ message: 'No se pueden modificar notas de períodos activos' });
    // }

    // BYPASS TEMPORAL DE PERMISOS DE EDICIÓN DE NOTAS
    // ------------------------------------------------------------
    // La verificación de permisos individuales está desactivada temporalmente.
    // Cualquier usuario con rol Control de Estudios, Master o Administrador
    // puede editar notas de períodos cerrados sin requerir un permiso explícito.
    //
    // Esto se mantiene mientras se diseña e implementa un sistema más robusto
    // para controlar los permisos de edición de notas (a futuro: sistema de
    // permisos granular por período/usuario/acción con aprobación multi-nivel).
    //
    // El código de verificación original (búsqueda de GradeEditPermission por id,
    // validación de pertenencia y cobertura de período) permanece comentado abajo
    // como referencia para la reactivación futura.
    //
    // TODO: Re-enable permission checks once the new permission system is implemented.
    // const permission = await GradeEditPermission.findOne({
    //   where: { id: permissionId, isActive: true }
    // });
    // if (!permission) { return res.status(404).json({ message: 'Permiso no encontrado o inactivo' }); }
    // if (permission.grantedTo !== sessionUser.id) { return res.status(403).json({ message: 'El permiso no pertenece al usuario actual' }); }
    // if (permission.schoolPeriodId && permission.schoolPeriodId !== schoolPeriod.id) { return res.status(403).json({ message: 'El permiso no cubre este período escolar' }); }

    // Stub permission for audit record during bypass period
    const permission = { id: permissionId || 0 };

    // Store previous values for audit
    const previousScore = finalGrade.finalScore;
    const previousStatus = finalGrade.status;
    const previousPlantelId = finalGrade.plantelId;

    // Update the final grade
    await finalGrade.update({
      finalScore: finalScore !== undefined ? finalScore : finalGrade.finalScore,
      status: status || finalGrade.status,
      ...(normalizedPlantelId !== undefined ? { plantelId: normalizedPlantelId } : {}),
      ...(gradeType !== undefined ? { gradeType } : {})
    });

    // Create audit record
    await logGradeChange({
      entityType: 'subject_final_grade',
      entityId: finalGrade.id,
      previousScore: previousScore != null ? Number(previousScore) : null,
      newScore: finalGrade.finalScore != null ? Number(finalGrade.finalScore) : null,
      previousStatus: previousStatus || null,
      newStatus: finalGrade.status,
      gradeType: finalGrade.gradeType || null,
      editedBy: sessionUser.id,
      editorRole: 'control_estudios',
      reason,
      actCode,
      metadata: { permissionId: permission.id, previousPlantelId, newPlantelId: finalGrade.plantelId, inscriptionSubjectId: finalGrade.inscriptionSubjectId },
    });

    res.json({ message: 'Nota final actualizada correctamente', finalGrade });
  } catch (error: any) {
    console.error('[updateFinalGrade] Error:', error);
    res.status(500).json({ message: 'Error al actualizar nota final', error: error.message });
  }
};

// Helper function to check if user has required role
const hasRole = (user: any, roles: string[]): boolean => {
  if (!user || !user.roles) return false;
  const userRoles = user.roles.map((r: any) => typeof r === 'string' ? r : r.name);
  return roles.some(role => userRoles.includes(role));
};

/**
 * PUT /evaluation/term-grade-override
 * Body: { inscriptionSubjectId, termId, score, reason? }
 *
 * Control de Estudios (and Master) types the final grade of one subject in one lapso — the boletín of a
 * student who joined mid-year. It replaces the calculation outright (no evaluations, no council points),
 * works even if the lapso is blocked, and stays until it is removed. Audited.
 */
export const setTermGradeOverride = async (req: Request, res: Response) => {
  const t = await sequelize.transaction();
  try {
    const sessionUser = (req.session as any).user;
    if (!sessionUser) { await t.rollback(); return res.status(401).json({ message: 'No autorizado' }); }
    if (!hasRole(sessionUser, ['Control de Estudios', 'Master'])) {
      await t.rollback();
      return res.status(403).json({ message: 'Solo Control de Estudios o Master pueden sobreescribir la nota de un lapso' });
    }
    const { inscriptionSubjectId, termId, score, reason } = req.body ?? {};
    if (!Number.isInteger(Number(inscriptionSubjectId)) || !Number.isInteger(Number(termId)) || score === undefined || score === null || score === '') {
      await t.rollback();
      return res.status(400).json({ message: 'inscriptionSubjectId, termId y score son requeridos' });
    }

    const result = await TermGradeSyncService.setOverride(
      { inscriptionSubjectId: Number(inscriptionSubjectId), termId: Number(termId), score: Number(score), userId: sessionUser.id },
      { transaction: t },
    );
    await logGradeChange({
      entityType: 'term_grade_override',
      entityId: result.id,
      previousScore: result.previousScore,
      newScore: result.newScore,
      // The statuses make sure the entry is written even when the typed grade equals the calculated one.
      previousStatus: result.wasOverride ? 'override' : 'calculada',
      newStatus: 'override',
      gradeType: 'regular',
      editedBy: sessionUser.id,
      editorRole: hasRole(sessionUser, ['Control de Estudios']) ? 'control_estudios' : 'master',
      reason: reason ? String(reason).slice(0, 500) : null,
      metadata: { inscriptionSubjectId: Number(inscriptionSubjectId), termId: Number(termId), action: 'set' },
    }, t);
    await t.commit();
    return res.json({ inscriptionSubjectId: Number(inscriptionSubjectId), termId: Number(termId), score: result.newScore, isOverride: true });
  } catch (error: any) {
    await t.rollback();
    if (error instanceof TermOverrideError) return res.status(error.status).json({ message: error.message });
    console.error('[setTermGradeOverride] Error:', error);
    return res.status(500).json({ message: 'Error al sobreescribir la nota del lapso' });
  }
};

/**
 * DELETE /evaluation/term-grade-override?inscriptionSubjectId=&termId=
 * Removes the override: the lapso grade is calculated again from evaluations and council points.
 */
export const clearTermGradeOverride = async (req: Request, res: Response) => {
  const t = await sequelize.transaction();
  try {
    const sessionUser = (req.session as any).user;
    if (!sessionUser) { await t.rollback(); return res.status(401).json({ message: 'No autorizado' }); }
    if (!hasRole(sessionUser, ['Control de Estudios', 'Master'])) {
      await t.rollback();
      return res.status(403).json({ message: 'Solo Control de Estudios o Master pueden quitar el override de un lapso' });
    }
    const inscriptionSubjectId = Number(req.query.inscriptionSubjectId);
    const termId = Number(req.query.termId);
    if (!Number.isInteger(inscriptionSubjectId) || !Number.isInteger(termId)) {
      await t.rollback();
      return res.status(400).json({ message: 'inscriptionSubjectId y termId son requeridos' });
    }

    const result = await TermGradeSyncService.clearOverride({ inscriptionSubjectId, termId }, { transaction: t });
    await logGradeChange({
      entityType: 'term_grade_override',
      entityId: result.id,
      previousScore: result.previousScore,
      newScore: result.newScore,
      previousStatus: 'override',
      newStatus: 'calculada',
      gradeType: 'regular',
      editedBy: sessionUser.id,
      editorRole: hasRole(sessionUser, ['Control de Estudios']) ? 'control_estudios' : 'master',
      metadata: { inscriptionSubjectId, termId, action: 'clear' },
    }, t);
    await t.commit();
    return res.json({ inscriptionSubjectId, termId, score: result.newScore, isOverride: false });
  } catch (error: any) {
    await t.rollback();
    if (error instanceof TermOverrideError) return res.status(error.status).json({ message: error.message });
    console.error('[clearTermGradeOverride] Error:', error);
    return res.status(500).json({ message: 'Error al quitar el override del lapso' });
  }
};

export const getFinalGradesByPeriod = async (req: Request, res: Response) => {
  try {
    const sessionUser = (req.session as any).user;
    if (!sessionUser) {
      return res.status(401).json({ message: 'No autorizado' });
    }

    // Only Control de Estudios can view final grades
    if (!hasRole(sessionUser, ['Control de Estudios'])) {
      return res.status(403).json({ message: 'Solo Control de Estudios puede ver las notas finales' });
    }

    const { schoolPeriodId, gradeId, sectionId, includeMp } = req.query;

    if (!schoolPeriodId) {
      return res.status(400).json({ message: 'schoolPeriodId es requerido' });
    }

    // Verify the school period exists
    const period = await SchoolPeriod.findByPk(Number(schoolPeriodId));
    if (!period) {
      return res.status(404).json({ message: 'Período escolar no encontrado' });
    }

    // Allow both active and inactive periods for viewing final grades
    // The permission check will determine if editing is allowed

    // Check if user has permission for this period
    const globalPermission = await GradeEditPermission.findOne({
      where: {
        grantedTo: sessionUser.id,
        schoolPeriodId: null,
        isActive: true
      }
    });

    const specificPermission = await GradeEditPermission.findOne({
      where: {
        grantedTo: sessionUser.id,
        schoolPeriodId: Number(schoolPeriodId),
        isActive: true
      }
    });

    if (!globalPermission && !specificPermission) {
      return res.status(403).json({ message: 'No tiene permiso para modificar notas de este período' });
    }

    // Get all inscriptions for this period, excluding MP by default.
    // Withdrawn students never appear in final-grade summaries.
    const inscWhere: any = { schoolPeriodId: Number(schoolPeriodId), withdrawnAt: null };
    if (gradeId) inscWhere.gradeId = Number(gradeId);
    if (sectionId) inscWhere.sectionId = Number(sectionId);
    // Exclude materia_pendiente inscriptions unless explicitly requested
    if (includeMp !== 'true') {
      inscWhere.escolaridad = { [Op.ne]: 'materia_pendiente' };
    }

    const inscriptions = await Inscription.findAll({
      where: inscWhere,
      include: [
        {
          model: Person,
          as: 'student',
          attributes: ['id', 'firstName', 'lastName', 'document']
        },
        {
          model: Grade,
          as: 'grade'
        },
        {
          model: Section,
          as: 'section'
        },
        {
          model: SchoolPeriod,
          as: 'period'
        }
      ],
      order: [
        [{ model: Person, as: 'student' }, 'lastName', 'ASC'],
        [{ model: Person, as: 'student' }, 'firstName', 'ASC']
      ]
    });

    // Sort students canonically: document type → document number → lastName → firstName → grade → section
    sortInscriptions(inscriptions as any[]);

    // Get all subjects for this period's grades
    const periodGrades = await PeriodGrade.findAll({
      where: { schoolPeriodId: Number(schoolPeriodId) },
      include: [
        {
          model: Subject,
          as: 'subjects'
        }
      ]
    });

    // Collect all subjects across all grades
    const allSubjects = periodGrades.flatMap(pg => (pg as any).subjects || []);

    // Build includeInAverage map from PeriodGradeSubject
    const pgsRecords = periodGrades.length > 0
      ? await PeriodGradeSubject.findAll({
          where: { periodGradeId: periodGrades.map((pg: any) => pg.id) },
          attributes: ['subjectId', 'includeInAverage'],
        })
      : [];
    const includeInAverageMap = new Map<number, boolean>();
    for (const pgs of pgsRecords) {
      includeInAverageMap.set((pgs as any).subjectId, (pgs as any).includeInAverage !== false);
    }

    // Build result array
    const result: any[] = [];

    // Cache orderMaps por gradeId (todas las inscripciones comparten schoolPeriodId)
    const orderMapCache = new Map<number, Map<number, number>>();
    const resolveOrderMap = async (gradeId: number | null | undefined) => {
      if (!gradeId) return new Map<number, number>();
      if (orderMapCache.has(gradeId)) return orderMapCache.get(gradeId)!;
      const map = await getSubjectOrderMapByGradeAndPeriod(gradeId, Number(schoolPeriodId));
      orderMapCache.set(gradeId, map);
      return map;
    };

    for (const inscription of inscriptions) {
      let inscriptionSubjects = await InscriptionSubject.findAll({
        where: { inscriptionId: inscription.id },
        include: [
          {
            model: Subject,
            as: 'subject'
          },
          {
            model: SubjectFinalGrade,
            as: 'finalGrade',
            where: { gradeType: 'regular' },
            required: false,
            attributes: ['id', 'inscriptionSubjectId', 'finalScore', 'rawScore', 'councilPoints', 'status', 'calculatedAt', 'plantelId', 'gradeType'],
            include: [{ model: Plantel, as: 'plantel', required: false }]
          }
        ]
      });

      // If student has no subjects, create them based on their grade's subjects
      if (inscriptionSubjects.length === 0) {
        const periodGrade = await PeriodGrade.findOne({
          where: { schoolPeriodId: Number(schoolPeriodId), gradeId: inscription.gradeId },
          include: [
            {
              model: Subject,
              as: 'subjects'
            }
          ]
        });

        if (periodGrade && (periodGrade as any).subjects) {
          const subjectsToCreate = (periodGrade as any).subjects.map((subject: any) => ({
            inscriptionId: inscription.id,
            subjectId: subject.id,
            schoolPeriodId: inscription.schoolPeriodId,
            gradeId: inscription.gradeId,
            sectionId: inscription.sectionId
          }));

          await InscriptionSubject.bulkCreate(subjectsToCreate);

          // Reload after creation
          inscriptionSubjects = await InscriptionSubject.findAll({
            where: { inscriptionId: inscription.id },
            include: [
              {
                model: Subject,
                as: 'subject'
              },
              {
                model: SubjectFinalGrade,
                as: 'finalGrade',
                where: { gradeType: 'regular' },
                required: false,
                attributes: ['id', 'inscriptionSubjectId', 'finalScore', 'rawScore', 'councilPoints', 'status', 'calculatedAt', 'plantelId', 'gradeType'],
                include: [{ model: Plantel, as: 'plantel', required: false }]
              }
            ]
          });
        }
      }

      // Apply canonical subject order.
      // Use the term-aware filter so students who switched group subjects
      // mid-year show the subject they're currently taking (active term).
      const activeTerm = await Term.findOne({
        where: { schoolPeriodId: Number(schoolPeriodId), isActive: true },
      });
      const filteredSubjects = activeTerm
        ? await filterActiveGroupSubjectsForTerm(inscriptionSubjects as any, activeTerm.id)
        : filterActiveGroupSubjects(inscriptionSubjects as any);
      const orderMap = await resolveOrderMap(inscription.gradeId);
      inscriptionSubjects = sortSubjectsByOrder(
        filteredSubjects as typeof inscriptionSubjects,
        (is: any) => is.subjectId,
        (is: any) => is.subject?.name,
        orderMap
      ) as typeof inscriptionSubjects;

      for (const insSubject of inscriptionSubjects) {
        const finalGrade = (insSubject as any).finalGrade;

        result.push({
          id: finalGrade?.id || null,
          inscriptionSubjectId: insSubject.id,
          finalScore: finalGrade?.finalScore || MIN_FINAL_GRADE,
          rawScore: finalGrade?.rawScore || null,
          councilPoints: finalGrade?.councilPoints || null,
          status: finalGrade?.status || 'reprobada',
          calculatedAt: finalGrade?.calculatedAt || new Date(),
          plantelId: finalGrade?.plantelId || null,
          plantel: finalGrade?.plantel || null,
          gradeType: finalGrade?.gradeType || 'regular',
          includeInAverage: includeInAverageMap.get(insSubject.subjectId) !== false,
          inscriptionSubject: {
            id: insSubject.id,
            subject: insSubject.subject,
            inscription: inscription
          }
        });
      }
    }

    // Enrich result with qualification audit data from GradeChangeLog
    // so Control de Estudios can see which grades were altered
    const allInscriptionSubjectIds = result.map((r: any) => r.inscriptionSubjectId);
    if (allInscriptionSubjectIds.length > 0) {
      // Get qualification IDs grouped by inscriptionSubjectId
      const qualifications = await Qualification.findAll({
        where: { inscriptionSubjectId: { [Op.in]: allInscriptionSubjectIds } },
        attributes: ['id', 'inscriptionSubjectId'],
      });

      const qualIdsByInscriptionSubject = new Map<number, number[]>();
      const allQualIds: number[] = [];
      for (const q of qualifications) {
        const arr = qualIdsByInscriptionSubject.get(q.inscriptionSubjectId) || [];
        arr.push(q.id);
        qualIdsByInscriptionSubject.set(q.inscriptionSubjectId, arr);
        allQualIds.push(q.id);
      }

      if (allQualIds.length > 0) {
        const audits = await GradeChangeLog.findAll({
          where: {
            entityType: 'qualification',
            entityId: { [Op.in]: allQualIds },
          },
          include: [
            {
              model: User,
              as: 'editor',
              attributes: ['id', 'username'],
              include: [{ model: Person, as: 'person', attributes: ['firstName', 'lastName'] }],
            },
          ],
          order: [['editedAt', 'DESC']],
        });

        // Build map: qualificationId → audits[]
        const auditMap = new Map<number, any[]>();
        for (const a of audits) {
          const arr = auditMap.get(a.entityId) || [];
          arr.push(a.toJSON());
          auditMap.set(a.entityId, arr);
        }

        // Enrich each result item with audit metadata
        for (const r of result) {
          const qualIds = qualIdsByInscriptionSubject.get(r.inscriptionSubjectId) || [];
          const itemAudits: any[] = [];
          for (const qid of qualIds) {
            const qAudits = auditMap.get(qid) || [];
            qAudits.forEach(a => itemAudits.push(a));
          }
          // Sort all audits by editedAt DESC
          itemAudits.sort((a, b) => new Date(b.editedAt).getTime() - new Date(a.editedAt).getTime());

          r.editedByOther = itemAudits.length > 0;
          if (itemAudits.length > 0) {
            const last = itemAudits[0];
            const editorPerson = last?.editor?.person;
            r.lastEditDate = last?.editedAt ?? null;
            r.lastEditUser = editorPerson
              ? `${editorPerson.firstName || ''} ${editorPerson.lastName || ''}`.trim()
              : last?.editor?.username || '';
          } else {
            r.lastEditDate = null;
            r.lastEditUser = null;
          }
          r.auditHistory = itemAudits;
        }
      } else {
        // No qualifications found, set defaults
        for (const r of result) {
          r.editedByOther = false;
          r.lastEditDate = null;
          r.lastEditUser = null;
          r.auditHistory = [];
        }
      }
    }

    res.json(result);
  } catch (error: any) {
    console.error('Error fetching final grades by period:', error);
    res.status(500).json({ message: 'Error al obtener notas finales', error: error.message });
  }
};

export const exportPlanningExcel = async (req: Request, res: Response) => {
  try {
    const assignmentId = Number(req.params.assignmentId);
    const termId = req.query.term ? Number(req.query.term) : null;
    const assignment = await TeacherAssignment.findByPk(assignmentId, {
      include: [
        { model: Person, as: 'teacher' },
        { model: Section, as: 'section' },
        {
          model: PeriodGradeSubject,
          as: 'periodGradeSubject',
          include: [
            { model: Subject, as: 'subject' },
            { model: PeriodGrade, as: 'periodGrade', include: [{ model: Grade, as: 'grade' }, { model: SchoolPeriod, as: 'schoolPeriod' }] },
          ],
        },
      ],
    });
    if (!assignment) return res.status(404).json({ message: 'Asignación no encontrada' });

    const assignmentData = assignment as any;
    const pgs = assignmentData.periodGradeSubject;
    const periodGrade = pgs.periodGrade;
    const [term, components, plans] = await Promise.all([
      termId ? Term.findByPk(termId) : Promise.resolve(null),
      ThematicComponent.findAll({
        where: { periodGradeSubjectId: pgs.id, teacherId: assignmentData.teacherId, ...(termId ? { termId } : {}) },
        include: [{ model: ThematicContent, as: 'contents', include: [{ model: ExpectedLearning, as: 'learnings' }] }],
        order: [['order', 'ASC']],
      }),
      EvaluationPlan.findAll({
        where: { periodGradeSubjectId: pgs.id, sectionId: assignmentData.sectionId, ...(termId ? { termId } : {}) },
        include: [
          { model: EvaluationCriteria, as: 'criteria', include: [{ model: EvaluationIndicator, as: 'indicators' }] },
          { model: EvaluationCatalog, as: 'tecnicaCatalog' },
          { model: EvaluationCatalog, as: 'instrumentoCatalog' },
        ],
        order: [['date', 'ASC']],
      }),
    ]);

    // Build a map: contentId → { componentIndex, contentIndex, componentTitle, contentTitle, learningIndices }
    const contentMap = new Map<number, { componentIndex: number; contentIndex: number; componentTitle: string; contentTitle: string; learningIndices: string[]; learningDescriptions: string[] }>();
    components.forEach((component: any, compIdx: number) => {
      const componentData = component.toJSON();
      const orderedContents = componentData.contents || [];
      orderedContents.forEach((content: any, contentIdx: number) => {
        const learningIndices = [`${compIdx + 1}.${contentIdx + 1}`];
        const learningDescriptions: string[] = [];
        (content.learnings || []).forEach((l: any) => learningDescriptions.push(l.description));
        contentMap.set(content.id, {
          componentIndex: compIdx,
          contentIndex: contentIdx,
          componentTitle: componentData.title,
          contentTitle: content.title,
          learningIndices,
          learningDescriptions,
        });
      });
    });

    const thematicRows = components.map((component: any, componentIndex: number) => {
      const componentData = component.toJSON();
      const contents = componentData.contents || [];
      return {
        component: `${componentIndex + 1}. ${componentData.title}`,
        content: contents.map((content: any, contentIndex: number) => `${componentIndex + 1}.${contentIndex + 1} ${content.title}`).join('\n'),
        learnings: [...new Set(contents.flatMap((content: any) =>
          (content.learnings || []).map((learning: any) => `• ${learning.description}`)
        ))].join('\n'),
      };
    });

    const componentNames = new Map<number, string>();
    components.forEach((component: any, componentIndex: number) => {
      const componentData = component.toJSON();
      componentNames.set(componentData.id, `${componentIndex + 1}. ${componentData.title}`);
    });
    const formatPlanDate = (value: string | Date | null | undefined) => {
      if (!value) return '';
      const datePart = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
      const match = datePart.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      return match ? `${match[3]}/${match[2]}/${match[1]}` : datePart;
    };
    const orderedPlans = plans.map((plan: any) => {
      const planData = plan.toJSON();
      const contentIds = Array.isArray(plan.thematicContentIds) ? plan.thematicContentIds : [];
      const linkedContents = contentIds
        .map((id: number) => contentMap.get(id))
        .filter(Boolean)
        .sort((a: any, b: any) => (a.componentIndex - b.componentIndex) || (a.contentIndex - b.contentIndex));
      const linkedComponents = [...new Set(linkedContents.map((content: any) =>
        `${content.componentIndex + 1}. ${content.componentTitle}`
      ))];
      if (linkedComponents.length === 0 && plan.thematicComponentId) {
        const componentName = componentNames.get(plan.thematicComponentId);
        if (componentName) linkedComponents.push(componentName);
      }
      const indices = [...new Set(linkedContents.flatMap((content: any) => content.learningIndices))];
      return {
        ...planData,
        componentNames: linkedComponents.join('\n'),
        indicesStr: indices.length > 0 ? `(${indices.join(', ')})` : '',
      };
    }).sort((a: any, b: any) => String(a.date).localeCompare(String(b.date)));

    const evaluationRows = orderedPlans.flatMap((plan: any) => {
      const planRows: any[] = [];
      const criteria = plan.criteria || [];
      if (criteria.length === 0) {
        planRows.push({ plan, criterion: null, indicator: null, criterionRowIndex: 0, criterionRowCount: 1 });
      } else {
        criteria.forEach((criterion: any) => {
          const indicators = criterion.indicators?.length ? criterion.indicators : [null];
          indicators.forEach((indicator: any, criterionRowIndex: number) => {
            planRows.push({
              plan,
              criterion,
              indicator,
              criterionRowIndex,
              criterionRowCount: indicators.length,
            });
          });
        });
      }
      return planRows.map((detail, planRowIndex) => ({
        ...detail,
        planRowIndex,
        planRowCount: planRows.length,
      }));
    });

    const thematicSpanSizes = thematicRows.map((row: any) => Math.max(
      1,
      row.content ? row.content.split('\n').length : 0,
      row.learnings ? row.learnings.split('\n').length : 0
    ));
    const thematicUnits = thematicSpanSizes.reduce((sum: number, size: number) => sum + size, 0);
    const rowCount = Math.max(1, thematicUnits, evaluationRows.length);
    for (let index = 0; index < rowCount - thematicUnits && thematicSpanSizes.length > 0; index++) {
      thematicSpanSizes[index % thematicSpanSizes.length]++;
    }
    let thematicStartIndex = 0;
    const thematicSpans = thematicRows.map((data: any, index: number) => {
      const size = thematicSpanSizes[index];
      const span = { data, startIndex: thematicStartIndex, endIndex: thematicStartIndex + size - 1 };
      thematicStartIndex += size;
      return span;
    });
    const thematicRowsByStart = new Map(thematicSpans.map((span: any) => [span.startIndex, span.data]));

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Planificación');
    const planningLogoPath = path.resolve(process.cwd(), 'public', 'uploads', 'images', 'Logo_ME_Batalla_H.png');
    const planningLogoId = fs.existsSync(planningLogoPath)
      ? workbook.addImage({ filename: planningLogoPath, extension: 'png' })
      : null;
    const border = { style: 'thin' as const, color: { argb: 'FF666666' } };
    const tableSeparator = { style: 'medium' as const, color: { argb: 'FF333333' } };
    const outerBorder = { style: 'medium' as const, color: { argb: 'FF000000' } };
    const criterionSeparatorBorder = { style: 'thin' as const, color: { argb: 'FFA6A6A6' } };
    const instrumentSeparatorBorder = { style: 'thin' as const, color: { argb: 'FF000000' } };
    const headerFill = 'FFD9E2F3';
    const groupFill = 'FFB4C6E7';
    const evaluationHeaderFill = 'FFF2F2F2';
    const columns = [
      ['COMPONENTE TEMÁTICO', 24], ['CONTENIDO', 28], ['APRENDIZAJES ESPERADOS', 32], ['ESTRATEGIA DE APRENDIZAJE', 28],
      ['TÉCNICA', 18], ['INSTRUMENTO', 18], ['CRITERIOS', 28], ['INDICADORES', 30], ['PUNTOS', 3.71], ['', 3.71],
      ['INTRA', 5.71], ['INTER', 5.71], ['TRANS', 5.71], ['FECHA', 14], ['PORCENTAJE', 12],
    ];
    columns.forEach(([name, width], index) => { sheet.getColumn(index + 1).width = width as number; });

    sheet.getRow(1).height = 95.25;
    sheet.getRow(2).height = 24.75;
    sheet.getRow(3).height = 16;
    sheet.getRow(4).height = 24.75;
    sheet.getRow(5).height = 24.75;
    sheet.getRow(6).height = 24.75;
    sheet.getRow(7).height = 15;
    sheet.getRow(8).height = 15;

    sheet.mergeCells('A1:D1');
    if (planningLogoId !== null) {
      sheet.addImage(planningLogoId, {
        tl: { col: 0.238125, row: 0.06 },
        ext: { width: 120 * (1140 / 185), height: 120 },
        editAs: 'absolute',
      });
    }

    sheet.mergeCells('A2:O2');
    sheet.getCell('A2').value = 'PLANIFICACIÓN';
    sheet.getCell('A2').font = { bold: true, size: 16 };
    sheet.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle' };

    sheet.getCell('A3').value = 'PEIC: ________________________';
    sheet.getCell('B3').value = 'PA: ________________________';
    sheet.getCell('A3').font = { size: 9 };
    sheet.getCell('B3').font = { size: 9 };

    sheet.mergeCells('A4:C4');
    sheet.mergeCells('D4:O4');
    sheet.getCell('A4').value = term?.getDataValue('name') || 'Lapso';
    sheet.getCell('A4').font = { bold: true, size: 14 };
    sheet.getCell('A4').alignment = { horizontal: 'left', vertical: 'middle' };
    const periodName = String(periodGrade.schoolPeriod?.name || '');
    const schoolYear = periodName.match(/\d{4}\s*-\s*\d{4}/)?.[0] || periodName;
    sheet.getCell('D4').value = `Año Escolar: ${schoolYear}`;
    sheet.getCell('D4').font = { bold: true, size: 14 };
    sheet.getCell('D4').alignment = { horizontal: 'right', vertical: 'middle' };

    const sectionName = String(assignmentData.section?.name || '').replace(/^Secci[oó]n\s*/i, '');
    sheet.getCell('A5').value = 'Profesor:';
    sheet.getCell('A5').font = { size: 14 };
    sheet.mergeCells('B5:O5');
    sheet.getCell('B5').value = assignmentData.teacher
      ? `${assignmentData.teacher.firstName} ${assignmentData.teacher.lastName}`
      : '—';
    sheet.getCell('B5').font = { bold: true, size: 14 };
    sheet.getCell('B5').alignment = { horizontal: 'left', vertical: 'middle' };

    sheet.getCell('A6').value = 'Área de Formación:';
    sheet.getCell('A6').font = { size: 14 };
    sheet.mergeCells('B6:C6');
    sheet.getCell('B6').value = pgs.subject?.name || '';
    sheet.getCell('B6').font = { bold: true, size: 14 };
    sheet.getCell('B6').alignment = { horizontal: 'left', vertical: 'middle' };
    sheet.mergeCells('D6:O6');
    sheet.getCell('D6').value = `${periodGrade.grade?.name || ''}${sectionName ? `, sección ${sectionName}` : ''}`;
    sheet.getCell('D6').font = { bold: true, size: 14 };
    sheet.getCell('D6').alignment = { horizontal: 'left', vertical: 'middle' };

    ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'N', 'O'].forEach((column) => {
      sheet.mergeCells(`${column}7:${column}8`);
    });
    sheet.mergeCells('I7:J8');
    sheet.mergeCells('K7:M7');
    ['A7', 'B7', 'C7', 'D7', 'E7', 'F7', 'G7', 'H7'].forEach((cell, index) => {
      sheet.getCell(cell).value = columns[index][0];
    });
    sheet.getCell('I7').value = 'PUNTOS';
    sheet.getCell('I7').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    sheet.getCell('K7').value = 'TIPO DE EVALUACIÓN';
    sheet.getCell('K7').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    ['K8', 'L8', 'M8'].forEach((cell, index) => { sheet.getCell(cell).value = columns[index + 10][0]; });
    sheet.getCell('N7').value = columns[13][0];
    sheet.getCell('O7').value = columns[14][0];
    for (let row = 7; row <= 8; row++) {
      for (let col = 1; col <= 15; col++) {
        const cell = sheet.getCell(row, col);
        cell.font = { bold: true, size: 9 };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: col >= 4 ? evaluationHeaderFill : row === 7 ? groupFill : headerFill },
        };
        cell.border = {
          top: border,
          bottom: border,
          left: col === 4 ? tableSeparator : border,
          right: col === 3 ? tableSeparator : border,
        };
      }
    }

    for (let index = 0; index < rowCount; index++) {
      const row = sheet.getRow(9 + index);
      const thematicData = thematicRowsByStart.get(index) as any;
      const evaluationData = evaluationRows[index];
      const planData = evaluationData?.plan;
      const criterion = evaluationData?.criterion;
      const indicator = evaluationData?.indicator;
      const isFirstPlanRow = evaluationData?.planRowIndex === 0;
      const isFirstCriterionRow = evaluationData?.criterionRowIndex === 0;
      const types = planData
        ? (planData.evaluationType || '').split(',').filter(Boolean).map((type: string) => type.toUpperCase())
        : [];
      const strategyValue: any = (() => {
        if (!planData || !isFirstPlanRow) return '';
        const richText: { font: Partial<ExcelJS.Font>; text: string }[] = [];
        if (planData.description) richText.push({ font: { size: 11 }, text: planData.description });
        if (planData.componentNames) {
          richText.push({ font: { size: 11, italic: true, color: { argb: 'FF888888' } }, text: `\n${planData.componentNames}` });
        }
        if (planData.indicesStr) {
          richText.push({ font: { size: 11, color: { argb: 'FF555555' } }, text: `\n${planData.indicesStr}` });
        }
        return richText.length > 0 ? { richText } : '';
      })();
      const criterionTotalPoints = criterion
        ? (criterion.indicators || []).reduce((sum: number, ind: any) => sum + Number(ind?.points || 0), 0)
        : '';
      const values = [
        thematicData?.component || '', thematicData?.content || '', thematicData?.learnings || '',
        strategyValue,
        isFirstPlanRow ? planData?.tecnicaCatalog?.name || '' : '',
        isFirstPlanRow ? planData?.instrumentoCatalog?.name || '' : '',
        isFirstCriterionRow ? criterion?.name || '' : '',
        indicator?.name || '',
        indicator?.points != null ? Number(indicator.points) : '',
        isFirstCriterionRow ? criterionTotalPoints : '',
        isFirstPlanRow && types.includes('INTRA') ? 'X' : '',
        isFirstPlanRow && types.includes('INTER') ? 'X' : '',
        isFirstPlanRow && types.includes('TRANS') ? 'X' : '',
        isFirstPlanRow ? formatPlanDate(planData?.date) : '',
        isFirstPlanRow && planData ? `${Number(planData.percentage)}%` : '',
      ];
      values.forEach((value, col) => {
        const cell = row.getCell(col + 1);
        cell.value = value;
        cell.alignment = (col === 4 || col === 5)
          ? { horizontal: 'center', vertical: 'middle', wrapText: true }
          : { vertical: 'middle', wrapText: true };
        cell.border = {
          top: border,
          bottom: border,
          left: col === 3 ? tableSeparator : border,
          right: col === 2 ? tableSeparator : border,
        };
      });
      row.height = 15;
    }

    thematicSpans.forEach((span: any) => {
      const startRow = 9 + span.startIndex;
      const endRow = 9 + span.endIndex;
      if (endRow > startRow) {
        ['A', 'B', 'C'].forEach((column) => {
          sheet.mergeCells(`${column}${startRow}:${column}${endRow}`);
          sheet.getCell(`${column}${startRow}`).alignment = { vertical: 'middle', wrapText: true };
        });
      }
    });

    evaluationRows.forEach((evaluationData: any, index: number) => {
      const startRow = 9 + index;
      if (evaluationData.planRowIndex === 0 && evaluationData.planRowCount > 1) {
        const endRow = startRow + evaluationData.planRowCount - 1;
        ['D', 'E', 'F', 'K', 'L', 'M', 'N', 'O'].forEach((column) => {
          sheet.mergeCells(`${column}${startRow}:${column}${endRow}`);
          const isEF = column === 'E' || column === 'F';
          sheet.getCell(`${column}${startRow}`).alignment = isEF
            ? { horizontal: 'center', vertical: 'middle', wrapText: true }
            : { vertical: 'middle', wrapText: true };
        });
      }
      if (evaluationData.criterionRowIndex === 0 && evaluationData.criterionRowCount > 1) {
        const endRow = startRow + evaluationData.criterionRowCount - 1;
        sheet.mergeCells(`G${startRow}:G${endRow}`);
        sheet.getCell(`G${startRow}`).alignment = { vertical: 'middle', wrapText: true };
        sheet.mergeCells(`J${startRow}:J${endRow}`);
        sheet.getCell(`J${startRow}`).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      }
    });

    const lastTableRow = 8 + rowCount;
    for (let rowIndex = 1; rowIndex <= lastTableRow; rowIndex++) {
      const row = sheet.getRow(rowIndex);
      if (rowIndex >= 7) row.height = 15;
      for (let columnIndex = 1; columnIndex <= 15; columnIndex++) {
        const cell = row.getCell(columnIndex);
        const isMergedSlave = cell.isMerged && cell.master.address !== cell.address;
        if (!isMergedSlave) {
          cell.alignment = {
            ...(cell.alignment || {}),
            vertical: 'middle',
            ...(columnIndex === 9 || columnIndex === 10 || (columnIndex >= 11 && rowIndex >= 9)
              ? { horizontal: 'center' as const }
              : {}),
          };
        }
        if (rowIndex >= 7) {
          const currentBorder = cell.border || {};
          cell.border = {
            top: rowIndex === 7 ? outerBorder : currentBorder.top,
            bottom: rowIndex === 8 || rowIndex === lastTableRow ? outerBorder : currentBorder.bottom,
            left: columnIndex === 1 ? outerBorder : currentBorder.left,
            right: columnIndex === 15 ? outerBorder : currentBorder.right,
          };
        }
      }
    }

    evaluationRows.forEach((evaluationData: any, index: number) => {
      const rowIndex = 9 + index;
      const isPlanEnd = evaluationData.planRowIndex === evaluationData.planRowCount - 1;
      const isCriterionEnd = evaluationData.criterionRowIndex === evaluationData.criterionRowCount - 1;
      if (rowIndex >= lastTableRow) return;
      if (!isCriterionEnd) {
        for (let columnIndex = 8; columnIndex <= 10; columnIndex++) {
          const cell = sheet.getCell(rowIndex, columnIndex);
          const currentBorder = { ...(cell.border || {}) };
          delete currentBorder.bottom;
          cell.border = currentBorder;
          const nextCell = sheet.getCell(rowIndex + 1, columnIndex);
          const nextBorder = { ...(nextCell.border || {}) };
          delete nextBorder.top;
          nextCell.border = nextBorder;
        }
        return;
      }
      const separatorBorder = isPlanEnd ? instrumentSeparatorBorder : criterionSeparatorBorder;
      for (let columnIndex = 7; columnIndex <= 10; columnIndex++) {
        const cell = sheet.getCell(rowIndex, columnIndex);
        const borderCell = (columnIndex === 7 || columnIndex === 10) ? cell.master : cell;
        borderCell.border = { ...(borderCell.border || {}), bottom: separatorBorder };
        const nextCell = sheet.getCell(rowIndex + 1, columnIndex);
        const nextBorderCell = (columnIndex === 7 || columnIndex === 10) ? nextCell.master : nextCell;
        nextBorderCell.border = { ...(nextBorderCell.border || {}), top: separatorBorder };

        if (columnIndex === 7 || columnIndex === 10) {
          cell.border = { ...(cell.border || {}), bottom: separatorBorder };
          nextCell.border = { ...(nextCell.border || {}), top: separatorBorder };
        }
      }
    });

    for (let rowIndex = 7; rowIndex <= lastTableRow; rowIndex++) {
      for (let columnIndex = 1; columnIndex <= 15; columnIndex++) {
        const cell = sheet.getCell(rowIndex, columnIndex);
        const currentBorder = { ...(cell.border || {}) };
        cell.border = {
          ...currentBorder,
          top: rowIndex === 7 ? outerBorder : currentBorder.top,
          bottom: rowIndex === lastTableRow ? outerBorder : currentBorder.bottom,
          left: columnIndex === 1 ? outerBorder : currentBorder.left,
          right: columnIndex === 15 ? outerBorder : currentBorder.right,
        };
      }
    }

    sheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
    sheet.pageSetup.horizontalCentered = true;
    sheet.headerFooter.oddFooter = 'Página &P de &N';

    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="planificacion-${assignmentId}.xlsx"`);
    res.send(buffer);
  } catch (error: any) {
    console.error('[exportPlanningExcel] Error:', error);
    res.status(500).json({ message: 'Error al generar Excel de planificación' });
  }
};


/**
 * Group subjects enroll the student in EVERY subject of the group, but he only
 * takes one per lapso. Keeps just the inscriptions whose resolved subject for the
 * exported term is this one — the same rule the grade views apply — so the sheet
 * never lists students of the group's other subjects. Without a term filter the
 * period's active lapso decides; with neither, resolution falls back to the
 * enrollment holding qualifications.
 */
const filterGroupSubjectRoster = async (
  inscriptions: any[],
  subject: any,
  schoolPeriodId: number,
  termId: number | null,
) => {
  const groupId = subject?.subjectGroupId;
  if (groupId == null || inscriptions.length === 0) return;
  let resolutionTermId = termId;
  if (resolutionTermId == null) {
    const activeTerm = await Term.findOne({
      where: { schoolPeriodId, isActive: true },
      attributes: ['id'],
    });
    resolutionTermId = activeTerm ? Number(activeTerm.getDataValue('id')) : null;
  }
  const resolved = await resolveActiveGroupSubjectIds(
    inscriptions.map(ins => ins.id),
    groupId,
    resolutionTermId,
  );
  const kept = inscriptions.filter(ins => resolved.get(ins.id) === subject.id);
  inscriptions.splice(0, inscriptions.length, ...kept);
};

export const exportGradesExcelOficial = async (req: Request, res: Response) => {
  try {
    const { assignmentId } = req.params;
    const { filled } = req.query;

    const assignment = await TeacherAssignment.findByPk(Number(assignmentId), {
      include: [
        {
          model: PeriodGradeSubject,
          as: 'periodGradeSubject',
          include: [
            { model: Subject, as: 'subject' },
            {
              model: PeriodGrade,
              as: 'periodGrade',
              include: [
                { model: Grade, as: 'grade' },
                { model: SchoolPeriod, as: 'schoolPeriod' }
              ]
            }
          ]
        },
        { model: Section, as: 'section' },
        { model: Person, as: 'teacher' }
      ]
    });

    if (!assignment) return res.status(404).json({ message: 'Asignación no encontrada' });

    const pg = await PeriodGrade.findByPk((assignment as any).periodGradeSubject.periodGradeId);
    if (!pg) return res.status(404).json({ message: 'Estructura no encontrada' });

    const termId = req.query.term ? Number(req.query.term) : null;
    let termName = '';
    if (termId) {
      const term = await Term.findByPk(termId);
      termName = term ? term.getDataValue('name') : '';
    }

    const evaluationPlans = await EvaluationPlan.findAll({
      where: {
        periodGradeSubjectId: assignment.periodGradeSubjectId,
        sectionId: assignment.sectionId,
        ...(termId ? { termId } : {})
      },
      order: [['date', 'ASC']]
    });

    const [institutionShortName, institutionCode, letterGradesSetting] = await Promise.all([
      Setting.findOne({ where: { key: 'institution_short_name' } }),
      Setting.findOne({ where: { key: 'institution_code' } }),
      Setting.findOne({ where: { key: 'letter_grades' } }),
    ]);
    const instName = institutionShortName?.getDataValue('value') || '';
    const studyModeCode = institutionCode?.getDataValue('value') || '';
    const letterGrades = parseLetterGrades(letterGradesSetting?.getDataValue('value'));
    const usesLiteralGrades = !!(assignment as any).periodGradeSubject?.subject?.usesLiteralGrades;

    // Withdrawn students only appear in the sheet of the term(s) that
    // officially finished before their withdrawal — same cutoff as the
    // grade views. Without a term filter, they are included when they
    // completed at least one lapso of the period.
    const exportLapsoFinishedAt = termId
      ? await TermSectionClosureService.getTermFinishTimestamp(termId, assignment.sectionId, pg.gradeId)
      : await TermSectionClosureService.getEarliestTermFinishTimestamp(pg.schoolPeriodId, assignment.sectionId, pg.gradeId);

    await alignSubjectSections({ schoolPeriodId: pg.schoolPeriodId, gradeId: pg.gradeId, sectionId: assignment.sectionId });

    const inscriptions = await Inscription.findAll({
      where: {
        schoolPeriodId: pg.schoolPeriodId,
        gradeId: pg.gradeId,
        ...(exportLapsoFinishedAt
          ? {
              [Op.or]: [
                { sectionId: assignment.sectionId },
                { withdrawnAt: { [Op.gte]: exportLapsoFinishedAt } },
              ],
            }
          : { sectionId: assignment.sectionId }),
      },
      include: [
        {
          model: Person,
          as: 'student',
          attributes: ['id', 'firstName', 'lastName', 'document', 'documentType']
        },
        {
          model: InscriptionSubject,
          as: 'inscriptionSubjects',
          where: { subjectId: (assignment as any).periodGradeSubject.subjectId, sectionId: assignment.sectionId },
          required: true,
          include: [
            {
              model: Qualification,
              as: 'qualifications',
              include: [{ model: EvaluationPlan, as: 'evaluationPlan' }]
            }
          ]
        }
      ],
      order: [
        [{ model: Person, as: 'student' }, 'document', 'ASC']
      ]
    });

    await filterGroupSubjectRoster(
      inscriptions as any[],
      (assignment as any).periodGradeSubject.subject,
      pg.schoolPeriodId,
      termId,
    );

    // Sort students canonically: document type → document number → lastName → firstName
    sortInscriptions(inscriptions as any[]);

    const subject = (assignment as any).periodGradeSubject.subject;
    const section = (assignment as any).section;
    const grade = (assignment as any).periodGradeSubject.periodGrade.grade;
    const period = (assignment as any).periodGradeSubject.periodGrade.schoolPeriod;

    const workbook = new ExcelJS.Workbook();
    (workbook as any).font = { name: 'Calibri', size: 9 };
    const sheet = workbook.addWorksheet('Calificaciones');

    // Column layout:
    // 1 = #, 2 = CÉDULA, 3-4 = APELLIDOS Y NOMBRES (merged C+D),
    // per evaluation: 3 cols (NOT | REM | %),
    // then DEF, then Observaciones
    const nEvals = evaluationPlans.length;
    const firstEvalCol = 5;
    const defCol = firstEvalCol + nEvals * 3;
    const obsCol = defCol + 1;
    const totalCols = obsCol;
    const lastColLetter = sheet.getColumn(totalCols).letter;

    const thinBorder = {
      top: { style: 'thin' as const },
      bottom: { style: 'thin' as const },
      left: { style: 'thin' as const },
      right: { style: 'thin' as const }
    };
    const thickSide = { style: 'medium' as const };
    const thinSide2 = { style: 'thin' as const };

    const DARK_BLUE = 'FF1F3864';
    const MED_BLUE = 'FF2E5FA3';
    const GRAY = 'FFD9D9D9';
    const LIGHT_GREEN = 'FFE2EFDA';
    const ZEBRA = 'FFF2F5FA';

    // ── Encabezado institucional (filas 1-7) ──────────────────
    // Logo: merged block A1:B7, logo centered within
    sheet.mergeCells('A1:B7');
    try {
      const uploadDir = path.join(__dirname, '../../public/uploads/images');
      const logoFile = fs.existsSync(path.join(uploadDir, 'institution_logo.png'))
        ? 'institution_logo.png'
        : fs.readdirSync(uploadDir).find((f: string) => f.startsWith('institution_logo'));
      if (logoFile) {
        const ext = logoFile.split('.').pop()?.toLowerCase() as 'jpeg' | 'png' | 'gif' | undefined;
        if (ext) {
          const imageId = workbook.addImage({ filename: path.join(uploadDir, logoFile), extension: ext });
          sheet.addImage(imageId, { tl: { col: 0.22, row: 0.53 }, ext: { width: 105.6, height: 105.6 } });
        }
      }
    } catch { /* logo opcional */ }

    // Left block (institution name + period) spans cols C..D, rows 1-2 / 3
    sheet.mergeCells('C1:D2');
    const instCell = sheet.getCell('C1');
    instCell.value = instName || 'GradeMaster';
    instCell.font = { bold: true, size: 18 };
    instCell.alignment = { horizontal: 'center', vertical: 'middle' };

    sheet.mergeCells('C3:D3');
    const periodCell = sheet.getCell('C3');
    periodCell.value = period.name || '';
    periodCell.font = { bold: false, size: 11 };
    periodCell.alignment = { horizontal: 'center', vertical: 'middle' };

    // Right block (Educación Media General / DEA / momento) spans only eval columns
    const rightStart = sheet.getColumn(firstEvalCol).letter;
    const lastEvalColLetter = sheet.getColumn(defCol - 1).letter;
    sheet.mergeCells(`${rightStart}1:${lastEvalColLetter}2`);
    const emgCell = sheet.getCell(`${rightStart}1`);
    emgCell.value = 'Educación Media General';
    emgCell.font = { size: 11 };
    emgCell.alignment = { horizontal: 'center', vertical: 'bottom' };

    // Row 3: Código de modalidad de estudios (same row as school period)
    sheet.mergeCells(`${rightStart}3:${lastEvalColLetter}3`);
    const deaCell = sheet.getCell(`${rightStart}3`);
    deaCell.value = studyModeCode || '';
    deaCell.font = { size: 9 };
    deaCell.alignment = { horizontal: 'center', vertical: 'middle' };

    // Row 4: momento/lapso (left side of row 4 stays empty)
    sheet.mergeCells(`${rightStart}4:${lastEvalColLetter}4`);
    const momentoCell = sheet.getCell(`${rightStart}4`);
    momentoCell.value = termName || '';
    momentoCell.font = { bold: true, size: 12 };
    momentoCell.alignment = { horizontal: 'center', vertical: 'middle' };

    // Left labels: Docente / Asignatura / Sección (rows 5-7, cols C-D)
    const teacherName = `${(assignment as any).teacher?.firstName || ''} ${(assignment as any).teacher?.lastName || ''}`.trim();
    const leftInfo: Array<[number, string, string, boolean]> = [
      [5, 'Docente:', teacherName || '—', false],
      [6, 'Asignatura:', subject.name, false],
      [7, 'Sección:', `${grade.name} ${section.name}`.toUpperCase(), true]
    ];
    const thinSide = { style: 'thin' as const };
    const noSide = { style: 'thin' as const, color: { argb: 'FFFFFFFF' } };
    leftInfo.forEach(([r, label, value, big]) => {
      const labelCell = sheet.getCell(`C${r}`);
      labelCell.value = label;
      labelCell.font = { bold: true, size: 9 };
      // C5-C7 already bold via font above
      labelCell.alignment = { horizontal: 'right', vertical: 'middle' };
      // C5-C6: no borders; C7: bottom border only
      labelCell.border = r === 7
        ? { top: noSide, bottom: thinSide, left: noSide, right: noSide }
        : { top: noSide, bottom: noSide, left: noSide, right: noSide };
      const valueCell = sheet.getCell(`D${r}`);
      valueCell.value = value;
      valueCell.font = big ? { bold: true, size: 12 } : { size: 9 };
      valueCell.alignment = { horizontal: 'center', vertical: 'middle' };
      // D5-D6: right border only; D7: bottom and right border
      valueCell.border = r === 7
        ? { top: noSide, bottom: thinSide, left: noSide, right: thinSide }
        : { top: noSide, bottom: noSide, left: noSide, right: thinSide };
    });

    // Per-evaluation header block (rows 5-7): date (blue) / name (gray) / percentage
    evaluationPlans.forEach((plan: any, idx: number) => {
      const c1 = firstEvalCol + idx * 3;
      const l1 = sheet.getColumn(c1).letter;
      const l3 = sheet.getColumn(c1 + 2).letter;

      // Outer border for this evaluation block (thick left/right)
      const evalOuterBorder = {
        left: thickSide,
        right: thickSide,
        top: thinSide2,
        bottom: thinSide2
      };

      // Row 5: date (blue background, white text)
      sheet.mergeCells(`${l1}5:${l3}5`);
      const dateCell = sheet.getCell(`${l1}5`);
      dateCell.value = plan.date ? new Date(plan.date).toLocaleDateString('es-VE', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '—';
      dateCell.font = { bold: true, size: 9, color: { argb: 'FFFFFFFF' } };
      dateCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: MED_BLUE } };
      dateCell.alignment = { horizontal: 'center', vertical: 'middle' };
      dateCell.border = { ...evalOuterBorder, top: thickSide };

      // Row 6: evaluation name (gray background)
      sheet.mergeCells(`${l1}6:${l3}6`);
      const nameCell = sheet.getCell(`${l1}6`);
      nameCell.value = plan.shortDescription || plan.description || 'Evaluación';
      nameCell.font = { bold: true, size: 9 };
      nameCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRAY } };
      nameCell.alignment = { horizontal: 'center', vertical: 'middle' };
      nameCell.border = evalOuterBorder;

      // Row 7: percentage
      sheet.mergeCells(`${l1}7:${l3}7`);
      const pctCell = sheet.getCell(`${l1}7`);
      pctCell.value = `${Number(plan.percentage)}%`;
      pctCell.font = { bold: true, size: 9 };
      pctCell.alignment = { horizontal: 'center', vertical: 'middle' };
      pctCell.border = { ...evalOuterBorder, bottom: thickSide };
    });

    // Row heights (px → ExcelJS points: px * 0.75)
    sheet.getRow(1).height = 19 * 0.75;  // 19px
    sheet.getRow(2).height = 20 * 0.75;  // 20px
    sheet.getRow(3).height = 16 * 0.75;  // 16px
    sheet.getRow(4).height = 20 * 0.75;  // 20px
    sheet.getRow(5).height = 16 * 0.75;  // 16px
    sheet.getRow(6).height = 16 * 0.75;  // 16px
    sheet.getRow(7).height = 20 * 0.75;  // 20px

    // ── Fila 8: encabezado de tabla ───────────────────────────
    sheet.getRow(8).height = 26 * 0.75;  // 26px
    const headerRow = sheet.getRow(8);
    headerRow.getCell(1).value = '#';
    headerRow.getCell(2).value = 'CÉDULA';
    sheet.mergeCells('C8:D8');
    headerRow.getCell(3).value = 'APELLIDOS Y NOMBRES';
    evaluationPlans.forEach((_plan: any, idx: number) => {
      const c1 = firstEvalCol + idx * 3;
      headerRow.getCell(c1).value = 'NOT';
      headerRow.getCell(c1 + 1).value = 'REM';
      headerRow.getCell(c1 + 2).value = '%';
    });
    headerRow.getCell(defCol).value = 'DEF';
    headerRow.getCell(obsCol).value = 'Observaciones';

    const whiteSide = { style: 'medium' as const, color: { argb: 'FFFFFFFF' } };
    const whiteThin = { style: 'thin' as const, color: { argb: 'FFFFFFFF' } };

    for (let c = 1; c <= totalCols; c++) {
      const cell = headerRow.getCell(c);
      cell.font = { bold: true, size: 9, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: DARK_BLUE } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      const isEvalFirstCol = evaluationPlans.some((_p: any, idx: number) => c === firstEvalCol + idx * 3);
      const isEvalLastCol = evaluationPlans.some((_p: any, idx: number) => c === firstEvalCol + idx * 3 + 2);
      // Outer contour stays black thick; every internal border is white, keeping its thickness
      const isOuterLeft = c === 1;
      const isOuterRight = c === obsCol;
      const isThickLeft = isEvalFirstCol || c === defCol;
      const isThickRight = isEvalLastCol || c === defCol;
      cell.border = {
        top: thickSide,
        bottom: thinSide2,
        left: isOuterLeft ? thickSide : (isThickLeft ? whiteSide : whiteThin),
        right: isOuterRight ? thickSide : (isThickRight ? whiteSide : whiteThin)
      };
    }
    headerRow.height = 22;

    // Lapso grades typed by hand by Control de Estudios replace the DEF the evaluations would give.
    const typedLapso = termId
      ? await TermGradeSyncService.loadOverrides(
          (inscriptions as any[]).map(i => i.inscriptionSubjects?.[0]?.id).filter(Boolean),
          { termId },
        )
      : new Map();

    // ── Filas de estudiantes (desde fila 9) ───────────────────
    const isFilled = filled !== 'false';
    const firstDataRow = 9;
    const minRows = Math.max(inscriptions.length, 35);
    const lastRosterNumber = Math.max(0, ...(inscriptions as any[]).map(x => x.rosterNumber ?? 0));

    const evaluationStats = evaluationPlans.map(() => ({ approved: 0, failed: 0, absent: 0 }));
    const finalStats = { approved: 0, failed: 0, absent: 0 };

    for (let i = 0; i < minRows; i++) {
      const rowNum = firstDataRow + i;
      const row = sheet.getRow(rowNum);
      const inscription: any = inscriptions[i];
      const isZebraRow = i % 2 === 1;
      const zebraFill = isZebraRow
        ? { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: ZEBRA } }
        : undefined;

      // Column #: the student's roster number (same as the nómina); empty rows keep counting.
      // A withdrawn student has no roster number, so his cell stays blank.
      const numCell = row.getCell(1);
      numCell.value = inscription
        ? (inscription.rosterNumber != null ? String(inscription.rosterNumber).padStart(2, '0') : '')
        : String(lastRosterNumber + (i - inscriptions.length) + 1).padStart(2, '0');
      numCell.font = { bold: true, size: 9 };
      numCell.alignment = { horizontal: 'center', vertical: 'middle' };
      numCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRAY } };
      numCell.border = {
        top: thinSide2,
        bottom: thinSide2,
        left: thickSide,
        right: thinSide2
      };

      const cedCell = row.getCell(2);
      sheet.mergeCells(`C${rowNum}:D${rowNum}`);
      const nameCell = row.getCell(3);
      if (inscription) {
        const doc = inscription.student?.document || '';
        cedCell.value = doc ? `V ${doc}`.trim() : '';
        nameCell.value = `${inscription.student?.lastName || ''} ${inscription.student?.firstName || ''}`.trim().toUpperCase();
      }
      cedCell.font = { size: 9 };
      cedCell.alignment = { horizontal: 'left', vertical: 'middle' };
      cedCell.border = thinBorder;
      if (zebraFill) cedCell.fill = zebraFill;
      nameCell.font = { size: 9 };
      nameCell.alignment = { horizontal: 'left', vertical: 'middle' };
      nameCell.border = thinBorder;
      if (zebraFill) nameCell.fill = zebraFill;
      row.getCell(4).border = thinBorder;
      if (zebraFill) row.getCell(4).fill = zebraFill;

      const insSub = inscription?.inscriptionSubjects?.[0];
      const studentQuals: any[] = insSub?.qualifications || [];

      let rowTotal = 0;
      evaluationPlans.forEach((plan: any, idx: number) => {
        const c1 = firstEvalCol + idx * 3;
        const notCell = row.getCell(c1);
        const remCell = row.getCell(c1 + 1);
        const pctCell = row.getCell(c1 + 2);

        if (isFilled && inscription) {
          const q = studentQuals.find((sq: any) => sq.evaluationPlanId === plan.id);
          if (q) {
            const hasRem = q.remedialScore != null && Number(q.remedialScore) > 0;
            // The official scale starts at 01: any entered grade - NP included - contributes at least 01.
            const effectiveScore = contributionScore(q);
            if (q.isAbsent) {
              // The official acta only carries numeric grades (01-20): an NP is written as 01.
              notCell.value = 1;
              evaluationStats[idx].absent += 1;
              evaluationStats[idx].failed += 1;
            } else {
              notCell.value = Number(q.score);
              if (hasRem) remCell.value = Number(q.remedialScore);
              if (effectiveScore >= 10) evaluationStats[idx].approved += 1;
              else evaluationStats[idx].failed += 1;
            }
            const weighted = (effectiveScore * Number(plan.percentage)) / 100;
            pctCell.value = Math.round(weighted * 100) / 100;
            rowTotal += weighted;
          } else {
            pctCell.value = 0;
            evaluationStats[idx].absent += 1;
            evaluationStats[idx].failed += 1;
          }
        }

        [notCell, remCell].forEach((cell, ci) => {
          cell.font = { size: 9 };
          cell.numFmt = '00';
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
          if (zebraFill) cell.fill = zebraFill;
          cell.border = {
            top: thinSide2,
            bottom: thinSide2,
            left: ci === 0 ? thickSide : thinSide2,
            right: thinSide2
          };
        });
        pctCell.font = { bold: true, size: 9 };
        pctCell.numFmt = '0.00';
        pctCell.alignment = { horizontal: 'center', vertical: 'middle' };
        if (zebraFill) pctCell.fill = zebraFill;
        pctCell.border = {
          top: thinSide2,
          bottom: thinSide2,
          left: thinSide2,
          right: thickSide
        };
      });

      // DEF column (light green)
      const defCell = row.getCell(defCol);
      if (isFilled && inscription) {
        const typedGrade = typedLapso.get(overrideKey(insSub?.id, termId as number));
        const finalGrade = typedGrade ? typedGrade.score : roundFinalGrade(rowTotal);
        // Literal-grade subjects (A, B, C...) print their DEF as a letter, same as the boletin.
        defCell.value = usesLiteralGrades ? numericToLetter(finalGrade, letterGrades) : finalGrade;
        if (!usesLiteralGrades) defCell.numFmt = '00';
        const hasAnyQualification = studentQuals.some((q: any) => evaluationPlans.some((plan: any) => q.evaluationPlanId === plan.id));
        const hasAbsentQualification = studentQuals.some((q: any) => evaluationPlans.some((plan: any) => q.evaluationPlanId === plan.id) && q.isAbsent);
        if (typedGrade) {
          // Typed by hand: the grade stands on its own, no evaluations needed
          if (finalGrade >= 10) finalStats.approved += 1;
          else finalStats.failed += 1;
        } else if (!hasAnyQualification || hasAbsentQualification) {
          finalStats.absent += 1;
          finalStats.failed += 1;
        }
        else if (finalGrade >= 10) finalStats.approved += 1;
        else finalStats.failed += 1;
      }
      defCell.font = { bold: true, size: 9 };
      defCell.alignment = { horizontal: 'center', vertical: 'middle' };
      defCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: LIGHT_GREEN } };
      defCell.border = {
        top: thinSide2,
        bottom: thinSide2,
        left: thickSide,
        right: thickSide
      };

      // Observaciones column
      const obsCell = row.getCell(obsCol);
      if (zebraFill) obsCell.fill = zebraFill;
      obsCell.border = {
        top: thinSide2,
        bottom: thinSide2,
        left: thinSide2,
        right: thickSide
      };

      row.height = 19 * 0.75;  // 19px
    }

    const summaryTotal = inscriptions.length || 1;
    const summaryRows: Array<[number, string, 'approved' | 'failed' | 'absent']> = [
      [firstDataRow + minRows, 'Aprobados:', 'approved'],
      [firstDataRow + minRows + 1, 'Reprobados:', 'failed'],
      [firstDataRow + minRows + 2, 'Inasistentes:', 'absent']
    ];

    summaryRows.forEach(([rowNum, label, key]) => {
      const isLastSummaryRow = key === 'absent';
      const isFirstSummaryRow = key === 'approved';
      const row = sheet.getRow(rowNum);
      // Merge A:D for label, left-aligned and bold
      sheet.mergeCells(`A${rowNum}:D${rowNum}`);
      const labelCell = row.getCell(1);
      labelCell.value = label;
      labelCell.font = { bold: true, size: 9 };
      labelCell.alignment = { horizontal: 'left', vertical: 'middle' };
      labelCell.border = {
        top: isFirstSummaryRow ? thickSide : thinSide2,
        bottom: isLastSummaryRow ? thickSide : thinSide2,
        left: thickSide,
        right: thickSide
      };

      evaluationStats.forEach((stats, idx) => {
        const c1 = firstEvalCol + idx * 3;
        const count = stats[key];
        const percentage = Math.round((count * 100) / summaryTotal);
        const countCell = row.getCell(c1);
        const percentageCell = row.getCell(c1 + 2);
        countCell.value = count;
        percentageCell.value = `${percentage}%`;
        [row.getCell(c1), row.getCell(c1 + 1), percentageCell].forEach((cell, ci) => {
          cell.font = { size: 9 };
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
          cell.border = {
            top: isFirstSummaryRow ? thickSide : thinSide2,
            bottom: isLastSummaryRow ? thickSide : thinSide2,
            left: ci === 0 ? thickSide : thinSide2,
            right: ci === 2 ? thickSide : thinSide2
          };
        });
      });

      const finalCount = finalStats[key];
      const finalPercentage = Math.round((finalCount * 100) / summaryTotal);
      const finalCell = row.getCell(defCol);
      finalCell.value = `${finalPercentage}%`;
      finalCell.font = { size: 9 };
      finalCell.alignment = { horizontal: 'center', vertical: 'middle' };
      finalCell.border = {
        top: isFirstSummaryRow ? thickSide : thinSide2,
        bottom: isLastSummaryRow ? thickSide : thinSide2,
        left: thickSide,
        right: thickSide
      };
      row.getCell(obsCol).border = {
        top: isFirstSummaryRow ? thickSide : thinSide2,
        bottom: isLastSummaryRow ? thickSide : thinSide2,
        left: thinSide2,
        right: thickSide
      };
      row.height = 14 * 0.75;  // 14px
    });

    // Column widths (pixel → character width: px / 7 ≈ char width)
    sheet.getColumn(1).width = 3.3;   // A: 23px
    sheet.getColumn(2).width = 14.7;  // B: 103px
    sheet.getColumn(3).width = 9.4;   // C: 66px
    sheet.getColumn(4).width = 39.3;  // D: 275px
    for (let idx = 0; idx < nEvals; idx++) {
      const c1 = firstEvalCol + idx * 3;
      sheet.getColumn(c1).width = 6;
      sheet.getColumn(c1 + 1).width = 6;
      sheet.getColumn(c1 + 2).width = 7;
    }
    sheet.getColumn(defCol).width = 6;
    sheet.getColumn(obsCol).width = 22;

    sheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
    sheet.pageSetup.horizontalCentered = true;
    sheet.headerFooter.oddFooter = 'Página &P de &N';

    const buffer = await workbook.xlsx.writeBuffer();

    const fileName = isFilled
      ? `planilla-calificaciones-${subject.name.replace(/\s+/g, '_')}.xlsx`
      : `planilla-vacia-calificaciones-${subject.name.replace(/\s+/g, '_')}.xlsx`;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  } catch (error: any) {
    console.error('[exportGradesExcelOficial] Error:', error);
    res.status(500).json({ message: error.message || 'Error al exportar calificaciones' });
  }
};

export const exportGradesExcel = async (req: Request, res: Response) => {
  try {
    const { assignmentId } = req.params;
    const { filled } = req.query;

    const assignment = await TeacherAssignment.findByPk(Number(assignmentId), {
      include: [
        {
          model: PeriodGradeSubject,
          as: 'periodGradeSubject',
          include: [
            { model: Subject, as: 'subject' },
            {
              model: PeriodGrade,
              as: 'periodGrade',
              include: [
                { model: Grade, as: 'grade' },
                { model: SchoolPeriod, as: 'schoolPeriod' }
              ]
            }
          ]
        },
        { model: Section, as: 'section' },
        { model: Person, as: 'teacher' }
      ]
    });

    if (!assignment) return res.status(404).json({ message: 'Asignación no encontrada' });

    const pg = await PeriodGrade.findByPk((assignment as any).periodGradeSubject.periodGradeId);
    if (!pg) return res.status(404).json({ message: 'Estructura no encontrada' });

    const termId = req.query.term ? Number(req.query.term) : null;
    let termName = '';
    if (termId) {
      const term = await Term.findByPk(termId);
      termName = term ? term.getDataValue('name') : '';
    }

    const evaluationPlans = await EvaluationPlan.findAll({
      where: {
        periodGradeSubjectId: assignment.periodGradeSubjectId,
        sectionId: assignment.sectionId,
        ...(termId ? { termId } : {})
      },
      order: [['date', 'ASC']]
    });

    const [institutionName, institutionDeaCode] = await Promise.all([
      Setting.findOne({ where: { key: 'institution_name' } }),
      Setting.findOne({ where: { key: 'institution_dea_code' } })
    ]);
    const instName = institutionName?.getDataValue('value') || '';
    const deaCode = institutionDeaCode?.getDataValue('value') || '';

    // Withdrawn students only appear in the sheet of the term(s) that
    // officially finished before their withdrawal — same cutoff as the
    // grade views. Without a term filter, they are included when they
    // completed at least one lapso of the period.
    const exportLapsoFinishedAt = termId
      ? await TermSectionClosureService.getTermFinishTimestamp(termId, assignment.sectionId, pg.gradeId)
      : await TermSectionClosureService.getEarliestTermFinishTimestamp(pg.schoolPeriodId, assignment.sectionId, pg.gradeId);

    await alignSubjectSections({ schoolPeriodId: pg.schoolPeriodId, gradeId: pg.gradeId, sectionId: assignment.sectionId });

    const inscriptions = await Inscription.findAll({
      where: {
        schoolPeriodId: pg.schoolPeriodId,
        gradeId: pg.gradeId,
        ...(exportLapsoFinishedAt
          ? {
              [Op.or]: [
                { sectionId: assignment.sectionId },
                { withdrawnAt: { [Op.gte]: exportLapsoFinishedAt } },
              ],
            }
          : { sectionId: assignment.sectionId }),
      },
      include: [
        {
          model: Person,
          as: 'student',
          attributes: ['id', 'firstName', 'lastName', 'document', 'documentType']
        },
        {
          model: InscriptionSubject,
          as: 'inscriptionSubjects',
          where: { subjectId: (assignment as any).periodGradeSubject.subjectId, sectionId: assignment.sectionId },
          required: true,
          include: [
            {
              model: Qualification,
              as: 'qualifications',
              include: [{ model: EvaluationPlan, as: 'evaluationPlan' }]
            }
          ]
        }
      ],
      order: [
        [{ model: Person, as: 'student' }, 'lastName', 'ASC'],
        [{ model: Person, as: 'student' }, 'firstName', 'ASC']
      ]
    });

    await filterGroupSubjectRoster(
      inscriptions as any[],
      (assignment as any).periodGradeSubject.subject,
      pg.schoolPeriodId,
      termId,
    );

    // Sort students canonically: document type → document number → lastName → firstName
    sortInscriptions(inscriptions as any[]);

    const subject = (assignment as any).periodGradeSubject.subject;
    const section = (assignment as any).section;
    const grade = (assignment as any).periodGradeSubject.periodGrade.grade;
    const period = (assignment as any).periodGradeSubject.periodGrade.schoolPeriod;

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Calificaciones');

    const totalCols = 3 + evaluationPlans.length + 1;
    const lastCol = sheet.getColumn(totalCols).letter;

    // ── Encabezado institucional ──────────────────────────
    sheet.getCell('A1').value = 'Nombre de la Institución';
    sheet.getCell('A1').font = { bold: true, size: 10 };
    sheet.getCell('A1').alignment = { vertical: 'middle' };
    sheet.mergeCells(`B1:${lastCol}1`);
    const instCell = sheet.getCell('B1');
    instCell.value = instName || 'Sin nombre configurado';
    instCell.font = { bold: true, size: 14 };
    instCell.alignment = { vertical: 'middle' };

    sheet.getCell('A2').value = 'Período Escolar';
    sheet.getCell('A2').font = { bold: true, size: 10 };
    sheet.getCell('A2').alignment = { vertical: 'middle' };
    sheet.mergeCells(`B2:${lastCol}2`);
    const periodCell = sheet.getCell('B2');
    periodCell.value = period.name || '';
    periodCell.font = { size: 11 };
    periodCell.alignment = { vertical: 'middle' };

    // Logo institucional (columna A, junto a docente/asignatura/sección)
    try {
      const uploadDir = path.join(__dirname, '../../public/uploads/images');
      const logoFile = fs.existsSync(path.join(uploadDir, 'institution_logo.png'))
        ? 'institution_logo.png'
        : fs.readdirSync(uploadDir).find((f: string) => f.startsWith('institution_logo'));
      if (logoFile) {
        const ext = logoFile.split('.').pop()?.toLowerCase() as 'jpeg' | 'png' | 'gif' | undefined;
        if (ext) {
          const imageId = workbook.addImage({ filename: path.join(uploadDir, logoFile), extension: ext });
          sheet.addImage(imageId, { tl: { col: 0, row: 2 }, ext: { width: 90, height: 90 } });
        }
      }
    } catch { /* logo opcional */ }

    const teacherName = `${(assignment as any).teacher?.firstName || ''} ${(assignment as any).teacher?.lastName || ''}`.trim();
    sheet.mergeCells(`B3:${lastCol}3`);
    sheet.getCell('B3').value = `Docente: ${teacherName || '—'}`;
    sheet.getCell('B3').font = { size: 11 };
    sheet.mergeCells(`B4:${lastCol}4`);
    sheet.getCell('B4').value = `Asignatura: ${subject.name}`;
    sheet.getCell('B4').font = { size: 11 };
    sheet.mergeCells(`B5:${lastCol}5`);
    sheet.getCell('B5').value = `Sección: ${section.name}   |   Grado: ${grade.name}`;
    sheet.getCell('B5').font = { size: 11 };
    sheet.mergeCells(`B6:${lastCol}6`);
    sheet.getCell('B6').value = `Código DEA: ${deaCode || '—'}   |   Lapso: ${termName || '—'}`;
    sheet.getCell('B6').font = { size: 11 };

    sheet.getColumn(1).width = 24;
    for (let r = 1; r <= 6; r++) {
      sheet.getRow(r).height = 20;
    }

    sheet.getRow(7).values = [];

    // Header row 1 (row 8): text labels + evaluation IDs
    const headerRow1 = sheet.getRow(8);
    headerRow1.getCell(1).value = 'Cédula';
    headerRow1.getCell(2).value = 'Apellidos';
    headerRow1.getCell(3).value = 'Nombres';

    let col = 4;
    evaluationPlans.forEach((plan: any) => {
      headerRow1.getCell(col).value = plan.description;
      col++;
    });
    headerRow1.getCell(col).value = 'Total';

    // Merge name columns across rows 8-9
    sheet.mergeCells('A8:A9');
    sheet.mergeCells('B8:B9');
    sheet.mergeCells('C8:C9');
    // Merge Total column across rows 8-9
    const totalCol = sheet.getColumn(col).letter;
    sheet.mergeCells(`${totalCol}8:${totalCol}9`);

    // Header row 2 (row 9): percentages
    const headerRow2 = sheet.getRow(9);
    col = 4;
    evaluationPlans.forEach((plan: any) => {
      headerRow2.getCell(col).value = `${plan.percentage}%`;
      col++;
    });

    const headerStyle = (row: any) => {
      row.eachCell((cell: any) => {
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E40AF' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
      });
    };
    headerStyle(headerRow1);
    headerStyle(headerRow2);

    // Student rows
    let rowNum = 10;
    const isFilled = filled !== 'false';

    // Build formula parts for Total column
    const totalFormulaParts: string[] = [];
    evaluationPlans.forEach((plan: any, idx: number) => {
      const colLetter = sheet.getColumn(4 + idx).letter;
      const pct = Number(plan.percentage) / 100;
      totalFormulaParts.push(`${colLetter}{row}*${pct}`);
    });

    // Lapso grades typed by hand by Control de Estudios replace the total the evaluations would give.
    const typedLapso = termId
      ? await TermGradeSyncService.loadOverrides(
          (inscriptions as any[]).map(i => i.inscriptionSubjects?.[0]?.id).filter(Boolean),
          { termId },
        )
      : new Map();

    inscriptions.forEach((inscription: any) => {
      const row = sheet.getRow(rowNum);
      row.getCell(1).value = inscription.student?.document || '';
      row.getCell(2).value = inscription.student?.lastName || '';
      row.getCell(3).value = inscription.student?.firstName || '';

      const insSub = inscription.inscriptionSubjects?.[0];
      const studentQuals: any[] = insSub?.qualifications || [];

      let colNum = 4;
      let rowTotal = 0;
      evaluationPlans.forEach((plan: any) => {
        const q = studentQuals.find((sq: any) => sq.evaluationPlanId === plan.id);
        const cell = row.getCell(colNum);
        if (isFilled && q) {
          cell.value = Number(q.score);
          if (!q.isAbsent) {
            const effectiveScore = q.remedialScore != null && Number(q.remedialScore) > 0 ? Number(q.remedialScore) : Number(q.score);
            rowTotal += (effectiveScore * Number(plan.percentage)) / 100;
          }
        }
        cell.alignment = { horizontal: 'center' };
        cell.numFmt = '0.00';
        cell.border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
        colNum++;
      });

      const totalCell = row.getCell(colNum);
      const formula = totalFormulaParts.map(p => p.replace('{row}', String(rowNum))).join('+');
      const typedGrade = typedLapso.get(overrideKey(insSub?.id, termId as number));
      if (isFilled && typedGrade) {
        totalCell.value = typedGrade.score;
      } else if (isFilled) {
        totalCell.value = { formula, result: Math.round(rowTotal * 100) / 100 } as any;
      } else {
        totalCell.value = { formula } as any;
      }
      totalCell.numFmt = '0.00';
      totalCell.font = { bold: true };
      totalCell.alignment = { horizontal: 'center' };
      totalCell.border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };

      // Apply borders to student name columns too
      for (let c = 1; c <= 3; c++) {
        row.getCell(c).border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
      }

      rowNum++;
    });

    // Column widths
    sheet.getColumn(1).width = 24;
    sheet.getColumn(2).width = 25;
    sheet.getColumn(3).width = 25;
    for (let i = 4; i <= 3 + evaluationPlans.length; i++) {
      sheet.getColumn(i).width = 14;
    }
    sheet.getColumn(4 + evaluationPlans.length).width = 10;

    const buffer = await workbook.xlsx.writeBuffer();

    const fileName = isFilled
      ? `calificaciones-${subject.name.replace(/\s+/g, '_')}.xlsx`
      : `plantilla-calificaciones-${subject.name.replace(/\s+/g, '_')}.xlsx`;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  } catch (error: any) {
    console.error('[exportGradesExcel] Error:', error);
    res.status(500).json({ message: error.message || 'Error al exportar calificaciones' });
  }
};

export const getAllAssignments = async (req: Request, res: Response) => {
  try {
    const user = (req.session as any).user;
    if (!user) return res.status(401).json({ message: 'No autorizado' });

    const pagination = parsePagination(req.query as Record<string, unknown>);

    // Allow filtering by a specific schoolPeriodId (for historical read-only views).
    // When not provided, default to the active period.
    const schoolPeriodId = req.query.schoolPeriodId
      ? Number(req.query.schoolPeriodId)
      : undefined;

    const baseInclude: any[] = [
      {
        model: PeriodGradeSubject,
        as: 'periodGradeSubject',
        required: true,
        include: [
          { model: Subject, as: 'subject' },
          {
            model: PeriodGrade,
            as: 'periodGrade',
            required: true,
            include: [
              { model: Grade, as: 'grade' },
              {
                model: SchoolPeriod,
                as: 'schoolPeriod',
                required: true,
                where: schoolPeriodId
                  ? { id: schoolPeriodId }
                  : { status: 'activo' }
              }
            ]
          }
        ]
      },
      { model: Section, as: 'section', required: true, where: { isMateriaPendiente: false } },
      { model: Person, as: 'teacher' }
    ];

    const order: any[] = [
      [{ model: PeriodGradeSubject, as: 'periodGradeSubject' },
       { model: PeriodGrade, as: 'periodGrade' },
       { model: Grade, as: 'grade' }, 'id', 'ASC'],
      [{ model: Section, as: 'section' }, 'name', 'ASC'],
      [{ model: PeriodGradeSubject, as: 'periodGradeSubject' }, 'order', 'ASC']
    ];

    if (!pagination.isPaginated) {
      const assignments = await TeacherAssignment.findAll({ include: baseInclude, order });
      return res.json(assignments);
    }

    // Paginated: IDs first, then hydrate.
    const idRows = await TeacherAssignment.findAll({
      include: baseInclude,
      attributes: ['id'],
      order,
      limit: pagination.limit,
      offset: pagination.offset,
      subQuery: false,
      raw: true,
    });
    const ids = idRows.map((r: any) => r.id);

    const total = await TeacherAssignment.count({
      include: baseInclude,
      distinct: true,
      col: 'id',
    }) as unknown as number;

    let assignments: TeacherAssignment[] = [];
    if (ids.length > 0) {
      assignments = await TeacherAssignment.findAll({
        where: { id: { [Op.in]: ids } },
        include: baseInclude,
        order: [literal(fieldExpr(quoteQualified('TeacherAssignment', 'id'), ids.map(String)))],
      });
    }

    return res.json(buildPaginatedResponse(assignments, total, pagination));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Error al obtener asignaciones' });
  }
};

export const getQualificationAudits = async (req: Request, res: Response) => {
  try {
    const { assignmentId } = req.params;

    const assignment = await TeacherAssignment.findByPk(Number(assignmentId), {
      include: [{
        model: PeriodGradeSubject,
        as: 'periodGradeSubject',
        include: [{ model: Subject, as: 'subject' }]
      }]
    });

    if (!assignment) return res.status(404).json({ message: 'Asignación no encontrada' });

    const plans = await EvaluationPlan.findAll({
      where: {
        periodGradeSubjectId: assignment.periodGradeSubjectId,
        sectionId: assignment.sectionId
      },
      attributes: ['id']
    });

    const planIds = plans.map(p => p.id);
    if (planIds.length === 0) return res.json([]);

    // Get qualifications for these plans to obtain qualification IDs
    const qualifications = await Qualification.findAll({
      where: { evaluationPlanId: { [Op.in]: planIds } },
      attributes: ['id'],
      include: [
        { model: EvaluationPlan, as: 'evaluationPlan', attributes: ['id', 'description', 'percentage'] },
        {
          model: InscriptionSubject,
          as: 'inscriptionSubject',
          include: [
            { model: Subject, as: 'subject', attributes: ['id', 'name'] },
            {
              model: Inscription,
              as: 'inscription',
              attributes: ['id'],
              include: [
                { model: Person, as: 'student', attributes: ['id', 'firstName', 'lastName', 'document'] }
              ]
            }
          ]
        }
      ]
    });

    const qualificationIds = qualifications.map(q => q.id);
    if (qualificationIds.length === 0) return res.json([]);

    // Query GradeChangeLog (unified audit) instead of legacy QualificationAudit
    const audits = await GradeChangeLog.findAll({
      where: {
        entityType: 'qualification',
        entityId: { [Op.in]: qualificationIds },
      },
      include: [
        { model: User, as: 'editor', attributes: ['id', 'username'],
          include: [{ model: Person, as: 'person', attributes: ['id', 'firstName', 'lastName'] }]
        }
      ],
      order: [['editedAt', 'DESC']],
      limit: 200
    });

    // Build qualification map for joining
    const qualMap = new Map<number, any>();
    for (const q of qualifications) {
      qualMap.set(q.id, q.toJSON());
    }

    // Join audit with qualification data
    const result = audits.map(a => {
      const aJson = a.toJSON() as any;
      return {
        ...aJson,
        qualification: qualMap.get(aJson.entityId) || null,
      };
    });

    res.json(result);
  } catch (error: any) {
    console.error('[getQualificationAudits] Error:', error);
    res.status(500).json({ message: 'Error al obtener auditoría' });
  }
};

export const getAllQualificationAudits = async (_req: Request, res: Response) => {
  try {
    // Query GradeChangeLog (unified audit) instead of legacy QualificationAudit
    const audits = await GradeChangeLog.findAll({
      where: { entityType: 'qualification' },
      include: [
        { model: User, as: 'editor', attributes: ['id', 'username'],
          include: [{ model: Person, as: 'person', attributes: ['id', 'firstName', 'lastName'] }]
        }
      ],
      order: [['editedAt', 'DESC']],
      limit: 200
    });

    // Get all unique qualification IDs from audits
    const qualificationIds = [...new Set(audits.map(a => (a as any).entityId))];
    if (qualificationIds.length === 0) return res.json([]);

    // Batch query qualifications with nested data for joining
    const qualifications = await Qualification.findAll({
      where: { id: { [Op.in]: qualificationIds } },
      include: [
        {
          model: EvaluationPlan,
          as: 'evaluationPlan',
          attributes: ['id', 'description', 'percentage'],
        },
        {
          model: InscriptionSubject,
          as: 'inscriptionSubject',
          include: [
            { model: Subject, as: 'subject', attributes: ['id', 'name'] },
            {
              model: Inscription,
              as: 'inscription',
              attributes: ['id', 'schoolPeriodId', 'gradeId'],
              include: [
                { model: Person, as: 'student', attributes: ['id', 'firstName', 'lastName', 'document'] },
                { model: Grade, as: 'grade', attributes: ['id', 'name'] },
                { model: SchoolPeriod, as: 'period', attributes: ['id', 'name'] },
              ]
            }
          ]
        }
      ]
    });

    // Build qualification map for joining
    const qualMap = new Map<number, any>();
    for (const q of qualifications) {
      qualMap.set(q.id, q.toJSON());
    }

    // Join audit with qualification data
    const result = audits.map(a => {
      const aJson = a.toJSON() as any;
      return {
        ...aJson,
        qualification: qualMap.get(aJson.entityId) || null,
      };
    });

    res.json(result);
  } catch (error: any) {
    console.error('[getAllQualificationAudits] Error:', error);
    res.status(500).json({ message: 'Error al obtener auditoría' });
  }
};

export const copyEvaluationPlan = async (req: Request, res: Response) => {
  try {
    const { sourcePeriodGradeSubjectId, sourceSectionId, termId } = req.body;
    // Legacy single-target shape is still accepted: targetPeriodGradeSubjectId
    // + targetSectionIds. The newer `targets` array allows several
    // PeriodGradeSubjects (cross-grade copies of group subjects).
    const rawTargets: any[] = Array.isArray(req.body.targets) && req.body.targets.length > 0
      ? req.body.targets
      : [{ periodGradeSubjectId: req.body.targetPeriodGradeSubjectId, sectionIds: req.body.targetSectionIds }];

    const targets = rawTargets
      .map((t) => ({
        periodGradeSubjectId: Number(t?.periodGradeSubjectId),
        sectionIds: (Array.isArray(t?.sectionIds) ? t.sectionIds : []).map(Number).filter(Number.isInteger),
      }))
      .filter((t) => Number.isInteger(t.periodGradeSubjectId) && t.sectionIds.length > 0);

    if (!sourcePeriodGradeSubjectId || !sourceSectionId || targets.length === 0 || !termId) {
      return res.status(400).json({ message: 'Faltan parámetros requeridos' });
    }

    // Check term is not blocked for any of the target sections
    const term = await Term.findByPk(termId);
    if (!term) {
      return res.status(404).json({ message: 'Lapso no encontrado' });
    }
    // grade_lock_mode hook point: also block when outside term.openDate/closeDate.
    if (term.isBlocked) {
      return res.status(403).json({ message: 'El lapso está bloqueado' });
    }

    const sourcePgs = await PeriodGradeSubject.findByPk(Number(sourcePeriodGradeSubjectId), {
      attributes: ['id', 'periodGradeId', 'subjectId'],
      include: [{ model: Subject, as: 'subject', attributes: ['id', 'subjectGroupId'] }],
    });
    if (!sourcePgs) {
      return res.status(404).json({ message: 'PeriodGradeSubject origen no encontrado' });
    }
    const sourcePg = await PeriodGrade.findByPk(sourcePgs.periodGradeId, { attributes: ['id', 'gradeId', 'schoolPeriodId'] });
    if (!sourcePg) {
      return res.status(404).json({ message: 'PeriodGrade no encontrado' });
    }

    const user = (req.session as any)?.user;
    const roles: string[] = user?.roles || [];
    const isStaff = roles.some((r: string) => ['Master', 'Administrador', 'Director', 'Control de Estudios'].includes(r));

    const sourceTeacherId = await resolveContentTeacherId(Number(sourcePeriodGradeSubjectId), Number(sourceSectionId));
    if (!isStaff && sourceTeacherId !== user?.personId) {
      return res.status(403).json({ message: 'Solo puedes copiar planes de tus propias asignaciones' });
    }

    // Resolve each target PeriodGradeSubject once and validate cross-grade rules
    interface TargetGroup {
      periodGradeSubjectId: number;
      sectionIds: number[];
      gradeId: number;
      crossGrade: boolean;
    }
    const targetGroups: TargetGroup[] = [];
    for (const target of targets) {
      const targetPgs = await PeriodGradeSubject.findByPk(target.periodGradeSubjectId, {
        attributes: ['id', 'periodGradeId', 'subjectId'],
      });
      if (!targetPgs) {
        return res.status(404).json({ message: 'PeriodGradeSubject no encontrado' });
      }
      const targetPg = await PeriodGrade.findByPk(targetPgs.periodGradeId, { attributes: ['id', 'gradeId', 'schoolPeriodId'] });
      if (!targetPg) {
        return res.status(404).json({ message: 'PeriodGrade no encontrado' });
      }
      const crossGrade = Number(targetPgs.id) !== Number(sourcePgs.id);
      if (crossGrade) {
        if (Number(targetPgs.subjectId) !== Number(sourcePgs.subjectId)) {
          return res.status(400).json({ message: 'Solo se puede copiar el plan a la misma materia en otro grado' });
        }
        if ((sourcePgs as any).subject?.subjectGroupId == null) {
          return res.status(400).json({ message: 'La copia entre grados solo está disponible para materias de grupo' });
        }
        if (Number(targetPg.schoolPeriodId) !== Number(sourcePg.schoolPeriodId)) {
          return res.status(400).json({ message: 'Solo se puede copiar dentro del mismo período escolar' });
        }
      }
      for (const secId of target.sectionIds) {
        const isClosed = await TermSectionClosureService.isSectionClosed(Number(termId), secId, targetPg.gradeId);
        if (isClosed) {
          return res.status(403).json({ message: `El lapso está cerrado para la sección ${secId}` });
        }
        if (!isStaff) {
          const targetTeacherId = await resolveContentTeacherId(target.periodGradeSubjectId, secId);
          if (targetTeacherId !== user?.personId) {
            return res.status(403).json({ message: 'Solo puedes copiar planes a tus propias asignaciones' });
          }
        }
      }
      targetGroups.push({
        periodGradeSubjectId: target.periodGradeSubjectId,
        sectionIds: target.sectionIds,
        gradeId: targetPg.gradeId,
        crossGrade,
      });
    }

    // Get source plan items with criteria and indicators
    const sourceItems = await EvaluationPlan.findAll({
      where: { periodGradeSubjectId: sourcePeriodGradeSubjectId, sectionId: sourceSectionId, termId },
      include: [
        { model: EvaluationCriteria, as: 'criteria', include: [{ model: EvaluationIndicator, as: 'indicators' }] },
      ],
      order: [['id', 'ASC']],
    });

    if (sourceItems.length === 0) {
      return res.status(400).json({ message: 'No hay evaluaciones en la sección origen para copiar' });
    }

    const t = await sequelize.transaction();
    try {
      const results: { periodGradeSubjectId: number; sectionId: number; created: number; skipped: number }[] = [];
      // Thematic remap per (targetPgs, targetTeacher): content is per teacher.
      const thematicMaps = new Map<string, ThematicIdMaps>();

      for (const group of targetGroups) {
        for (const targetSectionId of group.sectionIds) {
          const targetTeacherId = await resolveContentTeacherId(group.periodGradeSubjectId, targetSectionId);
          let componentIdMap: Map<number, number> | null = null;
          let contentIdMap: Map<number, number> | null = null;
          if (!group.crossGrade) {
            // Same pgs: ids stay valid only when the same teacher owns both ends.
            if (sourceTeacherId !== null && sourceTeacherId === targetTeacherId) {
              componentIdMap = new Map();
              contentIdMap = new Map();
            }
          } else if (sourceTeacherId !== null && targetTeacherId !== null) {
            const key = `${group.periodGradeSubjectId}:${targetTeacherId}`;
            let maps = thematicMaps.get(key);
            if (!maps) {
              maps = await mapThematicIdsByTitle(
                Number(sourcePeriodGradeSubjectId),
                group.periodGradeSubjectId,
                Number(termId),
                sourceTeacherId,
                targetTeacherId,
                t,
              );
              thematicMaps.set(key, maps);
            }
            componentIdMap = maps.componentIdMap;
            contentIdMap = maps.contentIdMap;
          }
          // Check if target already has plan items
          const existingCount = await EvaluationPlan.count({
            where: { periodGradeSubjectId: group.periodGradeSubjectId, sectionId: targetSectionId, termId },
            transaction: t,
          });

          if (existingCount > 0) {
            results.push({ periodGradeSubjectId: group.periodGradeSubjectId, sectionId: targetSectionId, created: 0, skipped: existingCount });
            continue;
          }

          let created = 0;
          for (const item of sourceItems) {
            let thematicComponentId: number | null = null;
            let thematicContentIds: number[] | null = null;
            if (componentIdMap && contentIdMap) {
              if (group.crossGrade) {
                thematicComponentId = item.thematicComponentId != null
                  ? (componentIdMap.get(item.thematicComponentId) ?? null)
                  : null;
                const mapped = (Array.isArray(item.thematicContentIds) ? item.thematicContentIds : [])
                  .map((id: number) => contentIdMap!.get(id))
                  .filter((id): id is number => id !== undefined);
                thematicContentIds = mapped.length > 0 ? mapped : null;
              } else {
                thematicComponentId = item.thematicComponentId ?? null;
                thematicContentIds = item.thematicContentIds ?? null;
              }
            }
            const newItem = await EvaluationPlan.create({
              periodGradeSubjectId: group.periodGradeSubjectId,
              sectionId: targetSectionId,
              termId,
              description: item.description,
              percentage: item.percentage,
              date: item.date,
              thematicComponentId,
              thematicContentIds,
              evaluationType: item.evaluationType,
              tecnicaId: item.tecnicaId,
              instrumentoId: item.instrumentoId,
              estrategiaId: item.estrategiaId,
              shortDescription: item.shortDescription,
            }, { transaction: t });

            // Copy criteria and indicators
            const itemWithCriteria = item as any;
            if (itemWithCriteria.criteria && itemWithCriteria.criteria.length > 0) {
              for (const c of itemWithCriteria.criteria) {
                const criterion = await EvaluationCriteria.create({
                  evaluationPlanId: newItem.id,
                  name: c.name,
                  points: c.points,
                }, { transaction: t });
                if (c.indicators && c.indicators.length > 0) {
                  await EvaluationIndicator.bulkCreate(
                    c.indicators.map((ind: any) => ({
                      evaluationCriteriaId: criterion.id,
                      name: ind.name,
                      points: ind.points,
                    })),
                    { transaction: t }
                  );
                }
              }
            }
            created++;
          }
          results.push({ periodGradeSubjectId: group.periodGradeSubjectId, sectionId: targetSectionId, created, skipped: 0 });
        }
      }

      await t.commit();
      res.json({ message: 'Plan copiado correctamente', results });
    } catch (error) {
      await t.rollback();
      throw error;
    }
  } catch (error: any) {
    console.error('[copyEvaluationPlan] Error:', error);
    res.status(500).json({ message: error.message || 'Error al copiar el plan de evaluación' });
  }
};

/**
 * Recalculate all term grades and final grades for a school period.
 * This is needed after fixing rounding bugs so that stored values match
 * the corrected calculation.
 *
 * POST /api/evaluation/recalculate/:schoolPeriodId
 * Roles: Master, Administrador, Control de Estudios
 */
export const recalculatePeriodGrades = async (req: Request, res: Response) => {
  try {
    const schoolPeriodId = Number(req.params.schoolPeriodId);
    if (!schoolPeriodId) {
      return res.status(400).json({ message: 'schoolPeriodId es requerido' });
    }

    // Find all inscription subjects for this period
    const inscriptions = await Inscription.findAll({
      where: { schoolPeriodId },
      attributes: ['id'],
    });

    let synced = 0;
    for (const insc of inscriptions) {
      const insSubs = await InscriptionSubject.findAll({
        where: { inscriptionId: insc.id },
        attributes: ['id'],
      });
      for (const is of insSubs) {
        await TermGradeSyncService.syncForInscriptionSubject(is.id);
        synced++;
      }
    }

    res.json({
      message: 'Notas recalculadas correctamente',
      inscriptions: inscriptions.length,
      inscriptionSubjects: synced,
    });
  } catch (error: any) {
    console.error('[recalculatePeriodGrades] Error:', error);
    res.status(500).json({ message: error.message || 'Error al recalcular notas' });
  }
};

// ============================================================
// Qualification edit request (timer-locked grade permission flow)
// ============================================================

export const createQualificationEditRequest = async (req: Request, res: Response) => {
  try {
    const user = (req.session as any).user;
    if (!user) return res.status(401).json({ message: 'No autorizado' });

    const { qualificationId, justification, currentScore, requestedScore } = req.body;
    if (!qualificationId) return res.status(400).json({ message: 'Se requiere qualificationId' });
    if (!justification || !justification.trim()) return res.status(400).json({ message: 'La justificación es obligatoria' });

    const qualification = await Qualification.findByPk(Number(qualificationId));
    if (!qualification) return res.status(404).json({ message: 'Calificación no encontrada' });

    // Defense in depth: no edit requests for blocked terms or completed councils.
    // The longpress UI should already hide the option; this is the server-side guard.
    // isSectionReadOnly covers: term blocked ∪ section closure ∪ council done.
    if (qualification.termId && qualification.sectionId) {
      const sectionReadOnly = await TermSectionClosureService.isSectionReadOnly(
        qualification.termId,
        qualification.sectionId,
        qualification.gradeId ?? undefined,
      );
      if (sectionReadOnly) {
        return res.status(403).json({ message: 'El lapso está bloqueado o el consejo de curso está completado; no se pueden solicitar ediciones' });
      }
    }

    // Check there is no pending request already for this qualification
    const existing = await QualificationEditRequest.findOne({
      where: { qualificationId: Number(qualificationId), status: 'pending' },
    });
    if (existing) return res.status(409).json({ message: 'Ya existe una solicitud pendiente para esta calificación' });

    const request = await QualificationEditRequest.create({
      qualificationId: Number(qualificationId),
      requestedBy: user.id,
      justification: justification.trim(),
      currentScore: currentScore != null ? Number(currentScore) : null,
      requestedScore: requestedScore != null ? Number(requestedScore) : null,
      status: 'pending',
    });

    return res.status(201).json(request);
  } catch (error: any) {
    console.error('[createQualificationEditRequest] Error:', error);
    return res.status(500).json({ message: 'Error al crear solicitud' });
  }
};

export const getPendingQualificationEditRequestCount = async (_req: Request, res: Response) => {
  try {
    const count = await QualificationEditRequest.count({
      where: { status: 'pending' },
    });
    return res.json({ count });
  } catch (error: any) {
    console.error('[getPendingQualificationEditRequestCount] Error:', error);
    return res.status(500).json({ message: 'Error al contar solicitudes' });
  }
};

export const getPendingQualificationEditRequests = async (_req: Request, res: Response) => {
  try {
    const requests = await QualificationEditRequest.findAll({
      where: { status: 'pending' },
      include: [
        {
          model: Qualification,
          as: 'qualification',
          include: [
            { model: EvaluationPlan, as: 'evaluationPlan', attributes: ['id', 'description', 'percentage'] },
            {
              model: InscriptionSubject,
              as: 'inscriptionSubject',
              include: [
                { model: Subject, as: 'subject', attributes: ['id', 'name'] },
                {
                  model: Inscription,
                  as: 'inscription',
                  attributes: ['id'],
                  include: [
                    { model: Person, as: 'student', attributes: ['id', 'firstName', 'lastName', 'document'] },
                    { model: Grade, as: 'grade', attributes: ['id', 'name'] },
                    { model: Section, as: 'section', attributes: ['id', 'name'] },
                  ],
                },
              ],
            },
          ],
        },
        {
          model: User,
          as: 'requester',
          attributes: ['id', 'username'],
          include: [{ model: Person, as: 'person', attributes: ['id', 'firstName', 'lastName'] }],
        },
      ],
      order: [['createdAt', 'ASC']],
    });

    return res.json(requests);
  } catch (error: any) {
    console.error('[getPendingQualificationEditRequests] Error:', error);
    return res.status(500).json({ message: 'Error al obtener solicitudes' });
  }
};

export const reviewQualificationEditRequest = async (req: Request, res: Response) => {
  try {
    const user = (req.session as any).user;
    if (!user) return res.status(401).json({ message: 'No autorizado' });

    const userRoles: string[] = user.roles || [];
    if (!userRoles.includes('Control de Estudios') && !userRoles.includes('Master') && !userRoles.includes('Administrador')) {
      return res.status(403).json({ message: 'No tiene permisos para revisar solicitudes' });
    }

    const { id } = req.params;
    const { action, reviewNote } = req.body; // action: 'approve' | 'reject'

    if (action !== 'approve' && action !== 'reject') {
      return res.status(400).json({ message: 'Acción inválida. Use approve o reject' });
    }

    const request = await QualificationEditRequest.findByPk(Number(id));
    if (!request) return res.status(404).json({ message: 'Solicitud no encontrada' });
    if (request.status !== 'pending') return res.status(400).json({ message: 'La solicitud ya fue revisada' });

    // Revalidate at review time: the term may have been blocked or the council
    // completed AFTER the request was created. Read-only sections cannot be
    // edited even via an approved request.
    if (action === 'approve') {
      const targetQualification = await Qualification.findByPk(request.qualificationId);
      if (targetQualification && targetQualification.termId && targetQualification.sectionId) {
        const sectionReadOnly = await TermSectionClosureService.isSectionReadOnly(
          targetQualification.termId,
          targetQualification.sectionId,
          targetQualification.gradeId ?? undefined,
        );
        if (sectionReadOnly) {
          const rejectedAt = new Date();
          await request.update({
            status: 'rejected',
            reviewedBy: user.id,
            reviewedAt: rejectedAt,
            reviewNote: reviewNote || 'Rechazada automáticamente: el lapso está bloqueado o el consejo de curso está completado',
          });
          return res.status(409).json({ message: 'El lapso está bloqueado o el consejo de curso está completado; la solicitud fue rechazada automáticamente' });
        }
      }
    }

    const now = new Date();
    await request.update({
      status: action === 'approve' ? 'approved' : 'rejected',
      reviewedBy: user.id,
      reviewedAt: now,
      reviewNote: reviewNote || null,
      grantedAt: action === 'approve' ? now : null,
    });

    // If approved, apply the requested score change and reset the timer
    if (action === 'approve') {
      const qualification = await Qualification.findByPk(request.qualificationId);
      if (qualification) {
        const wasAbsent = !!qualification.isAbsent;
        const previousScore = wasAbsent ? null : (Number(qualification.score) || 0);
        const newScore = request.requestedScore != null ? Number(request.requestedScore) : (previousScore ?? 0);

        // Apply the grade change if a requestedScore was provided and differs from current state
        // (also applies when the qualification was absent/NP, even if the numeric score matches)
        const scoreChanged = request.requestedScore != null && (wasAbsent || newScore !== previousScore);
        if (scoreChanged) {
          // Apply the grade change WITHOUT resetting the timer.
          // The grade was already locked; Control de Estudios approved the change,
          // so it should remain locked (teacher cannot freely edit again).
          await qualification.update({
            score: newScore,
            isAbsent: false,
          });

          // Log the change to GradeChangeLog
          try {
            await logGradeChange({
              entityType: 'qualification',
              entityId: qualification.id,
              previousScore,
              newScore,
              previousStatus: wasAbsent ? 'NP' : null,
              newStatus: null,
              editedBy: user.id,
              editorRole: userRoles.includes('Control de Estudios') ? 'Control de Estudios' : (userRoles[0] || null),
              reason: `Cambio solicitado por el profesor${request.justification ? `: ${request.justification}` : ''}`,
              metadata: {
                editRequestId: request.id,
                reviewedBy: user.id,
                reviewNote: reviewNote || null,
                requesterId: request.requestedBy,
              },
            });
          } catch (logErr) {
            console.error('[reviewQualificationEditRequest] logGradeChange error:', logErr);
          }
        } else {
          // No score change requested, just reset the timer
          await qualification.update({
            scoreSetAt: now,
            remedialScoreSetAt: now,
          });
        }
      }
    }

    return res.json(request);
  } catch (error: any) {
    console.error('[reviewQualificationEditRequest] Error:', error);
    return res.status(500).json({ message: 'Error al revisar solicitud' });
  }
};

export const resetQualificationTimer = async (req: Request, res: Response) => {
  try {
    const user = (req.session as any).user;
    if (!user) return res.status(401).json({ message: 'No autorizado' });

    const userRoles: string[] = user.roles || [];
    if (!userRoles.includes('Control de Estudios') && !userRoles.includes('Master') && !userRoles.includes('Administrador')) {
      return res.status(403).json({ message: 'No tiene permisos para resetear timers' });
    }

    const { qualificationIds, field } = req.body; // field: 'score' | 'remedial' | 'both' (default 'both')
    if (!Array.isArray(qualificationIds) || qualificationIds.length === 0) {
      return res.status(400).json({ message: 'Se requiere un arreglo de qualificationIds' });
    }

    const targetField = field || 'both';

    // Read-only sections (blocked term / section closure / council done) must not
    // get their timers reset — that would re-enable editing on final grades.
    const targetQualifications = await Qualification.findAll({
      where: { id: { [Op.in]: qualificationIds.map(Number) } },
      attributes: ['id', 'termId', 'sectionId', 'gradeId'],
    });
    for (const q of targetQualifications) {
      if (q.termId && q.sectionId) {
        const sectionReadOnly = await TermSectionClosureService.isSectionReadOnly(
          q.termId,
          q.sectionId,
          q.gradeId ?? undefined,
        );
        if (sectionReadOnly) {
          return res.status(403).json({ message: 'El lapso está bloqueado o el consejo de curso está completado; no se pueden resetear timers' });
        }
      }
    }

    const now = new Date();
    const updateData: any = {};
    if (targetField === 'score' || targetField === 'both') updateData.scoreSetAt = now;
    if (targetField === 'remedial' || targetField === 'both') updateData.remedialScoreSetAt = now;

    const [updated] = await Qualification.update(updateData, {
      where: { id: { [Op.in]: qualificationIds.map(Number) } },
    });

    return res.json({ message: 'Timer reseteado correctamente', updated });
  } catch (error: any) {
    console.error('[resetQualificationTimer] Error:', error);
    return res.status(500).json({ message: 'Error al resetear timer' });
  }
};
