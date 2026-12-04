import { Request, Response, NextFunction } from 'express';
import { BankConnection, Bank, Payment } from '@/models';
import { createPayment, createSharedPayment } from '@/controllers/ledgerController';
import { getBoletinData } from '@/controllers/performanceSummaryController';
import { runBankVerification, VerificationInputError } from '@/controllers/bankVerificationController';
import { pendingByCharge } from '@/services/paymentAllocationService';
import {
  getRepresentedStudents, assertRepresents, dueByCurrency, reportCardAccess, RepresentativeError,
  SOLVENCY_MONTH_SETTING,
} from '@/services/representativeAccessService';

/** Receiving banks the representative flow can verify, by provider (Sudeban code). */
const PROVIDER_BANK_CODE: Record<string, string> = { bdv_natural: '0102', bvc_natural: '0104' };

const VERIFY_WINDOW_MS = 10 * 60 * 1000;
const VERIFY_MAX_PER_WINDOW = 5;
const attempts = new Map<number, number[]>();
const inFlight = new Set<number>();

/** Test hook: forgets every attempt and in-flight verification. */
export const resetVerificationLimits = () => { attempts.clear(); inFlight.clear(); };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Guard for every representative endpoint: a session with the Representante role. */
export const requireRepresentative = (req: Request, res: Response, next: NextFunction) => {
  const user = (req.session as any)?.user;
  if (!user?.id) return res.status(401).json({ message: 'No autorizado' });
  if (!(user.roles ?? []).includes('Representante')) return res.status(403).json({ message: 'Solo para representantes' });
  return next();
};

const userId = (req: Request): number => (req.session as any).user.id;

const handleError = (res: Response, tag: string, error: any, fallback: string) => {
  if (error instanceof RepresentativeError || error instanceof VerificationInputError) {
    return res.status(error.status).json({ message: error.message });
  }
  console.error(`[${tag}] Error:`, error);
  return res.status(500).json({ message: fallback });
};

/** Runs an existing req/res handler in-process and captures its JSON answer. */
async function callHandler(
  handler: (req: Request, res: Response) => Promise<unknown>,
  req: Request,
  extra: { body?: any; query?: any },
): Promise<{ status: number; body: any }> {
  const out = { status: 200, body: undefined as any };
  const fakeRes: any = {
    status(code: number) { out.status = code; return fakeRes; },
    json(payload: any) { out.body = payload; return fakeRes; },
  };
  const fakeReq = { body: extra.body ?? {}, query: extra.query ?? {}, params: {}, session: req.session } as unknown as Request;
  await handler(fakeReq, fakeRes as Response);
  return out;
}

interface CollectionAccount {
  connectionId: number;
  bankCode: string;
  bankName: string;
  bankIcon: string | null;
  accountNumber: string | null;
  holderName: string | null;
  holderDocument: string | null;
  mobilePhone: string | null;
  methods: Array<'transferencia' | 'pago_movil'>;
}

/** Public collection data of the active, verifiable accounts — never credentials. */
async function loadCollectionAccounts(): Promise<CollectionAccount[]> {
  const conns = await BankConnection.findAll({ where: { active: true }, order: [['id', 'ASC']] });
  const eligible = conns.filter(c => PROVIDER_BANK_CODE[c.provider] && (c.accountNumber || c.mobilePhone));
  const codes = [...new Set(eligible.map(c => c.bankCode || PROVIDER_BANK_CODE[c.provider]))];
  const banks = codes.length ? await Bank.findAll({ where: { code: codes } }) : [];
  const byCode = new Map(banks.map(b => [b.code, b]));
  return eligible.map(c => {
    const code = c.bankCode || PROVIDER_BANK_CODE[c.provider];
    const bank = byCode.get(code);
    const methods: CollectionAccount['methods'] = [];
    if (c.accountNumber) methods.push('transferencia');
    if (c.mobilePhone) methods.push('pago_movil');
    return {
      connectionId: c.id, bankCode: code, bankName: bank?.shortName ?? c.label, bankIcon: bank?.icon ?? null,
      accountNumber: c.accountNumber, holderName: c.holderName, holderDocument: c.holderDocument,
      mobilePhone: c.mobilePhone, methods,
    };
  });
}

