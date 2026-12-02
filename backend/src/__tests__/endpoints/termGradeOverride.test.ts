import request from 'supertest';
import app from '@/app';
import {
  createTestUser, createTestRole, createAcademicStructure, createTestInscription, createTestTerm,
  createTestSetting,
} from '../helpers/testData';
import {
  PersonRole, CouncilPoint, InscriptionSubject, SubjectTermGrade, GradeChangeLog,
} from '@/models/index';
import { TermGradeSyncService } from '@/services/termGradeSyncService';

/**
 * Lapso grade override: Control de Estudios types the final grade of a subject in
 * a lapso (boletín of a student transferred mid-year). It replaces the calculation
 * outright — no evaluations, no council points — and the stored lapso grade is what
 * every other reader (definitive grade, boletín, planillas) already uses.
 */
describe('Lapso grade override', () => {
  let agent: any;
  let setup: any;

  const login = async (role: 'Control de Estudios' | 'Master' | 'Administrador' | 'Profesor') => {
    const username = `ovr_${role.replace(/\s/g, '')}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const { person } = await createTestUser({ username });
    await PersonRole.create({ personId: person.id, roleId: (await createTestRole(role)).id });
    const a = request.agent(app);
    await a.post('/api/auth/login').send({ username, password: 'password123' });
    return a;
  };

  const put = (body: any, a = agent) => a.put('/api/evaluation/term-grade-override').send(body);
  const body = (score: number, extra: any = {}) => ({ inscriptionSubjectId: setup.insSub.id, termId: setup.term1.id, score, ...extra });
  const stored = (termId = setup.term1.id) => SubjectTermGrade.findOne({ where: { inscriptionSubjectId: setup.insSub.id, termId } });

  beforeEach(async () => {
    agent = await login('Control de Estudios');
    const structure = await createAcademicStructure({ period: { status: 'activo' } });
    const term1 = await createTestTerm(structure.period.id, { name: 'Primer Lapso', order: 1 });
    const term2 = await createTestTerm(structure.period.id, { name: 'Segundo Lapso', order: 2 });
    const { person: student } = await createTestUser({ username: `ovr_student_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` });
    const inscription = await createTestInscription(student.id, structure.period.id, structure.grade.id, structure.section.id);
    const insSub = await InscriptionSubject.create({
      inscriptionId: inscription.id, subjectId: structure.subject.id,
      schoolPeriodId: structure.period.id, gradeId: structure.grade.id, sectionId: structure.section.id,
    } as any);
    await createTestSetting('council_points_limit', '2');
    await createTestSetting('council_points_per_subject_limit', '2');
    setup = { structure, term1, term2, inscription, insSub };
  });

  it('stores the typed grade flagged as override and audits it', async () => {
    const res = await put(body(17, { reason: 'Boletín del plantel anterior' })).expect(200);
    expect(res.body).toMatchObject({ score: 17, isOverride: true });

    const row = await stored();
    expect(row!.isOverride).toBe(true);
    expect(Number(row!.score)).toBe(17);
    expect(row!.overriddenBy).not.toBeNull();

    const log = await GradeChangeLog.findOne({ where: { entityType: 'term_grade_override', entityId: row!.id } });
    expect(log).not.toBeNull();
    expect(Number(log!.newScore)).toBe(17);
    expect(log!.reason).toBe('Boletín del plantel anterior');
  });

  it('the sync never recalculates an overridden lapso, but still does the others', async () => {
    await put(body(17)).expect(200);
    // A council point (and any evaluation) would normally move the grade
    await CouncilPoint.create({ inscriptionSubjectId: setup.insSub.id, termId: setup.term1.id, points: 2 } as any);
    await CouncilPoint.create({ inscriptionSubjectId: setup.insSub.id, termId: setup.term2.id, points: 2 } as any);
    await TermGradeSyncService.syncForInscriptionSubject(setup.insSub.id);

    expect(Number((await stored(setup.term1.id))!.score)).toBe(17); // untouched
    expect(Number((await stored(setup.term2.id))!.score)).toBe(2); // normal lapso still calculated
  });

  it('removing the override recalculates the grade from evaluations and council points', async () => {
    await CouncilPoint.create({ inscriptionSubjectId: setup.insSub.id, termId: setup.term1.id, points: 2 } as any);
    await put(body(17)).expect(200);

    const res = await agent.delete('/api/evaluation/term-grade-override')
      .query({ inscriptionSubjectId: setup.insSub.id, termId: setup.term1.id }).expect(200);
    expect(res.body).toMatchObject({ isOverride: false, score: 2 });

    const row = await stored();
    expect(row!.isOverride).toBe(false);
    expect(row!.overriddenBy).toBeNull();
    expect(Number(row!.score)).toBe(2);
    const logs = await GradeChangeLog.findAll({ where: { entityType: 'term_grade_override' }, order: [['id', 'ASC']] });
    expect(logs.map(l => l.newStatus)).toEqual(['override', 'calculada']);
  });

  it('replacing an override keeps a single row and logs the previous typed value', async () => {
    await put(body(17)).expect(200);
    await put(body(15)).expect(200);
    expect(await SubjectTermGrade.count({ where: { inscriptionSubjectId: setup.insSub.id, termId: setup.term1.id } })).toBe(1);
    const logs = await GradeChangeLog.findAll({ where: { entityType: 'term_grade_override' }, order: [['id', 'ASC']] });
    expect(logs).toHaveLength(2);
    expect([Number(logs[1].previousScore), Number(logs[1].newScore), logs[1].previousStatus]).toEqual([17, 15, 'override']);
  });

  it('works even when the lapso is blocked', async () => {
    await setup.term1.update({ isBlocked: true });
    await put(body(14)).expect(200);
    expect(Number((await stored())!.score)).toBe(14);
  });

  it('the council cannot add points to an overridden lapso, and shows it as fixed', async () => {
    await put(body(17)).expect(200);
    const blocked = await agent.post('/api/council/save')
      .send({ inscriptionSubjectId: setup.insSub.id, termId: setup.term1.id, points: 1 }).expect(409);
    expect(blocked.body.message).toMatch(/manualmente/i);
    await agent.post('/api/council/bulk-save')
      .send({ updates: [{ inscriptionSubjectId: setup.insSub.id, termId: setup.term1.id, points: 1 }] }).expect(409);
    expect(await CouncilPoint.count({ where: { inscriptionSubjectId: setup.insSub.id } })).toBe(0);

    const data = await agent.get('/api/council/data')
      .query({ sectionId: setup.structure.section.id, gradeId: setup.structure.grade.id, termId: setup.term1.id }).expect(200);
    const subject = data.body[0].subjects[0];
    expect(subject).toMatchObject({ termOverride: true, grade: 17, points: 0 });

    // The other lapso of the same subject is not affected
    const other = await agent.post('/api/council/save')
      .send({ inscriptionSubjectId: setup.insSub.id, termId: setup.term2.id, points: 1 }).expect(200);
    expect(Number(other.body.points)).toBe(1);
  });

  it('validates the payload: range, lapso of the period, closed period, existing override', async () => {
    await put(body(0)).expect(400);
    await put(body(21)).expect(400);
    await put({ inscriptionSubjectId: setup.insSub.id, termId: setup.term1.id }).expect(400);
    await put({ ...body(15), inscriptionSubjectId: 999999 }).expect(404);

    // A lapso that belongs to another period
    const otherStructure = await createAcademicStructure({ period: { status: 'historico' } });
    const foreignTerm = await createTestTerm(otherStructure.period.id, { name: 'Ajeno', order: 1 });
    await put({ ...body(15), termId: foreignTerm.id }).expect(400);

    // Removing what does not exist
    await agent.delete('/api/evaluation/term-grade-override')
      .query({ inscriptionSubjectId: setup.insSub.id, termId: setup.term1.id }).expect(404);

    // Closed period: final grades are frozen
    await setup.structure.period.update({ status: 'historico' });
    const closed = await put(body(15)).expect(400);
    expect(closed.body.message).toMatch(/cerrado/i);
  });

  it('only Control de Estudios and Master may set or remove it', async () => {
    await put(body(15), await login('Administrador')).expect(403);
    await put(body(15), await login('Profesor')).expect(403);
    await put(body(15), await login('Master')).expect(200);
    await (await login('Administrador')).delete('/api/evaluation/term-grade-override')
      .query({ inscriptionSubjectId: setup.insSub.id, termId: setup.term1.id }).expect(403);
  });
});
