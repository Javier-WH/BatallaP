import { Request, Response } from 'express';
import { BankConnection } from '@/models';
import { verifyBankPayment, BANK_PROVIDERS } from '@/services/bankVerificationService';
import { verifyBdvPayment } from '@/services/bdvVerificationService';

const isMaster = (req: Request) => ((req.session as any)?.user?.roles ?? []).includes('Master');

/** Public shape — credentials never leave the server. */
const publicConnection = (c: BankConnection) => ({
  id: c.id,
  provider: c.provider,
  accountType: c.accountType,
  label: c.label,
  username: c.username,
  hasPassword: !!c.password,
  accountKind: c.accountKind,
  active: c.active,
});

/** GET /api/bank-verification/providers — banks we have a verification flow for. */
export const listProviders = async (req: Request, res: Response) => {
  if (!isMaster(req)) return res.status(403).json({ message: 'Solo el usuario Master' });
  return res.json(BANK_PROVIDERS);
};

/** GET /api/bank-verification/connections — configured receiving accounts. */
export const listConnections = async (req: Request, res: Response) => {
  if (!isMaster(req)) return res.status(403).json({ message: 'Solo el usuario Master' });
  const rows = await BankConnection.findAll({ order: [['id', 'ASC']] });
  return res.json(rows.map(publicConnection));
};

/** POST /api/bank-verification/connections */
export const createConnection = async (req: Request, res: Response) => {
  if (!isMaster(req)) return res.status(403).json({ message: 'Solo el usuario Master' });
  const { provider, label, username, password, accountKind } = req.body ?? {};
  const prov = BANK_PROVIDERS.find(p => p.key === provider);
  if (!prov) return res.status(400).json({ message: 'Proveedor de banco no soportado' });
  if (!label?.trim()) return res.status(400).json({ message: 'Indique un nombre para la conexión' });
  if (prov.accountType === 'natural' && (!username?.trim() || !password)) {
    return res.status(400).json({ message: 'Las cuentas naturales requieren usuario y contraseña' });
  }
  if (accountKind != null && !['ahorro', 'corriente'].includes(accountKind)) {
    return res.status(400).json({ message: 'Tipo de cuenta inválido (ahorro o corriente)' });
  }
  const created = await BankConnection.create({
    provider: prov.key,
    accountType: prov.accountType,
    label: label.trim(),
    username: username?.trim() || null,
    password: password || null,
    accountKind: accountKind ?? null,
  });
  return res.status(201).json(publicConnection(created));
};

/** PUT /api/bank-verification/connections/:id */
export const updateConnection = async (req: Request, res: Response) => {
  if (!isMaster(req)) return res.status(403).json({ message: 'Solo el usuario Master' });
  const conn = await BankConnection.findByPk(Number(req.params.id));
  if (!conn) return res.status(404).json({ message: 'Conexión no encontrada' });
  const { label, username, password, accountKind, active } = req.body ?? {};
  if (accountKind != null && !['ahorro', 'corriente'].includes(accountKind)) {
    return res.status(400).json({ message: 'Tipo de cuenta inválido (ahorro o corriente)' });
  }
  await conn.update({
    label: label != null ? String(label).trim() : conn.label,
    username: username != null ? String(username).trim() : conn.username,
    // Empty password keeps the stored one.
    password: password ? String(password) : conn.password,
    accountKind: accountKind != null ? accountKind : conn.accountKind,
    active: active != null ? !!active : conn.active,
  });
  return res.json(publicConnection(conn));
};

/** DELETE /api/bank-verification/connections/:id */
export const deleteConnection = async (req: Request, res: Response) => {
  if (!isMaster(req)) return res.status(403).json({ message: 'Solo el usuario Master' });
  await BankConnection.destroy({ where: { id: Number(req.params.id) } });
  return res.json({ message: 'Conexión eliminada' });
};

/**
 * POST /api/bank-verification/verify
 * Body: { connectionId, bankCode?, last4, cedula?, date? }
 *
 * Checks whether a transfer reached the configured receiving account. The
 * slow work (a headless browser reading the bank) happens inside the provider
 * services, which queue and batch simultaneous requests, so this handler may
 * take minutes under load — clients must use a long timeout.
 *
 * Today only Master can call it. Before opening it to clients (parents paying
 * from their phones) it still needs: authentication per user, a rate limit
 * (each call occupies the shared bank session), validation that the amount
 * matches what is owed and that the reference was not already used, and a
 * response that never exposes other people's movements.
 */
export const verifyPayment = async (req: Request, res: Response) => {
  try {
    if (!isMaster(req)) {
      return res.status(403).json({ message: 'Solo el usuario Master puede verificar pagos' });
    }
    const { connectionId, bankCode, last4, cedula, date } = req.body ?? {};
    if (!connectionId) return res.status(400).json({ message: 'Seleccione el banco receptor' });
    if (!last4 || !/^\d{4}$/.test(String(last4))) {
      return res.status(400).json({ message: 'Indique los últimos 4 dígitos de la referencia' });
    }
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ message: 'Fecha inválida' });
    }

    const conn = await BankConnection.findByPk(Number(connectionId));
    if (!conn || !conn.active) {
      return res.status(400).json({ message: 'La conexión bancaria no existe o está inactiva' });
    }
    if (conn.provider !== 'bvc_natural' && conn.provider !== 'bdv_natural') {
      return res.status(400).json({ message: 'Este proveedor aún no tiene flujo de verificación' });
    }
    // BDV's movement table does not expose the payer's cédula — only required
    // for providers that can actually match on it (BVC).
    if (conn.provider !== 'bdv_natural' && (!cedula || !/^\d{6,9}$/.test(String(cedula).replace(/\D/g, '')))) {
      return res.status(400).json({ message: 'Indique la cédula del pagador' });
    }
    if (!conn.username || !conn.password) {
      return res.status(400).json({ message: 'La conexión no tiene credenciales configuradas' });
    }

    const input = {
      bankCode: bankCode ? String(bankCode) : undefined,
      last4: String(last4),
      cedula: cedula ? String(cedula) : '',
      date: date ? String(date) : undefined,
    };
    const result = conn.provider === 'bdv_natural'
      ? await verifyBdvPayment(input, conn.id, { user: conn.username, pass: conn.password }, conn.accountKind)
      : await verifyBankPayment(input, { user: conn.username, pass: conn.password });
    return res.json(result);
  } catch (error: any) {
    console.error('[verifyPayment] Error:', error);
    return res.status(500).json({ message: 'Error al verificar el pago' });
  }
};
