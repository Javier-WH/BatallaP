import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Button, DatePicker, Input, InputNumber, message, Select, Spin } from 'antd';
import { ArrowLeftOutlined, CheckCircleFilled, CloseCircleFilled, CopyOutlined, SearchOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import dayjs, { Dayjs } from 'dayjs';
import { listBanks, type Bank } from '@/services/bankService';
import {
  getOverview, getPaymentAccounts, verifyPayment, formatMoney, formatMoneyMap,
  type PaymentAccount, type VerifyPaymentResult, type Money,
} from '@/services/representativeService';

type Method = 'transferencia' | 'pago_movil';

const METHOD_TABS: Array<{ key: string; label: string; method?: Method }> = [
  { key: 'transferencia', label: 'Transferencia bancaria', method: 'transferencia' },
  { key: 'pago_movil', label: 'Pago móvil', method: 'pago_movil' },
  { key: 'divisas', label: 'Transferencia nacional en divisas' },
  { key: 'paypal', label: 'PayPal' },
  { key: 'binance', label: 'Binance' },
];

const CopyRow: React.FC<{ label: string; value: string | null }> = ({ label, value }) => {
  if (!value) return null;
  return (
    <div className="flex items-start justify-between gap-3 py-2">
      <div className="min-w-0">
        <div className="text-xs font-semibold text-slate-500">{label}</div>
        <div className="text-sm text-slate-900 break-words">{value}</div>
      </div>
      <Button size="small" type="text" icon={<CopyOutlined />} aria-label={`Copiar ${label}`}
        onClick={() => navigator.clipboard.writeText(value).then(() => message.success('Copiado'))} />
    </div>
  );
};

const RepresentativePay: React.FC = () => {
  const navigate = useNavigate();
  const [accounts, setAccounts] = useState<PaymentAccount[]>([]);
  const [banks, setBanks] = useState<Bank[]>([]);
  const [totals, setTotals] = useState<Money>({});
  const [loading, setLoading] = useState(true);

  const [method, setMethod] = useState<Method>('transferencia');
  const [connectionId, setConnectionId] = useState<number | undefined>();
  const [bankCode, setBankCode] = useState<string | undefined>();
  const [last4, setLast4] = useState('');
  const [cedula, setCedula] = useState('');
  const [date, setDate] = useState<Dayjs | null>(dayjs());
  const [verifying, setVerifying] = useState(false);
  const [result, setResult] = useState<VerifyPaymentResult | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([getPaymentAccounts(), listBanks({ active: true }), getOverview()])
      .then(([acc, bk, ov]) => { setAccounts(acc); setBanks(bk); setTotals(ov.totals); })
      .catch(() => message.error('Error al cargar los datos de pago'))
      .finally(() => setLoading(false));
  }, []);

  const methodAccounts = useMemo(() => accounts.filter(a => a.methods.includes(method)), [accounts, method]);
  const availableMethods = useMemo(() => new Set(accounts.flatMap(a => a.methods)), [accounts]);

  useEffect(() => {
    if (!methodAccounts.some(a => a.connectionId === connectionId)) setConnectionId(methodAccounts[0]?.connectionId);
  }, [methodAccounts, connectionId]);

  useEffect(() => {
    if (!availableMethods.has(method) && availableMethods.size > 0) setMethod([...availableMethods][0]);
  }, [availableMethods, method]);

  const account = methodAccounts.find(a => a.connectionId === connectionId);
  const canVerify = !!account && !!bankCode && /^\d{4}$/.test(last4) && !!date;

  const verify = async () => {
    if (!account || !bankCode || !date) return;
    setVerifying(true); setResult(null); setError('');
    try {
      const data = await verifyPayment({
        connectionId: account.connectionId, method, bankCode, last4, cedula: cedula.trim() || undefined, date: date.format('YYYY-MM-DD'),
      });
      setResult(data);
      if (data.verified && data.remaining) setTotals(data.remaining);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Error al verificar el pago');
    } finally {
      setVerifying(false);
    }
  };

  if (loading) return <div className="flex justify-center items-center h-64"><Spin size="large" /></div>;

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex items-center gap-3">
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/representante')}>Volver</Button>
        <h1 className="text-2xl font-semibold text-slate-900 m-0">Pagar saldo</h1>
      </div>

      <div className="rounded-2xl bg-teal-900 p-5 text-white">
        <p className="text-sm text-teal-100 m-0">Saldo pendiente</p>
        <p className="text-3xl font-semibold m-0">{formatMoneyMap(totals, 'Al día')}</p>
        <p className="text-xs text-teal-100 mt-1 mb-0">
          Realice el pago por su banco y verifíquelo aquí. El monto verificado se descuenta de la deuda de sus representados.
        </p>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap gap-3 mb-6">
          {METHOD_TABS.map(t => {
            const enabled = !!t.method && availableMethods.has(t.method);
            const active = t.method === method;
            return (
              <button key={t.key} disabled={!enabled} onClick={() => t.method && setMethod(t.method)}
                className={`rounded-lg border px-4 py-3 text-sm font-semibold ${active ? 'border-teal-700 bg-teal-50 text-teal-900' : 'border-slate-200 text-slate-700'} ${enabled ? 'hover:bg-slate-50' : 'opacity-50 cursor-not-allowed'}`}>
                {t.label}
                {!t.method && <span className="block text-[10px] font-normal text-slate-500">Próximamente</span>}
              </button>
            );
          })}
        </div>

        {accounts.length === 0 ? (
          <Alert type="info" showIcon message="El colegio aún no ha configurado cuentas para recibir pagos verificables. Contacte a la administración." />
        ) : (
          <div className="grid gap-8 md:grid-cols-2">
            <div className="space-y-4">
              {methodAccounts.length > 1 && (
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">Banco al cual transferirás</label>
                  <Select className="w-full" value={connectionId} onChange={setConnectionId}
                    options={methodAccounts.map(a => ({ value: a.connectionId, label: a.bankName }))} />
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Banco emisor</label>
                <Select className="w-full" placeholder="Seleccione su banco" showSearch optionFilterProp="label" value={bankCode} onChange={setBankCode}
                  options={banks.map(b => ({ value: b.code, label: `${b.code} — ${b.shortName || b.name}` }))} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Últimos 4 dígitos de la referencia</label>
                <Input maxLength={4} inputMode="numeric" placeholder="1567" value={last4} onChange={e => setLast4(e.target.value.replace(/\D/g, ''))} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Cédula del pagador</label>
                <InputNumber className="w-full" controls={false} placeholder="18894410" value={cedula ? Number(cedula) : null}
                  onChange={v => setCedula(v == null ? '' : String(v))} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Fecha del pago</label>
                <DatePicker className="w-full" value={date} onChange={setDate} format="DD/MM/YYYY" allowClear={false}
                  disabledDate={d => d.isAfter(dayjs(), 'day')} />
              </div>
            </div>

            {account && (
              <div className="rounded-xl bg-slate-50 p-5">
                <div className="flex items-center justify-center gap-3 mb-3">
                  {account.bankIcon && <img src={account.bankIcon} alt="" className="h-10 object-contain" />}
                  <h2 className="text-lg font-bold text-slate-900 m-0">{account.bankName}</h2>
                </div>
                <div className="divide-y divide-slate-200">
                  {method === 'transferencia'
                    ? <CopyRow label="Número de cuenta" value={account.accountNumber} />
                    : <>
                      <CopyRow label="Teléfono" value={account.mobilePhone} />
                      <CopyRow label="Banco" value={`${account.bankCode} — ${account.bankName}`} />
                    </>}
                  <CopyRow label="Nombre / Razón social" value={account.holderName} />
                  <CopyRow label="CI / RIF" value={account.holderDocument} />
                </div>
              </div>
            )}
          </div>
        )}

        {accounts.length > 0 && (
          <div className="mt-6 flex justify-end">
            <Button type="primary" size="large" icon={<SearchOutlined />} disabled={!canVerify || verifying} onClick={verify}>
              {verifying ? 'Verificando…' : 'Verificar pago'}
            </Button>
          </div>
        )}

        {verifying && (
          <div className="mt-4 flex flex-col items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 py-8 px-4 text-center">
            <Spin size="large" />
            <div className="font-semibold text-slate-700">Verificando el pago en el banco…</div>
            <div className="text-sm text-slate-500">Esto puede tardar unos minutos. No cierre esta ventana.</div>
          </div>
        )}
        {error && <Alert type="error" showIcon className="mt-4" message={error} />}
        {result && (
          <div className={`mt-4 rounded-xl border p-4 ${result.verified ? 'border-emerald-300 bg-emerald-50' : 'border-rose-300 bg-rose-50'}`}>
            <div className="flex items-center gap-2">
              {result.verified ? <CheckCircleFilled className="text-emerald-600 text-lg" /> : <CloseCircleFilled className="text-rose-600 text-lg" />}
              <span className={`font-bold ${result.verified ? 'text-emerald-800' : 'text-rose-800'}`}>
                {result.verified ? `Pago verificado: ${formatMoney(result.amount ?? 0, result.currency ?? 'VES')}` : 'Pago no encontrado'}
              </span>
            </div>
            {result.message && <p className="text-sm text-slate-700 mt-2 mb-0">{result.message}</p>}
            {result.verified && (
              <div className="mt-2 text-sm text-slate-700">
                {result.applied?.map((a, i) => <div key={i}>{a.student}: {formatMoney(a.amount, a.currency)}</div>)}
                <div className="mt-1 font-semibold">Queda debiendo: {formatMoneyMap(result.remaining ?? {}, 'Nada, estás al día')}</div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default RepresentativePay;
