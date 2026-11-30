import React, { useEffect, useState } from 'react';
import { Row, Col, TimePicker, Button, Typography, Tooltip, Tag } from 'antd';
import { ClearOutlined } from '@ant-design/icons';
import dayjs, { Dayjs } from 'dayjs';
import api from '@/services/api';

/**
 * WorkScheduleGrid — weekly work schedule editor for payroll (shared by
 * RegisterStaff and EditUser).
 *
 * Layout: one row per day, two range pairs per row — morning entry/exit under
 * the "Mañana" button, afternoon entry/exit under "Tarde". A full-time worker
 * fills both and keeps the lunch break visible in between; an empty afternoon
 * column reads at a glance as a morning-only worker.
 *
 * Value shape (matches the backend WorkDay model — day keys without accents):
 *   { day, morningStart?, morningEnd?, afternoonStart?, afternoonEnd? }
 * Days absent from the array are days off; emitted entries always carry at
 * least one complete pair.
 *
 * The Mañana/Tarde/Mixto buttons fill Monday–Friday from the academic settings
 * (morning start/end, afternoon start/end — the school lunch gap sits in
 * between) AND act as a live indicator of the grid's content: edit manually so
 * both columns carry hours and the highlight switches to Mixto on its own.
 * Saturday/Sunday are never auto-filled. Display follows the academic
 * time_format setting; values are always stored as HH:MM 24h strings.
 */

export interface WorkDay {
  day: string;
  morningStart?: string;
  morningEnd?: string;
  afternoonStart?: string;
  afternoonEnd?: string;
}

interface Props {
  value?: WorkDay[] | null;
  onChange?: (days: WorkDay[] | null) => void;
  /** When null (settings not loaded yet) the preset buttons stay disabled. */
  shiftDefaults?: {
    morning: { start: string; end: string };
    afternoon: { start: string; end: string };
  } | null;
}

const DAY_ORDER = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
const DAY_LABELS: Record<string, string> = {
  lunes: 'Lunes', martes: 'Martes', miercoles: 'Miércoles', jueves: 'Jueves',
  viernes: 'Viernes', sabado: 'Sábado', domingo: 'Domingo',
};
const WEEKDAYS = DAY_ORDER.slice(0, 5);

