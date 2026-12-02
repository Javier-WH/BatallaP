import { Request, Response } from 'express';
import sequelize from '@/config/database';
import {
  Inscription,
  InscriptionSubject,
  Subject,
  SubjectFinalGrade,
  SubjectTermGrade,
  InscriptionGroupTermChoice,
  SchoolPeriod,
  Grade,
  Section,
  PeriodGrade,
  PeriodGradeSubject,
  Plantel,
  Person,
  SubjectGroup,
  Term,
  HistoricalGrade,
  PersonPlantel,
} from '@/models/index';
import { sortInscriptions } from '@/services/studentSortService';
import { roundFinalGrade, roundGrade, isPassingGrade } from '@/services/gradeEvaluationService';
import { resolveGradeDate } from '@/services/gradeDateResolver';
import { formatDateInCaracas } from '@/services/councilDateResolver';
import { GradeCalculationService } from '@/services/gradeCalculationService';
import { pickGroupSubjectForTerm } from '@/services/subjectGroupService';
import { logGradeChange } from '@/services/gradeChangeLogService';

/**
 * GET /api/historical-grades/by-section?schoolPeriodId=X&sectionId=Y&gradeId=Z
 * GET /api/historical-grades/by-section?schoolPeriodId=X&personId=P
 *
 * Returns students + ALL years (1ro–5to) with their subjects, plus all known
 * grades from multiple sources (SubjectFinalGrade, SubjectTermGrade fallback,
 * PendingSubject, HistoricalGrade).
 *
 * Years are built from ALL Grade records in the system, not just the ones
 * where the student has inscriptions. This allows the user to manually fill
 * in legacy data for years where the student has no records in the system.
 *
 * Response shape:
 * {
 *   students: [{ id, firstName, lastName, document, documentType }],
 *   years: [{
 *     gradeId, gradeName, gradeOrder,
 *     schoolPeriodId,  // the period used for subject lookup (may be null)
 *     subjects: [{ id, name, abbreviation, subjectGroupId, memberIds }],
 *   }],
 *   grades: [{ personId, schoolPeriodId, gradeId, subjectId, finalScore, status, gradeType, plantelId, ... }],
 *   planteles: [{ id, code, name }],
 * }
 */
