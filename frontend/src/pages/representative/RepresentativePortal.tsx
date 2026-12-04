import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Avatar, Button, Empty, message, Modal, Spin, Table, Tabs, Tag, Tooltip } from 'antd';
import { FileTextOutlined, HistoryOutlined, UserOutlined, WalletOutlined, IdcardOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { PrinterOutlined } from '@ant-design/icons';
import { generateBoletinHTML } from '@/components/pdf/BoletinHTML';
import type { BoletinHTMLData, BoletinHTMLLetterGrade } from '@/components/pdf/BoletinHTML';
import api from '@/services/api';
import {
  getOverview, getHistory, getStudentBoletin, formatMoney, formatMoneyMap,
  type RepOverview, type RepStudent, type StudentHistory,
} from '@/services/representativeService';
import { useAuth } from '@/context/AuthContext';

const MONTHS_ES: Record<string, string> = {
  Jan: 'Enero', Feb: 'Febrero', Mar: 'Marzo', Apr: 'Abril', May: 'Mayo', Jun: 'Junio',
  Jul: 'Julio', Aug: 'Agosto', Sep: 'Septiembre', Oct: 'Octubre', Nov: 'Noviembre', Dec: 'Diciembre',
};

const METHOD_LABEL: Record<string, string> = { transferencia: 'Transferencia', pago_movil: 'Pago móvil', efectivo: 'Efectivo' };

const hasDebt = (s: RepStudent) => Object.values(s.pending).some(v => v > 0.005);

const RepresentativePortal: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [overview, setOverview] = useState<RepOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<number | 'all'>('all');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<StudentHistory[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [boletinFor, setBoletinFor] = useState<number | null>(null);
  const [boletinHtml, setBoletinHtml] = useState<string | null>(null);
  const [logoBase64, setLogoBase64] = useState<string | null>(null);
  const boletinIframe = useRef<HTMLIFrameElement>(null);

  // Institution logo, resized to keep the base64 small (same as the staff report card).
  useEffect(() => {
    let cancelled = false;
    api.get('/upload/logo', { responseType: 'blob' }).then((res) => {
      const url = URL.createObjectURL(res.data as Blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const canvas = document.createElement('canvas');
        canvas.width = 100;
        canvas.height = 100;
        const ctx = canvas.getContext('2d');
        if (!ctx || cancelled) return;
        ctx.drawImage(img, 0, 0, 100, 100);
        setLogoBase64(canvas.toDataURL('image/png'));
      };
      img.onerror = () => URL.revokeObjectURL(url);
      img.src = url;
    }).catch(() => { /* no logo available */ });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    getOverview().then(setOverview).catch(() => message.error('Error al cargar la información')).finally(() => setLoading(false));
  }, []);

  const students = overview?.students ?? [];
  const visible = useMemo(() => students.filter(s => filter === 'all' || s.personId === filter), [students, filter]);
  const totals = useMemo(() => {
    const t: Record<string, number> = {};
    for (const s of visible) for (const [c, v] of Object.entries(s.pending)) t[c] = Math.round(((t[c] ?? 0) + v) * 100) / 100;
    return t;
  }, [visible]);
  const owes = Object.values(totals).some(v => v > 0.005);

  const openHistory = useCallback(async () => {
    setHistoryOpen(true);
    setHistoryLoading(true);
    try {
      const wanted = filter === 'all' ? undefined : students.find(s => s.personId === filter)?.inscriptionId ?? undefined;
      setHistory(await getHistory(wanted));
    } catch {
      message.error('Error al cargar el historial');
    } finally {
      setHistoryLoading(false);
    }
  }, [filter, students]);

  const openBoletin = async (s: RepStudent) => {
    setBoletinFor(s.personId);
    try {
      const [data, settings] = await Promise.all([getStudentBoletin(s.personId), api.get('/settings').then(r => r.data).catch(() => ({}))]);
      let letterGrades: BoletinHTMLLetterGrade[] = [];
      try {
        const parsed = typeof settings?.letter_grades === 'string' ? JSON.parse(settings.letter_grades) : settings?.letter_grades;
        letterGrades = parsed?.scale ?? (Array.isArray(parsed) ? parsed : []);
      } catch { /* ignore */ }
      const boletin = {
        ...data, letterGrades, logoBase64, maxGrade: settings?.max_grade ? Number(settings.max_grade) : 20,
      } as BoletinHTMLData;
      if (!boletin.students?.length) {
        message.warning('El boletín aún no tiene información disponible');
        return;
      }
      setBoletinHtml(generateBoletinHTML(boletin));
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Error al generar el boletín');
    } finally {
      setBoletinFor(null);
    }
  };

  if (loading) return <div className="flex justify-center items-center h-64"><Spin size="large" /></div>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900 m-0">Representante</h1>
        <p className="text-sm text-slate-500 m-0">{user?.firstName ? `Bienvenido, ${user.firstName}` : 'Bienvenido'}</p>
      </div>

      {students.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="No tienes estudiantes asociados. Si crees que es un error, contacta a la administración."
        />
      ) : (
        <>
          <section className="rounded-2xl bg-teal-900 p-6 text-white">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-sm text-teal-100 m-0">Saldo pendiente</p>
                <p className="mt-1 text-3xl md:text-4xl font-semibold tracking-tight m-0">{formatMoneyMap(totals, 'Al día')}</p>
                {!owes && <p className="mt-1 text-sm text-teal-100 m-0">No tienes deudas vencidas. ¡Gracias!</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="large" icon={<HistoryOutlined />} onClick={openHistory}>Historial</Button>
                <Button size="large" type="primary" icon={<WalletOutlined />} onClick={() => navigate('/representante/pagar')}
                  className="!bg-white !text-teal-900 hover:!bg-teal-50 font-semibold" disabled={!owes}>
                  Pagar saldo
                </Button>
              </div>
            </div>
          </section>

          {students.length > 1 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por estudiante">
              {[{ id: 'all' as const, name: 'Todos' }, ...students.map(s => ({ id: s.personId, name: s.firstName }))].map(o => (
                <button key={o.id} onClick={() => setFilter(o.id)} aria-pressed={filter === o.id}
                  className={`rounded-full border px-4 py-1.5 text-sm font-medium ${filter === o.id ? 'border-teal-700 bg-teal-700 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}>
                  {o.name}
                </button>
              ))}
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            {visible.map(s => (
              <div key={s.personId} className="rounded-2xl border border-slate-200 bg-white p-5">
                <div className="flex items-center gap-4">
                  <Avatar size={56} icon={<UserOutlined />} className="shrink-0 bg-teal-700" />
                  <div className="min-w-0 flex-1">
                    <p className="text-lg font-semibold text-slate-900 m-0 truncate">{s.firstName} {s.lastName}</p>
                    <p className="text-sm text-slate-500 m-0">
                      {s.grade ? `${s.grade}${s.section ? ` · Sección ${s.section}` : ''}` : 'Sin inscripción'}
                      {s.withdrawn && <Tag color="red" className="ml-2">Retirado</Tag>}
                    </p>
                    {s.period && <p className="text-xs text-slate-400 m-0">{s.period}</p>}
                  </div>
                </div>
                <div className="mt-4 flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3">
                  <span className="text-sm text-slate-500">Saldo pendiente</span>
                  <span className={`text-sm font-semibold ${hasDebt(s) ? 'text-amber-700' : 'text-emerald-700'}`}>{formatMoneyMap(s.pending)}</span>
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Tooltip title={s.reportCard.allowed ? '' : s.reportCard.reason}>
                    <span>
                      <Button icon={<FileTextOutlined />} disabled={!s.inscriptionId || !s.reportCard.allowed}
                        loading={boletinFor === s.personId} onClick={() => openBoletin(s)}>
                        Ver boletín
                      </Button>
                    </span>
                  </Tooltip>
                  <Button icon={<IdcardOutlined />} onClick={() => navigate(`/student/${s.personId}`)}>Ver datos</Button>
                </div>
                {!s.reportCard.allowed && s.reportCard.reason && (
                  <p className="mt-2 mb-0 text-xs text-amber-700">{s.reportCard.reason}.</p>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      <Modal title="Boletín" open={!!boletinHtml} onCancel={() => setBoletinHtml(null)} width={960} rootClassName="ce-responsive-modal"
        footer={<Button type="primary" icon={<PrinterOutlined />} onClick={() => boletinIframe.current?.contentWindow?.print()}>Imprimir / Guardar como PDF</Button>}>
        {boletinHtml && <iframe ref={boletinIframe} srcDoc={boletinHtml} title="Boletín" style={{ width: '100%', height: '65vh', border: '1px solid #e2e8f0', borderRadius: 12 }} />}
      </Modal>

      <Modal title="Historial de pagos y deudas" open={historyOpen} onCancel={() => setHistoryOpen(false)} footer={null} width={860}
        rootClassName="ce-responsive-modal">
        {historyLoading ? <div className="flex justify-center py-10"><Spin /></div> : (
          <Tabs items={history.map(h => ({
            key: String(h.inscriptionId),
            label: h.name,
            children: (
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-slate-700">Deudas</h3>
                  <Table size="small" rowKey="id" pagination={false} scroll={{ x: 'max-content' }} dataSource={h.charges}
                    columns={[
                      { title: 'Concepto', dataIndex: 'description' },
                      { title: 'Mes', dataIndex: 'month', render: (m: string | null) => (m ? MONTHS_ES[m] ?? m : '—') },
                      { title: 'Monto', align: 'right' as const, render: (_: unknown, c: any) => formatMoney(c.amount, c.currency) },
                      { title: 'Pendiente', align: 'right' as const, render: (_: unknown, c: any) => (
                        c.remaining > 0.005 ? <Tag color="orange">{formatMoney(c.remaining, c.currency)}</Tag> : <Tag color="green">Pagado</Tag>
                      ) },
                    ]} />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-slate-700">Pagos</h3>
                  <Table size="small" rowKey="id" pagination={{ pageSize: 8, hideOnSinglePage: true }} scroll={{ x: 'max-content' }} dataSource={h.payments}
                    locale={{ emptyText: 'Sin pagos registrados' }}
                    columns={[
                      { title: 'Fecha', dataIndex: 'paymentDate', render: (d: string) => new Date(d).toLocaleDateString('es-VE', { timeZone: 'UTC' }) },
                      { title: 'Método', dataIndex: 'method', render: (m: string) => METHOD_LABEL[m] ?? m },
                      { title: 'Banco', dataIndex: 'bank', render: (b: string | null) => b ?? '—' },
                      { title: 'Ref.', dataIndex: 'reference', render: (r: string | null) => (r ? `…${r}` : '—') },
                      { title: 'Monto', align: 'right' as const, render: (_: unknown, p: any) => formatMoney(p.amount, p.currency) },
                    ]} />
                </div>
              </div>
            ),
          }))} />
        )}
      </Modal>
    </div>
  );
};

export default RepresentativePortal;
