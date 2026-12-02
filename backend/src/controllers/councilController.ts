import { Request, Response } from 'express';
import sequelize from '@/config/database';
import {
  Inscription,
  Person,
  InscriptionSubject,
  Subject,
  SubjectGroup,
  CouncilPoint,
  CouncilChecklist,
  PeriodGrade,
  PeriodGradeSubject,
  Term,
  Qualification,
  EvaluationPlan,
  Setting,
  SchoolPeriod
} from '@/models/index';
import { TermGradeSyncService, overrideKey } from '@/services/termGradeSyncService';
import { MIN_FINAL_GRADE } from '@/services/gradeEvaluationService';
import {
  getSubjectOrderMap,
  getSubjectIncludeInAverageMap,
  sortSubjectsByOrder,
} from '@/services/subjectOrderService';
import { filterActiveGroupSubjectsForTerm } from '@/services/subjectGroupService';
import { TermSectionClosureService } from '@/services/termSectionClosureService';
import { sortInscriptions } from '@/services/studentSortService';
import { Op } from 'sequelize';

export const getCouncilData = async (req: Request, res: Response) => {
  try {
    const { sectionId, termId, gradeId } = req.query;

    if (!sectionId || !termId || !gradeId) {
      return res.status(400).json({ message: 'sectionId, termId y gradeId son requeridos' });
    }

    const term = await Term.findByPk(Number(termId));
    if (!term) {
      return res.status(404).json({ message: 'Lapso no encontrado' });
    }

    // Withdrawn students have sectionId=null on their inscription; the
    // section where they took each subject stays in InscriptionSubject.
    // They only stay listed when this term officially finished (council
    // done / section closed) BEFORE their withdrawal — a mid-term
    // withdrawal removes them since incomplete grades cannot transfer.
    const lapsoFinishedAt = await TermSectionClosureService.getTermFinishTimestamp(
      Number(termId),
      Number(sectionId),
      Number(gradeId)
    );
    const withdrawnIds = lapsoFinishedAt ? (await InscriptionSubject.findAll({
      attributes: ['inscriptionId'],
      where: {
        schoolPeriodId: term.schoolPeriodId,
        gradeId: Number(gradeId),
        sectionId: Number(sectionId),
      },
      include: [{
        model: Inscription,
        as: 'inscription',
        attributes: [],
        where: { withdrawnAt: { [Op.gte]: lapsoFinishedAt } },
        required: true,
      }],
      group: ['inscriptionId'],
      raw: true,
    }) as any[]).map(r => r.inscriptionId) : [];

    // First find the periodGrade associated with this section and term
    // We can get schoolPeriodId from the term
    const inscriptions = await Inscription.findAll({
      where: {
        gradeId: Number(gradeId),
        schoolPeriodId: term.schoolPeriodId,
        [Op.or]: [
          { sectionId: Number(sectionId) },
          { id: { [Op.in]: withdrawnIds } },
        ],
      },
      include: [
        { model: Person, as: 'student' },
        {
          model: InscriptionSubject,
          as: 'inscriptionSubjects',
          include: [
            {
              model: Subject,
              as: 'subject',
              include: [{ model: SubjectGroup, as: 'subjectGroup', attributes: ['id', 'name'] }]
            },
            {
              model: CouncilPoint,
              as: 'councilPoints',
              include: [{ model: Term, as: 'term', attributes: ['name'] }],
              required: false
            },
            {
              model: Qualification,
              as: 'qualifications',
              include: [
                {
                  model: EvaluationPlan,
                  as: 'evaluationPlan'
                }
              ],
              required: false
            }
          ]
        }
      ]
    });

    // Sort students canonically: document type → document number → lastName → firstName
    sortInscriptions(inscriptions as any[]);

    // To order subjects correctly, we need the order from PeriodGradeSubject
    // Since all students in this query belong to the same Grade/Period, we can just fetch the order once
    const firstInscription = inscriptions[0];
    if (!firstInscription) {
      return res.json([]);
    }

    const pg = await PeriodGrade.findOne({
      where: {
        schoolPeriodId: term.schoolPeriodId,
        gradeId: firstInscription.gradeId
      }
    });

    if (!pg) return res.json(inscriptions);

    const subjectOrderMap = await getSubjectOrderMap(pg.id);
    const includeInAverageMap = await getSubjectIncludeInAverageMap(pg.id);

    // Fetch all terms for this school period, sorted by order
    const allTerms = await Term.findAll({
      where: { schoolPeriodId: term.schoolPeriodId },
      order: [['order', 'ASC']],
      raw: true
    });

    // Terms before the selected one (previous terms)
    const previousTerms = allTerms.filter((t: any) => t.order < term.order);

    // Lapso grades typed by hand (boletín of a mid-year transfer) replace the calculation outright:
    // no evaluations and no council points apply to them, so the council shows them as fixed.
    const termOverrides = await TermGradeSyncService.loadOverrides(
      inscriptions.flatMap((ins: any) => (ins.inscriptionSubjects || []).map((is: any) => is.id)),
    );

    // Map data for frontend.
    // Council is per-term, so we resolve the active group subject for THIS term.
    const result = await Promise.all(inscriptions.map(async ins => {
      const insAny = ins as any;
      const activeSubjects = await filterActiveGroupSubjectsForTerm(insAny.inscriptionSubjects || [], term.id);
      const sortedSubjects = sortSubjectsByOrder(
        activeSubjects,
        (is: any) => is.subjectId,
        (is: any) => is.subject?.name,
        subjectOrderMap
      );
      const subjects = await Promise.all(sortedSubjects.map(async (is: any) => {
        const allQualifications = is.qualifications || [];
        const allCouncilPoints = is.councilPoints || [];

        // Calculate a base grade from one specific InscriptionSubject and term.
        const calculateTermBaseGrade = (subject: any, termId: number): number => {
          const override = termOverrides.get(overrideKey(subject?.id, termId));
          if (override) return override.score;
          return (subject?.qualifications || [])
            .filter((q: any) => q.evaluationPlan?.termId === termId)
            .reduce((acc: number, q: any) => {
              if (q.isAbsent) return acc;
              const score = q.remedialScore != null && Number(q.remedialScore) > 0
                ? Number(q.remedialScore)
                : Number(q.score) || 0;
              const percentage = Number(q.evaluationPlan?.percentage) || 0;
              return acc + (score * (percentage / 100));
            }, 0);
        };

        const currentTermGrade = calculateTermBaseGrade(is, Number(termId));
        const currentTermOverride = termOverrides.has(overrideKey(is.id, Number(termId)));
        const currentTermPoints = currentTermOverride ? undefined : allCouncilPoints.find((cp: any) => cp.termId === Number(termId));
        const otherTermsPoints = allCouncilPoints.filter((cp: any) => cp.termId !== Number(termId) && cp.points > 0);

        // Resolve the active subject independently for every previous term.
        // This is essential when a student switches group subjects between lapsos.
        const buildTermsData = (termsList: any[]) => Promise.all(termsList.map(async (pt: any) => {
          const subjectsForTerm = await filterActiveGroupSubjectsForTerm(insAny.inscriptionSubjects || [], pt.id);
          const previousSubject = is.subject?.subjectGroupId != null
            ? subjectsForTerm.find((candidate: any) => candidate.subject?.subjectGroupId === is.subject.subjectGroupId)
            : subjectsForTerm.find((candidate: any) => candidate.subjectId === is.subjectId);
          const subjectForTerm = previousSubject || is;
          const ptBaseGrade = calculateTermBaseGrade(subjectForTerm, pt.id);
          const ptOverridden = termOverrides.has(overrideKey(subjectForTerm.id, pt.id));
          const ptCouncilPoint = ptOverridden ? undefined : (subjectForTerm.councilPoints || []).find((cp: any) => cp.termId === pt.id);
          const ptPoints = ptCouncilPoint?.points || 0;
          const ptFinalGrade = Math.max(MIN_FINAL_GRADE, Math.round((ptBaseGrade + ptPoints) * 100) / 100);
          return {
            termId: pt.id,
            termName: pt.name,
            termOrder: pt.order,
            baseGrade: Math.max(MIN_FINAL_GRADE, Math.round(ptBaseGrade * 100) / 100),
            councilPoints: ptPoints,
            finalGrade: ptFinalGrade,
            overridden: ptOverridden
          };
        }));

        const previousTermsData = await buildTermsData(previousTerms);
        // All terms of the period — used by the projected definitive-grade column
        const allTermsData = await buildTermsData(allTerms);

        return {
          id: is.subjectId,
          name: is.subject?.name,
          groupId: is.subject?.subjectGroupId,
          groupName: is.subject?.subjectGroup?.name,
          inscriptionSubjectId: is.id,
          points: currentTermPoints?.points || 0,
          councilPointId: currentTermPoints?.id,
          // The lapso grade was typed by Control de Estudios: shown fixed, council points are not allowed on it.
          termOverride: currentTermOverride,
          // "No cursada": enrolled but not taken (repeater who already passed it) — shown as N, outside the average
          notTaken: !!is.notTaken,
          grade: Math.max(MIN_FINAL_GRADE, Math.round(currentTermGrade * 100) / 100),
          includeInAverage: !is.notTaken && (includeInAverageMap.get(is.subjectId) ?? true),
          hasOtherTermsPoints: otherTermsPoints.length > 0,
          otherTermsInfo: otherTermsPoints.map((cp: any) => ({
            termName: cp.term?.name,
            points: cp.points
          })),
          previousTermsData,
          allTermsData
        };
      }));

      return {
        id: ins.id,
        rosterNumber: insAny.rosterNumber ?? null,
        studentName: `${insAny.student?.lastName} ${insAny.student?.firstName}`,
        studentDni: insAny.student?.document,
        documentType: insAny.student?.documentType,
        subjects
      };
    }));

    res.json(result);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Error al obtener datos del consejo' });
  }
};