export const getHistoricalGradesBySection = async (req: Request, res: Response) => {
  try {
    const sessionUser = (req.session as any)?.user;
    if (!sessionUser) {
      return res.status(401).json({ message: 'No autorizado' });
    }

    const { schoolPeriodId, sectionId, gradeId, personId, gradeTypeFilter, consolidated } = req.query;
    if (!schoolPeriodId) {
      return res.status(400).json({ message: 'schoolPeriodId es requerido' });
    }

    const periodId = Number(schoolPeriodId);
    const secId = sectionId ? Number(sectionId) : null;
    const grdId = gradeId ? Number(gradeId) : null;
    const individualPersonId = personId ? Number(personId) : null;
    // gradeTypeFilter: 'final' (default) | 'revision' | 'materia_pendiente'
    const typeFilter = (gradeTypeFilter as string) || 'final';
    // consolidated: when true, show all note types with priority (MP > revision > regular)
    const isConsolidated = consolidated === 'true';

    // 1. Get the active period
    const activePeriod = await SchoolPeriod.findByPk(periodId);
    if (!activePeriod) {
      return res.status(404).json({ message: 'Período escolar no encontrado' });
    }

    // 2. Get students — either by section or individual
    let personIds: number[] = [];
    let students: any[] = [];

    if (individualPersonId) {
      // Individual student mode
      const person = await Person.findByPk(individualPersonId, {
        attributes: ['id', 'firstName', 'lastName', 'document', 'documentType'],
      });
      if (!person) {
        return res.json({ students: [], years: [], grades: [], planteles: [] });
      }
      personIds = [person.id];
      students = [{
        id: person.id,
        firstName: person.firstName,
        lastName: person.lastName,
        document: person.document,
        documentType: person.documentType,
      }];
    } else {
      if (!secId) {
        return res.status(400).json({ message: 'sectionId o personId es requerido' });
      }
      // Section mode
      const inscriptionWhere: any = { schoolPeriodId: periodId, sectionId: secId };
      if (grdId) inscriptionWhere.gradeId = grdId;
      const inscriptions = await Inscription.findAll({
        where: inscriptionWhere,
        include: [
          {
            model: Person,
            as: 'student',
            attributes: ['id', 'firstName', 'lastName', 'document', 'documentType'],
          },
          { model: Grade, as: 'grade', attributes: ['id', 'name', 'order'] },
          { model: Section, as: 'section', attributes: ['id', 'name', 'isMateriaPendiente'] },
        ],
      });

      if (inscriptions.length === 0) {
        return res.json({ students: [], years: [], grades: [], planteles: [] });
      }

      // Filter out MATERIA PENDIENTE section inscriptions — those are not regular students
      const regularInscriptions = inscriptions.filter((ins: any) =>
        !ins.section?.isMateriaPendiente
      );
      // If all were MP, use original list
      const inscriptionsToUse = regularInscriptions.length > 0 ? regularInscriptions : inscriptions;

      sortInscriptions(inscriptionsToUse as any);
      personIds = inscriptionsToUse.map(i => i.personId);
      students = inscriptionsToUse.map(ins => ({
        id: ins.personId,
        firstName: (ins as any).student?.firstName,
        lastName: (ins as any).student?.lastName,
        document: (ins as any).student?.document,
        documentType: (ins as any).student?.documentType,
      }));
    }

    if (personIds.length === 0) {
      return res.json({ students: [], years: [], grades: [], planteles: [] });
    }

    // 3. Get ALL Grade records from the system — these define the year columns.
    //    Every grade is shown regardless of whether the student has inscriptions.
    const allGrades = await Grade.findAll({
      attributes: ['id', 'name', 'order'],
      order: [['order', 'ASC']],
    });

    // 3b. Batch-fetch all SchoolPeriods to build a short period label (e.g. "25/26")
    const allPeriods = await SchoolPeriod.findAll({
      attributes: ['id', 'startYear', 'endYear', 'period', 'name', 'status'],
      order: [['startYear', 'ASC']],
    });
    const periodShortMap = new Map<number, string>();
    for (const p of allPeriods) {
      const s = String(p.startYear).slice(-2);
      const e = String(p.endYear).slice(-2);
      periodShortMap.set(p.id, `${s}/${e}`);
    }

    // 4. For each grade, find the PeriodGrade to get subjects.
    //    Try the active period first; if not found, try any period that has
    //    a PeriodGrade for this grade.
    const years: any[] = [];
    for (const gr of allGrades) {
      // Try active period first
      let pg = await PeriodGrade.findOne({
        where: { schoolPeriodId: periodId, gradeId: gr.id },
        attributes: ['id', 'schoolPeriodId', 'gradeId', 'color'],
      });
      let pgPeriodId = periodId;

      // If not found, try any period with a PeriodGrade for this grade
      if (!pg) {
        pg = await PeriodGrade.findOne({
          where: { gradeId: gr.id },
          attributes: ['id', 'schoolPeriodId', 'gradeId', 'color'],
          order: [['id', 'DESC']], // most recent
        });
        if (pg) {
          pgPeriodId = pg.schoolPeriodId;
        }
      }

      // Get subjects for this period grade
      let subjects: any[] = [];
      if (pg) {
        const pgs = await PeriodGradeSubject.findAll({
          where: { periodGradeId: pg.id },
          include: [{
            model: Subject,
            as: 'subject',
            attributes: ['id', 'name', 'abbreviation', 'subjectGroupId'],
            include: [{ model: SubjectGroup, as: 'subjectGroup', attributes: ['id', 'name'] }],
          }],
          order: [['order', 'ASC']],
        });
        // Collapse subjects sharing a subjectGroupId
        const seenGroupIds = new Set<number>();
        for (const p of pgs) {
          const subj = (p as any).subject;
          if (!subj) continue;
          const groupId = subj.subjectGroupId ?? null;
          if (groupId !== null) {
            if (seenGroupIds.has(groupId)) {
              const existing = subjects.find(s => s.subjectGroupId === groupId);
              if (existing) existing.memberIds.push(subj.id);
              continue;
            }
            seenGroupIds.add(groupId);
            subjects.push({
              id: subj.id,
              name: subj.subjectGroup?.name || subj.name,
              abbreviation: subj.abbreviation,
              subjectGroupId: groupId,
              memberIds: [subj.id],
            });
          } else {
            subjects.push({
              id: subj.id,
              name: subj.name,
              abbreviation: subj.abbreviation,
              subjectGroupId: null,
              memberIds: [subj.id],
            });
          }
        }
      }

      years.push({
        gradeId: gr.id,
        gradeName: gr.name,
        gradeOrder: gr.order,
        schoolPeriodId: pgPeriodId,
        periodShort: pgPeriodId ? (periodShortMap.get(pgPeriodId) ?? null) : null,
        gradeColor: (pg as any)?.color ?? null,
        subjects,
      });
    }

    // 5. Get all inscriptions for these students (across all periods).
    //    Auxiliary MP inscriptions are identified by their SECTION name, not by
    //    escolaridad — registering a student in Materia Pendiente also flips the
    //    escolaridad of their REGULAR inscription to 'materia_pendiente', so
    //    filtering by escolaridad would wrongly drop all their regular grades.
    //    For materia_pendiente filter, we DO need the auxiliary MP inscriptions
    //    because that's where the MP SubjectFinalGrades live.
    const allInscriptionsRaw = await Inscription.findAll({
      where: { personId: personIds as any },
      include: [
        { model: SchoolPeriod, as: 'period', attributes: ['id', 'period', 'name', 'startYear', 'endYear', 'status'] },
        { model: Grade, as: 'grade', attributes: ['id', 'name', 'order'] },
        { model: Section, as: 'section', attributes: ['id', 'name', 'isMateriaPendiente'] },
      ],
    });

    // 5b. Compute the current grade order for each student based on their
    //     regular (non-MP) inscription in the active period. This is used by
    //     the frontend to hide and lock grade columns that are beyond the
    //     student's current grade.
    const currentGradeOrderMap = new Map<number, number>();
    for (const ins of allInscriptionsRaw as any[]) {
      if (ins.schoolPeriodId !== periodId) continue;
      if (ins.section?.isMateriaPendiente) continue;
      const order = ins.grade?.order ?? 0;
      const pid = ins.personId;
      if (!currentGradeOrderMap.has(pid) || order > currentGradeOrderMap.get(pid)!) {
        currentGradeOrderMap.set(pid, order);
      }
    }

    const allInscriptionsForStudents = (typeFilter === 'materia_pendiente' || isConsolidated)
      ? allInscriptionsRaw  // include MP inscriptions when filtering by materia_pendiente or consolidated
      : allInscriptionsRaw.filter((ins: any) =>
          !ins.section?.isMateriaPendiente
        );

    const allInsIds = allInscriptionsForStudents.map(i => i.id);

    // 6. Get InscriptionSubjects + SubjectFinalGrades + SubjectTermGrades
    // Map typeFilter to the gradeType(s) we want to load from SubjectFinalGrade
    // 'materia_pendiente' loads both MP types (P and M — Revisión de Materia Pendiente).
    const gradeTypeForFilter: string | string[] | null = isConsolidated
      ? null  // load all grade types in consolidated mode
      : (typeFilter === 'final'
        ? 'regular'
        : typeFilter === 'revision'
          ? 'revision'
          : ['materia_pendiente', 'revision_materia_pendiente']);

    // Consolidated mode needs EVERY gradeType row per subject so the
    // MP > revision > regular dedup can compare them — hasMany 'finalGrades'.
    // Filtered modes keep the hasOne 'finalGrade' + gradeType where-clause.
    const finalGradeInclude: any = {
      model: SubjectFinalGrade,
      as: isConsolidated ? 'finalGrades' : 'finalGrade',
      include: [{ model: Plantel, as: 'plantel', attributes: ['id', 'code', 'name'] }],
    };
    if (gradeTypeForFilter) {
      finalGradeInclude.where = { gradeType: gradeTypeForFilter };
      finalGradeInclude.required = false;
    }

    const insSubjects = await InscriptionSubject.findAll({
      where: { inscriptionId: allInsIds as any },
      include: [
        { model: Subject, as: 'subject', attributes: ['id', 'name', 'abbreviation', 'subjectGroupId'] },
        {
          model: Inscription,
          as: 'inscription',
          attributes: ['id', 'personId', 'schoolPeriodId', 'gradeId'],
        },
        finalGradeInclude,
        { model: SubjectTermGrade, as: 'termGrades', include: [{ model: Term, as: 'term' }] },
      ],
    });

    // Resolve the student's last-lapso group choice so the historical view
    // does not select an older member subject merely because it appears first.
    const latestGroupChoiceByInscription = new Map<string, number>();
    const latestChoices = await InscriptionGroupTermChoice.findAll({
      where: { inscriptionId: allInsIds as any },
      include: [{ model: Term, as: 'term', attributes: ['id', 'order'] }],
      attributes: ['inscriptionId', 'subjectGroupId', 'subjectId', 'termId'],
    });
    const latestChoiceOrder = new Map<string, number>();
    for (const choice of latestChoices as any[]) {
      const key = `${choice.inscriptionId}__${choice.subjectGroupId}`;
      const order = Number(choice.term?.order || 0);
      if (!latestChoiceOrder.has(key) || order > latestChoiceOrder.get(key)!) {
        latestChoiceOrder.set(key, order);
        latestGroupChoiceByInscription.set(key, choice.subjectId);
      }
    }

    // Build grades map from InscriptionSubjects.
    // Consolidated mode iterates every gradeType row (hasMany 'finalGrades');
    // filtered modes iterate the single 'finalGrade' row (0 or 1 elements).
    const gradesMap: any[] = [];
    for (const is of insSubjects) {
      const ins = (is as any).inscription;
      const subj = (is as any).subject;
      const fgRows: any[] = isConsolidated
        ? ((is as any).finalGrades || [])
        : ((is as any).finalGrade ? [(is as any).finalGrade] : []);
      const termGrades: any[] = (is as any).termGrades || [];
      if (!ins || !subj) continue;
      // "No cursada" (repeater who already passed it): this period contributes no grade — not even an empty
      // system row, which would lock the cell. The previous period's approved grade (same grade level) is the
      // one that shows, read-only; if the student has none in the system the cell stays editable.
      if ((is as any).notTaken) continue;

      if (fgRows.length === 0) {
        // No SubjectFinalGrade rows: compute from term grades if possible,
        // otherwise emit an empty row (subject exists but has no grade yet).
        let finalScore: number | null = null;
        let status: string | null = null;
        let gradeType: string | null = null;
        let date: string | null = null;
        if (termGrades.length > 0) {
          const sum = termGrades.reduce((acc, tg) => acc + Number(tg.score || 0), 0);
          const avg = sum / termGrades.length;
          finalScore = roundFinalGrade(avg);
          status = isPassingGrade(avg, 10) ? 'aprobada' : 'reprobada';
          gradeType = 'regular';
          const latestCalculated = termGrades
            .map(tg => tg.calculatedAt)
            .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0];
          date = latestCalculated ? formatDateInCaracas(latestCalculated) : null;
        }

        if (!isConsolidated) {
          if (typeFilter === 'revision' || typeFilter === 'materia_pendiente') continue;
        }

        gradesMap.push({
          personId: ins.personId,
          schoolPeriodId: ins.schoolPeriodId,
          periodShort: ins.schoolPeriodId != null ? (periodShortMap.get(ins.schoolPeriodId) ?? null) : null,
          gradeId: ins.gradeId ?? null,
          subjectId: subj.id,
          subjectGroupId: subj.subjectGroupId ?? null,
          subjectName: subj.name ?? null,
          finalScore,
          status,
          gradeType,
          plantelId: null,
          plantelName: null,
          finalGradeId: null,
          inscriptionSubjectId: is.id,
          date,
          source: 'system',
        });
        continue;
      }

      for (const fg of fgRows) {
        const finalScore: number | null = fg.finalScore != null ? roundGrade(Number(fg.finalScore)) : null;
        const status: string | null = fg.status ?? null;
        const gradeType: string | null = fg.gradeType ?? null;
        let date: string | null = fg.calculatedAt ? formatDateInCaracas(fg.calculatedAt) : null;

        // For revision / materia_pendiente, resolve date from opportunity dates / encounter dates
        if (gradeType && (gradeType === 'revision' || gradeType === 'materia_pendiente' || gradeType === 'revision_materia_pendiente')) {
          const resolvedDate = await resolveGradeDate(
            is.id,
            gradeType,
            is.sectionId ?? null,
            subj.id,
            ins.gradeId ?? null,
            ins.schoolPeriodId ?? null,
          );
          if (resolvedDate) date = resolvedDate;
        }

        // Filter by gradeTypeFilter (skip when consolidated — show all types):
        // - 'final': only regular + transferencia + equivalencia (exclude revision, materia_pendiente, revision_materia_pendiente)
        // - 'revision': only revision (show repair score, not original)
        // - 'materia_pendiente': only materia_pendiente + revision_materia_pendiente
        if (!isConsolidated) {
          if (typeFilter === 'final') {
            if (gradeType === 'materia_pendiente' || gradeType === 'revision_materia_pendiente' || gradeType === 'revision') continue;
          } else if (typeFilter === 'revision') {
            if (gradeType !== 'revision') continue;
            // Show the repair score (finalScore already has it), keep gradeType as revision
          } else if (typeFilter === 'materia_pendiente') {
            if (gradeType !== 'materia_pendiente' && gradeType !== 'revision_materia_pendiente') continue;
          }
        }

        gradesMap.push({
          personId: ins.personId,
          schoolPeriodId: ins.schoolPeriodId,
          periodShort: ins.schoolPeriodId != null ? (periodShortMap.get(ins.schoolPeriodId) ?? null) : null,
          gradeId: ins.gradeId ?? null,
          subjectId: subj.id,
          subjectGroupId: subj.subjectGroupId ?? null,
          subjectName: subj.name ?? null,
          finalScore,
          status,
          gradeType,
          plantelId: fg.plantelId ?? null,
          plantelName: fg.plantel?.name ?? null,
          finalGradeId: fg.id ?? null,
          inscriptionSubjectId: is.id,
          date,
          source: 'system',
        });
      }
    }

    // 7. PendingSubject grades are NOT shown in this view — only final grades
    //    from the conventional evaluation process (lapsos, evaluaciones, consejos)
    //    and manually-entered historical grades are displayed.

    // 8. Get HistoricalGrade records (legacy data entered manually)
    const historicalGrades = await HistoricalGrade.findAll({
      where: { personId: personIds as any },
      include: [
        { model: Subject, as: 'subject', attributes: ['id', 'name', 'abbreviation', 'subjectGroupId'] },
        { model: Plantel, as: 'plantel', attributes: ['id', 'code', 'name'] },
      ],
    });

    for (const hg of historicalGrades) {
      const subj = (hg as any).subject;
      const hgGradeType = hg.gradeType;
      // Filter HistoricalGrade by typeFilter (skip when consolidated)
      if (!isConsolidated) {
        if (typeFilter === 'final') {
          if (hgGradeType === 'revision' || hgGradeType === 'materia_pendiente') continue;
        } else if (typeFilter === 'revision') {
          if (hgGradeType !== 'revision') continue;
        } else if (typeFilter === 'materia_pendiente') {
          if (hgGradeType !== 'materia_pendiente') continue;
        }
      }
      gradesMap.push({
        personId: hg.personId,
        schoolPeriodId: hg.schoolPeriodId ?? null,
        periodShort: hg.schoolPeriodId != null ? (periodShortMap.get(hg.schoolPeriodId) ?? null) : null,
        gradeId: hg.gradeId,
        subjectId: hg.subjectId,
        subjectGroupId: subj?.subjectGroupId ?? null,
        subjectName: hg.subjectName || (subj?.name ?? null),
        finalScore: hg.finalScore != null ? roundGrade(Number(hg.finalScore)) : null,
        status: hg.status,
        gradeType: hg.gradeType,
        plantelId: hg.plantelId ?? null,
        plantelName: (hg as any).plantel?.name ?? null,
        finalGradeId: null,
        inscriptionSubjectId: null,
        historicalGradeId: hg.id,
        date: hg.date ? formatDateInCaracas(hg.date) : null,
        source: 'historical',
      });
    }

    // 8b. Consolidated mode: deduplicate grades by (personId, gradeId, subjectId)
    //     Priority: 1) materia_pendiente / revision_materia_pendiente, 2) revision, 3) regular/transferencia/equivalencia
    if (isConsolidated) {
      const periodStartYear = new Map<number, number>(allPeriods.map((p: any) => [p.id, Number(p.startYear) || 0]));
      const priority = (gt: string | null): number => {
        if (!gt) return 3;
        if (gt === 'materia_pendiente' || gt === 'revision_materia_pendiente') return 1;
        if (gt === 'revision') return 2;
        return 3;
      };
      const gradeByKey = new Map<string, any>();
      for (const g of gradesMap) {
        const key = `${g.personId}__${g.gradeId}__${g.subjectId}`;
        const existing = gradeByKey.get(key);
        if (!existing) {
          gradeByKey.set(key, g);
        } else {
          // Keep the one with higher priority (lower number); on a tie the most recent period with a real
          // score wins (a repeater has the same grade level and subject in two periods).
          const existingPri = priority(existing.gradeType);
          const newPri = priority(g.gradeType);
          if (newPri < existingPri) {
            gradeByKey.set(key, g);
          } else if (newPri === existingPri && g.finalScore != null) {
            const existingStart = existing.schoolPeriodId != null ? (periodStartYear.get(existing.schoolPeriodId) ?? 0) : 0;
            const newStart = g.schoolPeriodId != null ? (periodStartYear.get(g.schoolPeriodId) ?? 0) : 0;
            if (existing.finalScore == null || newStart > existingStart) gradeByKey.set(key, g);
          }
        }
      }
      gradesMap.length = 0;
      gradesMap.push(...gradeByKey.values());
    }

    // Group columns represent one active subject. Keep the final grade for
    // the subject selected in the last lapso; historical member rows remain in
    // the database but must not win the UI lookup for the group cell.
    const inscriptionIdByScope = new Map<string, number>();
    for (const inscription of allInscriptionsForStudents as any[]) {
      inscriptionIdByScope.set(
        `${inscription.personId}__${inscription.schoolPeriodId}__${inscription.gradeId}`,
        inscription.id,
      );
    }
    // Rebuild each group definitive through the shared calculation service,
    // feeding it the SubjectTermGrade belonging to the selected subject for
    // each term. This is selection/orchestration only; the formula remains in
    // GradeCalculationService.
    const termsByPeriod = new Map<number, any[]>();
    const periodIdsForGroups = [...new Set((allInscriptionsForStudents as any[]).map(ins => ins.schoolPeriodId))];
    for (const groupPeriodId of periodIdsForGroups) {
      termsByPeriod.set(groupPeriodId, await Term.findAll({
        where: { schoolPeriodId: groupPeriodId },
        order: [['order', 'ASC']],
      }));
    }

    for (const inscription of allInscriptionsForStudents as any[]) {
      const subjectsByGroup = new Map<number, any[]>();
      for (const insSubject of (insSubjects as any[]).filter(item => item.inscriptionId === inscription.id)) {
        const groupId = insSubject.subject?.subjectGroupId;
        if (groupId != null) {
          subjectsByGroup.set(groupId, [...(subjectsByGroup.get(groupId) || []), insSubject]);
        }
      }
      const periodTerms = termsByPeriod.get(inscription.schoolPeriodId) || [];
      for (const [groupId, groupSubjects] of subjectsByGroup) {
        const choicesForGroup = (latestChoices as any[])
          .filter(choice => choice.inscriptionId === inscription.id && choice.subjectGroupId === groupId);
        if (choicesForGroup.length === 0) continue;

        const lastChoice = [...choicesForGroup].sort(
          (a, b) => Number(b.term?.order || 0) - Number(a.term?.order || 0)
        )[0];
        const lapsos = periodTerms.map(term => {
          const choice = choicesForGroup.find(item => item.termId === term.id);
          const selectedSubject = pickGroupSubjectForTerm(groupSubjects, term.id, choice?.subjectId, lastChoice?.subjectId);
          const termGrade = selectedSubject?.termGrades?.find((grade: any) => grade.termId === term.id);
          return {
            termId: term.id,
            finalScore: termGrade?.score != null ? Number(termGrade.score) : null,
          };
        });
        const definitive = GradeCalculationService.calculateFinalScore(lapsos, null);
        const selectedLatestGrade = gradesMap.find((grade: any) =>
          grade.personId === inscription.personId
          && grade.schoolPeriodId === inscription.schoolPeriodId
          && grade.gradeId === inscription.gradeId
          && grade.subjectGroupId === groupId
          && grade.subjectId === lastChoice.subjectId
        );
        if (selectedLatestGrade && definitive != null) {
          selectedLatestGrade.finalScore = definitive;
          selectedLatestGrade.status = isPassingGrade(definitive, 10) ? 'aprobada' : 'reprobada';
        }
      }
    }

    const visibleGrades = gradesMap.filter((grade: any) => {
      if (grade.subjectGroupId == null) return true;
      const inscriptionId = inscriptionIdByScope.get(`${grade.personId}__${grade.schoolPeriodId}__${grade.gradeId}`);
      const selectedSubjectId = inscriptionId != null
        ? latestGroupChoiceByInscription.get(`${inscriptionId}__${grade.subjectGroupId}`)
        : undefined;
      return selectedSubjectId == null || selectedSubjectId === grade.subjectId;
    });
    gradesMap.length = 0;
    gradesMap.push(...visibleGrades);

    // 9. Get all planteles
    const planteles = await Plantel.findAll({
      attributes: ['id', 'code', 'name', 'state'],
      order: [['name', 'ASC']],
    });

    // 10. Get saved person-planteles (ordered list per student)
    const personPlanteles = await PersonPlantel.findAll({
      where: { personId: personIds as any },
      order: [['order', 'ASC']],
    });
    // Group by personId: { [personId]: [{ plantelId, order, isSystem }] }
    const personPlantelesMap: Record<number, { plantelId: number; order: number; isSystem: boolean }[]> = {};
    for (const pp of personPlanteles) {
      if (!personPlantelesMap[pp.personId]) personPlantelesMap[pp.personId] = [];
      personPlantelesMap[pp.personId].push({ plantelId: pp.plantelId, order: pp.order, isSystem: pp.isSystem });
    }

    return res.json({
      students,
      years,
      grades: gradesMap,
      planteles: planteles.map((p: any) => ({ id: p.id, code: p.code, name: p.name })),
      personPlanteles: personPlantelesMap,
      currentGradeOrder: Object.fromEntries(currentGradeOrderMap),
      allPeriods: allPeriods.map((p: any) => ({
        id: p.id,
        periodShort: periodShortMap.get(p.id) ?? null,
        period: p.period,
        name: p.name,
        status: p.status,
      })),
    });
  } catch (error: any) {
    console.error('[getHistoricalGradesBySection] Error:', error);
    return res.status(500).json({ message: error.message || 'Error al cargar notas históricas' });
  }
};

