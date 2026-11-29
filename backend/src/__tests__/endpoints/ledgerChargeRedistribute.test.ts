import request from 'supertest';
import app from '@/app';
import { Charge, PaymentAllocation, PersonRole } from '@/models/index';
import {
  createAcademicStructure, createTestInscription, createTestRole, createTestUser,
} from '../helpers/testData';

/**
 * A new item debt must not pull money out of debts already paid unless the
 * user explicitly asks for redistribution (`redistribute: true`).
 */
describe('Charge creation redistribution is opt-in', () => {
  let agent: any;
  let insc: any;
  let period: any;

  const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);

  beforeEach(async () => {
    const username = `cr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const { person } = await createTestUser({ username });
    await PersonRole.create({ personId: person.id, roleId: (await createTestRole('Administrador' as any)).id });
    agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username, password: 'password123' });
    const structure = await createAcademicStructure();
    period = structure.period;
    const { person: student } = await createTestUser({ username: `${username}_s` });
    insc = await createTestInscription(student.id, period.id, structure.grade.id, structure.section.id, { entryMonth: 'Sep' });

    // Enrollment + two monthly fees, all fully covered by one payment.
    await Charge.create({ inscriptionId: insc.id, schoolPeriodId: period.id, type: 'matricula', month: null, description: 'Matrícula', amount: 165, currency: 'USD', quantity: 1, active: true } as any);
    await Charge.create({ inscriptionId: insc.id, schoolPeriodId: period.id, type: 'mensualidad', month: 'Oct', description: 'Mensualidad Oct', amount: 100, currency: 'USD', quantity: 1, active: true } as any);
    await Charge.create({ inscriptionId: insc.id, schoolPeriodId: period.id, type: 'mensualidad', month: 'Nov', description: 'Mensualidad Nov', amount: 100, currency: 'USD', quantity: 1, active: true } as any);
    await agent.post('/api/ledger/payments').send({
      inscriptionId: insc.id, schoolPeriodId: period.id, method: 'efectivo', currency: 'USD', amount: 365,
      paymentDate: iso(5), allowDuplicate: true,
    }).expect(201);
  });

  const allocatedByCharge = async () => {
    const charges = await Charge.findAll({ where: { inscriptionId: insc.id }, order: [['id', 'ASC']] });
    const rows = await PaymentAllocation.findAll({ where: { chargeId: charges.map(c => c.id) } });
    const map = new Map<number, number>();
    for (const r of rows) map.set(r.chargeId, round2((map.get(r.chargeId) ?? 0) + Number(r.amount)));
    return { charges, map };
  };
  const round2 = (n: number) => Math.round(n * 100) / 100;

  const addItemCharge = (redistribute?: boolean) =>
    agent.post('/api/ledger/charges').send({
      inscriptionId: insc.id, schoolPeriodId: period.id, type: 'item',
      description: 'Camisa', amount: 50, currency: 'USD', ...(redistribute === undefined ? {} : { redistribute }),
    }).expect(201);

  it('does not move money already allocated when redistribute is not set', async () => {
    const before = await allocatedByCharge();
    await addItemCharge();
    const after = await allocatedByCharge();
    // The academic debts keep exactly the same allocated amounts…
    for (const c of before.charges) {
      expect(after.map.get(c.id) ?? 0).toBeCloseTo(before.map.get(c.id) ?? 0, 2);
    }
    // …and the new item debt starts unpaid.
    const item = after.charges.find(c => c.type === 'item')!;
    expect(after.map.get(item.id) ?? 0).toBeCloseTo(0, 2);
  });

  it('pulls money in order when redistribute is true', async () => {
    await addItemCharge(true);
    const { charges, map } = await allocatedByCharge();
    const item = charges.find(c => c.type === 'item')!;
    const nov = charges.find(c => c.month === 'Nov')!;
    // Items sit before monthly fees: the $50 come out of the last monthly fee.
    expect(map.get(item.id) ?? 0).toBeCloseTo(50, 2);
    expect(map.get(nov.id) ?? 0).toBeCloseTo(50, 2);
  });

  it('bulk creation respects the redistribute flag', async () => {
    const before = await allocatedByCharge();
    await agent.post('/api/ledger/charges/bulk').send({
      redistribute: false,
      charges: [{
        inscriptionId: insc.id, schoolPeriodId: period.id, type: 'item',
        description: 'Pantalón', amount: 40, currency: 'USD', quantity: 1,
      }],
    }).expect(201);
    const after = await allocatedByCharge();
    for (const c of before.charges) {
      expect(after.map.get(c.id) ?? 0).toBeCloseTo(before.map.get(c.id) ?? 0, 2);
    }
    const item = after.charges.find(c => c.type === 'item')!;
    expect(after.map.get(item.id) ?? 0).toBeCloseTo(0, 2);
  });
});
