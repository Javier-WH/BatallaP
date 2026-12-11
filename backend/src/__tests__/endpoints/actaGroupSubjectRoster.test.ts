import request from 'supertest';
import ExcelJS from 'exceljs';
import app from '@/app';
import {
  EvaluationPlan,
  InscriptionGroupTermChoice,
  InscriptionSubject,
  PeriodGradeSubject,
  PersonRole,
  Qualification,
  SubjectGroup,
  TeacherAssignment,
} from '@/models/index';
import {
  createTestUser, createTestRole, createAcademicStructure, createTestInscription, createTestTerm, createTestSubject,
} from '../helpers/testData';

/**
 * Acta de Notas roster of a group subject: students are enrolled in EVERY subject
 * of the group but take only one per lapso. The acta must list the same students
 * the grade view shows — only those whose resolved subject for the exported term
 * is this one — and never the ones who chose another subject of the group.
 */
describe('Acta de Notas — group subject roster matches the grade view', () => {
  let agent: any;
  let structure: any;
  let term: any;
  let group: any;
  let subjX: any;
  let subjY: any;
  let pgsX: any;
  let assignmentX: any;

  const enrollBoth = async (name: string, pick: 'X' | 'Y' | null) => {
    const { person } = await createTestUser({ username: `ags-${name}`, firstName: name, lastName: 'Prueba' });
    const { period, grade, section } = structure;
    const inscription = await createTestInscription(person.id, period.id, grade.id, section.id);
    for (const subjectId of [subjX.id, subjY.id]) {
      await InscriptionSubject.create({
        inscriptionId: inscription.id, subjectId, schoolPeriodId: period.id, gradeId: grade.id, sectionId: section.id,
      });
    }
    if (pick) {
      await InscriptionGroupTermChoice.create({
        inscriptionId: inscription.id, subjectGroupId: group.id, termId: term.id,
        subjectId: pick === 'X' ? subjX.id : subjY.id,
      } as any);
    }
    return inscription;
  };

  const actaNames = async (assignmentId: number) => {
    const res = await agent
      .get(`/api/evaluation/export-grades-oficial/${assignmentId}`)
      .query({ filled: '1', term: term.id })
      .buffer(true)
      .parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks) as any));
      })
      .expect(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body as any);
    const names: string[] = [];
    workbook.worksheets[0].eachRow(row => {
      const name = String(row.getCell(3).value ?? '');
      if (name.startsWith('PRUEBA')) names.push(name);
    });
    return names;
  };

  beforeEach(async () => {
    agent = request.agent(app);
    const { person } = await createTestUser({ username: 'ags-teacher' });
    await PersonRole.create({ personId: person.id, roleId: (await createTestRole('Profesor')).id });
    await agent.post('/api/auth/login').send({ username: 'ags-teacher', password: 'password123' });

    structure = await createAcademicStructure();
    term = await createTestTerm(structure.period.id, { name: 'Primer Lapso', order: 1, isActive: true });

    group = await SubjectGroup.create({ name: 'Grupo técnico' } as any);
    subjX = await createTestSubject({ name: 'Artes Gráficas' });
    subjY = await createTestSubject({ name: 'Agrupación de Desfiles' });
    await subjX.update({ subjectGroupId: group.id } as any);
    await subjY.update({ subjectGroupId: group.id } as any);
    pgsX = await PeriodGradeSubject.create({ periodGradeId: structure.periodGrade.id, subjectId: subjX.id });
    const pgsY = await PeriodGradeSubject.create({ periodGradeId: structure.periodGrade.id, subjectId: subjY.id });
    assignmentX = await TeacherAssignment.create({
      teacherId: person.id, periodGradeSubjectId: pgsX.id, sectionId: structure.section.id,
    });
    await TeacherAssignment.create({
      teacherId: person.id, periodGradeSubjectId: pgsY.id, sectionId: structure.section.id,
    });
    await EvaluationPlan.create({
      periodGradeSubjectId: pgsX.id, sectionId: structure.section.id, termId: term.id,
      description: 'Examen', percentage: 100, date: new Date('2025-09-15'),
    });
  });

  it('excludes students who chose another subject of the group that lapso', async () => {
    await enrollBoth('ELIGIOX', 'X');
    await enrollBoth('ELIGIOY', 'Y');
    const names = await actaNames(assignmentX.id);
    expect(names.some(n => n.includes('ELIGIOX'))).toBe(true);
    expect(names.some(n => n.includes('ELIGIOY'))).toBe(false);
  });

  it('matches the grade view roster exactly', async () => {
    await enrollBoth('VISTA1', 'X');
    await enrollBoth('VISTA2', 'Y');
    await enrollBoth('VISTA3', 'X');

    const viewRes = await agent
      .get(`/api/evaluation/students/${assignmentX.id}`)
      .query({ termId: term.id })
      .expect(200);
    const viewNames: string[] = (viewRes.body as any[])
      .map((row: any) => `${row.student?.lastName ?? ''} ${row.student?.firstName ?? ''}`.trim().toUpperCase())
      .filter(n => n.startsWith('PRUEBA'))
      .sort();

    const names = (await actaNames(assignmentX.id)).sort();
    expect(names).toEqual(viewNames);
    expect(viewNames.length).toBe(2);
  });

  it('without a term filter resolves through the active lapso', async () => {
    await enrollBoth('SINTERMINE', 'X');
    await enrollBoth('SINTERMOTRO', 'Y');
    const res = await agent
      .get(`/api/evaluation/export-grades-oficial/${assignmentX.id}`)
      .query({ filled: '1' })
      .buffer(true)
      .parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks) as any));
      })
      .expect(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body as any);
    const names: string[] = [];
    workbook.worksheets[0].eachRow(row => {
      const name = String(row.getCell(3).value ?? '');
      if (name.startsWith('PRUEBA')) names.push(name);
    });
    expect(names.some(n => n.includes('SINTERMINE'))).toBe(true);
    expect(names.some(n => n.includes('SINTERMOTRO'))).toBe(false);
  });

  it('a student with marks but no choice row still appears in the subject he actually took', async () => {
    // Legacy data: no choice rows exist. The enrollment holding qualifications is the one he took.
    const inscription = await enrollBoth('LEGADO', null);
    const insSubX = await InscriptionSubject.findOne({
      where: { inscriptionId: inscription.id, subjectId: subjX.id },
    });
    const evalPlan = await EvaluationPlan.findOne({ where: { periodGradeSubjectId: pgsX.id } });
    await Qualification.create({ evaluationPlanId: evalPlan!.id, inscriptionSubjectId: insSubX!.id, score: 15 } as any);

    const names = await actaNames(assignmentX.id);
    expect(names.some(n => n.includes('LEGADO'))).toBe(true);
  });
});