/**
 * Resolve a period label (e.g. "03/04" or "2003-2004") to a SchoolPeriod id.
 * If the period doesn't exist AND is in the past, create it with status 'historico'.
 * Rejects the active period or future periods.
 * Returns null if the label is empty or invalid.
 */
async function resolveOrCreatePeriod(periodLabel: string | null | undefined, transaction: any): Promise<number | null> {
  if (!periodLabel || typeof periodLabel !== 'string') return null;
  const label = periodLabel.trim();
  if (!label) return null;

  // Load all periods to match and to find the active one
  const allPeriods = await SchoolPeriod.findAll({
    attributes: ['id', 'startYear', 'endYear', 'period', 'status'],
    transaction,
  });

  // Helper: reject active or future periods
  const rejectIfNotHistorical = (p: any) => {
    if (p.status === 'activo' || p.status === 'preinscripcion') {
      throw new Error(
        `No se puede usar el periodo "${p.period}" en notas históricas. ` +
        `Solo se permiten periodos anteriores al actual.`
      );
    }
  };

  // Try to match by periodShort (YY/YY format, e.g. "03/04")
  for (const p of allPeriods) {
    const s = String(p.startYear).slice(-2);
    const e = String(p.endYear).slice(-2);
    if (`${s}/${e}` === label) {
      rejectIfNotHistorical(p);
      return p.id;
    }
  }

  // Try to match by period string (YYYY-YYYY format, e.g. "2003-2004")
  const byPeriod = allPeriods.find(p => p.period === label);
  if (byPeriod) {
    rejectIfNotHistorical(byPeriod);
    return byPeriod.id;
  }

  // Validate YYYY-YYYY format
  const match = /^(\d{4})-(\d{4})$/.exec(label);
  if (!match) {
    throw new Error(`Formato de periodo inválido: "${label}". Use AAAA-AAAA (ej. 2003-2004)`);
  }
  const startYear = parseInt(match[1], 10);
  const endYear = parseInt(match[2], 10);
  if (!(endYear > startYear)) {
    throw new Error(`Periodo inválido: "${label}". El año final debe ser mayor al inicial`);
  }

  // Reject the active period or any period that starts in the same year or after
  const activePeriod = allPeriods.find(p => p.status === 'activo');
  if (activePeriod && startYear >= activePeriod.startYear) {
    throw new Error(
      `No se puede usar el periodo "${label}" en notas históricas. ` +
      `Solo se permiten periodos anteriores al actual (${activePeriod.period}).`
    );
  }

  const created = await SchoolPeriod.create({
    period: label,
    name: `Año Escolar ${label}`,
    startYear,
    endYear,
    status: 'historico',
  }, { transaction });

  return created.id;
}

