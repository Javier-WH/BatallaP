import { Inscription, Section } from '@/models/index';
import { searchStudents } from '@/services/attendanceReportService';
import { createAcademicStructure, createTestInscription, createTestUser } from '../helpers/testData';

/**
 * The student search feeds pickers (payment corrections, attendance reports).
 * A student must appear once even when they hold several active inscriptions
 * in the same period — e.g. the auxiliary "Materia Pendiente" inscription the
 * period closure creates next to the regular one.
 */
describe('searchStudents (student picker)', () => {
  it('returns one row per student, preferring the regular inscription over the Materia Pendiente one', async () => {
    const structure = await createAcademicStructure();
    const { person } = await createTestUser({ username: `dup_${Date.now()}` });
    const regular = await createTestInscription(person.id, structure.period.id, structure.grade.id, structure.section.id);
    // Same student, same period: the MP inscription the closure adds (created later, higher id).
    const mpSection = await Section.create({ name: `MP_${Date.now()}`, isMateriaPendiente: true } as any);
    const mp = await Inscription.create({
      personId: person.id, schoolPeriodId: structure.period.id,
      gradeId: structure.grade.id, sectionId: mpSection.id, entryMonth: regular.entryMonth,
    } as any);

    const rows = await searchStudents(structure.period.id, person.firstName);
    const mine = rows.filter((r: any) => [regular.id, mp.id].includes(r.inscriptionId));
    expect(mine).toHaveLength(1);
    expect(mine[0].inscriptionId).toBe(regular.id);
  });

  it('still finds students with a single inscription', async () => {
    const structure = await createAcademicStructure();
    const { person } = await createTestUser({ username: `single_${Date.now()}` });
    const ins = await createTestInscription(person.id, structure.period.id, structure.grade.id, structure.section.id);
    const rows = await searchStudents(structure.period.id, person.firstName);
    expect(rows.some((r: any) => r.inscriptionId === ins.id)).toBe(true);
  });
});
