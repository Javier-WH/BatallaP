import { Transaction } from 'sequelize';
import {
  Inscription,
  InscriptionSubject,
  Qualification,
  CouncilPoint,
  Term,
  SubjectTermGrade,
  SubjectFinalGrade,
  EvaluationPlan,
  SchoolPeriod,
  Setting,
} from '@/models/index';
import { roundFinalGrade, MIN_FINAL_GRADE } from './gradeEvaluationService';

/** Business-rule failure of an override operation; `status` is the HTTP code the controller answers with. */
export class TermOverrideError extends Error {
  constructor(message: string, public status: number = 400) {
    super(message);
  }
}

export interface TermOverride {
  inscriptionSubjectId: number;
  termId: number;
  score: number;
  overriddenAt: Date | null;
  overriddenBy: number | null;
}

/** Key of one subject-in-a-lapso inside the maps returned by `loadOverrides`. */
export const overrideKey = (inscriptionSubjectId: number, termId: number): string => `${inscriptionSubjectId}:${termId}`;

/**
 * TermGradeSyncService
 *
 * Single source of truth for per-lapso (term) grades.
 * Calculates the score for each term from qualifications + council points
 * and upserts the result into `subject_term_grades`.
 *
 * All views that need per-lapso grades (boletines, planillas, certified grades)
 * read from `SubjectTermGrade` to ensure consistency.
 *
 * OVERRIDE: a lapso grade flagged `isOverride` was typed by Control de Estudios
 * (e.g. the boletín of a student transferred mid-year). It is the grade, full
 * stop: evaluations and council points are ignored and the sync never touches
 * it. Because the value lives in the same row everything else reads, definitive
 * grades, boletines and planillas pick it up without any change. Code that
 * recomputes lapso grades in memory from qualifications must consult
 * `loadOverrides` first.
 */
export class TermGradeSyncService {
  /** Overridden lapso grades of the given subjects, keyed by `overrideKey`. Optionally limited to one lapso. */
  static async loadOverrides(
    inscriptionSubjectIds: number[],
    options: { termId?: number; transaction?: Transaction } = {}
  ): Promise<Map<string, TermOverride>> {
    const map = new Map<string, TermOverride>();
    if (inscriptionSubjectIds.length === 0) return map;
    const rows = await SubjectTermGrade.findAll({
      where: {
        inscriptionSubjectId: inscriptionSubjectIds,
        isOverride: true,
        ...(options.termId != null ? { termId: options.termId } : {}),
      },
      transaction: options.transaction,
    });
    for (const r of rows) {
      map.set(overrideKey(r.inscriptionSubjectId, r.termId), {
        inscriptionSubjectId: r.inscriptionSubjectId,
        termId: r.termId,
        score: Number(r.score),
        overriddenAt: r.overriddenAt ?? null,
        overriddenBy: r.overriddenBy ?? null,
      });
    }
    return map;
  }