/**
 * POST /api/historical-grades/save
 *
 * Body: {
 *   changes: [{
 *     personId, periodLabel, gradeId, subjectId,
 *     finalScore, gradeType, plantelId, date,
 *     finalGradeId?, inscriptionSubjectId?, historicalGradeId?,
 *   }]
 * }
 *
 * For each change:
 * - If historicalGradeId exists → update HistoricalGrade
 * - Else if inscriptionSubjectId exists → update/create SubjectFinalGrade
 * - Else if there's an inscription for (personId, schoolPeriodId) → use SubjectFinalGrade
 * - Else → create/update HistoricalGrade (no inscription needed)
 */
export const saveHistoricalGrades = async (req: Request, res: Response) => {
  const t = await sequelize.transaction();
  try {
    const sessionUser = (req.session as any)?.user;
    if (!sessionUser) {
      return res.status(401).json({ message: 'No autorizado' });
    }
    const userId = sessionUser.id;

    const { changes } = req.body;
    if (!Array.isArray(changes) || changes.length === 0) {
      return res.status(400).json({ message: 'changes es requerido y debe ser un array' });
    }

    const passingGradeSetting = await sequelize.query(
      "SELECT value FROM settings WHERE `key` = 'passing_grade' LIMIT 1",
      { type: 'SELECT' as any }
    );
    const passingGrade = Number((passingGradeSetting as any[])[0]?.value) || 10;

    let saved = 0;
    const errors: string[] = [];

    for (const change of changes) {
      try {
        const {
          personId, periodLabel, gradeId, subjectId,
          finalScore, gradeType, plantelId,
          finalGradeId, inscriptionSubjectId, historicalGradeId, date,
          subjectName,
        } = change;

        if (!personId || !gradeId || !subjectId) {
          errors.push(`Faltan datos: personId, gradeId o subjectId`);
          continue;
        }

        // Resolve periodLabel → schoolPeriodId (creates SchoolPeriod if needed)
        let schoolPeriodId: number | null = null;
        try {
          schoolPeriodId = await resolveOrCreatePeriod(periodLabel, t);
        } catch (periodErr: any) {
          errors.push(periodErr.message);
          continue;
        }

        const rawScore = finalScore !== null && finalScore !== undefined ? Number(finalScore) : null;
        // Use roundGrade (not roundFinalGrade) for historical grades — they can be 0.
        // roundFinalGrade enforces MIN_FINAL_GRADE=1 which is for system-calculated grades only.
        const score = rawScore !== null ? roundGrade(rawScore) : null;
        // Validate score range (0 is treated as "no grade" → null)
        if (score !== null && (score < 0 || score > 20)) {
          errors.push(`Nota inválida: ${score}. Debe estar entre 1 y 20.`);
          continue;
        }
        const normalizedScore = score === 0 ? null : score;
        const status = normalizedScore !== null ? (isPassingGrade(rawScore!, passingGrade) ? 'aprobada' : 'reprobada') : 'reprobada';
        const parsedDate = date ? new Date(`${date}T12:00:00`) : new Date();
        const dateOnly = date ? formatDateInCaracas(date) : null;

        // ── Case 1: Update existing HistoricalGrade ──
        if (historicalGradeId) {
          // If score is null (empty or 0), the user wants to delete the note
          if (normalizedScore === null) {
            await HistoricalGrade.destroy({
              where: { id: historicalGradeId },
              transaction: t,
            });
            saved++;
            continue;
          }
          await HistoricalGrade.update({
            schoolPeriodId: schoolPeriodId || null,
            finalScore: normalizedScore,
            status,
            gradeType: gradeType || 'regular',
            plantelId: plantelId || null,
            date: dateOnly,
            subjectName: subjectName || null,
          }, {
            where: { id: historicalGradeId },
            transaction: t,
          });
          await logGradeChange({
            entityType: 'historical_grade',
            entityId: historicalGradeId,
            previousScore: null,
            newScore: normalizedScore,
            previousStatus: null,
            newStatus: status,
            gradeType: gradeType || 'regular',
            editedBy: userId,
            editorRole: 'control_estudios',
            metadata: { personId, gradeId, subjectId, schoolPeriodId, subjectName },
          }, t);
          saved++;
          continue;
        }

        // ── Case 2: Update existing SubjectFinalGrade ──
        if (finalGradeId) {
          const prevFg = await SubjectFinalGrade.findByPk(finalGradeId, { transaction: t });
          await SubjectFinalGrade.update({
            finalScore: normalizedScore,
            status,
            gradeType: gradeType || 'regular',
            plantelId: plantelId || null,
            calculatedAt: parsedDate,
          }, {
            where: { id: finalGradeId },
            transaction: t,
          });
          await logGradeChange({
            entityType: 'subject_final_grade',
            entityId: finalGradeId,
            previousScore: prevFg?.finalScore != null ? Number(prevFg.finalScore) : null,
            newScore: normalizedScore,
            previousStatus: prevFg?.status || null,
            newStatus: status,
            gradeType: gradeType || 'regular',
            editedBy: userId,
            editorRole: 'control_estudios',
            metadata: { personId, gradeId, subjectId, schoolPeriodId, subjectName, historicalEdit: true },
          }, t);
          saved++;
          continue;
        }

        // ── Case 3: Have inscriptionSubjectId → use SubjectFinalGrade ──
        if (inscriptionSubjectId) {
          // Load InscriptionSubject with Inscription to denormalize context
          const ctxInsSub = await InscriptionSubject.findByPk(inscriptionSubjectId, {
            include: [{ model: Inscription, as: 'inscription', attributes: ['id', 'schoolPeriodId', 'gradeId'] }],
            transaction: t,
          });
          const ctxIns = (ctxInsSub as any)?.inscription;
          const effectiveGradeType = gradeType || 'regular';
          const existing = await SubjectFinalGrade.findOne({
            where: { inscriptionSubjectId, gradeType: effectiveGradeType },
            transaction: t,
          });
          if (existing) {
            await SubjectFinalGrade.update({
              finalScore: normalizedScore,
              status,
              gradeType: effectiveGradeType,
              plantelId: plantelId || null,
              calculatedAt: parsedDate,
              schoolPeriodId: ctxIns?.schoolPeriodId ?? null,
              subjectId: ctxInsSub?.subjectId ?? null,
              gradeId: ctxIns?.gradeId ?? null,
            }, {
              where: { id: existing.id },
              transaction: t,
            });
            await logGradeChange({
              entityType: 'subject_final_grade',
              entityId: existing.id,
              previousScore: existing.finalScore != null ? Number(existing.finalScore) : null,
              newScore: normalizedScore,
              previousStatus: existing.status || null,
              newStatus: status,
              gradeType: effectiveGradeType,
              editedBy: userId,
              editorRole: 'control_estudios',
              metadata: { personId, gradeId, subjectId, schoolPeriodId, subjectName, inscriptionSubjectId, historicalEdit: true },
            }, t);
          } else {
            const newFg = await SubjectFinalGrade.create({
              inscriptionSubjectId,
              finalScore: normalizedScore,
              status,
              gradeType: effectiveGradeType,
              plantelId: plantelId || null,
              calculatedAt: parsedDate,
              schoolPeriodId: ctxIns?.schoolPeriodId ?? null,
              subjectId: ctxInsSub?.subjectId ?? null,
              gradeId: ctxIns?.gradeId ?? null,
            }, { transaction: t });
            await logGradeChange({
              entityType: 'subject_final_grade',
              entityId: newFg.id,
              previousScore: null,
              newScore: normalizedScore,
              previousStatus: null,
              newStatus: status,
              gradeType: effectiveGradeType,
              editedBy: userId,
              editorRole: 'control_estudios',
              metadata: { personId, gradeId, subjectId, schoolPeriodId, subjectName, inscriptionSubjectId, historicalEdit: true },
            }, t);
          }
          saved++;
          continue;
        }

        // ── Case 4: Try to find an inscription for (personId, schoolPeriodId, gradeId) ──
        if (schoolPeriodId) {
          const inscWhere: any = { personId, schoolPeriodId };
          if (gradeId) inscWhere.gradeId = gradeId;
          const inscription = await Inscription.findOne({
            where: inscWhere,
            transaction: t,
          });
          if (inscription) {
            // Find or create InscriptionSubject
            let insSub = await InscriptionSubject.findOne({
              where: { inscriptionId: inscription.id, subjectId },
              transaction: t,
            });
            if (!insSub) {
              insSub = await InscriptionSubject.create({
                inscriptionId: inscription.id,
                subjectId,
                schoolPeriodId: inscription.schoolPeriodId,
                gradeId: inscription.gradeId,
                sectionId: inscription.sectionId,
              }, { transaction: t });
            }
            const effectiveGradeType = gradeType || 'regular';
            const existing = await SubjectFinalGrade.findOne({
              where: { inscriptionSubjectId: insSub.id, gradeType: effectiveGradeType },
              transaction: t,
            });
            if (existing) {
              await SubjectFinalGrade.update({
                finalScore: normalizedScore,
                status,
                gradeType: effectiveGradeType,
                plantelId: plantelId || null,
                calculatedAt: parsedDate,
                schoolPeriodId: inscription.schoolPeriodId,
                subjectId: insSub.subjectId,
                gradeId: inscription.gradeId,
              }, {
                where: { id: existing.id },
                transaction: t,
              });
              await logGradeChange({
                entityType: 'subject_final_grade',
                entityId: existing.id,
                previousScore: existing.finalScore != null ? Number(existing.finalScore) : null,
                newScore: normalizedScore,
                previousStatus: existing.status || null,
                newStatus: status,
                gradeType: effectiveGradeType,
                editedBy: userId,
                editorRole: 'control_estudios',
                metadata: { personId, gradeId, subjectId, schoolPeriodId, subjectName, inscriptionSubjectId: insSub.id, historicalEdit: true },
              }, t);
            } else {
              const newFg = await SubjectFinalGrade.create({
                inscriptionSubjectId: insSub.id,
                finalScore: normalizedScore,
                status,
                gradeType: effectiveGradeType,
                plantelId: plantelId || null,
                calculatedAt: parsedDate,
                schoolPeriodId: inscription.schoolPeriodId,
                subjectId: insSub.subjectId,
                gradeId: inscription.gradeId,
              }, { transaction: t });
              await logGradeChange({
                entityType: 'subject_final_grade',
                entityId: newFg.id,
                previousScore: null,
                newScore: normalizedScore,
                previousStatus: null,
                newStatus: status,
                gradeType: effectiveGradeType,
                editedBy: userId,
                editorRole: 'control_estudios',
                metadata: { personId, gradeId, subjectId, schoolPeriodId, subjectName, inscriptionSubjectId: insSub.id, historicalEdit: true },
              }, t);
            }
            saved++;
            continue;
          }
        }

        // ── Case 5: No inscription → use HistoricalGrade ──
        // Don't create empty historical grades — if score is null, skip
        if (normalizedScore === null) {
          // Check if there's an existing one to delete
          const existingHist = await HistoricalGrade.findOne({
            where: { personId, gradeId, subjectId },
            transaction: t,
          });
          if (existingHist) {
            await HistoricalGrade.destroy({
              where: { id: existingHist.id },
              transaction: t,
            });
            saved++;
          }
          continue;
        }
        const existingHist = await HistoricalGrade.findOne({
          where: { personId, gradeId, subjectId },
          transaction: t,
        });
        if (existingHist) {
          await HistoricalGrade.update({
            schoolPeriodId: schoolPeriodId || null,
            finalScore: normalizedScore,
            status,
            gradeType: gradeType || 'regular',
            plantelId: plantelId || null,
            date: dateOnly,
            subjectName: subjectName || null,
          }, {
            where: { id: existingHist.id },
            transaction: t,
          });
          await logGradeChange({
            entityType: 'historical_grade',
            entityId: existingHist.id,
            previousScore: existingHist.finalScore != null ? Number(existingHist.finalScore) : null,
            newScore: normalizedScore,
            previousStatus: existingHist.status || null,
            newStatus: status,
            gradeType: gradeType || 'regular',
            editedBy: userId,
            editorRole: 'control_estudios',
            metadata: { personId, gradeId, subjectId, schoolPeriodId, subjectName },
          }, t);
        } else {
          const newHist = await HistoricalGrade.create({
            personId,
            gradeId,
            subjectId,
            schoolPeriodId: schoolPeriodId || null,
            finalScore: normalizedScore,
            status,
            gradeType: gradeType || 'regular',
            plantelId: plantelId || null,
            date: dateOnly,
            subjectName: subjectName || null,
            createdBy: userId,
          }, { transaction: t });
          await logGradeChange({
            entityType: 'historical_grade',
            entityId: newHist.id,
            previousScore: null,
            newScore: normalizedScore,
            previousStatus: null,
            newStatus: status,
            gradeType: gradeType || 'regular',
            editedBy: userId,
            editorRole: 'control_estudios',
            metadata: { personId, gradeId, subjectId, schoolPeriodId, subjectName },
          }, t);
        }
        saved++;
      } catch (err: any) {
        errors.push(`Error: ${err.message}`);
      }
    }

    await t.commit();
    return res.json({ saved, errors });
  } catch (error: any) {
    await t.rollback();
    console.error('[saveHistoricalGrades] Error:', error);
    return res.status(500).json({ message: error.message || 'Error al guardar notas históricas' });
  }
};