const toMinutes = (hhmm?: string | null): number | null => {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Derived shift indicator: which columns carry complete ranges anywhere in the week. */
function deriveShift(days: WorkDay[]): 'manana' | 'tarde' | 'mixto' | null {
  const active = days.filter(d => (d.morningStart && d.morningEnd) || (d.afternoonStart && d.afternoonEnd));
  if (active.length === 0) return null;
  const hasMorning = active.some(d => d.morningStart && d.morningEnd);
  const hasAfternoon = active.some(d => d.afternoonStart && d.afternoonEnd);
  if (hasMorning && hasAfternoon) return 'mixto';
  if (hasMorning) return 'manana';
  return 'tarde';
}

/** Total weekly hours over every range, one decimal at most. */
function computeWeeklyHours(days: WorkDay[]): number {
  let minutes = 0;
  for (const d of days) {
    const ms = toMinutes(d.morningStart); const me = toMinutes(d.morningEnd);
    const as = toMinutes(d.afternoonStart); const ae = toMinutes(d.afternoonEnd);
    if (ms != null && me != null && me > ms) minutes += me - ms;
    if (as != null && ae != null && ae > as) minutes += ae - as;
  }
  return Math.round((minutes / 60) * 10) / 10;
}

interface CellState {
  morningStart: Dayjs | null;
  morningEnd: Dayjs | null;
  afternoonStart: Dayjs | null;
  afternoonEnd: Dayjs | null;
}

const emptyCell = (): CellState => ({ morningStart: null, morningEnd: null, afternoonStart: null, afternoonEnd: null });

const parseTime = (hhmm?: string): Dayjs | null => (hhmm ? dayjs(hhmm, 'HH:mm') : null);

// Module-level cache: every consumer of the academic settings (the grid and
// both hooks) shares one fetch of GET /api/settings.
let settingsCache: Record<string, string> | null = null;
let settingsPromise: Promise<Record<string, string>> | null = null;

function fetchAcademicSettings(): Promise<Record<string, string>> {
  if (settingsCache) return Promise.resolve(settingsCache);
  if (!settingsPromise) {
    settingsPromise = api.get('/settings').then(res => {
      settingsCache = res.data;
      return settingsCache as Record<string, string>;
    }).catch(() => ({}));
  }
  return settingsPromise;
}

/**
 * Academic schedule settings, fetched once from GET /api/settings (flat
 * string map, same source as ScheduleManagement). Null until loaded.
 */
function useAcademicSettings(): Record<string, string> | null {
  const [settings, setSettings] = useState<Record<string, string> | null>(settingsCache);
  useEffect(() => {
    if (settings) return;
    let cancelled = false;
    fetchAcademicSettings().then(data => { if (!cancelled) setSettings(data); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return settings;
}

/**
 * End of a shift in minutes: start + blocksBefore*minBefore + recess +
 * blocksAfter*minAfter — the same arithmetic buildPeriodsFromSettings uses.
 */
function shiftEndMinutes(settings: Record<string, string>, prefix: 'morning' | 'afternoon', fallbackStart: string): number | null {
  const start = settings[`${prefix}_start_time`] || fallbackStart;
  const parts = start.split(':').map(Number);
  if (parts.length !== 2 || parts.some(Number.isNaN)) return null;
  let cursor = parts[0] * 60 + parts[1];
  const blocksBefore = Number(settings[`${prefix}_blocks_before_recess`]) || 3;
  const minBefore = Number(settings[`${prefix}_block_minutes_before`]) || 45;
  const recess = Number(settings[`${prefix}_recess_minutes`]) || 0;
  const blocksAfter = Number(settings[`${prefix}_blocks_after_recess`]) || 0;
  const minAfter = Number(settings[`${prefix}_block_minutes_after`]) || 40;
  cursor += blocksBefore * minBefore + recess + blocksAfter * minAfter;
  return cursor;
}

const toHHMM = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * Hook resolving the default morning/afternoon ranges from the academic
 * settings: each shift runs from its start time to the end of its blocks —
 * the school lunch break is whatever lies in between. Null until settings load.
 */
export function useShiftDefaults(): Props['shiftDefaults'] {
  const settings = useAcademicSettings();
  if (!settings) return null;
  const parseStart = (key: string, fallback: string): number | null => {
    const parts = (settings[key] || fallback).split(':').map(Number);
    if (parts.length !== 2 || parts.some(Number.isNaN)) return null;
    return parts[0] * 60 + parts[1];
  };
  const morningStartMin = parseStart('morning_start_time', '07:00');
  const afternoonStartMin = parseStart('afternoon_start_time', '13:00');
  const morningEndMin = shiftEndMinutes(settings, 'morning', '07:00');
  const afternoonEndMin = shiftEndMinutes(settings, 'afternoon', '13:00');
  if (morningStartMin == null || afternoonStartMin == null || morningEndMin == null || afternoonEndMin == null) return null;
  return {
    morning: { start: toHHMM(morningStartMin), end: toHHMM(morningEndMin) },
    afternoon: { start: toHHMM(afternoonStartMin), end: toHHMM(afternoonEndMin) },
  };
}

/**
 * Whether the academic time_format setting is 12h. Fetched from the same
 * /api/settings source; defaults to 24h while loading or when unset.
 */
export function useIs12hFormat(): boolean {
  const settings = useAcademicSettings();
  return settings?.time_format === '12';
}

/** Format HH:MM according to the academic time_format (defaults to 24h). */
export function formatTimeBySetting(hhmm: string, timeFormat?: string): string {
  if (timeFormat !== '12') return hhmm;
  const minutes = toMinutes(hhmm);
  if (minutes == null) return hhmm;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

const WorkScheduleGrid: React.FC<Props> = ({ value, onChange, shiftDefaults: shiftDefaultsProp }) => {
  // Consumers normally don't pass the prop — the grid resolves the academic
  // shift boundaries itself; the prop only exists for tests/storybook-style use.
  const resolvedDefaults = useShiftDefaults();
  const shiftDefaults = shiftDefaultsProp !== undefined ? shiftDefaultsProp : resolvedDefaults;
  const use12h = useIs12hFormat();
  const timeFormat = use12h ? 'h:mm A' : 'HH:mm';

  // Per-day partial picker state: a half-filled pair stays visible while the
  // user picks the other end; only complete pairs reach the parent.
  const [cells, setCells] = useState<Record<string, CellState>>({});
  useEffect(() => {
    const next: Record<string, CellState> = {};
    for (const d of value ?? []) {
      next[d.day] = {
        morningStart: parseTime(d.morningStart),
        morningEnd: parseTime(d.morningEnd),
        afternoonStart: parseTime(d.afternoonStart),
        afternoonEnd: parseTime(d.afternoonEnd),
      };
    }
    setCells(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(value ?? null)]);

  const emit = (next: Record<string, CellState>) => {
    if (!onChange) return;
    const days: WorkDay[] = [];
    for (const day of DAY_ORDER) {
      const c = next[day];
      if (!c) continue;
      const entry: WorkDay = { day };
      if (c.morningStart && c.morningEnd) {
        entry.morningStart = c.morningStart.format('HH:mm');
        entry.morningEnd = c.morningEnd.format('HH:mm');
      }
      if (c.afternoonStart && c.afternoonEnd) {
        entry.afternoonStart = c.afternoonStart.format('HH:mm');
        entry.afternoonEnd = c.afternoonEnd.format('HH:mm');
      }
      if (entry.morningStart || entry.afternoonStart) days.push(entry);
    }
    onChange(days.length ? days : null);
  };

  const setTime = (day: string, field: keyof CellState, t: Dayjs | null) => {
    const next = { ...cells, [day]: { ...(cells[day] ?? emptyCell()), [field]: t } };
    setCells(next);
    emit(next);
  };

  const clearDay = (day: string) => {
    const next = { ...cells };
    delete next[day];
    setCells(next);
    emit(next);
  };

  const fillShift = (kind: 'manana' | 'tarde' | 'mixto') => {
    if (!shiftDefaults) return;
    const next: Record<string, CellState> = { ...cells };
    for (const day of WEEKDAYS) {
      const c = { ...(next[day] ?? emptyCell()) };
      if (kind !== 'tarde') {
        c.morningStart = dayjs(shiftDefaults.morning.start, 'HH:mm');
        c.morningEnd = dayjs(shiftDefaults.morning.end, 'HH:mm');
      } else {
        c.morningStart = null; c.morningEnd = null;
      }
      if (kind !== 'manana') {
        c.afternoonStart = dayjs(shiftDefaults.afternoon.start, 'HH:mm');
        c.afternoonEnd = dayjs(shiftDefaults.afternoon.end, 'HH:mm');
      } else {
        c.afternoonStart = null; c.afternoonEnd = null;
      }
      next[day] = c;
    }
    setCells(next);
    emit(next);
  };

  const shift = deriveShift(value ?? []);
  const hours = computeWeeklyHours(value ?? []);
  const fmt = (hhmm: string) => formatTimeBySetting(hhmm, use12h ? '12' : '24');

  const presetBtn = (kind: 'manana' | 'tarde' | 'mixto', label: string, tip: string) => (
    <Tooltip title={tip}>
      <Button
        size="small"
        type={shift === kind ? 'primary' : 'default'}
        disabled={!shiftDefaults}
        onClick={() => fillShift(kind)}
      >
        {label}
      </Button>
    </Tooltip>
  );

  const picker = (day: string, field: keyof CellState, placeholder: string) => (
    <TimePicker
      value={cells[day]?.[field] ?? null}
      format={timeFormat}
      minuteStep={5}
      allowClear
      needConfirm={false}
      placeholder={placeholder}
      style={{ width: '100%' }}
      onChange={(t) => setTime(day, field, t)}
    />
  );

  const morningTip = shiftDefaults
    ? `Lun–Vie ${fmt(shiftDefaults.morning.start)}–${fmt(shiftDefaults.morning.end)}`
    : 'Cargando configuración…';
  const afternoonTip = shiftDefaults
    ? `Lun–Vie ${fmt(shiftDefaults.afternoon.start)}–${fmt(shiftDefaults.afternoon.end)}`
    : 'Cargando configuración…';

  return (
    <div>
      {/*
        Column grid (24 spans): day 3 | morning in/out 4+4 | middle 4 | afternoon in/out 4+4 | clear 1.
        The Mañana button sits centered over the morning pair, Tarde over the afternoon pair,
        Mixto in the middle gap — so the buttons double as column titles.
      */}
      <Row gutter={[8, 8]} align="middle" style={{ marginBottom: 4 }}>
        <Col span={3} />
        <Col span={8} style={{ textAlign: 'center' }}>
          {presetBtn('manana', 'Mañana', `Llena lunes a viernes solo con el turno de la mañana (${morningTip}) y limpia la tarde`)}
        </Col>
        <Col span={4} style={{ textAlign: 'center' }}>
          {presetBtn('mixto', 'Mixto', 'Llena lunes a viernes con ambos turnos dejando el receso de almuerzo en el medio')}
        </Col>
        <Col span={8} style={{ textAlign: 'center' }}>
          {presetBtn('tarde', 'Tarde', `Llena lunes a viernes solo con el turno de la tarde (${afternoonTip}) y limpia la mañana`)}
        </Col>
        <Col span={1} />
      </Row>

      {/* Column headers */}
      <Row gutter={[8, 8]} align="middle" style={{ marginBottom: 4 }}>
        <Col span={3} />
        <Col span={4}><Typography.Text type="secondary" style={{ fontSize: 12 }}>Entrada</Typography.Text></Col>
        <Col span={4}><Typography.Text type="secondary" style={{ fontSize: 12 }}>Salida</Typography.Text></Col>
        <Col span={4} />
        <Col span={4}><Typography.Text type="secondary" style={{ fontSize: 12 }}>Entrada</Typography.Text></Col>
        <Col span={4}><Typography.Text type="secondary" style={{ fontSize: 12 }}>Salida</Typography.Text></Col>
        <Col span={1} />
      </Row>

      {DAY_ORDER.map(day => (
        <Row gutter={[8, 8]} align="middle" key={day} style={{ marginBottom: 4 }}>
          <Col span={3}>
            <Typography.Text type={WEEKDAYS.includes(day) ? undefined : 'secondary'}>
              {DAY_LABELS[day]}
            </Typography.Text>
          </Col>
          <Col span={4}>{picker(day, 'morningStart', 'Entrada')}</Col>
          <Col span={4}>{picker(day, 'morningEnd', 'Salida')}</Col>
          <Col span={4} />
          <Col span={4}>{picker(day, 'afternoonStart', 'Entrada')}</Col>
          <Col span={4}>{picker(day, 'afternoonEnd', 'Salida')}</Col>
          <Col span={1}>
            {cells[day] && (
              <Tooltip title="Limpiar día">
                <Button type="text" size="small" icon={<ClearOutlined />} onClick={() => clearDay(day)} />
              </Tooltip>
            )}
          </Col>
        </Row>
      ))}

      <div style={{ marginTop: 8 }}>
        <Typography.Text type="secondary">
          Los días sin horas son libres.{' '}
          {hours > 0 && <>Total semanal: <Tag color="blue">{hours} h</Tag></>}
        </Typography.Text>
      </div>
    </div>
  );
};

export default WorkScheduleGrid;