/** GET /api/representative/overview — students with what they owe and report-card access. */
export const getOverview = async (req: Request, res: Response) => {
  try {
    const students = await getRepresentedStudents(userId(req));
    const totals: Record<string, number> = {};
    const rows = [];
    for (const s of students) {
      const ins = s.inscription;
      const pending = ins ? await dueByCurrency(ins) : {};
      for (const [cur, amt] of Object.entries(pending)) totals[cur] = round2((totals[cur] ?? 0) + amt);
      const access = ins ? await reportCardAccess(ins) : { allowed: false, requiredMonth: null, reason: 'Sin inscripción' };
      rows.push({
        personId: s.personId,
        firstName: s.firstName,
        lastName: s.lastName,
        inscriptionId: ins?.id ?? null,
        grade: ins?.grade?.name ?? null,
        section: ins?.section?.name ?? null,
        period: ins?.period?.name ?? null,
        withdrawn: !!ins?.withdrawnAt,
        pending,
        reportCard: access,
      });
    }
    return res.json({ students: rows, totals });
  } catch (error) {
    return handleError(res, 'getOverview', error, 'Error al cargar la información del representante');
  }
};

/** GET /api/representative/payment-accounts — where to pay (public data only). */
export const getPaymentAccounts = async (_req: Request, res: Response) => {
  try {
    return res.json(await loadCollectionAccounts());
  } catch (error) {
    return handleError(res, 'getPaymentAccounts', error, 'Error al cargar las cuentas de pago');
  }
};

/** GET /api/representative/history?inscriptionId= — charges and payments of the student(s). */
export const getHistory = async (req: Request, res: Response) => {
  try {
    const students = await getRepresentedStudents(userId(req));
    const wanted = req.query.inscriptionId ? Number(req.query.inscriptionId) : null;
    if (wanted) await assertRepresents(userId(req), wanted);
    const out = [];
    for (const s of students) {
      const ins = s.inscription;
      if (!ins || (wanted && ins.id !== wanted)) continue;
      const [charges, payments] = await Promise.all([
        pendingByCharge(ins.id),
        Payment.findAll({ where: { inscriptionId: ins.id }, order: [['paymentDate', 'DESC'], ['id', 'DESC']] }),
      ]);
      out.push({
        personId: s.personId,
        name: `${s.firstName} ${s.lastName}`,
        inscriptionId: ins.id,
        charges: charges.map(c => ({
          id: c.charge.id, description: c.charge.description, type: c.charge.type, month: c.charge.month ?? null,
          currency: c.charge.currency, amount: round2(c.net), remaining: round2(Math.max(0, c.remaining)),
          schoolPeriodId: c.charge.schoolPeriodId,
        })),
        payments: payments.map(p => ({
          id: p.id, paymentDate: p.paymentDate, amount: Number(p.amount), currency: p.currency,
          amountVES: p.amountVES != null ? Number(p.amountVES) : null, method: p.method, bank: p.bank, reference: p.reference,
        })),
      });
    }
    return res.json(out);
  } catch (error) {
    return handleError(res, 'getHistory', error, 'Error al cargar el historial');
  }
};

/**
 * POST /api/representative/verify-payment
 * Body: { connectionId, method, bankCode (issuing bank), last4, cedula?, date, inscriptionIds? }
 * The bank reports the amount: if the transfer exists it is registered as a payment of the
 * representative's students (split in debt order) and the remaining debt is returned.
 */
