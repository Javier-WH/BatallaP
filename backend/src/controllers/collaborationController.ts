import { Request, Response } from 'express';
import { Op } from 'sequelize';
import sequelize from '@/config/database';
import {
  Charge, Collaboration, Grade, Inscription, PaymentAllocation, Section,
} from '@/models/index';
import { COLLABORATION_TYPE } from '@/models/Charge';

/**
 * Collaborations: occasional collections (Christmas activities, carnival…) charged per student outside
 * the academic plan. The catalog row (`Collaboration`) holds reason + amount; each student of a section
 * gets a `Charge` of type 'colaboracion' pointing to it, so adding an existing collaboration to another
 * section just reuses the row. They are not part of the debt: see `COLLABORATION_TYPE`.
 */

const CURRENCIES = ['VES', 'USD', 'EUR'];
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Requests of the same period run one at a time, so two identical submissions cannot both create the collaboration. */
const queues = new Map<string, Promise<unknown>>();
const serialized = <T,>(key: string, job: () => Promise<T>): Promise<T> => {
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(job);
  queues.set(key, run);
  run.finally(() => { if (queues.get(key) === run) queues.delete(key); }).catch(() => undefined);
  return run;
};

/** Where a collaboration stands today: not started yet, running, or past its end date (still collectable). */
export type CollaborationPhase = 'upcoming' | 'active' | 'ended';

/** Today in Venezuela (UTC-4), as YYYY-MM-DD: the school's calendar day. */
const today = () => new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);

export const collaborationPhase = (startDate: string, endDate: string, now = today()): CollaborationPhase =>
  now < startDate ? 'upcoming' : now > endDate ? 'ended' : 'active';

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/** Validates the collection window; returns an error message or null. */
const checkDates = (start: unknown, end: unknown): string | null => {
  if (!isDay(start) || !isDay(end)) return 'Indique la fecha de inicio y la fecha final de la colaboración';
  if (end < start) return 'La fecha final no puede ser anterior a la de inicio';
  return null;
};

const view = (c: Collaboration) => ({
  id: c.id, schoolPeriodId: c.schoolPeriodId, name: c.name, amount: Number(c.amount), currency: c.currency,
  startDate: c.startDate, endDate: c.endDate, phase: collaborationPhase(c.startDate, c.endDate),
  description: c.description, active: c.active, createdAt: c.createdAt,
});

/** Amount given to each charge (in the charge's currency), from the payment allocations. */
async function paidByCharge(chargeIds: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (chargeIds.length === 0) return out;
  const rows = await PaymentAllocation.findAll({ where: { chargeId: { [Op.in]: chargeIds } }, attributes: ['chargeId', 'amount'] });
  for (const r of rows) out.set(r.chargeId, (out.get(r.chargeId) ?? 0) + Number(r.amount));
  return out;
}

/**
 * GET /ledger/collaborations?schoolPeriodId=&gradeId=&sectionId=
 * The period's collaborations with who has paid, per section. When a section is given, each one also
 * says whether it was already added there (`appliedToSection`) so the UI can offer to reuse it.
 */
export const listCollaborations = async (req: Request, res: Response) => {
  try {
    const schoolPeriodId = Number(req.query.schoolPeriodId);
    if (!schoolPeriodId) return res.status(400).json({ message: 'schoolPeriodId es requerido' });
    const gradeId = req.query.gradeId ? Number(req.query.gradeId) : null;
    const sectionId = req.query.sectionId && req.query.sectionId !== 'null' ? Number(req.query.sectionId) : null;

    const collabs = await Collaboration.findAll({ where: { schoolPeriodId, active: true }, order: [['startDate', 'DESC'], ['id', 'DESC']] });
    const charges = collabs.length ? await Charge.findAll({
      where: { collaborationId: { [Op.in]: collabs.map(c => c.id) }, active: true },
      include: [{
        model: Inscription, as: 'inscription', attributes: ['id', 'gradeId', 'sectionId', 'withdrawnAt'],
        include: [{ model: Grade, as: 'grade', attributes: ['id', 'name'] }, { model: Section, as: 'section', attributes: ['id', 'name'] }],
      }],
    }) : [];
    const paid = await paidByCharge(charges.map(c => c.id));

    const result = collabs.map(collab => {
      const mine = charges.filter(c => c.collaborationId === collab.id && !(c as any).inscription?.withdrawnAt);
      const bySection = new Map<string, any>();
      for (const c of mine) {
        const insc = (c as any).inscription;
        const key = `${insc?.gradeId}-${insc?.sectionId}`;
        const s = bySection.get(key) ?? {
          gradeId: insc?.gradeId ?? null, gradeName: insc?.grade?.name ?? '—',
          sectionId: insc?.sectionId ?? null, sectionName: insc?.section?.name ?? '—',
          students: 0, paidStudents: 0, collected: 0,
        };
        const got = paid.get(c.id) ?? 0;
        s.students += 1;
        s.collected = round2(s.collected + got);
        if (Number(c.amount) - got <= 0.005) s.paidStudents += 1;
        bySection.set(key, s);
      }
      const sections = [...bySection.values()];
      const students = sections.reduce((n, s) => n + s.students, 0);
      return {
        ...view(collab),
        sections,
        students,
        paidStudents: sections.reduce((n, s) => n + s.paidStudents, 0),
        collected: round2(sections.reduce((n, s) => n + s.collected, 0)),
        expected: round2(students * Number(collab.amount)),
        appliedToSection: gradeId != null
          ? sections.some(s => s.gradeId === gradeId && s.sectionId === sectionId) : null,
      };
    });
    return res.json(result);
  } catch (error) {
    console.error('[listCollaborations] Error:', error);
    return res.status(500).json({ message: 'Error al listar las colaboraciones' });
  }
};

