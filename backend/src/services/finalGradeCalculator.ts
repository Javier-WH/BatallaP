import { Op, Transaction } from 'sequelize';
import {
  CouncilPoint,
  EvaluationPlan,
  Inscription,
  InscriptionSubject,
  Qualification,
  Term,
  Subject,
  SubjectFinalGrade,
  SubjectTermGrade,
  Plantel,
  Setting,
  InscriptionSubjectRevision,
  RevisionPeriod
} from '@/models/index';
import {
  getSubjectOrderMapByGradeAndPeriod,
  getSubjectIncludeInAverageMapByGradeAndPeriod,
  getSubjectNotRepairableMapByGradeAndPeriod,
  sortSubjectsByOrder,
} from './subjectOrderService';
import { filterActiveGroupSubjects, filterActiveGroupSubjectsForTerm } from './subjectGroupService';
import { resolveGradeStatus, roundGrade, roundFinalGrade, isPassingGrade } from './gradeEvaluationService';
import { TermGradeSyncService, overrideKey } from './termGradeSyncService';
import { GradeCalculationService } from './gradeCalculationService';

const resolveInstitutionPlantelId = async (transaction?: Transaction): Promise<number | null> => {
  const setting = await Setting.findOne({ where: { key: 'institution_dea_code' }, transaction });
  const deaCode = setting?.getDataValue('value');
  if (!deaCode) return null;
  const plantel = await Plantel.findOne({ where: { code: deaCode }, transaction });
  if (!plantel) {
    console.warn(`[FinalGradeCalculator] Plantel con código DEA "${deaCode}" no encontrado en la base de datos`);
    return null;
  }
  return plantel.id;
};

type InscriptionWithSubjects = Inscription & {
  inscriptionSubjects?: (InscriptionSubject & {
    qualifications?: (Qualification & { evaluationPlan?: EvaluationPlan | null })[];
    councilPoints?: CouncilPoint[];
    subject?: Subject | null;
  })[];
};

export interface SubjectResultSummary {
  inscriptionSubjectId: number;
  subjectId: number;
  subjectName?: string;
  rawScore: number;
  councilPoints: number;
  finalScore: number;
  status: 'aprobada' | 'reprobada';
}

export interface FinalGradeSummary {
  finalAverage: number | null;
  failedSubjects: number;
  subjectResults: SubjectResultSummary[];
}

interface CalculateOptions {
  transaction?: Transaction;
  minApproval?: number;
  /**
   * When false, do NOT persist SubjectFinalGrade records (preview mode).
   * The calculation is identical, but no writes are performed.
   * Default: true (executor behavior).
   */
  persist?: boolean;
}

