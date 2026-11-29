import { useRef, useState } from 'react';
import { Input, Modal } from 'antd';
import { updatePaymentNotes } from '@/services/paymentsService';

const MAX = 1000;

/**
 * Adds, edits or clears the free-text note of a registered payment ("paga la mitad, el resto el lunes",
 * "lo trajo alguien que no es el representante"…). A note on a shared payment applies to the whole operation.
 */
export default function PaymentNoteModal({ payment, shared, required, onClose, onSaved }: {
  payment: { id: number; notes: string | null };
  /** The payment is shared between several students: the note is common to all of them. */
  shared: boolean;
  /** Method "Otro" describes itself in the note: it cannot be left empty. */
  required: boolean;
  onClose: () => void;
  onSaved: (notes: string | null) => void;
}) {
  const [text, setText] = useState(payment.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);

  const save = async () => {
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    setError(null);
    try {
      const res = await updatePaymentNotes(payment.id, text);
      onSaved(res.notes);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'No se pudo guardar la nota');
      lock.current = false;
      setSaving(false);
    }
  };

  const unchanged = text.trim() === (payment.notes ?? '').trim();
  return (
    <Modal
      open
      title={`Nota del pago #${payment.id}`}
      okText="Guardar nota"
      cancelText="Cancelar"
      okButtonProps={{ disabled: unchanged || (required && !text.trim()), loading: saving }}
      onOk={save}
      onCancel={onClose}
      destroyOnClose
    >
      <Input.TextArea
        autoFocus
        rows={4}
        maxLength={MAX}
        showCount
        value={text}
        onChange={e => setText(e.target.value)}
        placeholder="Ej.: paga solo la mitad; quedó en pagar el resto el lunes · el dinero lo trajo una persona que no es el representante"
      />
      {shared && <div className="text-xs text-[#8A5A00] mt-2">Es un pago compartido: la nota se guarda en el pago de todos los estudiantes.</div>}
      {required && <div className="text-xs text-[#6B7280] mt-2">Este método se describe en la nota: no puede quedar vacía.</div>}
      {error && <div className="text-xs text-[#B42318] mt-2">{error}</div>}
    </Modal>
  );
}
