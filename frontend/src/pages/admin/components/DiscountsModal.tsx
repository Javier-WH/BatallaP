import React, { useEffect, useRef, useState } from 'react';
import { Modal, Table, Button, Form, Select, InputNumber, Input, Popconfirm, Tag, Divider, Alert, message } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import {
  listDiscountReasons, createInscriptionDiscount, deleteInscriptionDiscount, settleInscriptionDiscount,
  type DiscountReason, type LedgerDiscount, type LedgerStudent,
} from '@/services/paymentsService';
import { MONTH_NAMES } from '@/utils/billingMonths';

const SCOPE_LABEL: Record<string, string> = {
  todo: 'Mensualidad, inscripción y gastos',
  mensualidad: 'Solo mensualidades',
  matricula: 'Solo inscripción (matrícula, gastos y mensualidad incluida)',
};

// Display-only label of the scope created by "Completar saldo"; it is not offered in the ordinary form.
const SCOPE_DISPLAY: Record<string, string> = { ...SCOPE_LABEL, casilla: 'Toda la inscripción (matrícula, gastos, mensualidad y demás deudas de la casilla)' };

const describeValue = (d: LedgerDiscount) => d.kind === 'percent'
  ? `${d.value}%`
  : d.appliesTo === 'casilla'
    ? `${d.value.toLocaleString('es-VE', { minimumFractionDigits: 2 })} ${d.currency ?? ''}`.trim()
    : `${d.value.toLocaleString('es-VE', { minimumFractionDigits: 2 })} por cobro`;

/** The settle selector holds 'enrollment', 'cell' or a month key; the API takes a target plus an optional month. */
const toSettleRequest = (value: string): { target: 'enrollment' | 'cell' | 'month'; month?: string } =>
  value === 'enrollment' || value === 'cell' ? { target: value } : { target: 'month', month: value };

const describeRange = (d: LedgerDiscount) => {
  if (!d.fromMonth && !d.toMonth) return 'Todo el período';
  return `${d.fromMonth ? `Desde ${MONTH_NAMES[d.fromMonth]}` : 'Desde el inicio'}${d.toMonth ? ` hasta ${MONTH_NAMES[d.toMonth]}` : ''}`;
};

interface Props {
  student: LedgerStudent | null;
  months: string[];
  onClose: () => void;
  onChanged: () => void;
}