export class FinalGradeCalculator {
  static async calculateForInscription(
    inscriptionId: number,
    options: CalculateOptions = {}
  ): Promise<FinalGradeSummary> {
    const persist = options.persist ?? true;
    const inscription = await Inscription.findByPk(inscriptionId, {
      include: [
        {
          model: InscriptionSubject,
          as: 'inscriptionSubjects',
          include: [
            {
              model: Qualification,
              as: 'qualifications',
              include: [{ model: EvaluationPlan, as: 'evaluationPlan' }]
            },
            { model: CouncilPoint, as: 'councilPoints' },
            { model: Subject, as: 'subject' }
          ]
        },

      ],
      transaction: options.transaction
    });

    // Correct way to get period ID
    const inscriptionSimple = await Inscription.findByPk(inscriptionId, {
      attributes: ['schoolPeriodId', 'gradeId'],
      transaction: options.transaction
    });

    if (!inscriptionSimple) throw new Error('Inscripción no encontrada');

    // Fetch terms to know the divisor
    const terms = await Term.findAll({
      where: { schoolPeriodId: inscriptionSimple.schoolPeriodId },
      transaction: options.transaction
    });
    const termCount = terms.length || 1;

    // Re-fetch full inscription (using existing logic but simpler query structure if needed, keeping original works)
    const inscriptionRecord = await Inscription.findByPk(inscriptionId, {
      include: [
        {
          model: InscriptionSubject,
          as: 'inscriptionSubjects',
          include: [
            {
              model: Qualification,
              as: 'qualifications',
              include: [{ model: EvaluationPlan, as: 'evaluationPlan' }]
            },
            { model: CouncilPoint, as: 'councilPoints' },
            { model: Subject, as: 'subject' },
            { model: SubjectTermGrade, as: 'termGrades' }
          ]
        }
      ],
      transaction: options.transaction
    }) as InscriptionWithSubjects | null;

    if (!inscriptionRecord || !inscriptionRecord.inscriptionSubjects) {
      throw new Error('Inscripción no encontrada o sin materias asociadas');
    }

    // Apply canonical subject order before iterating
    const orderMap = await getSubjectOrderMapByGradeAndPeriod(
      inscriptionSimple.gradeId,
      inscriptionSimple.schoolPeriodId,
      options.transaction
    );
    // Load includeInAverage map so the final average only counts eligible subjects
    const includeInAverageMap = await getSubjectIncludeInAverageMapByGradeAndPeriod(
      inscriptionSimple.gradeId,
      inscriptionSimple.schoolPeriodId,
      options.transaction
    );
    // Load notRepairable map so subjects flagged with BOTH notRepairable=true
    // AND includeInAverage=false can be excluded from the closure entirely
    // (not counted as failed, not in average, no pending subject).
    const notRepairableMap = await getSubjectNotRepairableMapByGradeAndPeriod(
      inscriptionSimple.gradeId,
      inscriptionSimple.schoolPeriodId,
      options.transaction
    );
    // Resolve group subjects per term before calculating the annual final.
    // A student may switch subjects inside the same SubjectGroup between
    // lapsos; using one historical InscriptionSubject for every term would
    // calculate the wrong final grade.
    const orderedSubjects = sortSubjectsByOrder(
      inscriptionRecord.inscriptionSubjects,
      (is) => is.subjectId,
      (is) => is.subject?.name,
      orderMap
    );
    const latestTerm = [...terms].sort((a, b) => b.order - a.order)[0];
    const groupAwareSubjects: typeof orderedSubjects = [];
    const seenGroupIds = new Set<number>();

    for (const subject of orderedSubjects) {
      const groupId = subject.subject?.subjectGroupId;
      if (groupId == null) {
        groupAwareSubjects.push(subject);
        continue;
      }
      if (seenGroupIds.has(groupId)) continue;
      seenGroupIds.add(groupId);

      const latestForGroup = latestTerm
        ? (await filterActiveGroupSubjectsForTerm(orderedSubjects as any, latestTerm.id))
            .find((candidate: any) => candidate.subject?.subjectGroupId === groupId)
        : subject;
      const representative: any = latestForGroup || subject;
      const proxy: any = {
        ...representative,
        id: representative.id,
        inscriptionId: representative.inscriptionId,
        subjectId: representative.subjectId,
        schoolPeriodId: representative.schoolPeriodId,
        gradeId: representative.gradeId,
        sectionId: representative.sectionId,
        subject: representative.subject,
        __groupAware: true,
        qualifications: [],
        termGrades: [],
        councilPoints: [],
      };

      for (const currentTerm of terms) {
        const selectedForTerm: any = (await filterActiveGroupSubjectsForTerm(orderedSubjects as any, currentTerm.id))
          .find((candidate: any) => candidate.subject?.subjectGroupId === groupId);
        if (!selectedForTerm) continue;

        await TermGradeSyncService.syncForInscriptionSubject(selectedForTerm.id, { transaction: options.transaction });
        const syncedTermGrades = await SubjectTermGrade.findAll({
          where: { inscriptionSubjectId: selectedForTerm.id, termId: currentTerm.id },
          transaction: options.transaction,
        });
        proxy.termGrades.push(...syncedTermGrades);
        proxy.qualifications.push(...(selectedForTerm.qualifications || []).filter(
          (qualification: any) => qualification.evaluationPlan?.termId === currentTerm.id
        ));
        proxy.councilPoints.push(...(selectedForTerm.councilPoints || []).filter(
          (point: any) => point.termId === currentTerm.id
        ));
      }
      groupAwareSubjects.push(proxy);
    }

    inscriptionRecord.inscriptionSubjects = groupAwareSubjects;

    const minApproval = options.minApproval ?? 10;
    const institutionPlantelId = await resolveInstitutionPlantelId(options.transaction);

    // Fetch revision period and repair grades if the revision period is closed
    const revisionPeriod = await RevisionPeriod.findOne({
      where: { schoolPeriodId: inscriptionSimple.schoolPeriodId },
      transaction: options.transaction,
    });
    let repairPassingGrade: number | null = null;
    let repairScoresBySubject = new Map<number, number>();
    if (revisionPeriod && (revisionPeriod.status === 'completed' || revisionPeriod.status === 'closed')) {
      repairPassingGrade = revisionPeriod.passingGrade;
      const revisions = await InscriptionSubjectRevision.findAll({
        where: { revisionPeriodId: revisionPeriod.id },
        transaction: options.transaction,
      });
      // Use the LAST MANUALLY ENTERED grade (highest opportunity with
      // gradedBy != null), not MAX(score). Automatic NP markers
      // (gradedBy == null) do not replace a manual grade.
      const lastManualBySubject = new Map<number, { opportunity: number; score: number }>();
      for (const rev of revisions) {
        if (rev.score == null) continue;
        if (rev.gradedBy == null) continue; // skip automatic NP
        const current = lastManualBySubject.get(rev.inscriptionSubjectId);
        if (current == null || rev.opportunity > current.opportunity) {
          lastManualBySubject.set(rev.inscriptionSubjectId, {
            opportunity: rev.opportunity,
            score: Number(rev.score),
          });
        }
      }
      for (const [insSubId, entry] of lastManualBySubject) {
        repairScoresBySubject.set(insSubId, entry.score);
      }
    }

    const subjectResults: SubjectResultSummary[] = [];
    let failedSubjects = 0;
    let sumFinalScores = 0;
    let subjectCount = 0;

    for (const insSub of inscriptionRecord.inscriptionSubjects) {
      // "No cursada": the student is enrolled (roster numbering) but does not take it — e.g. a repeater who
      // already passed it. No grade, no average, no failure, nothing persisted for this period.
      if ((insSub as any).notTaken) continue;
      // Skip subjects excluded from closure: notRepairable=true AND
      // includeInAverage=false. These subjects don't count as failed, don't
      // affect the average, and don't generate pending subjects.
      if (notRepairableMap.get(insSub.subjectId) === true &&
          includeInAverageMap.get(insSub.subjectId) === false) {
        continue;
      }
      // SubjectTermGrade is the single source of truth. Group proxies already
      // contain the selected subject's term rows assembled above; regular
      // subjects continue through the existing sync path.
      let syncedTermGrades: any[];
      if ((insSub as any).__groupAware) {
        syncedTermGrades = (insSub as any).termGrades || [];
      } else if (persist) {
        await TermGradeSyncService.syncForInscriptionSubject(insSub.id, { transaction: options.transaction });
        syncedTermGrades = await SubjectTermGrade.findAll({
          where: { inscriptionSubjectId: insSub.id },
          transaction: options.transaction,
        });
      } else {
        // Preview mode: compute term grades in-memory from qualifications +
        // council points. Mirrors TermGradeSyncService exactly (same rounding)
        // without writing to subject_term_grades.
        const termScores: Record<number, number> = {};
        terms.forEach((t: Term) => { termScores[t.id] = 0; });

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

        // Lapsos typed by hand (override) are final: they win over whatever the evaluations add up to.
        const typed = await TermGradeSyncService.loadOverrides([insSub.id], { transaction: options.transaction });

        syncedTermGrades = terms.map((t: Term) => ({
          termId: t.id,
          score: typed.get(overrideKey(insSub.id, t.id))?.score ?? roundFinalGrade(termScores[t.id] || 0),
        }));
      }

      const termGradesArr = syncedTermGrades.map((tg: any) => ({
        termId: tg.termId,
        score: Number(tg.score),
      }));

      // Build lapsos — during period closure, all councils are done,
      // so all lapsos have finalScore (not null)
      const lapsos = terms.map((t: Term) => {
        const accumulatedScore = GradeCalculationService.calculateAccumulatedTermScore(t.id, termGradesArr);
        return { termId: t.id, finalScore: accumulatedScore };
      });

      // Calculate finalScore using the service
      // During closure, isClosedPeriod=true so it uses SubjectFinalGrade if available
      // or averages all lapsos (which are all done)
      const existingFinalGrade = await SubjectFinalGrade.findOne({
        where: { inscriptionSubjectId: insSub.id, gradeType: 'regular' },
        transaction: options.transaction,
      });
      const finalGradeForCalculation = (insSub as any).__groupAware
        ? null
        : (existingFinalGrade ? { finalScore: existingFinalGrade.finalScore, gradeType: existingFinalGrade.gradeType } : null);

      const finalScore = GradeCalculationService.calculateFinalScore(
        lapsos,
        finalGradeForCalculation,
        { isClosedPeriod: true },
      ) || roundFinalGrade(lapsos.reduce((sum, l) => sum + l.finalScore, 0) / (lapsos.length || 1));

      // Raw Score (sum of non-council points) calculation for display/statistics
      // Still calculated from qualifications for detailed breakdown
      const termScores: Record<number, number> = {};
      terms.forEach((t: Term) => { termScores[t.id] = 0; });

      (insSub.qualifications || []).forEach((qualification: Qualification & { evaluationPlan?: EvaluationPlan | null }) => {
        if ((qualification as any).isAbsent) return;
        const score = (qualification as any).remedialScore != null && Number((qualification as any).remedialScore) > 0
          ? Number((qualification as any).remedialScore)
          : Number(qualification.score) || 0;
        const percentage = Number(qualification.evaluationPlan?.percentage) || 0;
        const termId = qualification.evaluationPlan?.termId;

        if (termId && termScores[termId] !== undefined) {
          termScores[termId] += score * (percentage / 100);
        }
      });

      let totalRaw = 0;
      let totalCouncil = 0;
      (insSub.qualifications || []).forEach((q) => {
        if ((q as any).isAbsent) return;
        const s = (q as any).remedialScore != null && Number((q as any).remedialScore) > 0
          ? Number((q as any).remedialScore)
          : Number(q.score) || 0;
        const p = Number(q.evaluationPlan?.percentage) || 0;
        totalRaw += s * (p / 100);
      });
      (insSub.councilPoints || []).forEach(p => totalCouncil += (Number(p.points) || 0));

      // Check if there's a repair grade for this subject
      const repairScore = repairScoresBySubject.get(insSub.id);
      const hasRepair = repairScore != null;

      let effectiveFinalScore: number;
      let effectiveStatus: 'aprobada' | 'reprobada';
      let gradeType: 'regular' | 'revision' = 'regular';
      let originalScore: number | null = null;
      let originalStatus: string | null = null;

      if (hasRepair) {
        // Repair grade replaces the original completely
        effectiveFinalScore = roundFinalGrade(repairScore!);
        effectiveStatus = resolveGradeStatus(repairScore!, repairPassingGrade ?? minApproval);
        gradeType = 'revision';
        originalScore = finalScore;
        originalStatus = resolveGradeStatus(finalScore, minApproval);
      } else {
        effectiveFinalScore = finalScore;
        effectiveStatus = resolveGradeStatus(finalScore, minApproval);
      }

      if (effectiveStatus === 'reprobada') {
        failedSubjects += 1;
      }

      // Only count subjects flagged includeInAverage (default true) toward the average
      const countsForAverage = includeInAverageMap.get(insSub.subjectId) !== false;
      if (countsForAverage) {
        subjectCount += 1;
        sumFinalScores += effectiveFinalScore;
      }

      const summary: SubjectResultSummary = {
        inscriptionSubjectId: insSub.id,
        subjectId: insSub.subjectId,
        subjectName: insSub.subject?.name,
        rawScore: roundGrade(totalRaw / termCount),
        councilPoints: roundGrade(totalCouncil / termCount),
        finalScore: effectiveFinalScore,
        status: effectiveStatus
      };
      subjectResults.push(summary);

      if (!persist) {
        // Preview mode: calculate identical results without writing
        // SubjectFinalGrade records to the database.
        continue;
      }

      // When a repair grade exists, the regular-process grade must ALSO be
      // materialized as its own 'regular' row. Grade-type-filtered views
      // (historical finals, resumen final) must not depend on term-grade
      // fallbacks to show the original regular grade.
      if (hasRepair) {
        const existingRegular = await SubjectFinalGrade.findOne({
          where: { inscriptionSubjectId: insSub.id, gradeType: 'regular' },
          transaction: options.transaction
        });
        const regularPayload = {
          inscriptionSubjectId: insSub.id,
          rawScore: summary.rawScore,
          councilPoints: summary.councilPoints,
          finalScore,
          status: resolveGradeStatus(finalScore, minApproval),
          calculatedAt: new Date(),
          plantelId: existingRegular?.plantelId ?? institutionPlantelId,
          gradeType: 'regular' as const,
          schoolPeriodId: inscriptionSimple.schoolPeriodId,
          subjectId: insSub.subjectId,
          gradeId: inscriptionSimple.gradeId,
        };
        if (existingRegular) {
          await existingRegular.update(regularPayload, { transaction: options.transaction });
        } else {
          await SubjectFinalGrade.create(regularPayload, { transaction: options.transaction });
        }
      }

      const existingGrade = await SubjectFinalGrade.findOne({
        where: { inscriptionSubjectId: insSub.id, gradeType },
        transaction: options.transaction
      });

      // External grades (transferencia/equivalencia) are not recalculated by this engine.
      if (existingGrade?.gradeType === 'transferencia' || existingGrade?.gradeType === 'equivalencia') {
        continue;
      }

      // Use findOne + update/create instead of upsert, since the unique index is now
      // (inscriptionSubjectId, gradeType) and we want to preserve other gradeType records.
      if (existingGrade) {
        await existingGrade.update(
          {
            rawScore: summary.rawScore,
            councilPoints: summary.councilPoints,
            finalScore: summary.finalScore,
            status: summary.status,
            calculatedAt: new Date(),
            plantelId: existingGrade.plantelId ?? institutionPlantelId,
            gradeType,
            originalScore: hasRepair ? originalScore : (existingGrade.originalScore ?? null),
            originalStatus: hasRepair ? originalStatus : (existingGrade.originalStatus ?? null),
            schoolPeriodId: inscriptionSimple.schoolPeriodId,
            subjectId: insSub.subjectId,
            gradeId: inscriptionSimple.gradeId,
          },
          { transaction: options.transaction }
        );
      } else {
        await SubjectFinalGrade.create(
          {
            inscriptionSubjectId: insSub.id,
            rawScore: summary.rawScore,
            councilPoints: summary.councilPoints,
            finalScore: summary.finalScore,
            status: summary.status,
            calculatedAt: new Date(),
            plantelId: institutionPlantelId,
            gradeType,
            originalScore: hasRepair ? originalScore : null,
            originalStatus: hasRepair ? originalStatus : null,
            schoolPeriodId: inscriptionSimple.schoolPeriodId,
            subjectId: insSub.subjectId,
            gradeId: inscriptionSimple.gradeId,
          },
          { transaction: options.transaction }
        );
      }
    }

    const finalAverage =
      subjectCount > 0 ? Number((sumFinalScores / subjectCount).toFixed(2)) : null; // averages keep 2 decimals

    return {
      finalAverage,
      failedSubjects,
      subjectResults
    };
  }

