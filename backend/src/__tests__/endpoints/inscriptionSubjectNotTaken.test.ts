import request from 'supertest';
import app from '@/app';
import {
  createTestUser, createTestRole, createAcademicStructure, createTestInscription,
} from '../helpers/testData';
import {
  createFullClosureSetup, createStudentWithGrades, markCouncilsDone, executeClosure,
} from '../helpers/periodClosureTestHelper';
import {
  PersonRole, InscriptionSubject, Inscription,
} from '@/models/index';
import { FinalGradeCalculator } from '@/services/finalGradeCalculator';
import { PeriodClosurePreview } from '@/services/periodClosurePreview';

/**
 * "No cursada": a repeater re-enrolls in EVERY subject (so the roster numbering stays equal across subjects)
 * but only retakes the ones he failed. The passed subjects are flagged per student and are ignored by
 * averages, approval and closure, while the grades loaded there stay untouched.
 */
describe('InscriptionSubject.notTaken ("materia no cursada")', () => {
  describe('toggle endpoint', () => {
    let agent: any;
    let structure: any;
    let inscription: any;

    beforeEach(async () => {
      const username = `nt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const { person } = await createTestUser({ username });
      await PersonRole.create({ personId: person.id, roleId: (await createTestRole('Control de Estudios')).id });
      agent = request.agent(app);
      await agent.post('/api/auth/login').send({ username, password: 'password123' });

      structure = await createAcademicStructure({ period: { status: 'activo' } });
      const { person: student } = await createTestUser({ username: `${username}_s` });
      inscription = await createTestInscription(student.id, structure.period.id, structure.grade.id, structure.section.id);
      await InscriptionSubject.create({
        inscriptionId: inscription.id, subjectId: structure.subject.id,
        schoolPeriodId: structure.period.id, gradeId: structure.grade.id, sectionId: structure.section.id,
      } as any);
    });

    const toggle = (notTaken: boolean) =>
      agent.put(`/api/inscriptions/${inscription.id}/subjects/${structure.subject.id}/not-taken`).send({ notTaken });

    it('flags and unflags a subject, and the inscription detail reports it', async () => {
      await toggle(true).expect(200);
      let detail = await agent.get(`/api/inscriptions/${inscription.id}`).expect(200);
      expect(detail.body.subjects.find((s: any) => s.id === structure.subject.id)).toMatchObject({ notTaken: true, notRepairable: false });

      await toggle(false).expect(200);
      detail = await agent.get(`/api/inscriptions/${inscription.id}`).expect(200);
      expect(detail.body.subjects.find((s: any) => s.id === structure.subject.id).notTaken).toBe(false);
    });

    it('refuses "No Reparable" subjects: the student always retakes them', async () => {
      await structure.periodGradeSubject.update({ notRepairable: true });
      const res = await toggle(true).expect(400);
      expect(res.body.error).toMatch(/No Reparable/i);
      const detail = await agent.get(`/api/inscriptions/${inscription.id}`).expect(200);
      expect(detail.body.subjects[0]).toMatchObject({ notTaken: false, notRepairable: true });
    });

    it('404 for a subject the student is not enrolled in, and 403 without permission', async () => {
      await agent.put(`/api/inscriptions/${inscription.id}/subjects/999999/not-taken`).send({ notTaken: true }).expect(404);

      const username = `nt_prof_${Date.now()}`;
      const { person } = await createTestUser({ username });
      await PersonRole.create({ personId: person.id, roleId: (await createTestRole('Profesor')).id });
      const prof = request.agent(app);
      await prof.post('/api/auth/login').send({ username, password: 'password123' });
      await prof.put(`/api/inscriptions/${inscription.id}/subjects/${structure.subject.id}/not-taken`).send({ notTaken: true }).expect(403);
    });
  });

  describe('closure of a period with a repeater', () => {
    // 4 failed + 1 approved subject → repeats the year (max failed subjects = 3)
    const closeWithRepeater = async (notRepairableIndex?: number) => {
      const setup = await createFullClosureSetup({ gradeCount: 2, subjectsPerGrade: 5 });
      await markCouncilsDone(setup);
      const student = await createStudentWithGrades(setup, 0, { 0: 8, 1: 7, 2: 6, 3: 5, 4: 15 });
      if (notRepairableIndex != null) {
        const pgs = setup.periodGradeSubjectsNext.get(`${setup.grades[0].id}:${setup.subjects[notRepairableIndex].id}`)!;
        await pgs.update({ notRepairable: true });
      }
      return { setup, student };
    };

    it('the new repeater inscription starts with the passed subjects flagged "no cursada"', async () => {
      const { setup, student } = await closeWithRepeater();
      const result = await executeClosure(setup);
      expect(result.success).toBe(true);

      const newInscription = await Inscription.findOne({ where: { personId: student.person.id, schoolPeriodId: setup.nextPeriod.id } });
      expect(newInscription!.isRepeater).toBe(true);
      const rows = await InscriptionSubject.findAll({ where: { inscriptionId: newInscription!.id } });
      expect(rows).toHaveLength(5); // enrolled in EVERY subject: the roster numbering stays equal
      const byFlag = (flag: boolean) => rows.filter(r => r.notTaken === flag).map(r => r.subjectId).sort();
      expect(byFlag(true)).toEqual([setup.subjects[4].id]); // the one he passed
      expect(byFlag(false)).toEqual(setup.subjects.slice(0, 4).map(s => s.id).sort());
    });

    it('a passed subject flagged "No Reparable" is still retaken', async () => {
      const { setup, student } = await closeWithRepeater(4);
      await executeClosure(setup);
      const newInscription = await Inscription.findOne({ where: { personId: student.person.id, schoolPeriodId: setup.nextPeriod.id } });
      const rows = await InscriptionSubject.findAll({ where: { inscriptionId: newInscription!.id } });
      expect(rows.every(r => r.notTaken === false)).toBe(true);
    });

    it('a promoted student keeps every subject as taken', async () => {
      const setup = await createFullClosureSetup({ gradeCount: 2, subjectsPerGrade: 3 });
      await markCouncilsDone(setup);
      const student = await createStudentWithGrades(setup, 0, { 0: 15, 1: 14, 2: 16 });
      await executeClosure(setup);
      const newInscription = await Inscription.findOne({ where: { personId: student.person.id, schoolPeriodId: setup.nextPeriod.id } });
      const rows = await InscriptionSubject.findAll({ where: { inscriptionId: newInscription!.id } });
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every(r => r.notTaken === false)).toBe(true);
    });

    it('the closure preview announces which subjects the repeater will not retake', async () => {
      const { setup } = await closeWithRepeater();
      const preview = await PeriodClosurePreview.calculatePreview(setup.currentPeriod.id);
      expect(preview).toHaveLength(1);
      expect(preview[0].status).toBe('reprobado');
      expect(preview[0].notTakenSubjectNames).toEqual([setup.subjects[4].name]);
    });
  });

  describe('averages and approval ignore the flagged subject', () => {
    it('it neither fails the student nor enters the average, and its grade stays stored', async () => {
      const setup = await createFullClosureSetup({ gradeCount: 2, subjectsPerGrade: 3 });
      await markCouncilsDone(setup);
      // third subject is failed (5) but the student does not take it
      const student = await createStudentWithGrades(setup, 0, { 0: 14, 1: 16, 2: 5 });
      const flagged = student.inscriptionSubjects.get(setup.subjects[2].id)!;

      const before = await FinalGradeCalculator.calculateForInscription(student.inscription.id, { persist: false });
      expect(before.failedSubjects).toBe(1);
      expect(before.finalAverage).toBeCloseTo(11.67, 1);

      await flagged.update({ notTaken: true });
      const after = await FinalGradeCalculator.calculateForInscription(student.inscription.id, { persist: false });
      expect(after.failedSubjects).toBe(0);
      expect(after.finalAverage).toBe(15);
      expect(after.subjectResults.map(r => r.subjectId)).not.toContain(setup.subjects[2].id);

      const fast = await FinalGradeCalculator.calculateForInscriptionFast(student.inscription.id);
      expect(fast.failedSubjects).toBe(0);
      expect(fast.finalAverage).toBe(15);

      // The loaded grade is untouched: unflagging brings it back
      await flagged.update({ notTaken: false });
      const back = await FinalGradeCalculator.calculateForInscriptionFast(student.inscription.id);
      expect(back.failedSubjects).toBe(1);
    });
  });
});
