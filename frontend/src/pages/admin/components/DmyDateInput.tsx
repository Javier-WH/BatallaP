import { DatePicker } from 'antd';
import dayjs from 'dayjs';

interface Props {
  /** ISO date (YYYY-MM-DD) or empty. */
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  allowClear?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  /** Called after Enter confirms the date (moves the focus to the next field). */
  onEnter?: () => void;
}

/**
 * Date field shown as dd/mm/yyyy regardless of the browser language (the native
 * `<input type="date">` follows the OS locale). Reads and writes ISO strings.
 */
export default function DmyDateInput({ value, onChange, min, max, allowClear, placeholder = 'dd/mm/aaaa', autoFocus, onEnter }: Props) {
  return (
    <DatePicker
      className="w-full"
      format="DD/MM/YYYY"
      placeholder={placeholder}
      allowClear={!!allowClear}
      autoFocus={autoFocus}
      onKeyDown={onEnter ? (e => { if (e.key === 'Enter') { e.preventDefault(); setTimeout(onEnter, 0); } }) : undefined}
      value={value ? dayjs(value) : null}
      onChange={d => onChange(d ? d.format('YYYY-MM-DD') : '')}
      disabledDate={d => (!!min && d.isBefore(dayjs(min), 'day')) || (!!max && d.isAfter(dayjs(max), 'day'))}
    />
  );
}