  /**
   * Sets (or replaces) the override of one subject in one lapso. Only for the
   * active period: closed periods keep their frozen final grades.
   * Returns the lapso score before and after, for the audit log.
   */
  static async setOverride(
    params: { inscriptionSubjectId: number; termId: number; score: number; userId: number },
    options: { transaction?: Transaction } = {}
  ): Promise<{ id: number; previousScore: number | null; newScore: number; wasOverride: boolean }> {
    const { transaction } = options;
    const insSub = await InscriptionSubject.findByPk(params.inscriptionSubjectId, {
      include: [{ model: Inscription, as: 'inscription', attributes: ['id', 'schoolPeriodId'] }],
      transaction,
    }) as any;
    if (!insSub?.inscription) throw new TermOverrideError('Materia del estudiante no encontrada', 404);

    const term = await Term.findByPk(params.termId, { transaction });
    if (!term || term.schoolPeriodId !== insSub.inscription.schoolPeriodId) {
      throw new TermOverrideError('El lapso no pertenece al período de esta inscripción', 400);
    }
    const period = await SchoolPeriod.findByPk(term.schoolPeriodId, { attributes: ['id', 'status'], transaction });
    if (period?.status === 'historico') {
      throw new TermOverrideError('El período está cerrado: no se puede sobreescribir la nota de un lapso', 400);
    }

    const maxSetting = await Setting.findOne({ where: { key: 'max_grade' }, transaction });
    const maxGrade = Number(maxSetting?.value) || 20;
    const value = Number(params.score);
    if (!Number.isFinite(value) || value < MIN_FINAL_GRADE || value > maxGrade) {
      throw new TermOverrideError(`La nota debe estar entre ${MIN_FINAL_GRADE} y ${maxGrade}`, 400);
    }
    const score = roundFinalGrade(value);

    const existing = await SubjectTermGrade.findOne({
      where: { inscriptionSubjectId: params.inscriptionSubjectId, termId: params.termId },
      transaction,
    });
    const now = new Date();
    if (existing) {
      const previousScore = Number(existing.score);
      const wasOverride = !!existing.isOverride;
      await existing.update({ score, isOverride: true, overriddenBy: params.userId, overriddenAt: now, calculatedAt: now }, { transaction });
      return { id: existing.id, previousScore, newScore: score, wasOverride };
    }
    const created = await SubjectTermGrade.create({
      inscriptionSubjectId: params.inscriptionSubjectId, termId: params.termId, score,
      isOverride: true, overriddenBy: params.userId, overriddenAt: now, calculatedAt: now,
    }, { transaction });
    return { id: created.id, previousScore: null, newScore: score, wasOverride: false };
  }

  /**
   * Removes the override of one subject in one lapso and recalculates the grade
   * from its evaluations and council points, exactly as if it never existed.
   */
  static async clearOverride(
    params: { inscriptionSubjectId: number; termId: number },
    options: { transaction?: Transaction } = {}
  ): Promise<{ id: number; previousScore: number; newScore: number }> {
    const { transaction } = options;
    const row = await SubjectTermGrade.findOne({
      where: { inscriptionSubjectId: params.inscriptionSubjectId, termId: params.termId, isOverride: true },
      transaction,
    });
    if (!row) throw new TermOverrideError('Esta nota no tiene override', 404);
    const previousScore = Number(row.score);
    await row.update({ isOverride: false, overriddenBy: null, overriddenAt: null }, { transaction });
    await this.syncForInscriptionSubject(params.inscriptionSubjectId, { transaction });
    const after = await SubjectTermGrade.findOne({
      where: { inscriptionSubjectId: params.inscriptionSubjectId, termId: params.termId },
      transaction,
    });
    return { id: row.id, previousScore, newScore: Number(after?.score ?? 0) };
  }