type Outcome = { status: number; body: Record<string, unknown> };

/**
 * POST /ledger/collaborations/apply
 * body { schoolPeriodId, gradeId, sectionId, collaborationId } — reuse one already created, or
 *      { schoolPeriodId, gradeId, sectionId, name, amount, currency, description? } — create it and apply.
 * `inscriptionIds` limits the students (default: every active student of the section).
 * Idempotent per student: whoever already has the collaboration is skipped.
 */
export const applyCollaboration = async (req: Request, res: Response) => {
  try {
    const body = req.body ?? {};
    const schoolPeriodId = Number(body.schoolPeriodId);
    const gradeId = Number(body.gradeId);
    const sectionId = Number(body.sectionId);
    if (!schoolPeriodId || !gradeId || !sectionId) {
      return res.status(400).json({ message: 'Indique el período, el grado y la sección' });
    }
    const result = await serialized<Outcome>(`period:${schoolPeriodId}`, async () => {
      const section = await Section.findByPk(sectionId);
      if (!section) return { status: 404, body: { message: 'Sección no encontrada' } };
      if (section.isMateriaPendiente) {
        return { status: 400, body: { message: 'No se pueden agregar colaboraciones a la sección de Materia Pendiente' } };
      }

      let collab: Collaboration | null = null;
      let createdCollab = false;
      if (body.collaborationId) {
        collab = await Collaboration.findByPk(Number(body.collaborationId));
        if (!collab || !collab.active || collab.schoolPeriodId !== schoolPeriodId) {
          return { status: 400, body: { message: 'La colaboración no existe o no es de este período' } };
        }
      } else {
        const name = String(body.name ?? '').trim();
        const amount = Number(body.amount);
        const currency = String(body.currency ?? 'VES');
        const datesError = checkDates(body.startDate, body.endDate);
        if (datesError) return { status: 400, body: { message: datesError } };
        if (!name) return { status: 400, body: { message: 'Indique el motivo de la colaboración' } };
        if (!(amount > 0)) return { status: 400, body: { message: 'El monto debe ser mayor que cero' } };
        if (!CURRENCIES.includes(currency)) return { status: 400, body: { message: 'Moneda inválida' } };
        const sameName = await Collaboration.findOne({ where: { schoolPeriodId, active: true, name } });
        if (sameName) {
          return {
            status: 409,
            body: {
              code: 'COLLABORATION_EXISTS',
              message: `Ya existe la colaboración «${name}» en este período: elíjala de la lista para agregarla a esta sección.`,
              collaborationId: sameName.id,
            },
          };
        }
        collab = await Collaboration.create({
          schoolPeriodId, name: name.slice(0, 120), amount: round2(amount), currency,
          startDate: body.startDate, endDate: body.endDate,
          description: String(body.description ?? '').trim() || null,
          createdByPersonId: (req.session as any)?.user?.personId ?? null,
        });
        createdCollab = true;
      }

      const inscriptions = await Inscription.findAll({
        where: {
          schoolPeriodId, gradeId, sectionId, withdrawnAt: null,
          ...(Array.isArray(body.inscriptionIds) ? { id: { [Op.in]: body.inscriptionIds.map(Number) } } : {}),
        },
        attributes: ['id'],
      });
      if (inscriptions.length === 0) {
        if (createdCollab) await collab.destroy();
        return { status: 400, body: { message: 'La sección no tiene estudiantes inscritos para cobrar' } };
      }
      const already = await Charge.findAll({
        where: { collaborationId: collab.id, inscriptionId: { [Op.in]: inscriptions.map(i => i.id) } },
        attributes: ['inscriptionId'],
      });
      const has = new Set(already.map(c => c.inscriptionId));
      const missing = inscriptions.filter(i => !has.has(i.id));

      if (missing.length) {
        const t = await sequelize.transaction();
        try {
          await Charge.bulkCreate(missing.map(i => ({
            inscriptionId: i.id,
            schoolPeriodId,
            type: COLLABORATION_TYPE,
            month: null,
            description: collab!.name,
            dueDate: new Date(`${collab!.endDate}T12:00:00Z`),
            amount: Number(collab!.amount),
            currency: collab!.currency,
            quantity: 1,
            source: 'manual' as const,
            active: true,
            collaborationId: collab!.id,
          })), { transaction: t });
          await t.commit();
        } catch (e) {
          await t.rollback();
          throw e;
        }
      }
      return {
        status: createdCollab ? 201 : 200,
        body: {
          collaboration: view(collab),
          created: missing.length,
          alreadyHad: inscriptions.length - missing.length,
          totalStudents: inscriptions.length,
        },
      };
    });
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error('[applyCollaboration] Error:', error);
    return res.status(500).json({ message: 'Error al agregar la colaboración' });
  }
};

