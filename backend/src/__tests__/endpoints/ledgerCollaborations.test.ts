import request from 'supertest';
import app from '@/app';
import {
  Charge, Collaboration, ExchangeRate, ExchangeRateType, PersonRole, Payment, PaymentAllocation,
} from '@/models/index';
import {
  createAcademicStructure, createTestInscription, createTestPeriod, createTestRole, createTestSection, createTestUser,
} from '../helpers/testData';
import { inscriptionDebtSummary } from '@/services/debtBalanceService';
import { carryOverDebts } from '@/services/debtCarryoverService';

/**
 * Collaborations: occasional collections (Christmas activities, carnival…) charged per student outside the
 * academic plan. They are not debt, payments only reach them when asked, and they never pass to the next period.
 */
describe('Ledger: collaborations', () => {
  let agent: any;
  let ctx: any;
  let students: any[];
  const day = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

  const apply = (body: any) => agent.post('/api/ledger/collaborations/apply').send({
    schoolPeriodId: ctx.period.id, gradeId: ctx.grade.id, sectionId: ctx.section.id, ...body,
  });
  const newCollab = (extra: any = {}) => apply({
    name: 'Navidad', amount: 3000, currency: 'VES', startDate: day(-5), endDate: day(20), ...extra,
  });
  const collabCharge = (inscriptionId: number) => Charge.findOne({ where: { inscriptionId, type: 'colaboracion' } });
  const pay = (inscriptionId: number, body: any) => agent.post('/api/ledger/payments').send({
    inscriptionId, schoolPeriodId: ctx.period.id, method: 'efectivo', currency: 'VES', amount: 1000,
    paymentDate: day(), allowDuplicate: true, ...body,
  });
  const ledgerStudent = async (inscriptionId: number) => {
    const res = await agent.get(`/api/ledger/${ctx.period.id}/${ctx.grade.id}/${ctx.section.id}`).expect(200);
    return res.body.students.find((s: any) => s.inscriptionId === inscriptionId);
  };

  beforeEach(async () => {
    const username = `col_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const { person } = await createTestUser({ username });
    await PersonRole.create({ personId: person.id, roleId: (await createTestRole('Administrador' as any)).id });
    agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username, password: 'password123' });
    ctx = await createAcademicStructure();
    await ctx.period.update({ status: 'activo' });
    const ves = await ExchangeRateType.create({ code: `USD_C${ctx.period.id}`, name: 'Dólar', currency: 'USD', isDefault: true, active: true } as any);
    await ExchangeRate.create({ exchangeRateTypeId: ves.id, rate: 40, date: day(-30) } as any);
    students = [];
    for (let i = 0; i < 2; i++) {
      const { person: p } = await createTestUser({ username: `${username}_s${i}` });
      students.push(await createTestInscription(p.id, ctx.period.id, ctx.grade.id, ctx.section.id, { entryMonth: 'Sep' }));
    }
    // A regular debt so "auto" has something to pay.
    for (const s of students) {
      await Charge.create({ inscriptionId: s.id, schoolPeriodId: ctx.period.id, type: 'mensualidad', month: 'Oct', description: 'Mensualidad', amount: 100, currency: 'VES', quantity: 1, active: true } as any);
    }
  });

  it('creates a collaboration for the whole section, with its dates as the due date', async () => {
    const res = await newCollab().expect(201);
    expect(res.body.created).toBe(2);
    expect(res.body.collaboration).toMatchObject({ name: 'Navidad', amount: 3000, currency: 'VES', phase: 'active' });
    for (const s of students) {
      const c = (await collabCharge(s.id))!;
      expect(Number(c.amount)).toBe(3000);
      expect(c.description).toBe('Navidad');
      expect(c.dueDate!.toISOString().slice(0, 10)).toBe(day(20));
    }
  });

  it('requires a valid reason, amount and collection dates', async () => {
    await newCollab({ startDate: undefined }).expect(400);
    await newCollab({ endDate: day(-10) }).expect(400);
    await newCollab({ name: ' ' }).expect(400);
    await newCollab({ amount: 0 }).expect(400);
    expect(await Collaboration.count()).toBe(0);
  });

  it('reports the phase of the collection window', async () => {
    await newCollab({ name: 'Próxima', startDate: day(3), endDate: day(10) }).expect(201);
    await newCollab({ name: 'Vencida', startDate: day(-20), endDate: day(-2) }).expect(201);
    const list = await agent.get('/api/ledger/collaborations').query({ schoolPeriodId: ctx.period.id }).expect(200);
    const phase = (name: string) => list.body.find((c: any) => c.name === name).phase;
    expect(phase('Próxima')).toBe('upcoming');
    expect(phase('Vencida')).toBe('ended');
  });

  it('an existing collaboration is reused in another section without retyping it', async () => {
    const created = await newCollab().expect(201);
    const other = await createTestSection({ name: 'B' });
    const { person } = await createTestUser({ username: `other_${Date.now()}` });
    const stranger = await createTestInscription(person.id, ctx.period.id, ctx.grade.id, other.id, { entryMonth: 'Sep' });

    const before = await agent.get('/api/ledger/collaborations')
      .query({ schoolPeriodId: ctx.period.id, gradeId: ctx.grade.id, sectionId: other.id }).expect(200);
    expect(before.body[0].appliedToSection).toBe(false);

    const reused = await agent.post('/api/ledger/collaborations/apply').send({
      schoolPeriodId: ctx.period.id, gradeId: ctx.grade.id, sectionId: other.id, collaborationId: created.body.collaboration.id,
    }).expect(200);
    expect(reused.body.created).toBe(1);
    expect(await Collaboration.count()).toBe(1);
    expect(Number((await collabCharge(stranger.id))!.amount)).toBe(3000);

    // Repeating it skips whoever already has it.
    const again = await agent.post('/api/ledger/collaborations/apply').send({
      schoolPeriodId: ctx.period.id, gradeId: ctx.grade.id, sectionId: other.id, collaborationId: created.body.collaboration.id,
    }).expect(200);
    expect(again.body).toMatchObject({ created: 0, alreadyHad: 1 });
  });

  it('refuses a second collaboration with the same name in the period, and two simultaneous submissions create one', async () => {
    await newCollab().expect(201);
    const dup = await newCollab().expect(409);
    expect(dup.body.code).toBe('COLLABORATION_EXISTS');

    const [a, b] = await Promise.all([newCollab({ name: 'Carnaval' }), newCollab({ name: 'Carnaval' })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await Collaboration.count({ where: { name: 'Carnaval' } })).toBe(1);
  });

  it('a collaboration is not debt: it stays out of the ledger buckets, totals and debt summary', async () => {
    await newCollab().expect(201);
    const s = await ledgerStudent(students[0].id);
    expect(s.collaborations).toHaveLength(1);
    expect(s.collaborations[0]).toMatchObject({ name: 'Navidad', amount: 3000, paid: 0, remaining: 3000, status: 'pending', phase: 'active' });
    // Only the regular 100 VES of October counts as charged.
    expect(s.months.Oct.totalCharged).toBe(100);
    expect(s.enrollment.charges ?? []).toHaveLength(0);
    expect(s.other.charges).toHaveLength(0);

    const summary = await inscriptionDebtSummary(students[0].id);
    expect(summary.totals.VES.charged).toBe(100);
  });

  it('"auto" payments never touch a collaboration unless asked to', async () => {
    await newCollab().expect(201);
    await pay(students[0].id, { amount: 500 }).expect(201);
    const c = (await collabCharge(students[0].id))!;
    expect(await PaymentAllocation.count({ where: { chargeId: c.id } })).toBe(0);
    const mensualidad = (await Charge.findOne({ where: { inscriptionId: students[0].id, type: 'mensualidad' } }))!;
    // The excess stays as credit on the last regular debt: it never spills into the collaboration.
    expect(Number((await PaymentAllocation.findOne({ where: { chargeId: mensualidad.id } }))!.amount)).toBe(500);
  });

  it('"auto" with the option queues the collaboration after the regular debts', async () => {
    await newCollab().expect(201);
    const res = await pay(students[0].id, { amount: 1100, includeCollaborations: true }).expect(201);
    expect((await Payment.findByPk(res.body.id))!.allocationScope).toBe('autoCollab');
    const c = (await collabCharge(students[0].id))!;
    const mensualidad = (await Charge.findOne({ where: { inscriptionId: students[0].id, type: 'mensualidad' } }))!;
    expect(Number((await PaymentAllocation.findOne({ where: { chargeId: mensualidad.id } }))!.amount)).toBe(100);
    expect(Number((await PaymentAllocation.findOne({ where: { chargeId: c.id } }))!.amount)).toBe(1000);
    const s = await ledgerStudent(students[0].id);
    expect(s.collaborations[0]).toMatchObject({ paid: 1000, remaining: 2000, status: 'partial' });
  });

  it('a payment aimed only at the collaboration does not touch the regular debts, and shows who paid', async () => {
    await newCollab().expect(201);
    const c = (await collabCharge(students[0].id))!;
    const res = await pay(students[0].id, { scope: 'collaboration', chargeId: c.id, amount: 3000 }).expect(201);
    expect((await Payment.findByPk(res.body.id))!.allocationScope).toBe('collaboration');
    const mensualidad = (await Charge.findOne({ where: { inscriptionId: students[0].id, type: 'mensualidad' } }))!;
    expect(await PaymentAllocation.count({ where: { chargeId: mensualidad.id } })).toBe(0);

    const paid = await ledgerStudent(students[0].id);
    expect(paid.collaborations[0]).toMatchObject({ status: 'paid', remaining: 0 });
    expect(paid.collaborationPayments.map((p: any) => p.id)).toEqual([res.body.id]);
    const other = await ledgerStudent(students[1].id);
    expect(other.collaborations[0].status).toBe('pending');
    // The regular totals did not receive that money.
    expect(paid.months.Oct.totalPaid).toBe(0);

    const list = await agent.get('/api/ledger/collaborations').query({ schoolPeriodId: ctx.period.id }).expect(200);
    expect(list.body[0]).toMatchObject({ students: 2, paidStudents: 1, collected: 3000, expected: 6000 });
  });

  it('rejects a collaboration payment when nothing is pending, and keeps the payment after a rebuild', async () => {
    await pay(students[0].id, { scope: 'collaboration' }).expect(400);
    await newCollab().expect(201);
    const c = (await collabCharge(students[0].id))!;
    await pay(students[0].id, { scope: 'collaboration', chargeId: c.id, amount: 1000, paymentDate: day(-1) }).expect(201);
    // A payment dated earlier forces every allocation to be replayed in date order.
    await pay(students[0].id, { amount: 100, paymentDate: day(-3) }).expect(201);
    expect(Number((await PaymentAllocation.findOne({ where: { chargeId: c.id } }))!.amount)).toBe(1000);
  });

  it('deleting is refused once somebody paid; removing from a section only drops unpaid students', async () => {
    const created = await newCollab().expect(201);
    const id = created.body.collaboration.id;
    const c = (await collabCharge(students[0].id))!;
    await pay(students[0].id, { scope: 'collaboration', chargeId: c.id, amount: 500 }).expect(201);

    await agent.delete(`/api/ledger/collaborations/${id}`).expect(400);
    const removed = await agent.delete(`/api/ledger/collaborations/${id}/section`)
      .query({ gradeId: ctx.grade.id, sectionId: ctx.section.id }).expect(200);
    expect(removed.body).toEqual({ removed: 1, keptWithPayments: 1 });
    expect(await collabCharge(students[1].id)).toBeNull();
    expect(await collabCharge(students[0].id)).not.toBeNull();
  });

  it('deletes a collaboration nobody paid, and moves its dates', async () => {
    const created = await newCollab().expect(201);
    const id = created.body.collaboration.id;
    const moved = await agent.put(`/api/ledger/collaborations/${id}`).send({ startDate: day(-1), endDate: day(40) }).expect(200);
    expect(moved.body.endDate).toBe(day(40));
    expect((await collabCharge(students[0].id))!.dueDate!.toISOString().slice(0, 10)).toBe(day(40));
    await agent.put(`/api/ledger/collaborations/${id}`).send({ startDate: day(5), endDate: day(1) }).expect(400);

    await agent.delete(`/api/ledger/collaborations/${id}`).expect(200);
    expect(await Collaboration.count()).toBe(0);
    expect(await Charge.count({ where: { type: 'colaboracion' } })).toBe(0);
  });

  it('is not inherited by the next school period', async () => {
    await newCollab().expect(201);
    const next = await createTestPeriod({ period: '2027-2028', name: 'Año Escolar 2027-2028', startYear: 2027, endYear: 2028, status: 'activo' });
    const { person } = await createTestUser({ username: `next_${Date.now()}` });
    const newInscription = await createTestInscription(person.id, next.id, ctx.grade.id, ctx.section.id);
    await carryOverDebts(students[0].id, newInscription.id);

    expect(await Charge.count({ where: { inscriptionId: newInscription.id, type: 'colaboracion' } })).toBe(0);
    // Each period has its own catalog.
    const list = await agent.get('/api/ledger/collaborations').query({ schoolPeriodId: next.id }).expect(200);
    expect(list.body).toEqual([]);
  });
});
