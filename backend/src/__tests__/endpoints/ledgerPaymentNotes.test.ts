import request from 'supertest';
import app from '@/app';
import { Charge, Payment, PersonRole } from '@/models/index';
import {
  createAcademicStructure, createTestInscription, createTestRole, createTestUser,
} from '../helpers/testData';

/** Payments carry an optional free-text note, set at registration or edited afterwards. */
describe('Payment notes', () => {
  let agent: any;
  let insc: any;
  let period: any;
  const today = new Date().toISOString().slice(0, 10);

  beforeEach(async () => {
    const username = `pn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const { person } = await createTestUser({ username });
    await PersonRole.create({ personId: person.id, roleId: (await createTestRole('Administrador' as any)).id });
    agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username, password: 'password123' });
    const structure = await createAcademicStructure();
    period = structure.period;
    const { person: student } = await createTestUser({ username: `${username}_s` });
    insc = await createTestInscription(student.id, period.id, structure.grade.id, structure.section.id, { entryMonth: 'Sep' });
    await Charge.create({ inscriptionId: insc.id, schoolPeriodId: period.id, type: 'mensualidad', month: 'Oct', description: 'Mensualidad', amount: 100, currency: 'USD', quantity: 1, active: true } as any);
  });

  const pay = (extra: any = {}) => agent.post('/api/ledger/payments').send({
    inscriptionId: insc.id, schoolPeriodId: period.id, method: 'efectivo', currency: 'USD', amount: 50, paymentDate: today, allowDuplicate: true, ...extra,
  });

  it('stores a note on any method at registration', async () => {
    const res = await pay({ notes: 'Paga la mitad; el resto el lunes' }).expect(201);
    expect((await Payment.findByPk(res.body.id))!.notes).toBe('Paga la mitad; el resto el lunes');
  });

  it('adds, edits and clears a note afterwards', async () => {
    const res = await pay().expect(201);
    const set = await agent.put(`/api/ledger/payments/${res.body.id}/notes`).send({ notes: '  Lo trajo un tío  ' }).expect(200);
    expect(set.body.notes).toBe('Lo trajo un tío');
    await agent.put(`/api/ledger/payments/${res.body.id}/notes`).send({ notes: '' }).expect(200);
    expect((await Payment.findByPk(res.body.id))!.notes).toBeNull();
  });

  it('does not allow emptying the note of an "otro" payment, nor a note that is too long', async () => {
    const other = await pay({ method: 'otro', notes: 'Cheque 0045' }).expect(201);
    await agent.put(`/api/ledger/payments/${other.body.id}/notes`).send({ notes: ' ' }).expect(400);
    const plain = await pay().expect(201);
    await agent.put(`/api/ledger/payments/${plain.body.id}/notes`).send({ notes: 'x'.repeat(1001) }).expect(400);
    await agent.put('/api/ledger/payments/999999/notes').send({ notes: 'x' }).expect(404);
  });

  it('a note on a shared payment is shared by every row of the group', async () => {
    const group = 'grp-1';
    const a = await Payment.create({ inscriptionId: insc.id, schoolPeriodId: period.id, amount: 10, currency: 'USD', method: 'efectivo', paymentDate: new Date(), paymentGroupId: group } as any);
    const b = await Payment.create({ inscriptionId: insc.id, schoolPeriodId: period.id, amount: 5, currency: 'USD', method: 'efectivo', paymentDate: new Date(), paymentGroupId: group } as any);
    await agent.put(`/api/ledger/payments/${a.id}/notes`).send({ notes: 'Transferencia de la abuela' }).expect(200);
    expect((await Payment.findByPk(b.id))!.notes).toBe('Transferencia de la abuela');
  });
});
