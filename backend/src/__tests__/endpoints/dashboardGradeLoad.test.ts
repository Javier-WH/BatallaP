import request from 'supertest';
import app from '@/app';
import {
  createTestUser,
  createTestRole,
  createAcademicStructure,
  createTestInscription,
  createTestTerm,
  createTestGrade,
  createTestSubject,
} from '../helpers/testData';
import {
  EvaluationPlan,
  InscriptionGroupTermChoice,
  InscriptionSubject,
  PeriodGrade,
  PeriodGradeSection,
  PeriodGradeSubject,
  PersonRole,
  Qualification,
  SubjectGroup,
  TeacherAssignment,
} from '@/models/index';

/**
 * "Carga de notas" card of the control panel: loaded qualifications over the expected ones
 * (plans x students that take the subject). Sections (A, B...) and subjects are shared across
 * grades, and group subjects are taken one per lapso, so the expected count must be per grade
 * and per chosen group subject.
 */
describe('Dashboard — grade load percentage', () => {
  let agent: any;
  let structure: any;
  let term: any;
  let teacher: any;

  const student = async (name: string) => {
    const { person } = await createTestUser({ username: `gl-${name}`, firstName: name, lastName: 'Prueba' });
    return person;
  };

  const enroll = async (personId: number, gradeId: number, subjectIds: number[]) => {
    const { period, section } = structure;
    const inscription = await createTestInscription(personId, period.id, gradeId, section.id);
    const rows = [];
    for (const subjectId of subjectIds) {
      rows.push(await InscriptionSubject.create({
        inscriptionId: inscription.id, subjectId, schoolPeriodId: period.id, gradeId, sectionId: section.id,
      }));
    }
    return { inscription, rows };
  };

  const planFor = (pgsId: number) => EvaluationPlan.create({
    periodGradeSubjectId: pgsId, sectionId: structure.section.id, termId: term.id,
    description: 'Examen', percentage: 100, date: new Date('2025-09-15'),
  });

  const sectionRow = async (gradeId: number, subjectId: number) => {
    const res = await agent.get('/api/dashboard/control').expect(200);
    const grade = res.body.teachers.byGrade.find((g: any) => g.gradeId === gradeId);
    const subject = grade.subjects.find((s: any) => s.subjectId === subjectId);
    return subject.sections.find((s: any) => s.sectionId === structure.section.id);
  };

  beforeEach(async () => {
    agent = request.agent(app);
    const { person: admin } = await createTestUser({ username: 'gl-admin' });
    await PersonRole.create({ personId: admin.id, roleId: (await createTestRole('Administrador')).id });
    await agent.post('/api/auth/login').send({ username: 'gl-admin', password: 'password123' });

    structure = await createAcademicStructure();
    term = await createTestTerm(structure.period.id, { name: 'Primer Lapso', order: 1, isActive: true });
    teacher = (await createTestUser({ username: 'gl-teacher' })).person;
  });

  it('counts only the students of the same grade when a section is shared between grades', async () => {
    const { grade, subject, section, periodGradeSubject } = structure;

    // A second grade that shares the section and the subject.
    const grade2 = await createTestGrade({ name: 'Segundo año' });
    const pg2 = await PeriodGrade.create({ schoolPeriodId: structure.period.id, gradeId: grade2.id });
    await PeriodGradeSection.create({ periodGradeId: pg2.id, sectionId: section.id });
    await PeriodGradeSubject.create({ periodGradeId: pg2.id, subjectId: subject.id });

    await TeacherAssignment.create({ teacherId: teacher.id, periodGradeSubjectId: periodGradeSubject.id, sectionId: section.id });
    const plan = await planFor(periodGradeSubject.id);

    for (const name of ['A1', 'A2']) {
      const { rows } = await enroll((await student(name)).id, grade.id, [subject.id]);
      await Qualification.create({ evaluationPlanId: plan.id, inscriptionSubjectId: rows[0].id, score: 15 } as any);
    }
    // Grade 2 students share the subject + section but belong to another year.
    for (const name of ['B1', 'B2', 'B3']) await enroll((await student(name)).id, grade2.id, [subject.id]);

    const row = await sectionRow(grade.id, subject.id);
    expect(row.gradesPct).toBe(100);
  });

  it('expects grades only from the students who chose that group subject in the active lapso', async () => {
    const { grade, section, period, periodGrade } = structure;
    const group = await SubjectGroup.create({ name: 'Grupo técnico' } as any);
    const subjX = await createTestSubject({ name: 'Artes Gráficas' });
    const subjY = await createTestSubject({ name: 'Agrupación de Desfiles' });
    await subjX.update({ subjectGroupId: group.id } as any);
    await subjY.update({ subjectGroupId: group.id } as any);
    const pgsX = await PeriodGradeSubject.create({ periodGradeId: periodGrade.id, subjectId: subjX.id });
    const pgsY = await PeriodGradeSubject.create({ periodGradeId: periodGrade.id, subjectId: subjY.id });
    await TeacherAssignment.create({ teacherId: teacher.id, periodGradeSubjectId: pgsX.id, sectionId: section.id });
    await TeacherAssignment.create({ teacherId: teacher.id, periodGradeSubjectId: pgsY.id, sectionId: section.id });
    const planX = await planFor(pgsX.id);
    const planY = await planFor(pgsY.id);

    // 3 students hold BOTH subjects, but 1 takes X and 2 take Y this lapso.
    const picks: Array<['X' | 'Y', string]> = [['X', 'G1'], ['Y', 'G2'], ['Y', 'G3']];
    for (const [pick, name] of picks) {
      const { inscription, rows } = await enroll((await student(name)).id, grade.id, [subjX.id, subjY.id]);
      const chosen = pick === 'X' ? subjX : subjY;
      await InscriptionGroupTermChoice.create({
        inscriptionId: inscription.id, subjectGroupId: group.id, termId: term.id, subjectId: chosen.id,
      } as any);
      await Qualification.create({
        evaluationPlanId: pick === 'X' ? planX.id : planY.id,
        inscriptionSubjectId: rows[pick === 'X' ? 0 : 1].id,
        score: 14,
      } as any);
    }

    expect((await sectionRow(grade.id, subjX.id)).gradesPct).toBe(100);
    expect((await sectionRow(grade.id, subjY.id)).gradesPct).toBe(100);
    expect(period.id).toBeDefined();
  });
});