export const saveCouncilPoint = async (req: Request, res: Response) => {
  const t = await sequelize.transaction();
  try {
    const { inscriptionSubjectId, termId, points } = req.body;

    const term = await Term.findByPk(termId);
    if (!term) {
      await t.rollback();
      return res.status(404).json({ message: 'Lapso no encontrado' });
    }

    // Derive sectionId + gradeId from InscriptionSubject → Inscription for section-aware check
    const insSub = await InscriptionSubject.findByPk(inscriptionSubjectId, {
      include: [{ model: Inscription, as: 'inscription', attributes: ['id', 'sectionId', 'gradeId'] }],
    });
    const sectionId = (insSub as any)?.inscription?.sectionId;
    const gradeId = (insSub as any)?.inscription?.gradeId;

    const sectionClosed = sectionId && gradeId
      ? await TermSectionClosureService.isSectionClosed(termId, sectionId, gradeId)
      : term.isBlocked;
    if (sectionClosed) {
      await t.rollback();
      return res.status(403).json({ message: 'El lapso está cerrado para esta sección' });
    }

    // Check if the council is marked as done for this section+term
    if (sectionId && gradeId) {
      const checklist = await CouncilChecklist.findOne({
        where: {
          schoolPeriodId: term.schoolPeriodId,
          gradeId,
          sectionId,
          termId,
          status: 'done',
        },
      });
      if (checklist) {
        await t.rollback();
        return res.status(403).json({ message: 'El consejo de curso está marcado como completado. Desmárcalo primero para editar.' });
      }
    }

    // A lapso grade typed by hand is final: council points cannot be added on top of it.
    const overridden = await TermGradeSyncService.loadOverrides([Number(inscriptionSubjectId)], { termId: Number(termId), transaction: t });
    if (overridden.size > 0) {
      await t.rollback();
      return res.status(409).json({ message: 'La nota de este lapso fue colocada manualmente por Control de Estudios: no admite puntos de consejo' });
    }

    const [point, created] = await CouncilPoint.findOrCreate({
      where: { inscriptionSubjectId, termId },
      defaults: { inscriptionSubjectId, termId, points },
      transaction: t,
    });

    if (!created) {
      await point.update({ points }, { transaction: t });
    }

    // Sync term grades so that boletines and planillas stay consistent
    await TermGradeSyncService.syncForInscriptionSubject(inscriptionSubjectId, { transaction: t });

    await t.commit();
    res.json(point);
  } catch (error) {
    await t.rollback();
    console.error(error);
    res.status(500).json({ message: 'Error al guardar puntos de consejo' });
  }
};

