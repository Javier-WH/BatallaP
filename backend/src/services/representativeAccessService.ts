/**
 * representativeAccessService — what a logged-in representative may see.
 *
 * A representative is a user whose Person shares document with a GuardianProfile
 * linked (StudentGuardian) to students. Everything the representative portal
 * exposes (balances, payments, report cards) goes through `assertRepresents`
 * so a representative never reaches a student that is not theirs.
 */
import { Op } from 'sequelize';
import {
  Person, GuardianProfile, StudentGuardian, Inscription, Grade, Section, SchoolPeriod, Setting,
} from '@/models';
import { pendingByCharge } from '@/services/paymentAllocationService';
import { getBillingMonths, monthCodeFromDate } from '@/services/billingCalendarService';

export const SOLVENCY_MONTH_SETTING = 'report_card_solvency_month';

/** Charge types that count for report-card solvency (extras such as uniforms do not). */
const SOLVENCY_TYPES = ['mensualidad', 'matricula', 'gastos_administrativos'];

const MONTH_NAMES_ES: Record<string, string> = {
  Jan: 'enero', Feb: 'febrero', Mar: 'marzo', Apr: 'abril', May: 'mayo', Jun: 'junio',
  Jul: 'julio', Aug: 'agosto', Sep: 'septiembre', Oct: 'octubre', Nov: 'noviembre', Dec: 'diciembre',
};

export class RepresentativeError extends Error {
  constructor(message: string, public status = 403) { super(message); }
}

export interface RepresentedStudent {
  personId: number;
  firstName: string;
  lastName: string;
  inscription: any | null;
}

/** Students linked to the user's guardian profile, each with the inscription the portal works with. */
export async function getRepresentedStudents(userId: number): Promise<RepresentedStudent[]> {
  const person = await Person.findOne({ where: { userId } });
  if (!person) return [];
  const profile = await GuardianProfile.findOne({ where: { document: person.document, documentType: person.documentType } });
  if (!profile) return [];

  const links = await StudentGuardian.findAll({ where: { guardianId: profile.id } });
  const personIds = [...new Set(links.map((l: any) => l.studentId as number))];
  if (personIds.length === 0) return [];

  const [students, inscriptions] = await Promise.all([
    Person.findAll({ where: { id: { [Op.in]: personIds } }, attributes: ['id', 'firstName', 'lastName'] }),
    Inscription.findAll({
      where: { personId: { [Op.in]: personIds } },
      include: [
        { model: Grade, as: 'grade', attributes: ['id', 'name'] },
        { model: Section, as: 'section', attributes: ['id', 'name'] },
        { model: SchoolPeriod, as: 'period', attributes: ['id', 'name', 'period', 'startYear', 'status', 'billingStartMonth', 'billingEndMonth'] },
      ],
    }),
  ]);

  const byPerson = new Map<number, any[]>();
  for (const ins of inscriptions as any[]) {
    if (!byPerson.has(ins.personId)) byPerson.set(ins.personId, []);
    byPerson.get(ins.personId)!.push(ins);
  }
  const rank = (ins: any) => (ins.period?.status === 'activo' ? 1e9 : 0) + (ins.schoolPeriodId ?? 0);
  const out = students.map((s: any) => {
    const list = (byPerson.get(s.id) ?? []).sort((a, b) => rank(b) - rank(a));
    return { personId: s.id as number, firstName: s.firstName as string, lastName: s.lastName as string, inscription: list[0] ?? null };
  });
  out.sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`, 'es'));
  return out;
}

/** Throws unless `inscriptionId` belongs to a student the user represents; returns the student. */
export async function assertRepresents(userId: number, inscriptionId: number): Promise<RepresentedStudent & { inscription: any }> {
  const ins = await Inscription.findByPk(inscriptionId, { attributes: ['id', 'personId'] });
  if (!ins) throw new RepresentativeError('Inscripción no encontrada', 404);
  const students = await getRepresentedStudents(userId);
  const student = students.find(s => s.personId === ins.personId);
  if (!student) throw new RepresentativeError('No representa a este estudiante');
  const full = await Inscription.findByPk(inscriptionId, {
    include: [
      { model: Grade, as: 'grade', attributes: ['id', 'name'] },
      { model: Section, as: 'section', attributes: ['id', 'name'] },
      { model: SchoolPeriod, as: 'period', attributes: ['id', 'name', 'period', 'startYear', 'status', 'billingStartMonth', 'billingEndMonth'] },
    ],
  });
  return { ...student, inscription: full };
}

/** What is DUE now per currency: months after the current one are not owed yet. */
export async function dueByCurrency(inscription: any): Promise<Record<string, number>> {
  const period = inscription.period ?? await SchoolPeriod.findByPk(inscription.schoolPeriodId);
  const months = getBillingMonths(period ?? {}) as string[];
  const currentMonth = monthCodeFromDate(new Date()) as string;
  const dueUpTo = period?.status === 'activo' && months.includes(currentMonth) ? currentMonth : null;
  const isDue = (c: { month?: string | null; schoolPeriodId: number }) =>
    !dueUpTo || !c.month || c.schoolPeriodId !== inscription.schoolPeriodId
    || months.indexOf(c.month) <= months.indexOf(dueUpTo);

  const pending: Record<string, number> = {};
  for (const row of await pendingByCharge(inscription.id)) {
    if (row.remaining > 0.005 && isDue(row.charge)) {
      const cur = row.charge.currency;
      pending[cur] = Math.round(((pending[cur] ?? 0) + row.remaining) * 100) / 100;
    }
  }
  return pending;
}

export interface ReportCardAccess {
  allowed: boolean;
  /** Month the school requires to be settled (null = no restriction). */
  requiredMonth: string | null;
  reason: string | null;
}

/**
 * A representative may open the report card when the student is up to date through the
 * school's limit month (Setting `report_card_solvency_month`): no pending tuition,
 * enrollment or administrative debt from earlier periods, from the month-less enrollment
 * package, or from any month up to the limit. Without the setting nothing is blocked.
 */
export async function reportCardAccess(inscription: any, requiredMonth?: string | null): Promise<ReportCardAccess> {
  const month = requiredMonth !== undefined ? requiredMonth
    : ((await Setting.findOne({ where: { key: SOLVENCY_MONTH_SETTING } }))?.value || null);
  if (!month) return { allowed: true, requiredMonth: null, reason: null };

  const period = inscription.period ?? await SchoolPeriod.findByPk(inscription.schoolPeriodId);
  const months = getBillingMonths(period ?? {}) as string[];
  const limit = months.indexOf(month);
  if (limit < 0) return { allowed: true, requiredMonth: null, reason: null };

  const blocking = (await pendingByCharge(inscription.id)).filter(row => {
    if (row.remaining <= 0.005 || !SOLVENCY_TYPES.includes(row.charge.type)) return false;
    if (row.charge.schoolPeriodId !== inscription.schoolPeriodId) return true;
    return !row.charge.month || months.indexOf(row.charge.month) <= limit;
  });
  return blocking.length === 0
    ? { allowed: true, requiredMonth: month, reason: null }
    : { allowed: false, requiredMonth: month, reason: `Debe estar solvente hasta ${MONTH_NAMES_ES[month] ?? month} para ver el boletín` };
}