/**
 * PUT /ledger/collaborations/:id  body { startDate, endDate }
 * Moves the collection window (e.g. extends the deadline). The end date is the due date of every charge.
 */
export const updateCollaborationDates = async (req: Request, res: Response) => {
  try {
    const collab = await Collaboration.findByPk(Number(req.params.id));
    if (!collab) return res.status(404).json({ message: 'Colaboración no encontrada' });
    const error = checkDates(req.body?.startDate, req.body?.endDate);
    if (error) return res.status(400).json({ message: error });
    await collab.update({ startDate: req.body.startDate, endDate: req.body.endDate });
    await Charge.update({ dueDate: new Date(`${collab.endDate}T12:00:00Z`) }, { where: { collaborationId: collab.id } });
    return res.json(view(collab));
  } catch (error) {
    console.error('[updateCollaborationDates] Error:', error);
    return res.status(500).json({ message: 'Error al cambiar las fechas de la colaboración' });
  }
};

/** Deletes the unpaid charges of a collaboration (optionally only those of one section); returns what was kept. */
async function removeCharges(collaborationId: number, section?: { gradeId: number; sectionId: number }) {
  const charges = await Charge.findAll({
    where: { collaborationId },
    include: [{ model: Inscription, as: 'inscription', attributes: ['id', 'gradeId', 'sectionId'] }],
  });
  const scoped = section
    ? charges.filter(c => (c as any).inscription?.gradeId === section.gradeId && (c as any).inscription?.sectionId === section.sectionId)
    : charges;
  const paid = await paidByCharge(scoped.map(c => c.id));
  const removable = scoped.filter(c => (paid.get(c.id) ?? 0) <= 0);
  if (removable.length) await Charge.destroy({ where: { id: { [Op.in]: removable.map(c => c.id) } } });
  return { removed: removable.length, keptWithPayments: scoped.length - removable.length };
}

/**
 * DELETE /ledger/collaborations/:id/section?gradeId=&sectionId=
 * Takes the collaboration off one section: only the students that have not paid anything lose it.
 */
export const removeCollaborationFromSection = async (req: Request, res: Response) => {
  try {
    const collab = await Collaboration.findByPk(Number(req.params.id));
    if (!collab) return res.status(404).json({ message: 'Colaboración no encontrada' });
    const gradeId = Number(req.query.gradeId);
    const sectionId = Number(req.query.sectionId);
    if (!gradeId || !sectionId) return res.status(400).json({ message: 'Indique el grado y la sección' });
    return res.json(await removeCharges(collab.id, { gradeId, sectionId }));
  } catch (error) {
    console.error('[removeCollaborationFromSection] Error:', error);
    return res.status(500).json({ message: 'Error al quitar la colaboración de la sección' });
  }
};

/**
 * DELETE /ledger/collaborations/:id
 * Deletes a collaboration made by mistake. Refused while any student has paid something on it
 * (nothing is removed in that case).
 */
export const deleteCollaboration = async (req: Request, res: Response) => {
  try {
    const collab = await Collaboration.findByPk(Number(req.params.id));
    if (!collab) return res.status(404).json({ message: 'Colaboración no encontrada' });
    const charges = await Charge.findAll({ where: { collaborationId: collab.id }, attributes: ['id'] });
    const paid = await paidByCharge(charges.map(c => c.id));
    const withPayments = charges.filter(c => (paid.get(c.id) ?? 0) > 0).length;
    if (withPayments > 0) {
      return res.status(400).json({
        message: `No se puede eliminar: ${withPayments} estudiante(s) ya pagaron esta colaboración. Elimine primero esos pagos o quítela solo de las secciones sin pagos.`,
      });
    }
    await removeCharges(collab.id);
    await collab.destroy();
    return res.json({ message: 'Colaboración eliminada' });
  } catch (error) {
    console.error('[deleteCollaboration] Error:', error);
    return res.status(500).json({ message: 'Error al eliminar la colaboración' });
  }
};