  /**
   * Recalculates and persists term grades for a single InscriptionSubject.
   * Call this whenever a qualification or council point changes for that subject.
   */
  static async syncForInscriptionSubject(
    inscriptionSubjectId: number,
    options: { transaction?: Transaction } = {}
  ): Promise<void> {
    const insSub = await InscriptionSubject.findByPk(inscriptionSubjectId, {
      include: [
        {
          model: Qualification,
          as: 'qualifications',
          include: [{ model: EvaluationPlan, as: 'evaluationPlan' }],
        },
        { model: CouncilPoint, as: 'councilPoints' },
        { model: Inscription, as: 'inscription' },
      ],
      transaction: options.transaction,
    }) as any;

    if (!insSub) return;

    // Get the school period's terms
    const inscription = insSub.inscription;
    if (!inscription) return;

    const terms = await Term.findAll({
      where: { schoolPeriodId: inscription.schoolPeriodId },
      transaction: options.transaction,
    });

    // Overridden lapsos are final: never recalculated, whatever the evaluations say.
    const overridden = await TermGradeSyncService.loadOverrides([inscriptionSubjectId], { transaction: options.transaction });

    // Calculate score per term
    const termScores: Record<number, number> = {};
    terms.forEach((t) => { termScores[t.id] = 0; });

    (insSub.qualifications || []).forEach((q: any) => {
      if (q.isAbsent) return;
      const score = q.remedialScore != null && Number(q.remedialScore) > 0
        ? Number(q.remedialScore)
        : Number(q.score) || 0;
      const percentage = Number(q.evaluationPlan?.percentage) || 0;
      const termId = q.evaluationPlan?.termId;
      if (termId && termScores[termId] !== undefined) {
        termScores[termId] += score * (percentage / 100);
      }
    });

    (insSub.councilPoints || []).forEach((cp: any) => {
      const pVal = Number(cp.points) || 0;
      if (cp.termId && termScores[cp.termId] !== undefined) {
        termScores[cp.termId] += pVal;
      }
    });

    // Upsert each term grade (rounded to integer)
    const now = new Date();
    for (const term of terms) {
      if (overridden.has(overrideKey(inscriptionSubjectId, term.id))) continue;
      const rawScore = termScores[term.id] || 0;
      const roundedScore = roundFinalGrade(rawScore);
      await SubjectTermGrade.upsert(
        {
          inscriptionSubjectId: insSub.id,
          termId: term.id,
          score: roundedScore,
          calculatedAt: now,
        },
        { transaction: options.transaction }
      );
    }
  }

  /**
   * Re-syncs term grades after evaluation plans were deleted (or moved to
   * another term / had their percentage changed).
   *
   * When an InscriptionSubject is left with no contributions at all (no
   * qualification rows and no council points), its SubjectTermGrade snapshots
   * would otherwise keep the last computed score forever — showing ghost
   * grades in historical/certified views. In that case the snapshots are
   * removed entirely, restoring the "no grades" state. The same applies to
   * computed 'regular' SubjectFinalGrade rows (official revision /
   * materia_pendiente / transferencia rows are never touched).
   *
   * When contributions remain, a normal sync is run so the remaining
   * evaluations are reflected.
   */
  static async resyncAfterEvaluationRemoval(
    inscriptionSubjectIds: number[],
    options: { transaction?: Transaction } = {}
  ): Promise<void> {
    for (const insSubId of [...new Set(inscriptionSubjectIds)]) {
      const qualificationCount = await Qualification.count({
        where: { inscriptionSubjectId: insSubId },
        transaction: options.transaction,
      });
      const councilPointCount = await CouncilPoint.count({
        where: { inscriptionSubjectId: insSubId },
        transaction: options.transaction,
      });

      if (qualificationCount === 0 && councilPointCount === 0) {
        // Overridden lapsos are real grades, not stale snapshots: they stay (and keep the final grade alive).
        const hasOverrides = (await TermGradeSyncService.loadOverrides([insSubId], { transaction: options.transaction })).size > 0;
        await SubjectTermGrade.destroy({
          where: { inscriptionSubjectId: insSubId, isOverride: false },
          transaction: options.transaction,
        });
        if (!hasOverrides) {
          await SubjectFinalGrade.destroy({
            where: { inscriptionSubjectId: insSubId, gradeType: 'regular' },
            transaction: options.transaction,
          });
        }
      } else {
        await this.syncForInscriptionSubject(insSubId, options);
      }
    }
  }

  /**
   * Recalculates term grades for all subjects of an inscription.
   * Useful when multiple subjects are affected (e.g. bulk operations).
   */
  static async syncForInscription(
    inscriptionId: number,
    options: { transaction?: Transaction } = {}
  ): Promise<void> {
    const insSubs = await InscriptionSubject.findAll({
      where: { inscriptionId },
      attributes: ['id', 'inscriptionId', 'schoolPeriodId', 'gradeId', 'subjectId', 'sectionId'],
      transaction: options.transaction,
    });

    for (const insSub of insSubs) {
      await this.syncForInscriptionSubject(insSub.id, options);
    }
  }
}

export default TermGradeSyncService;