const DiscountsModal: React.FC<Props> = ({ student, months, onClose, onChanged }) => {
  const [reasons, setReasons] = useState<DiscountReason[]>([]);
  const [saving, setSaving] = useState(false);
  // Double-click / lag protection. The lock is a ref (set before any await, unlike `saving`, which only
  // flips after form validation). The id is sent with the request: a repeated id returns the discount
  // already created; it is renewed after each successful add so the next discount is a new submission.
  const addLock = useRef(false);
  const deleting = useRef(new Set<number>());
  const newRequestId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
  const requestId = useRef(newRequestId());
  const [form] = Form.useForm();
  const kind = Form.useWatch('kind', form);
  const settleTarget = Form.useWatch('settleTarget', form);
  const [preview, setPreview] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    if (!student) return;
    form.resetFields();
    form.setFieldsValue({ kind: 'percent', appliesTo: 'todo' });
    listDiscountReasons()
      .then(r => setReasons(r.filter(x => x.active)))
      .catch(() => message.error('Error al cargar los motivos de descuento'));
  }, [student?.inscriptionId]);

  // "Completar saldo": show what is still owed on the chosen target before waiving it.
  useEffect(() => {
    setPreview(null);
    if (!student || kind !== 'settle' || !settleTarget) return;
    let cancelled = false;
    const settleRequest = toSettleRequest(settleTarget);
    settleInscriptionDiscount(student.inscriptionId, { reasonId: 0, ...settleRequest, dryRun: true })
      .then(r => {
        if (cancelled) return;
        const parts = (r.amounts?.length ? r.amounts : [{ amount: r.amount, currency: r.currency }])
          .map(a => `${a.amount.toLocaleString('es-VE', { minimumFractionDigits: 2 })} ${a.currency}`);
        setPreview({ ok: true, text: `Se descontarán ${parts.join(' + ')}, lo que falta por pagar en ${r.label}.` });
      })
      .catch(err => { if (!cancelled) setPreview({ ok: false, text: err?.response?.data?.message || 'No se pudo calcular el saldo pendiente' }); });
    return () => { cancelled = true; };
  }, [student?.inscriptionId, student?.discounts?.length, kind, settleTarget]);

  if (!student) return null;

  const monthOptions = months.map(m => ({ value: m, label: MONTH_NAMES[m] }));
  const settleOptions = [
    { value: 'enrollment', label: 'Inscripción (matrícula, gastos y mensualidad incluida)' },
    { value: 'cell', label: 'Inscripción y deudas manuales de la casilla (además, uniforme y otros ítems)' },
    ...monthOptions.map(o => ({ value: o.value, label: `Mensualidad de ${o.label}` })),
  ];

  const handleAdd = async () => {
    if (addLock.current) return;
    addLock.current = true;
    try {
      const values = await form.validateFields();
      setSaving(true);
      if (values.kind === 'settle') {
        await settleInscriptionDiscount(student.inscriptionId, {
          reasonId: values.reasonId, ...toSettleRequest(values.settleTarget), note: values.note,
          clientRequestId: requestId.current,
        });
      } else {
        await createInscriptionDiscount(student.inscriptionId, { ...values, clientRequestId: requestId.current });
      }
      requestId.current = newRequestId();
      message.success('Descuento aplicado');
      form.resetFields();
      form.setFieldsValue({ kind: 'percent', appliesTo: 'todo' });
      onChanged();
    } catch (err: any) {
      if (err?.response) message.error(err.response.data?.message || 'Error al aplicar el descuento');
    } finally {
      addLock.current = false;
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => {
    if (deleting.current.has(id)) return;
    deleting.current.add(id);
    try {
      await deleteInscriptionDiscount(id);
      message.success('Descuento eliminado');
      onChanged();
    } catch (err: any) {
      message.error(err.response?.data?.message || 'Error al eliminar el descuento');
    } finally {
      deleting.current.delete(id);
    }
  };

  return (
    <Modal
      open
      title={`Descuentos y becas — ${student.name}`}
      onCancel={onClose}
      footer={<Button onClick={onClose}>Cerrar</Button>}
      width={720}
    >
      <Table
        size="small"
        pagination={false}
        rowKey="id"
        dataSource={student.discounts}
        locale={{ emptyText: 'Este estudiante no tiene descuentos ni becas.' }}
        columns={[
          { title: 'Motivo', dataIndex: 'reasonName', key: 'reason', render: (v: string, d: LedgerDiscount) => <span>{v}{d.note ? <small style={{ display: 'block', color: '#6B7280' }}>{d.note}</small> : null}</span> },
          { title: 'Descuento', key: 'value', render: (_: any, d: LedgerDiscount) => <Tag color="green">{describeValue(d)}</Tag> },
          { title: 'Aplica a', key: 'scope', render: (_: any, d: LedgerDiscount) => SCOPE_DISPLAY[d.appliesTo] },
          { title: 'Vigencia', key: 'range', render: (_: any, d: LedgerDiscount) => describeRange(d) },
          {
            title: '', key: 'actions',
            render: (_: any, d: LedgerDiscount) => (
              <Popconfirm title="¿Eliminar este descuento?" okText="Eliminar" cancelText="Cancelar" onConfirm={() => handleDelete(d.id)}>
                <Button size="small" danger icon={<DeleteOutlined />} />
              </Popconfirm>
            ),
          },
        ]}
      />

      <Divider>Aplicar nuevo descuento o beca</Divider>

      <Form form={form} layout="vertical">
        <Form.Item name="reasonId" label="Motivo" rules={[{ required: true, message: 'Seleccione el motivo' }]}>
          <Select
            placeholder="Hermanos, beca deportiva, hijo de personal…"
            options={reasons.map(r => ({ value: r.id, label: r.name }))}
            notFoundContent="No hay motivos activos. Créelos en Configuración de Pagos."
          />
        </Form.Item>
        <Form.Item name="kind" label="Tipo" rules={[{ required: true }]}>
          <Select options={[
            { value: 'percent', label: 'Porcentaje (%)' },
            { value: 'fixed', label: 'Monto fijo por cobro' },
            { value: 'settle', label: 'Completar saldo pendiente (caso extraordinario)' },
          ]} />
        </Form.Item>
        {kind === 'settle' ? (
          <>
            <Form.Item
              name="settleTarget" label="Qué dar por pagado" rules={[{ required: true, message: 'Seleccione la inscripción o el mes' }]}
              tooltip="Se crea un descuento por el monto exacto que falta hoy. No cambia si luego se modifica el costo; si lo elimina, la deuda vuelve."
            >
              <Select placeholder="Inscripción o mes" options={settleOptions} />
            </Form.Item>
            {preview && <Alert style={{ marginBottom: 16 }} type={preview.ok ? 'info' : 'warning'} showIcon message={preview.text} />}
          </>
        ) : (
          <>
            <Form.Item name="value" label={kind === 'fixed' ? 'Monto' : 'Porcentaje'} rules={[{ required: true, message: 'Indique el valor' }]}>
              <InputNumber min={0.01} max={kind === 'fixed' ? undefined : 100} step={kind === 'fixed' ? 1 : 5} style={{ width: '100%' }} addonAfter={kind === 'fixed' ? undefined : '%'} />
            </Form.Item>
            <Form.Item name="appliesTo" label="Aplica a" rules={[{ required: true }]}>
              <Select options={Object.entries(SCOPE_LABEL).map(([value, label]) => ({ value, label }))} />
            </Form.Item>
            <div style={{ display: 'flex', gap: 12 }}>
              <Form.Item name="fromMonth" label="Desde el mes" style={{ flex: 1 }} tooltip="Vacío = desde el inicio del período. La inscripción solo se descuenta si el descuento rige desde el inicio.">
                <Select allowClear placeholder="Desde el inicio" options={monthOptions} />
              </Form.Item>
              <Form.Item name="toMonth" label="Hasta el mes" style={{ flex: 1 }} tooltip="Vacío = hasta el final del período.">
                <Select allowClear placeholder="Hasta el final" options={monthOptions} />
              </Form.Item>
            </div>
          </>
        )}
        <Form.Item name="note" label="Nota (opcional)">
          <Input.TextArea rows={2} placeholder="Ej.: Tercer hermano inscrito" />
        </Form.Item>
        <Button type="primary" icon={<PlusOutlined />} loading={saving} disabled={kind === 'settle' && preview?.ok === false} onClick={handleAdd}>
          Aplicar descuento
        </Button>
      </Form>
    </Modal>
  );
};

export default DiscountsModal;
