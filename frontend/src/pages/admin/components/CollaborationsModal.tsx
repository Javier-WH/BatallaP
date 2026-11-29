import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Input, InputNumber, Modal, Popconfirm, Select, Tag, message } from 'antd';
import { Plus, Trash2 } from 'lucide-react';
import DmyDateInput from './DmyDateInput';
import {
  applyCollaboration, deleteCollaboration, listCollaborations, removeCollaborationFromSection, updateCollaborationDates,
  type CollaborationInfo, type CollaborationPhase, type LedgerStudent,
} from '@/services/paymentsService';

export const PHASE_LABEL: Record<CollaborationPhase, string> = { upcoming: 'Próxima', active: 'Vigente', ended: 'Vencida' };
export const PHASE_COLOR: Record<CollaborationPhase, string> = { upcoming: 'blue', active: 'green', ended: 'red' };

const dmy = (iso: string) => iso.split('-').reverse().join('/');
const money = (n: number, currency: string) =>
  `${n.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
const today = () => new Date().toLocaleDateString('en-CA');
const errorOf = (err: any, fallback: string) => err?.response?.data?.message || fallback;

interface Props {
  schoolPeriodId: number;
  gradeId: number;
  sectionId: number;
  sectionLabel: string;
  /** Students of the open section: who will be charged (everybody unless unchecked). */
  students: LedgerStudent[];
  onClose: () => void;
  /** Called after anything changed so the ledger can reload. */
  onChanged: () => void;
}

/**
 * Collaborations are occasional collections outside the monthly fees (Christmas activities, carnival…):
 * a reason, an amount per student and a collection window. They are created once per school period and
 * then added to as many sections as needed by picking them from the list — nothing is retyped.
 */
export default function CollaborationsModal({ schoolPeriodId, gradeId, sectionId, sectionLabel, students, onClose, onChanged }: Props) {
  const [list, setList] = useState<CollaborationInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', amount: null as number | null, currency: 'VES', startDate: today(), endDate: '', description: '' });
  const [editing, setEditing] = useState<{ id: number; startDate: string; endDate: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Synchronous lock: a second click before the re-render must not repeat the action.
  const lock = useRef(false);

  const reload = useCallback(() => {
    setLoading(true);
    listCollaborations({ schoolPeriodId, gradeId, sectionId })
      .then(setList)
      .catch(() => { message.error('No se pudieron cargar las colaboraciones'); setList([]); })
      .finally(() => setLoading(false));
  }, [schoolPeriodId, gradeId, sectionId]);
  useEffect(reload, [reload]);

  /** Runs one action at a time, then refreshes this list and the ledger. */
  const run = async (key: string, job: () => Promise<string | void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(key);
    try {
      const done = await job();
      if (done) message.success(done);
      reload();
      onChanged();
    } catch (err: any) {
      message.error(errorOf(err, 'No se pudo completar la acción'));
    } finally {
      lock.current = false;
      setBusy(null);
    }
  };

  const chosen = students.filter(s => !excluded.has(s.inscriptionId));
  const target = { schoolPeriodId, gradeId, sectionId, inscriptionIds: excluded.size ? chosen.map(s => s.inscriptionId) : undefined };
  const toggleStudent = (id: number) => setExcluded(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const summary = (r: { created: number; alreadyHad: number }) =>
    `Agregada a ${r.created} estudiante(s)${r.alreadyHad ? ` · ${r.alreadyHad} ya la tenían` : ''}`;

  const addExisting = (c: CollaborationInfo) => run(`add-${c.id}`, async () => summary(await applyCollaboration({ ...target, collaborationId: c.id })));

  const formError = !form.name.trim() ? 'Indique el motivo'
    : !(Number(form.amount) > 0) ? 'Indique el monto'
    : !form.startDate || !form.endDate ? 'Indique las fechas de inicio y final'
    : form.endDate < form.startDate ? 'La fecha final no puede ser anterior a la de inicio' : null;

  const create = () => run('create', async () => {
    const r = await applyCollaboration({
      ...target, name: form.name.trim(), amount: Number(form.amount), currency: form.currency,
      startDate: form.startDate, endDate: form.endDate, description: form.description.trim() || undefined,
    });
    setCreating(false);
    setForm({ name: '', amount: null, currency: 'VES', startDate: today(), endDate: '', description: '' });
    return `«${r.collaboration.name}» creada. ${summary(r)}`;
  });

  return (
    <Modal
      open
      title={`Colaboraciones — ${sectionLabel}`}
      onCancel={onClose}
      footer={<Button onClick={onClose}>Cerrar</Button>}
      width={760}
      destroyOnClose
    >
      <p className="text-xs text-[#6B7280] mb-3">
        Cobros eventuales fuera de las mensualidades (actividades de Navidad, carnaval…). No suman a la deuda del
        estudiante y no pasan al siguiente período escolar. Créala una vez y agrégala a las demás secciones desde la lista.
      </p>

      <details className="border border-[#E4E6EB] mb-3">
        <summary className="px-3 py-2 text-xs font-semibold cursor-pointer bg-[#F4F5F8]">
          Estudiantes que la pagarán: {chosen.length} de {students.length}
          {excluded.size > 0 && <span className="text-[#8A5A00]"> · {excluded.size} excluido(s)</span>}
        </summary>
        <div className="max-h-40 overflow-y-auto px-3 py-2 grid grid-cols-2 gap-x-4 gap-y-0.5">
          {students.map(s => (
            <Checkbox key={s.inscriptionId} checked={!excluded.has(s.inscriptionId)} onChange={() => toggleStudent(s.inscriptionId)}>
              <span className="text-xs">{s.name}</span>
            </Checkbox>
          ))}
        </div>
      </details>

      <div className="space-y-2">
        {loading && <div className="text-xs text-[#8B909A] py-3 text-center">Cargando…</div>}
        {!loading && list.length === 0 && (
          <div className="text-xs text-[#8B909A] py-3 text-center border border-dashed border-[#C5CAD2]">
            Este período aún no tiene colaboraciones.
          </div>
        )}
        {list.map(c => {
          const here = c.sections.find(s => s.gradeId === gradeId && s.sectionId === sectionId);
          const isEditing = editing?.id === c.id;
          return (
            <div key={c.id} className="border border-[#DBDEE4] px-3 py-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <b className="text-sm">{c.name}</b>
                    <Tag color={PHASE_COLOR[c.phase]} className="!m-0">{PHASE_LABEL[c.phase]}</Tag>
                    <span className="text-sm tabular-nums text-[#14181F]">{money(c.amount, c.currency)} por estudiante</span>
                  </div>
                  <div className="text-[11px] text-[#6B7280] mt-0.5">
                    Del {dmy(c.startDate)} al {dmy(c.endDate)}
                    {c.description ? ` · ${c.description}` : ''}
                  </div>
                  <div className="text-[11px] text-[#4B5563] mt-0.5 tabular-nums">
                    Total: <b>{c.paidStudents}</b> de {c.students} pagaron · recaudado {money(c.collected, c.currency)} de {money(c.expected, c.currency)}
                    {here && <> · En esta sección: <b>{here.paidStudents}</b> de {here.students}</>}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {c.appliedToSection ? (
                    <Popconfirm
                      title="¿Quitar de esta sección?"
                      description="Solo se quita a quienes no han pagado nada; los que ya pagaron la conservan."
                      okText="Quitar" cancelText="Cancelar"
                      onConfirm={() => run(`rm-${c.id}`, async () => {
                        const r = await removeCollaborationFromSection(c.id, gradeId, sectionId);
                        return `Quitada a ${r.removed} estudiante(s)${r.keptWithPayments ? ` · ${r.keptWithPayments} la conservan por tener pagos` : ''}`;
                      })}
                    >
                      <Button size="small" loading={busy === `rm-${c.id}`}>Quitar de esta sección</Button>
                    </Popconfirm>
                  ) : (
                    <Button size="small" type="primary" icon={<Plus size={13} />} loading={busy === `add-${c.id}`}
                      disabled={chosen.length === 0} onClick={() => addExisting(c)}>
                      Agregar a esta sección
                    </Button>
                  )}
                  <Button size="small" onClick={() => setEditing(isEditing ? null : { id: c.id, startDate: c.startDate, endDate: c.endDate })}>
                    Fechas
                  </Button>
                  <Popconfirm
                    title="¿Eliminar la colaboración?"
                    description="Se elimina de todas las secciones. No se puede si alguien ya pagó."
                    okText="Eliminar" okButtonProps={{ danger: true }} cancelText="Cancelar"
                    onConfirm={() => run(`del-${c.id}`, async () => { await deleteCollaboration(c.id); return 'Colaboración eliminada'; })}
                  >
                    <Button size="small" danger icon={<Trash2 size={13} />} loading={busy === `del-${c.id}`} />
                  </Popconfirm>
                </div>
              </div>
              {isEditing && editing && (
                <div className="mt-2 pt-2 border-t border-[#E4E6EB] flex items-end gap-3 flex-wrap">
                  <label className="text-[10px] font-semibold uppercase tracking-wide text-[#6B7280]">Inicio
                    <DmyDateInput value={editing.startDate} onChange={v => setEditing({ ...editing, startDate: v })} />
                  </label>
                  <label className="text-[10px] font-semibold uppercase tracking-wide text-[#6B7280]">Final
                    <DmyDateInput value={editing.endDate} min={editing.startDate} onChange={v => setEditing({ ...editing, endDate: v })} />
                  </label>
                  <Button size="small" type="primary" loading={busy === `dates-${c.id}`}
                    disabled={!editing.startDate || !editing.endDate || editing.endDate < editing.startDate}
                    onClick={() => run(`dates-${c.id}`, async () => {
                      await updateCollaborationDates(c.id, { startDate: editing.startDate, endDate: editing.endDate });
                      setEditing(null);
                      return 'Fechas actualizadas';
                    })}>
                    Guardar fechas
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-3">
        {!creating ? (
          <Button icon={<Plus size={14} />} onClick={() => setCreating(true)}>Nueva colaboración</Button>
        ) : (
          <div className="border border-[#2F5EA8] bg-[#F6F8FC] p-3 space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wide text-[#274060]">Nueva colaboración (se agrega a esta sección)</div>
            <Input placeholder="Motivo. Ej.: Actividades de Navidad" maxLength={120} value={form.name}
              onChange={e => setForm({ ...form, name: e.target.value })} />
            <div className="flex gap-2">
              <InputNumber className="flex-1" min={0} step={100} placeholder="Monto por estudiante" value={form.amount}
                onChange={v => setForm({ ...form, amount: v })} />
              <Select value={form.currency} onChange={v => setForm({ ...form, currency: v })} style={{ width: 130 }}
                options={[{ value: 'VES', label: 'Bs. (VES)' }, { value: 'USD', label: 'USD' }, { value: 'EUR', label: 'EUR' }]} />
            </div>
            <div className="flex gap-3 items-end flex-wrap">
              <label className="text-[10px] font-semibold uppercase tracking-wide text-[#6B7280]">Fecha de inicio
                <DmyDateInput value={form.startDate} onChange={v => setForm({ ...form, startDate: v })} />
              </label>
              <label className="text-[10px] font-semibold uppercase tracking-wide text-[#6B7280]">Fecha final
                <DmyDateInput value={form.endDate} min={form.startDate} onChange={v => setForm({ ...form, endDate: v })} />
              </label>
            </div>
            <Input.TextArea rows={2} placeholder="Nota (opcional)" value={form.description}
              onChange={e => setForm({ ...form, description: e.target.value })} />
            {formError && <div className="text-xs text-[#8A5A00]">{formError}</div>}
            <div className="flex gap-2 justify-end">
              <Button onClick={() => setCreating(false)}>Cancelar</Button>
              <Button type="primary" loading={busy === 'create'} disabled={!!formError || chosen.length === 0} onClick={create}>
                Crear y agregar a {chosen.length} estudiante(s)
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
