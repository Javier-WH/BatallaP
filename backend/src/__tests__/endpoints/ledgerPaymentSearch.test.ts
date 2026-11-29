import request from 'supertest';
import app from '@/app';
import { Charge, PersonRole } from '@/models/index';
import {
  createAcademicStructure, createTestInscription, createTestRole, createTestUser,
} from '../helpers/testData';

/**
 * GET /ledger/payments/search?q= finds payments by reference — including when
 * the user types the FULL bank reference but only the last 4 digits are stored.
 */
describe('Payment search by reference', () => {
  let agent: any;
  let insc: any;
  let period: any;

  const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);

  beforeEach(async () => {
    const username = `ps_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const { person } = await createTestUser({ username });
    await PersonRole.create({ personId: person.id, roleId: (await createTestRole('Administrador' as any)).id });
    agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username, password: 'password123' });
    const structure = await createAcademicStructure();
    period = structure.period;
    const { person: student } = await createTestUser({ username: `${username}_s` });
    insc = await createTestInscription(student.id, period.id, structure.grade.id, structure.section.id, { entryMonth: 'Sep' });
    await Charge.create({ inscriptionId: insc.id, schoolPeriodId: period.id, type: 'mensualidad', month: 'Oct', description: 'Mensualidad Oct', amount: 100, currency: 'USD', quantity: 1, active: true } as any);
  });

  const payTransfer = (reference: string, amount = 50) =>
    agent.post('/api/ledger/payments').send({
      inscriptionId: insc.id, schoolPeriodId: period.id, method: 'transferencia', currency: 'USD', amount,
      paymentDate: iso(2), bank: 'Banesco', reference, allowDuplicate: true,
    }).expect(201);

  it('finds a payment by its stored reference', async () => {
    await payTransfer('1460');
    const res = await agent.get('/api/ledger/payments/search').query({ q: '1460' }).expect(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].inscriptionId).toBe(insc.id);
    expect(res.body[0].reference).toBe('1460');
    expect(res.body[0].student).toBeTruthy();
    expect(res.body[0].allocations.length).toBeGreaterThan(0);
  });

  it('finds a payment when the user types the full bank reference (only last 4 stored)', async () => {
    await payTransfer('1460');
    const res = await agent.get('/api/ledger/payments/search').query({ q: '0002987651460' }).expect(200);
    expect(res.body.map((r: any) => r.id)).toHaveLength(1);
  });

  it('returns every payment sharing the reference (duplicate visibility)', async () => {
    const { person: other } = await createTestUser({ username: `other_${Date.now()}` });
    const structure2insc = await createTestInscription(other.id, period.id, insc.gradeId, insc.sectionId, { entryMonth: 'Sep' });
    await Charge.create({ inscriptionId: structure2insc.id, schoolPeriodId: period.id, type: 'mensualidad', month: 'Oct', description: 'x', amount: 100, currency: 'USD', quantity: 1, active: true } as any);
    await payTransfer('1460');
    await agent.post('/api/ledger/payments').send({
      inscriptionId: structure2insc.id, schoolPeriodId: period.id, method: 'transferencia', currency: 'USD', amount: 60,
      paymentDate: iso(1), bank: 'Banesco', reference: '1460', allowDuplicate: true,
    }).expect(201);
    const res = await agent.get('/api/ledger/payments/search').query({ q: '1460' }).expect(200);
    expect(res.body).toHaveLength(2);
  });

  it('does not match payments without a reference or with a different one', async () => {
    await payTransfer('1460');
    await agent.post('/api/ledger/payments').send({
      inscriptionId: insc.id, schoolPeriodId: period.id, method: 'efectivo', currency: 'USD', amount: 10,
      paymentDate: iso(1), allowDuplicate: true,
    }).expect(201);
    const res = await agent.get('/api/ledger/payments/search').query({ q: '9999' }).expect(200);
    expect(res.body).toHaveLength(0);
  });

  it('rejects too-short queries', async () => {
    await agent.get('/api/ledger/payments/search').query({ q: '1' }).expect(400);
  });
});
