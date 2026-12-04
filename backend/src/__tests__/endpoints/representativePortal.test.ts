import request from 'supertest';
import app from '@/app';
import {
  BankConnection, Bank, Charge, GuardianProfile, StudentGuardian, Payment, Setting,
} from '@/models/index';
import { createTestUser, createTestRole, createAcademicStructure, createTestInscription } from '../helpers/testData';
import { PersonRole } from '@/models/index';

import { resetVerificationLimits } from '@/controllers/representativeController';
import * as bdv from '@/services/bdvVerificationService';

// The bank is never contacted: setup.ts loads the app first, so a jest.mock would come too late — spy instead.
const mockBdv = jest.spyOn(bdv, 'verifyBdvPayment') as unknown as jest.Mock;

/**
 * Representative portal: a representative only reaches the students linked to their guardian
 * profile, verified bank payments (amount reported by the bank) settle those students' debts,
 * and the report card obeys the school's solvency month.
 */
describe('Representative portal', () => {
  let agent: any;
  let structure: any;
  let ownIns: any;
  let siblingIns: any;
  let strangerIns: any;
  let connectionId: number;

  const mkCharge = (inscriptionId: number, over: any) => Charge.create({
    inscriptionId, schoolPeriodId: structure.period.id, month: null, currency: 'VES', quantity: 1, active: true, ...over,
  } as any);

  const verifyBody = (over: any = {}) => ({
    connectionId, method: 'transferencia', bankCode: '0134', last4: '1567', date: '2026-10-05', ...over,
  });

  beforeEach(async () => {
    resetVerificationLimits();
    mockBdv.mockReset();
    mockBdv.mockResolvedValue({ found: false });
    structure = await createAcademicStructure();
    await Bank.findOrCreate({ where: { code: '0134' }, defaults: { code: '0134', name: 'Banesco Banco Universal', shortName: 'Banesco' } as any });

    const { person: rep } = await createTestUser({ username: 'rep_user', document: '15111222' });
    const role = await createTestRole('Representante');
    await PersonRole.create({ personId: rep.id, roleId: role.id });
    const profile = await GuardianProfile.create({
      firstName: 'Rep', lastName: 'Uno', documentType: 'Venezolano', document: '15111222', phone: '0414-0000000',
      email: 'rep@example.com', residenceState: 'Lara', residenceMunicipality: 'Iribarren', residenceParish: 'Catedral', address: 'Calle 1',
    } as any);

    const { person: own } = await createTestUser({ username: 'rep_child1', firstName: 'Ana', lastName: 'Uno' });
    const { person: sib } = await createTestUser({ username: 'rep_child2', firstName: 'Beto', lastName: 'Uno' });
    const { person: other } = await createTestUser({ username: 'rep_stranger', firstName: 'Zoe', lastName: 'Ajena' });
    ownIns = await createTestInscription(own.id, structure.period.id, structure.grade.id, structure.section.id);
    siblingIns = await createTestInscription(sib.id, structure.period.id, structure.grade.id, structure.section.id);
    strangerIns = await createTestInscription(other.id, structure.period.id, structure.grade.id, structure.section.id);
    await StudentGuardian.create({ studentId: own.id, guardianId: profile.id, relationship: 'mother', isRepresentative: true });
    await StudentGuardian.create({ studentId: sib.id, guardianId: profile.id, relationship: 'mother', isRepresentative: true });

    await mkCharge(ownIns.id, { type: 'matricula', description: 'Matrícula', amount: 1000 });
    await mkCharge(siblingIns.id, { type: 'matricula', description: 'Matrícula', amount: 600 });
    await mkCharge(strangerIns.id, { type: 'matricula', description: 'Matrícula', amount: 999 });

    const conn = await BankConnection.create({
      provider: 'bdv_natural', label: 'Cuenta principal', username: 'secret-user', password: 'secret-pass',
      accountNumber: '01020213210000285171', holderName: 'Colegio Prueba', holderDocument: 'J-12345678-9', mobilePhone: '04141234567',
    } as any);
    connectionId = conn.id;

    agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username: 'rep_user', password: 'password123' });
  });

  it('rejects anonymous users and users who are not representatives', async () => {
    await request(app).get('/api/representative/overview').expect(401);
    const other = request.agent(app);
    await createTestUser({ username: 'plain_user' });
    await other.post('/api/auth/login').send({ username: 'plain_user', password: 'password123' });
    await other.get('/api/representative/overview').expect(403);
  });

  it('overview lists only the represented students with what they owe', async () => {
    const res = await agent.get('/api/representative/overview').expect(200);
    const names = res.body.students.map((s: any) => s.firstName).sort();
    expect(names).toEqual(['ANA', 'BETO']);
    expect(res.body.totals.VES).toBeCloseTo(1600, 2);
  });

  it('payment accounts expose collection data and never credentials', async () => {
    const res = await agent.get('/api/representative/payment-accounts').expect(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ accountNumber: '01020213210000285171', holderName: 'Colegio Prueba', bankCode: '0102' });
    expect(res.body[0].methods).toEqual(['transferencia', 'pago_movil']);
    expect(JSON.stringify(res.body)).not.toMatch(/secret/);
  });

  it('a payment not found at the bank registers nothing', async () => {
    mockBdv.mockResolvedValue({ found: false, message: 'No encontrado' });
    const res = await agent.post('/api/representative/verify-payment').send(verifyBody()).expect(200);
    expect(res.body.verified).toBe(false);
    expect(await Payment.count()).toBe(0);
  });

  it('a verified payment takes the bank amount and splits it over the representative students', async () => {
    mockBdv.mockResolvedValue({ found: true, movement: { amount: 800, date: '2026-10-05', reference: '0001567', description: 'x' } });
    const res = await agent.post('/api/representative/verify-payment').send(verifyBody()).expect(200);
    expect(res.body.verified).toBe(true);
    expect(res.body.amount).toBe(800);
    expect(res.body.remaining.VES).toBeCloseTo(800, 2);
    const payments = await Payment.findAll();
    expect(payments.reduce((s, p) => s + Number(p.amount), 0)).toBeCloseTo(800, 2);
    expect(payments.every(p => p.method === 'transferencia' && p.reference === '1567' && p.bank === 'Banesco')).toBe(true);
    expect(payments.some(p => p.inscriptionId === strangerIns.id)).toBe(false);
  });

  it('the same bank operation cannot be registered twice', async () => {
    mockBdv.mockResolvedValue({ found: true, movement: { amount: 500, date: '2026-10-05', reference: '0001567', description: 'x' } });
    await agent.post('/api/representative/verify-payment').send(verifyBody()).expect(200);
    const again = await agent.post('/api/representative/verify-payment').send(verifyBody()).expect(409);
    expect(again.body.message).toMatch(/ya fue registrado/);
  });

  it('refuses students that are not the representative\'s and unavailable accounts', async () => {
    await agent.post('/api/representative/verify-payment').send(verifyBody({ inscriptionIds: [strangerIns.id] })).expect(403);
    await agent.post('/api/representative/verify-payment').send(verifyBody({ connectionId: 9999 })).expect(400);
    expect(mockBdv).not.toHaveBeenCalled();
  });

  it('limits repeated verification attempts', async () => {
    mockBdv.mockResolvedValue({ found: false });
    for (let i = 0; i < 5; i++) await agent.post('/api/representative/verify-payment').send(verifyBody()).expect(200);
    await agent.post('/api/representative/verify-payment').send(verifyBody()).expect(429);
  });

  it('history only shows the representative\'s students', async () => {
    const res = await agent.get('/api/representative/history').expect(200);
    expect(res.body.map((h: any) => h.inscriptionId).sort()).toEqual([ownIns.id, siblingIns.id].sort());
    await agent.get(`/api/representative/history?inscriptionId=${strangerIns.id}`).expect(403);
  });

  describe('report card solvency', () => {
    const personOf = async (ins: any) => ins.personId as number;

    it('is open when the school sets no limit month', async () => {
      const res = await agent.get('/api/representative/overview').expect(200);
      expect(res.body.students.every((s: any) => s.reportCard.allowed)).toBe(true);
    });

    it('blocks a student with pending enrollment debt and opens it once paid', async () => {
      await Setting.create({ key: 'report_card_solvency_month', value: 'Oct' } as any);
      let res = await agent.get('/api/representative/overview').expect(200);
      const ana = res.body.students.find((s: any) => s.firstName === 'ANA');
      expect(ana.reportCard.allowed).toBe(false);
      expect(ana.reportCard.reason).toMatch(/octubre/);

      const blocked = await agent.get(`/api/representative/students/${await personOf(ownIns)}/boletin-data`).expect(403);
      expect(blocked.body.code).toBe('REPORT_CARD_BLOCKED');

      await agent.post('/api/ledger/payments').send({}).catch(() => undefined);
      const { agent: staff } = await (async () => {
        const a = request.agent(app);
        const { person } = await createTestUser({ username: 'solv_admin' });
        const adminRole = await createTestRole('Administrador');
        await PersonRole.create({ personId: person.id, roleId: adminRole.id });
        await a.post('/api/auth/login').send({ username: 'solv_admin', password: 'password123' });
        return { agent: a };
      })();
      await staff.post('/api/ledger/payments').send({
        inscriptionId: ownIns.id, schoolPeriodId: structure.period.id, amount: 1000, currency: 'VES', method: 'efectivo',
      }).expect(201);

      res = await agent.get('/api/representative/overview').expect(200);
      expect(res.body.students.find((s: any) => s.firstName === 'ANA').reportCard.allowed).toBe(true);
      expect(res.body.students.find((s: any) => s.firstName === 'BETO').reportCard.allowed).toBe(false);
    });

    it('does not serve the report card of students that are not theirs', async () => {
      await agent.get(`/api/representative/students/${await personOf(strangerIns)}/boletin-data`).expect(403);
    });
  });
});
