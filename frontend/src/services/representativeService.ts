import api from '@/services/api';

export type Money = Record<string, number>;

export interface ReportCardAccess {
  allowed: boolean;
  requiredMonth: string | null;
  reason: string | null;
}

export interface RepStudent {
  personId: number;
  firstName: string;
  lastName: string;
  inscriptionId: number | null;
  grade: string | null;
  section: string | null;
  period: string | null;
  withdrawn: boolean;
  pending: Money;
  reportCard: ReportCardAccess;
}

export interface RepOverview {
  students: RepStudent[];
  totals: Money;
}

export interface PaymentAccount {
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

export interface HistoryCharge {
  id: number;
  description: string;
  type: string;
  month: string | null;
  currency: string;
  amount: number;
  remaining: number;
  schoolPeriodId: number;
}

export interface HistoryPayment {
  id: number;
  paymentDate: string;
  amount: number;
  currency: string;
  amountVES: number | null;
  method: string;
  bank: string | null;
  reference: string | null;
}

export interface StudentHistory {
  personId: number;
  name: string;
  inscriptionId: number;
  charges: HistoryCharge[];
  payments: HistoryPayment[];
}

export interface VerifyPaymentInput {
  connectionId: number;
  method: 'transferencia' | 'pago_movil';
  bankCode: string;
  last4: string;
  cedula?: string;
  date: string;
}

export interface VerifyPaymentResult {
  verified: boolean;
  message?: string;
  amount?: number;
  currency?: string;
  date?: string;
  applied?: Array<{ student: string; amount: number; currency: string }>;
  remaining?: Money;
}

export const getOverview = () => api.get<RepOverview>('/representative/overview').then(r => r.data);
export const getPaymentAccounts = () => api.get<PaymentAccount[]>('/representative/payment-accounts').then(r => r.data);
export const getHistory = (inscriptionId?: number) =>
  api.get<StudentHistory[]>('/representative/history', { params: inscriptionId ? { inscriptionId } : undefined }).then(r => r.data);
export const verifyPayment = (input: VerifyPaymentInput) =>
  api.post<VerifyPaymentResult>('/representative/verify-payment', input, { timeout: 300000 }).then(r => r.data);
export const getStudentBoletin = (personId: number) =>
  api.get(`/representative/students/${personId}/boletin-data`).then(r => r.data);

const SYMBOL: Record<string, string> = { USD: '$', EUR: '€', VES: 'Bs.', USDT: 'USDT' };

export const formatMoney = (amount: number, currency: string) =>
  `${SYMBOL[currency] ?? currency} ${amount.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "$ 120,00 + € 40,00", or the fallback when nothing is owed. */
export const formatMoneyMap = (money: Money, empty = 'Al día') => {
  const parts = Object.entries(money).filter(([, v]) => v > 0.005).map(([c, v]) => formatMoney(v, c));
  return parts.length ? parts.join(' + ') : empty;
};