/**
 * Save the ordered list of planteles for a student.
 * Body: { personId, planteles: [{ plantelId, isSystem }] }
 * The order is determined by the array order.
 * Uses SYSTEM_PLANTEL_ID = -1 to represent the institution's own plantel (stored as isSystem=true, plantelId=null).
 */
export const savePersonPlanteles = async (req: Request, res: Response) => {
  const t = await sequelize.transaction();
  try {
    const sessionUser = (req.session as any)?.user;
    if (!sessionUser) {
      return res.status(401).json({ message: 'No autorizado' });
    }

    const { personId, planteles } = req.body;
    if (!personId) {
      return res.status(400).json({ message: 'personId es requerido' });
    }
    if (!Array.isArray(planteles)) {
      return res.status(400).json({ message: 'planteles debe ser un array' });
    }

    // Delete existing entries for this person
    await PersonPlantel.destroy({
      where: { personId },
      transaction: t,
    });

    // Insert new entries with order
    for (let i = 0; i < planteles.length; i++) {
      const p = planteles[i];
      // Skip the system plantel (id -1) — it's virtual, stored as isSystem=true with a null plantelId
      if (p.plantelId === -1 || p.isSystem) {
        await PersonPlantel.create({
          personId,
          plantelId: null as any,
          order: i,
          isSystem: true,
        }, { transaction: t });
      } else {
        await PersonPlantel.create({
          personId,
          plantelId: p.plantelId,
          order: i,
          isSystem: false,
        }, { transaction: t });
      }
    }

    await t.commit();
    return res.json({ saved: planteles.length });
  } catch (error: any) {
    await t.rollback();
    console.error('[savePersonPlanteles] Error:', error);
    return res.status(500).json({ message: error.message || 'Error al guardar planteles' });
  }
};

/**
 * Save the group subject name for a student's grade.
 * Updates all HistoricalGrade records for (personId, gradeId) with the new subjectName.
 * Body: { personId, gradeId, subjectName }
 */
export const saveGroupSubjectName = async (req: Request, res: Response) => {
  try {
    const sessionUser = (req.session as any)?.user;
    if (!sessionUser) {
      return res.status(401).json({ message: 'No autorizado' });
    }

    const { personId, gradeId, subjectName } = req.body;
    if (!personId || !gradeId) {
      return res.status(400).json({ message: 'personId y gradeId son requeridos' });
    }

    const [updated] = await HistoricalGrade.update(
      { subjectName: subjectName || null },
      { where: { personId, gradeId } }
    );

    return res.json({ updated });
  } catch (error: any) {
    console.error('[saveGroupSubjectName] Error:', error);
    return res.status(500).json({ message: error.message || 'Error al guardar nombre de materia' });
  }
};
