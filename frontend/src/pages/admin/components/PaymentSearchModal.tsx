import { useEffect, useState } from 'react';
import { X, Search, AlertTriangle, Users } from 'lucide-react';
import { searchPaymentsByReference, type PaymentSearchRow } from '@/services/paymentsService';
import { PAYMENT_METHODS } from '../paymentMethods';

const methodLabel = (m: string) => PAYMENT_METHODS.find(x => x.value === m)?.label ?? m;

const fmtDay = (v: string) => {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString('es-VE', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

/**
 * Locates payments by reference across every section and period: type the bank
 * reference (full or its last digits) and see exactly where that money was
 * registered — student, section, and the debts it covers. Several rows with the
 * same reference are flagged as duplicates (they should not exist).
 */
export default function PaymentSearchModal({ onClose, onLocate }: {
  onClose: () => void;
  /** Navigate to the student's section in the ledger, when the section belongs to the open period. */
  onLocate?: (row: PaymentSearchRow) => void;
}) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<PaymentSearchRow[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    if (q.trim().length < 2) { setRows([]); setSearched(false); return; }
    setSearching(true);
    const t = setTimeout(() => {
      searchPaymentsByReference(q.trim())
        .then(r => { setRows(r); setSearched(true); })
        .catch(() => { setRows([]); setSearched(true); })
        .finally(() => setSearching(false));
    }, 350);
    return () => clearTimeout(t);
  }, [q]);

  // References repeated across rows: each row of the group gets a duplicate warning.
  const refCount = new Map<string, number>();
  for (const r of rows) {
    if (r.reference) refCount.set(r.reference, (refCount.get(r.reference) ?? 0) + 1);
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white border border-[#C5CAD2] w-full max-w-2xl shadow-lg max-h-[95vh] flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#E4E6EB] bg-[#EDEEF1] shrink-0">
          <h3 className="text-sm font-bold uppercase tracking-wide">Buscar pago por referencia</h3>
          <button onClick={onClose} className="text-[#6B7280] hover:text-[#14181F]"><X size={16} /></button>
        </div>
        <div className="p-4 overflow-y-auto">
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
            <input
              autoFocus
              value={q}
              onChange={e => setQ(e.target.value)}
              placeholder="Referencia del pago — completa o sus últimos dígitos"
              className="pl-8 pr-3 py-1.5 text-sm border border-[#C5CAD2] w-full focus:outline-none focus:ring-2 focus:ring-[#2F5EA8] focus:border-[#2F5EA8] placeholder:text-[#9CA3AF]"
            />
          </div>
          <p className="mt-1.5 text-[11px] text-[#8B909A]">
            Los métodos bancarios guardan solo los últimos 4 dígitos; si escribe la referencia completa también se encuentra por su terminación.
          </p>

          <div className="mt-3 border border-[#E4E6EB] divide-y divide-[#E4E6EB]">
            {q.trim().length < 2 ? (
              <div className="px-3 py-6 text-center text-xs text-[#8B909A]">Escriba al menos 2 caracteres de la referencia.</div>
            ) : searching && rows.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-[#8B909A]">Buscando…</div>
            ) : rows.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-[#8B909A]">
                {searched ? 'Ningún pago registrado coincide con esa referencia.' : 'Buscando…'}
              </div>
            ) : rows.map(r => {
              const dup = r.reference ? (refCount.get(r.reference) ?? 0) > 1 : false;
              return (
                <div key={r.id} className="px-3 py-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-[#14181F]">{r.student}</span>
                        {dup && (
                          <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-[#B42318]">
                            <AlertTriangle size={11} /> referencia repetida
                          </span>
                        )}
                        {r.paymentGroupId && (
                          <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-[#2F5EA8]" title="Pago compartido entre varios estudiantes">
                            <Users size={11} /> compartido
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#8B909A] mt-0.5">
                        {[r.gradeName, r.sectionName].filter(Boolean).join(' — ') || 'Sin sección'}
                        {r.periodName ? ` · ${r.periodName}` : ''}
                        {r.document ? ` · ${r.document}` : ''}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-sm font-bold tabular-nums">{r.amount.toFixed(2)} {r.currency}</div>
                      <div className="text-[11px] text-[#8B909A]">{fmtDay(r.paymentDate)}</div>
                    </div>
                  </div>
                  <div className="mt-1 text-xs text-[#4B5563] flex flex-wrap gap-x-3 gap-y-0.5">
                    <span><b>{methodLabel(r.method)}</b></span>
                    {r.bank && <span>{r.bank}</span>}
                    {r.reference && <span>ref. <b className="tabular-nums">{r.reference}</b></span>}
                    {r.account && <span>cta. {r.account}</span>}
                    {r.registeredBy && <span className="text-[#8B909A]">registró {r.registeredBy}</span>}
                  </div>
                  {r.notes && (
                    <div className="mt-1 text-[11px] text-[#6B4F00] bg-[#FFFBEA] border border-[#F0E3B0] px-2 py-1 whitespace-pre-wrap break-words">
                      Nota: {r.notes}
                    </div>
                  )}
                  {r.allocations.length > 0 && (
                    <div className="mt-1 text-[11px] text-[#6B7280]">
                      Cubre: {r.allocations.map(a => `${a.description ?? ''}${a.month ? ` (${a.month})` : ''} ${a.amount.toFixed(2)} ${a.currency ?? ''}`.trim()).join(' · ')}
                    </div>
                  )}
                  {onLocate && (
                    <div className="mt-1.5">
                      <button type="button" onClick={() => onLocate(r)}
                        className="text-xs font-semibold text-[#2F5EA8] hover:underline">
                        Ver en el ledger →
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
