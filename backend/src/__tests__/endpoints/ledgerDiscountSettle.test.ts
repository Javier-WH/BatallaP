import request from 'supertest';
import app from '@/app';
import {
  Charge, DiscountReason, InscriptionDiscount, PaymentAllocation, PersonRole,
} from '@/models/index';
import {
  createAcademicStructure, createTestInscription, createTestRole, createTestUser,
} from '../helpers/testData';

describe('Discount that settles what is still owed ("completar saldo")', () => {
  let agent: any;
  let insc: any;
  let period: any;
  let reason: any;

  beforeEach(async () => {
    const username = `settle_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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

  const charge = (type: string, month: string | null, amount: number, currency = 'USD') =>
    Charge.create({ inscriptionId: insc.id, schoolPeriodId: period.id, type, month, description: type, amount, currency, quantity: 1, active: true } as any);

  const pay = (amount: number) => agent.post('/api/ledger/payments').send({
    inscriptionId: insc.id, schoolPeriodId: period.id, method: 'efectivo', currency: 'USD', amount,
    paymentDate: new Date().toISOString().slice(0, 10), allowDuplicate: true,
  }).expect(201);

  const settle = (body: any) => agent.post(`/api/ledger/inscriptions/${insc.id}/discounts/settle`).send({ reasonId: reason.id, ...body });

  const allocated = async (chargeId: number) =>
    (await PaymentAllocation.findAll({ where: { chargeId } })).reduce((s, a) => s + Number(a.amount), 0);

  it('previews the pending amount of a month without creating anything', async () => {
    await charge('mensualidad', 'Oct', 100);
    await pay(60);
    const res = await settle({ target: 'month', month: 'Oct', dryRun: true }).expect(200);
    expect(res.body).toMatchObject({ dryRun: true, amount: 40, currency: 'USD' });
    expect(await InscriptionDiscount.count({ where: { inscriptionId: insc.id } })).toBe(0);
  });

  it('a month: waives exactly what is missing and leaves the other months alone', async () => {
    const oct = await charge('mensualidad', 'Oct', 100);
    const nov = await charge('mensualidad', 'Nov', 100);
    await pay(60);
    const res = await settle({ target: 'month', month: 'Oct', note: 'Caso especial' }).expect(201);
    expect(res.body).toMatchObject({ kind: 'fixed', value: 40, appliesTo: 'mensualidad', fromMonth: 'Oct', toMonth: 'Oct' });
    expect(res.body.note).toContain('Caso especial');

    expect(await allocated(oct.id)).toBe(60); // paid money is untouched
    const again = await settle({ target: 'month', month: 'Oct', dryRun: true }).expect(400); // nothing left to waive
    expect(again.body.message).toMatch(/no tiene saldo pendiente/i);
    const novPending = await settle({ target: 'month', month: 'Nov', dryRun: true }).expect(200);
    expect(novPending.body.amount).toBe(100);
    expect(await allocated(nov.id)).toBe(0);
  });

  it('the enrollment: waives the pending part of the whole package', async () => {
    const mat = await charge('matricula', null, 100);
    const adm = await charge('gastos_administrativos', null, 20);
    await pay(70);
    const res = await settle({ target: 'enrollment' }).expect(201);
    expect(res.body).toMatchObject({ kind: 'fixed', value: 50, appliesTo: 'matricula', fromMonth: null, toMonth: null });
    expect((await allocated(mat.id)) + (await allocated(adm.id))).toBe(70);
    await settle({ target: 'enrollment', dryRun: true }).expect(400);
  });

  it('target "cell" also covers month-less extras added by hand (uniform), not just the plan', async () => {
    const mat = await charge('matricula', null, 100);
    const uniform = await charge('item', null, 40);
    await pay(70); // fills the matrícula first: 30 + the 40 uniform still owed
    // The plain enrollment option keeps its old scope: the package alone (30 left on the matrícula)
    const packageOnly = await settle({ target: 'enrollment', dryRun: true }).expect(200);
    expect(packageOnly.body.amount).toBe(30);
    const preview = await settle({ target: 'cell', dryRun: true }).expect(200);
    expect(preview.body).toMatchObject({ amount: 70, currency: 'USD', amounts: [{ currency: 'USD', amount: 70 }] });

    const created = await settle({ target: 'cell' }).expect(201);
    expect(created.body).toMatchObject({ appliesTo: 'casilla', currency: 'USD', value: 70 });
    expect(await allocated(mat.id)).toBeCloseTo(70 - (await allocated(uniform.id)), 2); // paid money stays allocated
    const after = await settle({ target: 'cell', dryRun: true }).expect(400); // everything in the cell is settled
    expect(after.body.message).toMatch(/no tiene saldo pendiente/i);
  });

  it('a cell mixing currencies (EUR plan + USD uniform) gets one rule per currency', async () => {
    await charge('matricula', null, 100, 'EUR');
    await charge('item', null, 40, 'USD');
    // The package-only option cannot mix currencies: the uniform is not part of the package, so it stays single-currency
    const packageOnly = await settle({ target: 'enrollment', dryRun: true }).expect(200);
    expect(packageOnly.body.amounts).toEqual([{ currency: 'EUR', amount: 100 }]);
    const preview = await settle({ target: 'cell', dryRun: true }).expect(200);
    expect(preview.body.amounts).toEqual([{ currency: 'EUR', amount: 100 }, { currency: 'USD', amount: 40 }]);

    const res = await settle({ target: 'cell', note: 'Beca total' }).expect(201);
    expect(res.body.discounts).toHaveLength(2);
    const rows = await InscriptionDiscount.findAll({ where: { inscriptionId: insc.id }, order: [['id', 'ASC']] });
    expect(rows.map(r => [r.appliesTo, r.currency, Number(r.value)])).toEqual([['casilla', 'EUR', 100], ['casilla', 'USD', 40]]);
    await settle({ target: 'cell', dryRun: true }).expect(400);
  });

  it('the cell never includes extraordinary ("otro") or other-month debts', async () => {
    await charge('matricula', null, 100);
    await charge('otro', null, 25);
    await charge('mensualidad', 'Oct', 50);
    const preview = await settle({ target: 'cell', dryRun: true }).expect(200);
    expect(preview.body.amount).toBe(100);
  });

  it('a repeated submission (same clientRequestId) does not create the per-currency rules twice', async () => {
    await charge('matricula', null, 100, 'EUR');
    await charge('item', null, 40, 'USD');
    await settle({ target: 'cell', clientRequestId: 'same-submission' }).expect(201);
    await settle({ target: 'cell', clientRequestId: 'same-submission' }).expect(200);
    expect(await InscriptionDiscount.count({ where: { inscriptionId: insc.id } })).toBe(2);
  });

  it('the whole-cell scope cannot be created through the ordinary discount form', async () => {
    const res = await agent.post(`/api/ledger/inscriptions/${insc.id}/discounts`)
      .send({ reasonId: reason.id, kind: 'fixed', value: 10, appliesTo: 'casilla' }).expect(400);
    expect(res.body.message).toMatch(/Completar saldo/i);
  });

  it('removing the settling discount brings the debt back', async () => {
    await charge('mensualidad', 'Oct', 100);
    await pay(60);
    const res = await settle({ target: 'month', month: 'Oct' }).expect(201);
    await agent.delete(`/api/ledger/discounts/${res.body.id}`).expect(200);
    const preview = await settle({ target: 'month', month: 'Oct', dryRun: true }).expect(200);
    expect(preview.body.amount).toBe(40);
  });

  it('validates the payload', async () => {
    await charge('mensualidad', 'Oct', 100);
    await settle({ target: 'month', month: 'Foo' }).expect(400);
    await settle({ target: 'month' }).expect(400);
    await settle({ target: 'weird' }).expect(400);
    await settle({ target: 'month', month: 'Oct', reasonId: 999999 }).expect(400);
    await agent.post('/api/ledger/inscriptions/999999/discounts/settle').send({ reasonId: reason.id, target: 'enrollment' }).expect(404);
  });
});

describe('Discounts summary in the movements report', () => {
  let agent: any;
  let insc: any;
  let period: any;
  let reason: any;

  beforeEach(async () => {
    const username = `dsum_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const { person } = await createTestUser({ username });
    await PersonRole.create({ personId: person.id, roleId: (await createTestRole('Administrador' as any)).id });
    agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username, password: 'password123' });
    const structure = await createAcademicStructure();
    period = structure.period;
    const { person: student } = await createTestUser({ username: `${username}_s` });
    insc = await createTestInscription(student.id, period.id, structure.grade.id, structure.section.id, { entryMonth: 'Sep' });
    reason = await DiscountReason.create({ name: `Beca ${insc.id}` } as any);
  });

  const charge = (month: string, amount: number, currency = 'USD') =>
    Charge.create({ inscriptionId: insc.id, schoolPeriodId: period.id, type: 'mensualidad', month, description: 'Mensualidad', amount, currency, quantity: 1, active: true } as any);

  it('lists every discount with the money it waives, per currency', async () => {
    await charge('Oct', 100);
    await charge('Nov', 80, 'EUR');
    await agent.post(`/api/ledger/inscriptions/${insc.id}/discounts`)
      .send({ reasonId: reason.id, kind: 'percent', value: 50, appliesTo: 'mensualidad', fromMonth: 'Oct', toMonth: 'Oct' }).expect(201);
    await agent.post(`/api/ledger/inscriptions/${insc.id}/discounts/settle`)
      .send({ reasonId: reason.id, target: 'month', month: 'Nov', note: 'Cortesía' }).expect(201);

    const res = await agent.get('/api/ledger/payments/report').expect(200);
    expect(res.body.discounts).toHaveLength(2);
    const [first, second] = [...res.body.discounts].sort((a: any, b: any) => a.id - b.id);
    expect(first).toMatchObject({ kind: 'percent', value: 50, reasonName: reason.name, amounts: { USD: 50 } });
    expect(second).toMatchObject({ kind: 'fixed', amounts: { EUR: 80 } });
    expect(first.student).toBeTruthy();
  });

  it('stacked discounts never lose more than the debt and add up exactly', async () => {
    await charge('Oct', 100);
    for (const value of [70, 70]) {
      await agent.post(`/api/ledger/inscriptions/${insc.id}/discounts`)
        .send({ reasonId: reason.id, kind: 'fixed', value, appliesTo: 'mensualidad', fromMonth: 'Oct', toMonth: 'Oct' }).expect(201);
    }
    const res = await agent.get('/api/ledger/payments/report').expect(200);
    const total = res.body.discounts.reduce((s: number, d: any) => s + (d.amounts.USD ?? 0), 0);
    expect(total).toBe(100);
  });

  it('ignores inactive discounts and honours the date range', async () => {
    await charge('Oct', 100);
    const created = await agent.post(`/api/ledger/inscriptions/${insc.id}/discounts`)
      .send({ reasonId: reason.id, kind: 'percent', value: 10, appliesTo: 'mensualidad' }).expect(201);
    await agent.put(`/api/ledger/discounts/${created.body.id}`).send({ active: false }).expect(200);
    expect((await agent.get('/api/ledger/payments/report').expect(200)).body.discounts).toHaveLength(0);

    await agent.put(`/api/ledger/discounts/${created.body.id}`).send({ active: true }).expect(200);
    expect((await agent.get('/api/ledger/payments/report?from=2000-01-01&to=2000-01-02').expect(200)).body.discounts).toHaveLength(0);
    expect((await agent.get('/api/ledger/payments/report').expect(200)).body.discounts).toHaveLength(1);
  });
});