  /**
   * Fast read-only calculation for previews. Uses pre-existing SubjectFinalGrade
   * records directly when available; subjects without one fall back to computing
   * from SubjectTermGrade (same fallback as the certified grades Excel), so the
   * closure preview stays consistent with that report before the closure runs.
   * Does not sync term grades or persist anything.
   *
   * The full `calculateForInscription` is still used by the executor to
   * recalculate and persist final grades.
   */
  static async calculateForInscriptionFast(
    inscriptionId: number,
    options: CalculateOptions = {}
  ): Promise<FinalGradeSummary> {
    const inscription = await Inscription.findByPk(inscriptionId, {
      attributes: ['id', 'schoolPeriodId', 'gradeId'],
      transaction: options.transaction,
    });
    if (!inscription) throw new Error('Inscripción no encontrada');

    // Fetch all InscriptionSubjects for this inscription in one query
    const inscriptionSubjects = await InscriptionSubject.findAll({
      where: { inscriptionId },
      include: [{ model: Subject, as: 'subject' }],
      transaction: options.transaction,
    });

    if (inscriptionSubjects.length === 0) {
      return { finalAverage: null, failedSubjects: 0, subjectResults: [] };
    }

    // Fetch all SubjectFinalGrade records for these InscriptionSubjects in one query
    const insSubIds = inscriptionSubjects.map(is => is.id);
    const finalGrades = await SubjectFinalGrade.findAll({
      where: {
        inscriptionSubjectId: { [Op.in]: insSubIds },
        gradeType: 'regular',
      },
      transaction: options.transaction,
    });

    // Build a map: inscriptionSubjectId -> SubjectFinalGrade
    const fgMap = new Map<number, SubjectFinalGrade>();
    for (const fg of finalGrades) {
      fgMap.set(fg.inscriptionSubjectId, fg);
    }

    // Bulk-load term grades so subjects without a stored SubjectFinalGrade can
    // fall back to computing from SubjectTermGrade (same fallback the certified
    // grades Excel uses). Keeps the preview consistent with that report.
    const termGradeRows = await SubjectTermGrade.findAll({
      where: { inscriptionSubjectId: { [Op.in]: insSubIds } },
      transaction: options.transaction,
    });
    const termGradesByInsSub = new Map<number, { termId: number; score: number }[]>();
    for (const tg of termGradeRows) {
      const list = termGradesByInsSub.get(tg.inscriptionSubjectId) || [];
      list.push({ termId: tg.termId, score: Number(tg.score) || 0 });
      termGradesByInsSub.set(tg.inscriptionSubjectId, list);
    }

    // Fetch includeInAverage map once
    const includeInAverageMap = await getSubjectIncludeInAverageMapByGradeAndPeriod(
      inscription.gradeId,
      inscription.schoolPeriodId,
      options.transaction,
    );
    // Fetch notRepairable map so subjects flagged with BOTH notRepairable=true
    // AND includeInAverage=false can be excluded from the closure entirely.
    const notRepairableMap = await getSubjectNotRepairableMapByGradeAndPeriod(
      inscription.gradeId,
      inscription.schoolPeriodId,
      options.transaction,
    );

    // Fetch revision period + repair grades in bulk (if revision is completed/closed)
    const revisionPeriod = await RevisionPeriod.findOne({
      where: { schoolPeriodId: inscription.schoolPeriodId },
      transaction: options.transaction,
    });
    let repairScoresBySubject = new Map<number, number>();
    let repairPassingGrade: number | null = null;
    if (revisionPeriod && (revisionPeriod.status === 'completed' || revisionPeriod.status === 'closed')) {
      repairPassingGrade = revisionPeriod.passingGrade;
      const revisions = await InscriptionSubjectRevision.findAll({
        where: {
          revisionPeriodId: revisionPeriod.id,
          inscriptionSubjectId: { [Op.in]: insSubIds },
        },
        transaction: options.transaction,
      });
      // Use the LAST MANUALLY ENTERED grade (highest opportunity with
      // gradedBy != null), not MAX(score). Automatic NP markers
      // (gradedBy == null) do not replace a manual grade.
      const lastManualBySubject = new Map<number, { opportunity: number; score: number }>();
      for (const rev of revisions) {
        if (rev.score == null) continue;
        if (rev.gradedBy == null) continue; // skip automatic NP
        const current = lastManualBySubject.get(rev.inscriptionSubjectId);
        if (current == null || rev.opportunity > current.opportunity) {
          lastManualBySubject.set(rev.inscriptionSubjectId, {
            opportunity: rev.opportunity,
            score: Number(rev.score),
          });
        }
      }
      for (const [insSubId, entry] of lastManualBySubject) {
        repairScoresBySubject.set(insSubId, entry.score);
      }
    }

    // Apply canonical subject order
    const orderMap = await getSubjectOrderMapByGradeAndPeriod(
      inscription.gradeId,
      inscription.schoolPeriodId,
      options.transaction,
    );
    const orderedSubjects = filterActiveGroupSubjects(
      sortSubjectsByOrder(
        inscriptionSubjects,
        (is) => is.subjectId,
        (is) => is.subject?.name,
        orderMap,
      ),
    );

    const minApproval = options.minApproval ?? 10;
    const subjectResults: SubjectResultSummary[] = [];
    let failedSubjects = 0;
    let sumFinalScores = 0;
    let subjectCount = 0;

    for (const insSub of orderedSubjects) {
      if ((insSub as any).notTaken) continue; // "no cursada": outside average and approval
      // Skip subjects excluded from closure: notRepairable=true AND
      // includeInAverage=false. These subjects don't count as failed, don't
      // affect the average, and don't generate pending subjects.
      if (notRepairableMap.get(insSub.subjectId) === true &&
          includeInAverageMap.get(insSub.subjectId) === false) {
        continue;
      }
      const fg = fgMap.get(insSub.id);
      const repairScore = repairScoresBySubject.get(insSub.id);
      const hasRepair = repairScore != null;

      let effectiveFinalScore: number;
      let effectiveStatus: 'aprobada' | 'reprobada';
      let rawScore = 0;
      let councilPoints = 0;

      if (hasRepair) {
        // Repair grade replaces the original completely — applies whether
        // or not a regular SubjectFinalGrade exists (term-grade fallback).
        effectiveFinalScore = roundFinalGrade(repairScore!);
        effectiveStatus = resolveGradeStatus(repairScore!, repairPassingGrade ?? minApproval);
        if (fg) {
          rawScore = Number(fg.rawScore) || 0;
          councilPoints = Number(fg.councilPoints) || 0;
        }
      } else if (fg) {
        effectiveFinalScore = Number(fg.finalScore) || 0;
        effectiveStatus = fg.status as 'aprobada' | 'reprobada';
        rawScore = Number(fg.rawScore) || 0;
        councilPoints = Number(fg.councilPoints) || 0;
      } else {
        // No pre-existing final grade and no repair — fall back to computing
        // from term grades (mirrors the certified grades Excel fallback so
        // the closure preview stays consistent with that report before the
        // closure executes).
        const tgList = termGradesByInsSub.get(insSub.id) || [];
        if (tgList.length === 0) {
          continue;
        }
        const sum = tgList.reduce((acc, tg) => acc + Number(tg.score || 0), 0);
        const avg = sum / tgList.length;
        effectiveFinalScore = roundFinalGrade(avg);
        effectiveStatus = isPassingGrade(avg, minApproval) ? 'aprobada' : 'reprobada';
      }

      if (effectiveStatus === 'reprobada') {
        failedSubjects += 1;
      }

      const countsForAverage = includeInAverageMap.get(insSub.subjectId) !== false;
      if (countsForAverage) {
        subjectCount += 1;
        sumFinalScores += effectiveFinalScore;
      }

      subjectResults.push({
        inscriptionSubjectId: insSub.id,
        subjectId: insSub.subjectId,
        subjectName: insSub.subject?.name,
        rawScore,
        councilPoints,
        finalScore: effectiveFinalScore,
        status: effectiveStatus,
      });
    }

    const finalAverage =
      subjectCount > 0 ? Number((sumFinalScores / subjectCount).toFixed(2)) : null;

    return {
      finalAverage,
      failedSubjects,
      subjectResults,
    };
  }
}

export default FinalGradeCalculator;
