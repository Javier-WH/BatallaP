import request from 'supertest';
import app from '@/app';
import { Charge, DiscountReason, InscriptionDiscount, PersonRole } from '@/models/index';
import {
  createAcademicStructure, createTestInscription, createTestRole, createTestUser,
} from '../helpers/testData';

/**
 * A lagging UI can send the same form twice. Every manual debt / discount form carries
 * one `clientRequestId` per opening: repeating it must return the row already created
 * (200) instead of inserting a duplicate.
 */
describe('Ledger form submissions are idempotent', () => {
  let agent: any;
  let insc: any;
  let period: any;
  let reason: any;

  beforeEach(async () => {
    const username = `idem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const { person } = await createTestUser({ username });
    await PersonRole.create({ personId: person.id, roleId: (await createTestRole('Administrador' as any)).id });
    agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username, password: 'password123' });
    const structure = await createAcademicStructure();
    period = structure.period;
    const { person: student } = await createTestUser({ username: `${username}_s` });
    insc = await createTestInscription(student.id, period.id, structure.grade.id, structure.section.id, { entryMonth: 'Sep' });
    reason = await DiscountReason.create({ name: `Motivo ${insc.id}` } as any);
  });

  const charge = (extra: any = {}) => agent.post('/api/ledger/charges').send({
    inscriptionId: insc.id, schoolPeriodId: period.id, type: 'otro', description: 'Daño', amount: 20, currency: 'USD', ...extra,
  });
  const countCharges = () => Charge.count({ where: { inscriptionId: insc.id, type: 'otro' } });

  it('the same clientRequestId creates a single debt', async () => {
    const first = await charge({ clientRequestId: 'req-1' }).expect(201);
    const second = await charge({ clientRequestId: 'req-1' }).expect(200);
    expect(second.body.id).toBe(first.body.id);
    expect(await countCharges()).toBe(1);
  });

  it('two simultaneous identical submissions still create a single debt', async () => {
    const [a, b] = await Promise.all([charge({ clientRequestId: 'req-race' }), charge({ clientRequestId: 'req-race' })]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.id).toBe(b.body.id);
    expect(await countCharges()).toBe(1);
  });

  it('different keys (or no key) are different debts', async () => {
    await charge({ clientRequestId: 'req-a' }).expect(201);
    await charge({ clientRequestId: 'req-b' }).expect(201);
    await charge().expect(201);
    expect(await countCharges()).toBe(3);
  });

  it('bulk debts: the same submission is not created twice', async () => {
    const body = {
      clientRequestId: 'bulk-1',
      charges: [
        { inscriptionId: insc.id, schoolPeriodId: period.id, type: 'otro', description: 'A', amount: 5, currency: 'USD' },
        { inscriptionId: insc.id, schoolPeriodId: period.id, type: 'otro', description: 'B', amount: 6, currency: 'USD' },
      ],
    };
    const first = await agent.post('/api/ledger/charges/bulk').send(body).expect(201);
    expect(first.body.created).toBe(2);
    const second = await agent.post('/api/ledger/charges/bulk').send(body).expect(200);
    expect(second.body).toMatchObject({ created: 2, duplicate: true });
    expect(await countCharges()).toBe(2);
  });

  it('a discount submitted twice is created once', async () => {
    const send = () => agent.post(`/api/ledger/inscriptions/${insc.id}/discounts`)
      .send({ reasonId: reason.id, kind: 'percent', value: 10, appliesTo: 'todo', clientRequestId: 'disc-1' });
    const first = await send().expect(201);
    const second = await send().expect(200);
    expect(second.body.id).toBe(first.body.id);
    expect(await InscriptionDiscount.count({ where: { inscriptionId: insc.id } })).toBe(1);
  });

  it('a "complete balance" discount submitted twice is created once', async () => {
    await Charge.create({ inscriptionId: insc.id, schoolPeriodId: period.id, type: 'mensualidad', month: 'Oct', description: 'Mensualidad', amount: 50, currency: 'USD', quantity: 1, active: true } as any);
    const send = () => agent.post(`/api/ledger/inscriptions/${insc.id}/discounts/settle`)
      .send({ reasonId: reason.id, target: 'month', month: 'Oct', clientRequestId: 'settle-1' });
    const first = await send().expect(201);
    const second = await send().expect(200);
    expect(second.body.id).toBe(first.body.id);
    expect(await InscriptionDiscount.count({ where: { inscriptionId: insc.id } })).toBe(1);
  });
});