export const verifyRepresentativePayment = async (req: Request, res: Response) => {
  const uid = userId(req);
  if (inFlight.has(uid)) return res.status(409).json({ message: 'Ya tiene una verificación en curso. Espere el resultado.' });
  const now = Date.now();
  const recent = (attempts.get(uid) ?? []).filter(t => now - t < VERIFY_WINDOW_MS);
  if (recent.length >= VERIFY_MAX_PER_WINDOW) {
    return res.status(429).json({ message: 'Demasiados intentos. Espere unos minutos antes de volver a verificar.' });
  }
  inFlight.add(uid);
  try {
    const { connectionId, method, bankCode, last4, cedula, date, inscriptionIds } = req.body ?? {};
    if (method !== 'transferencia' && method !== 'pago_movil') throw new VerificationInputError('Método de pago inválido');
    if (!bankCode) throw new VerificationInputError('Seleccione el banco emisor');
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new VerificationInputError('Indique la fecha del pago');

    const accounts = await loadCollectionAccounts();
    const account = accounts.find(a => a.connectionId === Number(connectionId) && a.methods.includes(method));
    if (!account) throw new VerificationInputError('La cuenta seleccionada no está disponible para este método');

    const issuer = await Bank.findOne({ where: { code: String(bankCode) } });
    if (!issuer) throw new VerificationInputError('Banco emisor inválido');

    const students = (await getRepresentedStudents(uid)).filter(s => s.inscription);
    const allowedIds = new Set<number>(students.map(s => s.inscription.id));
    const requested: number[] | null = Array.isArray(inscriptionIds) && inscriptionIds.length ? inscriptionIds.map(Number) : null;
    if (requested && requested.some(id => !allowedIds.has(id))) throw new RepresentativeError('No representa a alguno de los estudiantes');
    const withDebt: any[] = [];
    for (const s of students) {
      if (requested && !requested.includes(s.inscription.id)) continue;
      if ((await pendingByCharge(s.inscription.id)).some(r => r.remaining > 0.005)) withDebt.push(s.inscription);
    }
    if (withDebt.length === 0) throw new VerificationInputError('No hay deudas pendientes para aplicar un pago');

    // Only attempts that actually reach the bank count against the limit (each one occupies the shared bank session).
    attempts.set(uid, [...recent, Date.now()]);
    const result = await runBankVerification({ connectionId: account.connectionId, bankCode: issuer.code, last4, cedula, date });
    if (!result.found || !result.movement?.amount || result.movement.amount <= 0) {
      return res.json({ verified: false, message: result.message ?? 'No encontramos el pago en el banco. Verifique los datos e intente de nuevo.' });
    }

    const amount = round2(result.movement.amount);
    const paymentDate = result.movement.date || String(date);
    const body: any = {
      schoolPeriodId: withDebt[0].schoolPeriodId,
      amount, currency: 'VES', method, reference: String(last4), bank: issuer.shortName, paymentDate,
      notes: 'Verificado automáticamente en el portal de representantes',
    };
    const handler = withDebt.length > 1 ? createSharedPayment : createPayment;
    if (withDebt.length > 1) body.inscriptionIds = withDebt.map(i => i.id);
    else body.inscriptionId = withDebt[0].id;

    const created = await callHandler(handler, req, { body });
    if (created.status === 409) {
      return res.status(409).json({ message: 'Este pago ya fue registrado anteriormente.' });
    }
    if (created.status >= 400) {
      return res.status(created.status).json({ message: created.body?.message ?? 'No se pudo registrar el pago' });
    }

    const payments: any[] = created.body?.payments ?? [created.body];
    const applied = payments.map(p => {
      const s = students.find(st => st.inscription.id === p.inscriptionId);
      return { student: s ? `${s.firstName} ${s.lastName}` : '—', amount: Number(p.amount), currency: p.currency };
    });
    const remaining: Record<string, number> = {};
    for (const s of students) {
      for (const [cur, amt] of Object.entries(await dueByCurrency(s.inscription))) remaining[cur] = round2((remaining[cur] ?? 0) + amt);
    }
    return res.json({ verified: true, amount, currency: 'VES', date: paymentDate, applied, remaining });
  } catch (error) {
    return handleError(res, 'verifyRepresentativePayment', error, 'Error al verificar el pago');
  } finally {
    inFlight.delete(uid);
  }
};

/**
 * GET /api/representative/students/:personId/boletin-data?inscriptionId=
 * Same data the staff report card uses, limited to the representative's own student and to
 * the school's solvency rule (Setting `report_card_solvency_month`).
 */
export const getStudentBoletin = async (req: Request, res: Response) => {
  try {
    const personId = Number(req.params.personId);
    const students = await getRepresentedStudents(userId(req));
    const student = students.find(s => s.personId === personId);
    if (!student) throw new RepresentativeError('No representa a este estudiante');
    const inscriptionId = req.query.inscriptionId ? Number(req.query.inscriptionId) : student.inscription?.id;
    if (!inscriptionId) throw new RepresentativeError('El estudiante no tiene inscripción', 404);
    const { inscription } = await assertRepresents(userId(req), inscriptionId);
    if (inscription.personId !== personId) throw new RepresentativeError('La inscripción no corresponde al estudiante');

    const access = await reportCardAccess(inscription);
    if (!access.allowed) return res.status(403).json({ code: 'REPORT_CARD_BLOCKED', message: access.reason, requiredMonth: access.requiredMonth });

    const result = await callHandler(getBoletinData, req, {
      query: {
        schoolPeriodId: String(inscription.schoolPeriodId),
        gradeId: String(inscription.gradeId),
        ...(inscription.sectionId ? { sectionId: String(inscription.sectionId) } : {}),
        inscriptionId: String(inscription.id),
      },
    });
    return res.status(result.status).json(result.body);
  } catch (error) {
    return handleError(res, 'getStudentBoletin', error, 'Error al obtener el boletín');
  }
};

export { SOLVENCY_MONTH_SETTING };
