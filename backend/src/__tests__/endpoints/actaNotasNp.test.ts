import request from 'supertest';
import ExcelJS from 'exceljs';
import app from '@/app';
import {
  PersonRole, EvaluationPlan, Qualification, InscriptionSubject, TeacherAssignment, Setting,
} from '@/models/index';
import {
  createTestUser, createTestRole, createAcademicStructure, createTestInscription, createTestTerm,
} from '../helpers/testData';

/**
 * Acta de Notas (export-grades-oficial): the official sheet only carries numeric grades
 * (01-20). A qualification marked NP (absent — what the system stores when the teacher
 * types 0) must print as 01, never as the letters "NP", while its weighting still counts
 * zero, matching the system's lapso calculation.
 */
describe('Acta de Notas — NP prints as 01', () => {
  let agent: any;
  let setup: any;

  beforeEach(async () => {
    agent = request.agent(app);
    const { person } = await createTestUser({ username: 'np_teacher' });
    const teacherRole = await createTestRole('Profesor');
    await PersonRole.create({ personId: person.id, roleId: teacherRole.id });
    await agent.post('/api/auth/login').send({ username: 'np_teacher', password: 'password123' });

    const structure = await createAcademicStructure();
    const term = await createTestTerm(structure.period.id, { name: 'Primer Lapso', order: 1 });
    const assignment = await TeacherAssignment.create({
      teacherId: person.id,
      periodGradeSubjectId: structure.periodGradeSubject.id,
      sectionId: structure.section.id,
    });

    const { person: studentPerson } = await createTestUser({ username: 'np_student', firstName: 'Ausente', lastName: 'Prueba' });
    const inscription = await createTestInscription(studentPerson.id, structure.period.id, structure.grade.id, structure.section.id);
    const insSub = await InscriptionSubject.create({
      inscriptionId: inscription.id,
      subjectId: structure.subject.id,
      schoolPeriodId: structure.period.id,
      gradeId: structure.grade.id,
      sectionId: structure.section.id,
    });
    const evalPlan = await EvaluationPlan.create({
      periodGradeSubjectId: structure.periodGradeSubject.id,
      sectionId: structure.section.id,
      termId: term.id,
      description: 'Examen 1',
      percentage: 100,
      date: new Date('2025-09-15'),
    });
    setup = { structure, term, assignment, inscription, insSub, evalPlan };
  });

  const downloadActa = async () => {
    const res = await agent
      .get(`/api/evaluation/export-grades-oficial/${setup.assignment.id}`)
      .query({ filled: '1', term: setup.term.id })
      .buffer(true)
      .parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks) as any));
      })
      .expect(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body as any);
    return workbook;
  };

  const studentRowCells = (workbook: ExcelJS.Workbook) => {
    const sheet = workbook.worksheets[0];
    let found: ExcelJS.Row | null = null;
    sheet.eachRow(row => {
      const name = String(row.getCell(3).value ?? '');
      if (name.includes('AUSENTE')) found = row as ExcelJS.Row;
    });
    return found;
  };

  const markNp = async () => {
    await Qualification.create({
      evaluationPlanId: setup.evalPlan.id,
      inscriptionSubjectId: setup.insSub.id,
      score: 0,
      isAbsent: true,
    } as any);
  };

  it('an absent (NP) qualification prints as numeric 1, never as "NP"', async () => {
    await markNp();
    const workbook = await downloadActa();
    const row = studentRowCells(workbook) as any;
    expect(row).not.toBeNull();
    // First evaluation NOT column: numeric 1, which the '00' format renders as 01.
    expect(row.getCell(5).value).toBe(1);
    expect(row.getCell(5).numFmt).toBe('00');
  });

  it('the NP contributes 01 x weight to the acta, matching the system lapso calculation', async () => {
    await markNp();
    const workbook = await downloadActa();
    const row = studentRowCells(workbook) as any;
    // % column of the first evaluation: weight 100% x 01 = 1.00, consistent with the printed 01.
    expect(Number(row.getCell(7).value)).toBe(1);
  });

  it('an empty cell (no qualification row) still contributes zero - the grade does not exist yet', async () => {
    // No qualification at all: the NOT cell stays empty and the % is 0.
    const workbook = await downloadActa();
    const row = studentRowCells(workbook) as any;
    expect(row.getCell(5).value).toBeNull();
    expect(Number(row.getCell(7).value)).toBe(0);
  });

  it('DEF prints as a letter for subjects flagged usesLiteralGrades', async () => {
    await setup.structure.subject.update({ usesLiteralGrades: true } as any);
    await Setting.upsert({ key: 'letter_grades', value: JSON.stringify({ scale: [
      { letter: 'A', max: 20 }, { letter: 'B', max: 15 }, { letter: 'C', max: 10 }, { letter: 'D', max: 1 },
    ] }) } as any);
    await Qualification.create({
      evaluationPlanId: setup.evalPlan.id,
      inscriptionSubjectId: setup.insSub.id,
      score: 13,
      isAbsent: false,
    } as any);
    const workbook = await downloadActa();
    const row = studentRowCells(workbook) as any;
    // DEF column of a single-evaluation sheet: numeric 13 would print as 13, literal prints its letter.
    expect(row.getCell(8).value).toBe('B');
  });

  it('DEF stays numeric for subjects without the literal flag', async () => {
    await Setting.upsert({ key: 'letter_grades', value: JSON.stringify({ scale: [
      { letter: 'A', max: 20 }, { letter: 'B', max: 15 }, { letter: 'C', max: 10 }, { letter: 'D', max: 1 },
    ] }) } as any);
    await Qualification.create({
      evaluationPlanId: setup.evalPlan.id,
      inscriptionSubjectId: setup.insSub.id,
      score: 13,
      isAbsent: false,
    } as any);
    const workbook = await downloadActa();
    const row = studentRowCells(workbook) as any;
    expect(row.getCell(8).value).toBe(13);
  });

  it('a normal numeric grade keeps printing as-is', async () => {
    await Qualification.create({
      evaluationPlanId: setup.evalPlan.id,
      inscriptionSubjectId: setup.insSub.id,
      score: 13,
      isAbsent: false,
    } as any);
    const workbook = await downloadActa();
    const row = studentRowCells(workbook) as any;
    expect(row.getCell(5).value).toBe(13);
  });
});
