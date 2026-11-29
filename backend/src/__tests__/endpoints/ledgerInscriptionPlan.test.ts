import request from 'supertest';
import app from '@/app';
import {
  Charge, EnrollmentPlan, EnrollmentPlanItem, ExchangeRate, ExchangeRateType, Fee, PersonRole, Payment, PaymentAllocation, SellableItem,
} from '@/models/index';
import {
  createAcademicStructure, createTestInscription, createTestRole, createTestUser,
} from '../helpers/testData';
import { generateChargesForInscription } from '@/services/chargeScheduleService';

/**
 * A student can take a different enrollment plan than the default one (basic enrollment vs. full
 * package with uniform): the plan's items are charged, items it no longer includes are retired
 * (never ones with payments), and optional plans are never the default of anybody.
 */
describe('Ledger: enrollment plan per student', () => {
  let agent: any;
  let ctx: any;
  let basic: EnrollmentPlan;
  let full: EnrollmentPlan;
  let shirt: SellableItem;
  let n = 0;

  const student = async () => {
    n += 1;
    const { person } = await createTestUser({ username: `plan_stu_${n}_${Date.now()}` });
    return createTestInscription(person.id, ctx.period.id, ctx.grade.id, ctx.section.id, { entryMonth: 'Sep' });
  };
  const planChargesOf = (inscriptionId: number) => Charge.findAll({ where: { inscriptionId, active: true }, order: [['id', 'ASC']] });
  const putPlan = (id: number, body: any) => agent.put(`/api/ledger/inscriptions/${id}/enrollment-plan`).send(body);

  const login = async () => {
    const username = `plan_adm_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const { person } = await createTestUser({ username });
    const role = await createTestRole('Administrador' as any);
    await PersonRole.create({ personId: person.id, roleId: role.id });
    agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username, password: 'password123' });
  };

  const setup = async () => {
    await login();
    const structure = await createAcademicStructure();
    await structure.period.update({ status: 'activo' });
    const type = await ExchangeRateType.create({ code: `USD_P${structure.period.id}`, name: 'Dólar', currency: 'USD', isDefault: false, active: true } as any);
    const base = { schoolPeriodId: structure.period.id, exchangeRateTypeId: type.id };
    await Fee.create({ ...base, key: 'mensualidad', name: 'Mensualidad', amount: 55, effectiveMonth: 'Sep' } as any);
    const matricula = await Fee.create({ ...base, key: 'matricula', name: 'Matrícula', amount: 55, effectiveMonth: 'Sep' } as any);
    const gastos = await Fee.create({ ...base, key: 'gastos_administrativos', name: 'Gastos', amount: 30, effectiveMonth: 'Sep' } as any);
    shirt = await SellableItem.create({ name: 'Franela', amount: 10, exchangeRateTypeId: type.id, active: true } as any);
    basic = await EnrollmentPlan.create({ schoolPeriodId: structure.period.id, targetExchangeRateTypeId: type.id, name: 'Inscripción básica', effectiveMonth: 'Sep' } as any);
    full = await EnrollmentPlan.create({ schoolPeriodId: structure.period.id, targetExchangeRateTypeId: type.id, name: 'Paquete completo', effectiveMonth: 'Sep', autoApply: false } as any);
    for (const p of [basic, full]) {
      await EnrollmentPlanItem.create({ enrollmentPlanId: p.id, itemType: 'fee', feeId: matricula.id, quantity: 1 } as any);
      await EnrollmentPlanItem.create({ enrollmentPlanId: p.id, itemType: 'fee', feeId: gastos.id, quantity: 1 } as any);
    }
    await EnrollmentPlanItem.create({ enrollmentPlanId: full.id, itemType: 'sellable_item', sellableItemId: shirt.id, quantity: 2 } as any);
    ctx = { ...structure };
  };

  it('an optional plan is never the default, and lists both plans for the student', async () => {
    await setup();
    const insc = await student();
    await generateChargesForInscription(insc.id);
    expect((await planChargesOf(insc.id)).some(c => c.type === 'item')).toBe(false);

    const info = await agent.get(`/api/ledger/inscriptions/${insc.id}/enrollment-plan`).expect(200);
    expect(info.body.currentPlanId).toBe(basic.id);
    expect(info.body.inForcePlanId).toBe(basic.id);
    expect(info.body.plans.map((p: any) => p.name)).toEqual(['Inscripción básica', 'Paquete completo']);
    expect(info.body.plans[1].items.map((i: any) => i.name)).toContain('Franela');
  });

  it('assigns the full package (dry run first), charging the uniform, then goes back and retires it', async () => {
    await setup();
    const insc = await student();
    await generateChargesForInscription(insc.id);
    const before = (await planChargesOf(insc.id)).length;

    const dry = await putPlan(insc.id, { enrollmentPlanId: full.id, dryRun: true }).expect(200);
    expect(dry.body.create.map((c: any) => c.description)).toEqual(['Franela x2']);
    expect((await planChargesOf(insc.id)).length).toBe(before);
    expect((await Charge.findOne({ where: { inscriptionId: insc.id, type: 'item' } }))).toBeNull();

    const applied = await putPlan(insc.id, { enrollmentPlanId: full.id }).expect(200);
    expect(applied.body.created).toBe(1);
    const item = (await planChargesOf(insc.id)).find(c => c.type === 'item')!;
    expect(item.quantity).toBe(2);
    expect(Number(item.amount)).toBe(20);

    // Back to the default plan (null): the unpaid uniform is retired.
    const back = await putPlan(insc.id, { enrollmentPlanId: basic.id }).expect(200);
    expect(back.body.retired).toBe(1);
    expect((await planChargesOf(insc.id)).some(c => c.type === 'item')).toBe(false);
  });

  it('keeps a uniform that already has payments, and rejects plans of another period', async () => {
    await setup();
    const insc = await student();
    await generateChargesForInscription(insc.id);
    await putPlan(insc.id, { enrollmentPlanId: full.id }).expect(200);
    const item = (await planChargesOf(insc.id)).find(c => c.type === 'item')!;
    await Payment.create({ inscriptionId: insc.id, schoolPeriodId: ctx.period.id, chargeId: item.id, amount: 5, currency: 'USD', method: 'efectivo', paymentDate: new Date() } as any);

    const back = await putPlan(insc.id, { enrollmentPlanId: null }).expect(200);
    expect(back.body.retired).toBe(0);
    expect(back.body.keptWithPayments).toBe(1);
    expect((await planChargesOf(insc.id)).some(c => c.type === 'item')).toBe(true);

    await putPlan(insc.id, { enrollmentPlanId: 999999 }).expect(400);
  });

  it('the period-wide sync respects each student\'s assigned plan', async () => {
    await setup();
    const withFull = await student();
    const regular = await student();
    await generateChargesForInscription(regular.id);
    await putPlan(withFull.id, { enrollmentPlanId: full.id }).expect(200);

    const preview = await agent.post('/api/payments/charges/preview').send({}).expect(200);
    expect(preview.body.retire.charges).toBe(0);
    expect(preview.body.generate.charges).toBe(0);
    expect((await planChargesOf(regular.id)).some(c => c.type === 'item')).toBe(false);
  });

  it('switching to a plan in another currency recalculates the debts that already have payments and re-spreads the money', async () => {
    await setup();
    const usd = await ExchangeRateType.findOne({ where: { code: `USD_P${ctx.period.id}` } });
    const eur = await ExchangeRateType.create({ code: `EUR_P${ctx.period.id}`, name: 'Euro', currency: 'EUR', isDefault: false, active: true } as any);
    const day = new Date().toISOString().slice(0, 10);
    await ExchangeRate.create({ exchangeRateTypeId: usd!.id, rate: 40, date: day } as any);
    await ExchangeRate.create({ exchangeRateTypeId: eur.id, rate: 50, date: day } as any);
    const euroPlan = await EnrollmentPlan.create({ schoolPeriodId: ctx.period.id, targetExchangeRateTypeId: eur.id, conversionMode: 'same_amount', name: 'Plan en euros', effectiveMonth: 'Sep', autoApply: false } as any);
    const fees = await Fee.findAll({ where: { schoolPeriodId: ctx.period.id, key: ['matricula', 'gastos_administrativos'] } });
    for (const f of fees) await EnrollmentPlanItem.create({ enrollmentPlanId: euroPlan.id, itemType: 'fee', feeId: f.id, quantity: 1 } as any);

    const insc = await student();
    await generateChargesForInscription(insc.id);
    // 30 USD paid at 40 Bs/USD = 1200 Bs, spread over the USD enrollment debts.
    await agent.post('/api/ledger/payments').send({
      inscriptionId: insc.id, schoolPeriodId: ctx.period.id, method: 'efectivo', currency: 'USD', amount: 30,
      paymentDate: day, allowDuplicate: true,
    }).expect(201);

    const dry = await putPlan(insc.id, { enrollmentPlanId: euroPlan.id, dryRun: true }).expect(200);
    expect(dry.body.update.length).toBeGreaterThan(0);
    expect(dry.body.update.some((u: any) => u.hasPayments)).toBe(true);

    const applied = await putPlan(insc.id, { enrollmentPlanId: euroPlan.id }).expect(200);
    expect(applied.body.updated).toBeGreaterThan(0);

    const enrollment = (await planChargesOf(insc.id)).filter(c => ['matricula', 'gastos_administrativos'].includes(c.type));
    expect(enrollment.length).toBe(2);
    expect(enrollment.every(c => c.currency === 'EUR')).toBe(true);

    // The payment now sits on the EUR debts: 1200 Bs at 50 Bs/EUR = 24 EUR; nothing is left on stale USD debts.
    const allocs = await PaymentAllocation.findAll({ where: { chargeId: enrollment.map(c => c.id) } });
    expect(allocs.reduce((sum, a) => sum + Number(a.amount), 0)).toBeCloseTo(24, 1);
    const all = await PaymentAllocation.findAll({ include: [{ model: Payment, as: 'payment', where: { inscriptionId: insc.id } }] });
    expect(all.length).toBe(allocs.length);
  });
});
