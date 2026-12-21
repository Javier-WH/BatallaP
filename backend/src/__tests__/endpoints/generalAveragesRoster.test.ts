import request from 'supertest';
import app from '@/app';
import { PersonRole } from '@/models/index';
import {
  createTestUser, createTestRole, createAcademicStructure, createTestInscription, createTestSection,
} from '../helpers/testData';

/**
 * Promedios generales: the list holds only the students attending a regular grade of the
 * requested period. Withdrawn students and Materia Pendiente inscriptions are left out.
 */
describe('General averages roster', () => {
  it('lists only active, regular inscriptions of the period', async () => {
    const agent = request.agent(app);
    const { person: admin } = await createTestUser({ username: 'ga-admin' });
    await PersonRole.create({ personId: admin.id, roleId: (await createTestRole('Control de Estudios')).id });
    await agent.post('/api/auth/login').send({ username: 'ga-admin', password: 'password123' });

    const { period, grade, section } = await createAcademicStructure();
    const mpSection = await createTestSection({ isMateriaPendiente: true });
    const mk = async (name: string) => (await createTestUser({ username: `ga-${name}`, firstName: name, lastName: 'Promedio' })).person;

    const regular = await mk('REGULAR');
    const withdrawn = await mk('RETIRADO');
    const pending = await mk('PENDIENTE');
    const pendingRegularSection = await mk('PENDIENTEB');

    await createTestInscription(regular.id, period.id, grade.id, section.id);
    await createTestInscription(withdrawn.id, period.id, grade.id, null as any, { withdrawnAt: new Date() });
    await createTestInscription(pending.id, period.id, grade.id, mpSection.id, { escolaridad: 'materia_pendiente' });
    await createTestInscription(pendingRegularSection.id, period.id, grade.id, section.id, { escolaridad: 'materia_pendiente' });

    const res = await agent.get('/api/performance-summary/general-averages').query({ schoolPeriodId: period.id }).expect(200);
    expect(res.body.students.map((s: any) => s.firstName)).toEqual(['REGULAR']);
  });
});
