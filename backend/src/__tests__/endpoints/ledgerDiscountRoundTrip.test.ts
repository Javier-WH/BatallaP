import request from 'supertest';
import app from '@/app';
import {
  Charge, DiscountReason, ExchangeRate, ExchangeRateType, PaymentAllocation, PersonRole,
} from '@/models/index';
import {
  createAcademicStructure, createTestInscription, createTestRole, createTestUser,
} from '../helpers/testData';

/**
 * Adding a discount and then deleting it must leave every payment allocation exactly
 * as it was before: the debt after the round trip equals the debt before it.
 */
describe('Discount add + delete round trip leaves the debt unchanged', () => {
  let agent: any;
  let insc: any;
  let period: any;
  let reason: any;

  const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);

  beforeEach(async () => {
    const username = `rt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const { person } = await createTestUser({ username });
    await PersonRole.create({ personId: person.id, roleId: (await createTestRole('Administrador' as any)).id });
    agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username, password: 'password123' });
    const structure = await createAcademicStructure();
    period = structure.period;
    const { person: student } = await createTestUser({ username: `${username}_s` });
    insc = await createTestInscription(student.id, period.id, structure.grade.id, structure.section.id, { entryMonth: 'Sep' });
    reason = await DiscountReason.create({ name: `Motivo ${insc.id}` } as any);
    const eur = await ExchangeRateType.create({ code: `EUR_RT${period.id}`, name: 'Euro', currency: 'EUR', isDefault: true, active: true } as any);
    await ExchangeRate.create({ exchangeRateTypeId: eur.id, rate: 210, date: iso(30) } as any);
    await ExchangeRate.create({ exchangeRateTypeId: eur.id, rate: 230, date: iso(10) } as any);
    await ExchangeRate.create({ exchangeRateTypeId: eur.id, rate: 250, date: iso(1) } as any);
  });

  const charge = (type: string, month: string | null, amount: number, currency = 'EUR') =>
    Charge.create({ inscriptionId: insc.id, schoolPeriodId: period.id, type, month, description: type, amount, currency, quantity: 1, active: true } as any);

  const pay = (currency: string, amount: number, daysAgo: number) =>
    agent.post('/api/ledger/payments').send({
      inscriptionId: insc.id, schoolPeriodId: period.id, method: 'efectivo', currency, amount,
      paymentDate: iso(daysAgo), allowDuplicate: true,
    }).expect(201);

  const snapshot = async () => {
    const charges = await Charge.findAll({ where: { inscriptionId: insc.id }, order: [['id', 'ASC']] });
    const rows = await PaymentAllocation.findAll({ where: { chargeId: charges.map(c => c.id) }, order: [['chargeId', 'ASC'], ['paymentId', 'ASC']] });
    return rows.map(r => `${r.chargeId}:${r.paymentId}:${Number(r.amount).toFixed(2)}:${Number(r.amountVES).toFixed(2)}`);
  };

  const roundTrip = async (body: any) => {
    const before = await snapshot();
    const created = await agent.post(`/api/ledger/inscriptions/${insc.id}/discounts`)
      .send({ reasonId: reason.id, appliesTo: 'todo', ...body }).expect(201);
    await agent.delete(`/api/ledger/discounts/${created.body.id}`).expect(200);
    expect(await snapshot()).toEqual(before);
  };

  it('USD payments covering several months, percent discount', async () => {
    for (const m of ['Oct', 'Nov', 'Dic', 'Ene']) await charge('mensualidad', m, 100, 'USD');
    await pay('USD', 130, 5);
    await pay('USD', 90, 3);
    await pay('USD', 70, 1);
    await roundTrip({ kind: 'percent', value: 30 });
  });

  it('bolívar payments at different rates against EUR debts, percent discount', async () => {
    await charge('matricula', null, 165);
    for (const m of ['Oct', 'Nov', 'Dic']) await charge('mensualidad', m, 55);
    await pay('VES', 20000, 30);
    await pay('VES', 17000, 10);
    await pay('VES', 9000, 1);
    await roundTrip({ kind: 'percent', value: 40 });
  });

  it('bolívar payments against EUR debts, fixed discount on tuition only', async () => {
    await charge('matricula', null, 165);
    for (const m of ['Oct', 'Nov', 'Dic', 'Ene']) await charge('mensualidad', m, 55);
    await pay('VES', 25000, 30);
    await pay('VES', 13000, 10);
    await pay('USD', 40, 1);
    await roundTrip({ kind: 'fixed', value: 20, appliesTo: 'mensualidad' });
  });

  it('discount on the enrollment with items and extraordinary debts present', async () => {
    await charge('matricula', null, 165);
    await charge('item', 'Oct', 30);
    await charge('otro', null, 25);
    for (const m of ['Oct', 'Nov']) await charge('mensualidad', m, 55);
    await pay('VES', 30000, 30);
    await pay('EUR', 60, 10);
    await pay('VES', 5000, 1);
    await roundTrip({ kind: 'percent', value: 50, appliesTo: 'matricula' });
  });
});