export const bulkSaveCouncilPoints = async (req: Request, res: Response) => {
  const t = await sequelize.transaction();
  try {
    let { updates } = req.body; // Array of { inscriptionSubjectId, termId, points }

    // A lapso grade typed by hand is final: it takes no council points. The grid sends every cell, so rows
    // for those grades (always 0) are dropped; real points aimed at them are rejected instead of lost silently.
    const overriddenCells = new Set<string>();
    for (const termId of [...new Set<number>((updates || []).map((u: any) => Number(u.termId)))]) {
      const typed = await TermGradeSyncService.loadOverrides(
        updates.filter((u: any) => Number(u.termId) === termId).map((u: any) => Number(u.inscriptionSubjectId)),
        { termId, transaction: t },
      );
      typed.forEach((_v, key) => overriddenCells.add(key));
    }
    if (overriddenCells.size > 0) {
      const isOverridden = (u: any) => overriddenCells.has(overrideKey(Number(u.inscriptionSubjectId), Number(u.termId)));
      if (updates.some((u: any) => isOverridden(u) && Number(u.points) > 0)) {
        await t.rollback();
        return res.status(409).json({ message: 'Algunas notas del lapso fueron colocadas manualmente por Control de Estudios y no admiten puntos de consejo', count: overriddenCells.size });
      }
      updates = updates.filter((u: any) => !isOverridden(u));
    }

    // Fetch limits from settings
    const [totalLimitSetting, perSubjectLimitSetting] = await Promise.all([
      Setting.findOne({ where: { key: 'council_points_limit' } }),
      Setting.findOne({ where: { key: 'council_points_per_subject_limit' } })
    ]);
    const totalLimit = totalLimitSetting ? Number(totalLimitSetting.value) : 2;
    const perSubjectLimit = perSubjectLimitSetting ? Number(perSubjectLimitSetting.value) : 2;

    // Validate per-subject limit
    for (const update of updates) {
      if (Number(update.points) > perSubjectLimit) {
        await t.rollback();
        return res.status(400).json({
          message: `El límite de puntos por materia es de ${perSubjectLimit}. Se intentó asignar ${update.points}.`
        });
      }
    }

    // Validate total limit per student (group by inscriptionSubjectId's parent inscription)
    // Group updates by inscription via InscriptionSubject
    const inscriptionSubjectIds = updates.map((u: any) => u.inscriptionSubjectId);
    const insSubs = await InscriptionSubject.findAll({
      where: { id: inscriptionSubjectIds },
      attributes: ['id', 'inscriptionId', 'schoolPeriodId', 'gradeId', 'sectionId']
    });

    // Validate that all InscriptionSubjects belong to the active period
    const activePeriod = await SchoolPeriod.findOne({ where: { status: 'activo' } });
    if (activePeriod) {
      const outOfPeriod = insSubs.filter((s: any) => s.schoolPeriodId && s.schoolPeriodId !== activePeriod.id);
      if (outOfPeriod.length > 0) {
        await t.rollback();
        return res.status(400).json({
          message: 'Algunas materias no pertenecen al período escolar activo',
          count: outOfPeriod.length,
        });
      }
    }

    const inscriptionMap = new Map<number, number[]>();
    insSubs.forEach((is: any) => {
      const arr = inscriptionMap.get(is.inscriptionId) || [];
      arr.push(is.id);
      inscriptionMap.set(is.inscriptionId, arr);
    });

    // Check if any section+term has the council marked as done — if so, reject the save
    const inscriptions = await Inscription.findAll({
      where: { id: [...inscriptionMap.keys()] },
      attributes: ['id', 'sectionId', 'gradeId', 'schoolPeriodId'],
    });
    // Build unique (schoolPeriodId, gradeId, sectionId, termId) keys to check
    const checkKeys = new Set<string>();
    const termIds = [...new Set(updates.map((u: any) => u.termId))];
    for (const ins of inscriptions) {
      for (const termId of termIds) {
        checkKeys.add(`${ins.schoolPeriodId}:${ins.gradeId}:${ins.sectionId}:${termId}`);
      }
    }
    const checkLookups: Promise<void>[] = [];
    for (const key of checkKeys) {
      const [spId, gId, sId, tId] = key.split(':').map(Number);
      checkLookups.push(
        (async () => {
          const checklist = await CouncilChecklist.findOne({
            where: {
              schoolPeriodId: spId,
              gradeId: gId,
              sectionId: sId,
              termId: tId,
              status: 'done',
            },
          });
          if (checklist) {
            throw new Error('COUNCIL_DONE');
          }
        })()
      );
    }
    try {
      await Promise.all(checkLookups);
    } catch (err: any) {
      if (err.message === 'COUNCIL_DONE') {
        await t.rollback();
        return res.status(403).json({ message: 'El consejo de curso está marcado como completado. Desmárcalo primero para editar.' });
      }
      throw err;
    }

    for (const [inscriptionId, subIds] of inscriptionMap) {
      // Sum points from updates for this inscription
      const totalFromUpdates = updates
        .filter((u: any) => subIds.includes(u.inscriptionSubjectId))
        .reduce((sum: number, u: any) => sum + Number(u.points || 0), 0);

      if (totalFromUpdates > totalLimit) {
        await t.rollback();
        return res.status(400).json({
          message: `El límite total de puntos por alumno es de ${totalLimit}. Se intentó asignar ${totalFromUpdates}.`
        });
      }
    }

    for (const update of updates) {
      const [point, created] = await CouncilPoint.findOrCreate({
        where: {
          inscriptionSubjectId: update.inscriptionSubjectId,
          termId: update.termId
        },
        defaults: {
          inscriptionSubjectId: update.inscriptionSubjectId,
          termId: update.termId,
          points: update.points
        },
        transaction: t,
      });

      if (!created) {
        await point.update({ points: update.points }, { transaction: t });
      }
    }

    // Sync term grades for all affected inscription subjects
    const affectedSubjectIds = updates.map((u: any) => Number(u.inscriptionSubjectId)) as number[];
    const uniqueSubjectIds = Array.from(new Set(affectedSubjectIds));
    for (const subjectId of uniqueSubjectIds) {
      await TermGradeSyncService.syncForInscriptionSubject(subjectId, { transaction: t });
    }

    await t.commit();
    res.json({ message: 'Puntos actualizados correctamente' });
  } catch (error) {
    await t.rollback();
    console.error(error);
    res.status(500).json({ message: 'Error al guardar puntos en lote' });
  }
};
