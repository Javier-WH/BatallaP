/**
 * staffScheduleService
 *
 * Validation and derivation over Person.workSchedule (per-day work hours for
 * non-teaching staff). Each day carries up to two shift ranges — morning and
 * afternoon — so a full-day worker keeps a lunch break in between:
 *   - validateWorkSchedule: shape/type/range checks, returns normalized array
 *     or throws WorkScheduleError (controllers answer 400 with its message).
 *     Also accepts the legacy single-range shape {day, start, end} and splits
 *     it at midday.
 *   - weeklyHours: sum of every range across the week.
 *   - shiftOfSchedule: derived label 'manana' | 'tarde' | 'mixto' from which
 *     columns are filled — never stored, always describes the actual content.
 *
 * Midday boundary comes from the academic settings (afternoon_start_time),
 * defaulting to 12:30 when unset.
 */

import { Setting } from '@/models';
import type { WorkDay } from '@/models/Person';

export class WorkScheduleError extends Error {}

const VALID_DAYS = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'] as const;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const DAY_ORDER: readonly string[] = VALID_DAYS;

const DAY_LABELS: Record<string, string> = {
  lunes: 'lunes', martes: 'martes', miercoles: 'miércoles', jueves: 'jueves',
  viernes: 'viernes', sabado: 'sábado', domingo: 'domingo',
};

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

const validTime = (t: unknown): t is string => typeof t === 'string' && TIME_RE.test(t);

const DEFAULT_MIDDAY = toMinutes('12:30');

/** Midday boundary in minutes: the afternoon start time from academic settings. */
export async function middayMinutes(): Promise<number> {
  const row = await Setting.findOne({ where: { key: 'afternoon_start_time' } });
  const value = row?.value;
  if (value && TIME_RE.test(value)) return toMinutes(value);
  return DEFAULT_MIDDAY;
}

/**
 * Legacy single-range shape {day, start, end} → morning/afternoon ranges.
 * A range ending by midday is morning; starting at/after midday is afternoon;
 * one spanning midday splits in two (the lunch break lands exactly at midday).
 */
function normalizeLegacyRange(day: WorkDay['day'], start: string, end: string, midday: number): WorkDay {
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (e <= midday) return { day, morningStart: start, morningEnd: end };
  if (s >= midday) return { day, afternoonStart: start, afternoonEnd: end };
  return { day, morningStart: start, morningEnd: minutesToTime(midday), afternoonStart: minutesToTime(midday), afternoonEnd: end };
}

function minutesToTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Normalize + validate raw input. Returns null when input is null/empty (clears the schedule). */
export function validateWorkSchedule(raw: unknown, midday: number = DEFAULT_MIDDAY): WorkDay[] | null {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) throw new WorkScheduleError('El horario debe ser una lista de días');
  if (raw.length === 0) return null;

  const seen = new Set<string>();
  const out: WorkDay[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') throw new WorkScheduleError('Cada día del horario debe ser un objeto');
    const e = entry as Record<string, unknown>;
    const day = e.day;
    if (typeof day !== 'string' || !(VALID_DAYS as readonly string[]).includes(day)) {
      throw new WorkScheduleError(`Día inválido: ${String(day)}`);
    }
    if (seen.has(day)) throw new WorkScheduleError(`El día ${day} está repetido`);
    seen.add(day);
    const label = DAY_LABELS[day];

    // Legacy single-range shape
    if (validTime(e.start) && validTime(e.end) && e.morningStart === undefined && e.afternoonStart === undefined) {
      if (toMinutes(e.start) >= toMinutes(e.end)) throw new WorkScheduleError(`En ${label} la salida debe ser después de la entrada`);
      out.push(normalizeLegacyRange(day as WorkDay['day'], e.start, e.end, midday));
      continue;
    }

    const result: WorkDay = { day: day as WorkDay['day'] };

    // Morning pair: both or neither
    const hasMorningStart = e.morningStart !== undefined && e.morningStart !== null && e.morningStart !== '';
    const hasMorningEnd = e.morningEnd !== undefined && e.morningEnd !== null && e.morningEnd !== '';
    if (hasMorningStart !== hasMorningEnd) {
      throw new WorkScheduleError(`En ${label} el turno de la mañana necesita entrada y salida`);
    }
    if (hasMorningStart) {
      if (!validTime(e.morningStart) || !validTime(e.morningEnd)) throw new WorkScheduleError(`Horas inválidas en la mañana de ${label}`);
      if (toMinutes(e.morningStart as string) >= toMinutes(e.morningEnd as string)) {
        throw new WorkScheduleError(`En ${label} la salida de la mañana debe ser después de la entrada`);
      }
      result.morningStart = e.morningStart as string;
      result.morningEnd = e.morningEnd as string;
    }

    // Afternoon pair: both or neither
    const hasAfternoonStart = e.afternoonStart !== undefined && e.afternoonStart !== null && e.afternoonStart !== '';
    const hasAfternoonEnd = e.afternoonEnd !== undefined && e.afternoonEnd !== null && e.afternoonEnd !== '';
    if (hasAfternoonStart !== hasAfternoonEnd) {
      throw new WorkScheduleError(`En ${label} el turno de la tarde necesita entrada y salida`);
    }
    if (hasAfternoonStart) {
      if (!validTime(e.afternoonStart) || !validTime(e.afternoonEnd)) throw new WorkScheduleError(`Horas inválidas en la tarde de ${label}`);
      if (toMinutes(e.afternoonStart as string) >= toMinutes(e.afternoonEnd as string)) {
        throw new WorkScheduleError(`En ${label} la salida de la tarde debe ser después de la entrada`);
      }
      result.afternoonStart = e.afternoonStart as string;
      result.afternoonEnd = e.afternoonEnd as string;
    }

    if (!result.morningStart && !result.afternoonStart) {
      throw new WorkScheduleError(`El día ${label} no tiene ningún horario — quítalo de la lista`);
    }

    // With both shifts, the morning must end before the afternoon begins (lunch in between)
    if (result.morningEnd && result.afternoonStart && toMinutes(result.morningEnd) > toMinutes(result.afternoonStart)) {
      throw new WorkScheduleError(`En ${label} la mañana debe terminar antes de que empiece la tarde`);
    }

    out.push(result);
  }

  out.sort((a, b) => DAY_ORDER.indexOf(a.day) - DAY_ORDER.indexOf(b.day));
  return out;
}

function rangeMinutes(start?: string, end?: string): number {
  if (!start || !end) return 0;
  return toMinutes(end) - toMinutes(start);
}

/** Total weekly hours, one decimal at most (e.g. 27.5). */
export function weeklyHours(schedule: WorkDay[] | null | undefined): number {
  if (!schedule || schedule.length === 0) return 0;
  const minutes = schedule.reduce(
    (sum, d) => sum + rangeMinutes(d.morningStart, d.morningEnd) + rangeMinutes(d.afternoonStart, d.afternoonEnd),
    0,
  );
  return Math.round((minutes / 60) * 10) / 10;
}

/**
 * Derived shift label from which columns are filled: any morning range makes
 * it morning, any afternoon range afternoon, both kinds (or a week mixing
 * them) make it mixed. The midday argument is kept for API compatibility.
 */
export function shiftOfSchedule(schedule: WorkDay[] | null | undefined, _midday?: number): 'manana' | 'tarde' | 'mixto' | null {
  if (!schedule || schedule.length === 0) return null;
  const hasMorning = schedule.some(d => d.morningStart && d.morningEnd);
  const hasAfternoon = schedule.some(d => d.afternoonStart && d.afternoonEnd);
  if (hasMorning && hasAfternoon) return 'mixto';
  if (hasMorning) return 'manana';
  return 'tarde';
}

/** Spanish labels used by the export. */
export const DAY_SHORT: Record<string, string> = {
  lunes: 'Lun', martes: 'Mar', miercoles: 'Mié', jueves: 'Jue', viernes: 'Vie', sabado: 'Sáb', domingo: 'Dom',
};

function formatTimeFor(hhmm: string, use12h: boolean): string {
  if (!use12h) return hhmm;
  const minutes = toMinutes(hhmm);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** One day's ranges as display text: '7:00–12:30', '12:30–17:00' or '7:00–12:30 / 13:30–17:00'. */
function dayRangesText(d: WorkDay, use12h: boolean): string {
  const parts: string[] = [];
  if (d.morningStart && d.morningEnd) parts.push(`${formatTimeFor(d.morningStart, use12h)}–${formatTimeFor(d.morningEnd, use12h)}`);
  if (d.afternoonStart && d.afternoonEnd) parts.push(`${formatTimeFor(d.afternoonStart, use12h)}–${formatTimeFor(d.afternoonEnd, use12h)}`);
  return parts.join(' / ');
}

/**
 * Condense a schedule for display: consecutive days with identical ranges group
 * into ranges — 'Lun–Mar 7:00–12:30 / 13:30–17:00 · Jue–Vie 7:00–12:30'.
 * With use12h the times render as '7:00 AM' following the academic time_format.
 */
export function condenseSchedule(schedule: WorkDay[] | null | undefined, opts: { use12h?: boolean } = {}): string {
  if (!schedule || schedule.length === 0) return '';
  const use12h = !!opts.use12h;
  const sorted = [...schedule].sort((a, b) => DAY_ORDER.indexOf(a.day) - DAY_ORDER.indexOf(b.day));
  const signature = (d: WorkDay) => [d.morningStart, d.morningEnd, d.afternoonStart, d.afternoonEnd].join('|');
  const groups: { days: string[]; text: string; sig: string }[] = [];
  for (const d of sorted) {
    const sig = signature(d);
    const last = groups[groups.length - 1];
    const prevDay = last?.days[last.days.length - 1];
    const isConsecutive = last
      && last.sig === sig
      && DAY_ORDER.indexOf(d.day) - DAY_ORDER.indexOf(prevDay) === 1;
    if (isConsecutive) last.days.push(d.day);
    else groups.push({ days: [d.day], text: dayRangesText(d, use12h), sig });
  }
  return groups.map(g => {
    const first = DAY_SHORT[g.days[0]];
    const lastDay = DAY_SHORT[g.days[g.days.length - 1]];
    const range = g.days.length === 1 ? first : `${first}–${lastDay}`;
    return `${range} ${g.text}`;
  }).join(' · ');
}
