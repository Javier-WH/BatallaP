import { Request, Response } from 'express';
import { Op, fn, col, literal, QueryTypes } from 'sequelize';
import sequelize from '@/config/database';
import SchoolPeriod from '@/models/SchoolPeriod';
import Inscription from '@/models/Inscription';
import Matriculation from '@/models/Matriculation';
import Term from '@/models/Term';
import TeacherAssignment from '@/models/TeacherAssignment';
import PeriodGradeSubject from '@/models/PeriodGradeSubject';
import PeriodGrade from '@/models/PeriodGrade';
import PeriodGradeSection from '@/models/PeriodGradeSection';
import Grade from '@/models/Grade';
import Section from '@/models/Section';
import Person from '@/models/Person';
import Subject from '@/models/Subject';
import EvaluationPlan from '@/models/EvaluationPlan';
import Qualification from '@/models/Qualification';
import ThematicComponent from '@/models/ThematicComponent';
import ThematicContent from '@/models/ThematicContent';
import ExpectedLearningContent from '@/models/ExpectedLearningContent';
import GradeChangeLog from '@/models/GradeChangeLog';
import Setting from '@/models/Setting';
import User from '@/models/User';
import Role from '@/models/Role';
import StudentGuardian from '@/models/StudentGuardian';
import InscriptionSubject from '@/models/InscriptionSubject';
import PendingSubject from '@/models/PendingSubject';
import PendingSubjectEncounter from '@/models/PendingSubjectEncounter';
import { PeriodClosureService } from '@/services/periodClosureService';
import { resolveActiveGroupSubjectIds } from '@/services/subjectGroupService';

interface TeacherAssignmentWithRelations extends TeacherAssignment {
  teacher?: Person;
  section?: Section;
  periodGradeSubject?: PeriodGradeSubject & {
    periodGrade?: PeriodGrade & { grade?: Grade };
    subject?: Subject;
  };
}

const assignmentKey = (pgsId: number, sectionId: number) => `${pgsId}:${sectionId}`;

type AcademicSnapshot =
  | { period: null }
  | {
      period: { id: number; name: string; period: string };
      students: { total: number; matriculated: number; pending: number };
      lapses: {
        total: number;
        blocked: number;
        terms: { id: number; name: string; order: number; isBlocked: boolean; isActive: boolean; openDate?: Date | null; closeDate?: Date | null }[];
      };
      council: {
        checklist: { total: number; done: number };
        blockedTerms: number;
        totalTerms: number;
      };
      teachers: {
        totalAssignments: number;
        activeTeachers: number;
        registeredTeachers: number;
        withoutAssignments: number;
        withoutPlans: number;
        withoutGrades: number;
        sampleWithoutPlans: AssignmentInsight[];
        sampleWithoutGrades: AssignmentInsight[];
        byGrade: GradeProgress[];
        byGradeContent: ContentGradeProgress[];
      };
    };

interface AssignmentInsight {
  teacher: string;
  subject: string;
  grade: string;
  section: string;
}

interface SectionDetail {
  sectionId: number;
  sectionName: string;
  sectionColor: string;
  teacherName: string;
  hasPlan: boolean;
  hasGrades: boolean;
  planPct: number;
  gradesPct: number;
  disabled?: boolean;
}

interface SubjectProgress {
  subjectId: number;
  subjectName: string;
  subjectIcon: string | null;
  subjectColor: string | null;
  subjectAbbreviation: string | null;
  order: number;
  totalSections: number;
  withPlan: number;
  withoutPlan: number;
  withGrades: number;
  withoutGrades: number;
  sections: SectionDetail[];
}

interface GradeProgress {
  gradeId: number;
  gradeName: string;
  gradeColor: string | null;
  gradeOrder: number;
  subjects: SubjectProgress[];
}

interface ContentSubjectProgress {
  subjectId: number;
  subjectName: string;
  subjectIcon: string | null;
  subjectColor: string | null;
  subjectAbbreviation: string | null;
  order: number;
  hasContent: boolean;
  /** What each pending teacher still lacks (empty when the subject is complete). */
  missing: ContentMissing[];
}

/**
 * Why a subject's content is not complete:
 *  - no_teacher: nobody is assigned to it
 *  - no_content: the teacher has not created any component
 *  - no_contents: components exist but none has contents
 *  - no_learnings: contents exist but none has expected learnings linked
 * `count` = components / contents involved (0 when it does not apply).
 */
interface ContentMissing {
  teacher: string | null;
  code: 'no_teacher' | 'no_content' | 'no_contents' | 'no_learnings';
  count: number;
}

interface ContentGradeProgress {
  gradeId: number;
  gradeName: string;
  gradeColor: string | null;
  gradeOrder: number;
  subjects: ContentSubjectProgress[];
}

const buildAcademicSnapshot = async (schoolPeriodId?: number, isPrivileged = false): Promise<AcademicSnapshot> => {
  // Serve an explicit period (header selector lets users view past periods),
  // falling back to the active period.
  const viewPeriod = Number.isFinite(schoolPeriodId)
    ? await SchoolPeriod.findByPk(schoolPeriodId)
    : await SchoolPeriod.findOne({ where: { status: 'activo' } });

  if (!viewPeriod) {
    return { period: null };
  }

  const [uniqueStudentsRows, matriculatedCount, pendingMatriculations, registeredTeachers, teachersWithoutAssignmentsRows, terms] = await Promise.all([
    // total students = distinct persons in the period (inscriptions ∪ matriculations)
    // — pending matriculations are already "inscritos" awaiting section assignment
    sequelize.query(
      `SELECT COUNT(DISTINCT personId) AS \`cnt\` FROM (
         SELECT i.personId FROM inscriptions i
         LEFT JOIN matriculations m ON m.inscriptionId = i.id
         WHERE i.schoolPeriodId = :spId
           ${isPrivileged ? '' : 'AND m.hiddenFromControlEstudios = false'}
         UNION
         SELECT m2.personId FROM matriculations m2
         WHERE m2.schoolPeriodId = :spId
           ${isPrivileged ? '' : 'AND m2.hiddenFromControlEstudios = false'}
       ) AS t`,
      { replacements: { spId: viewPeriod.id }, type: QueryTypes.SELECT }
    ),
    // matriculated = completed matriculations (each is a distinct student)
    Matriculation.count({
      where: { schoolPeriodId: viewPeriod.id, status: 'completed', ...(isPrivileged ? {} : { hiddenFromControlEstudios: false }) }
    }),
    Matriculation.count({ where: { schoolPeriodId: viewPeriod.id, status: 'pending', ...(isPrivileged ? {} : { hiddenFromControlEstudios: false }) } }),
    // all registered teachers (Person with role Profesor, global)
    Person.count({
      include: [{ model: Role, as: 'roles', where: { name: 'Profesor' }, through: { attributes: [] } }],
    }),
    // teachers without assignments in this period — NOT EXISTS (assignments in
    // other periods must not mark the teacher as unassigned)
    sequelize.query(
      `SELECT COUNT(*) AS \`cnt\` FROM people p
         INNER JOIN person_roles pr ON pr.personId = p.id
         INNER JOIN roles r ON r.id = pr.roleId AND r.name = 'Profesor'
         WHERE NOT EXISTS (
           SELECT 1 FROM teacher_assignments ta
           JOIN period_grade_subjects pgs ON pgs.id = ta.periodGradeSubjectId
           JOIN period_grades pg ON pg.id = pgs.periodGradeId
           WHERE ta.teacherId = p.id AND pg.schoolPeriodId = :spId
         )`,
      { replacements: { spId: viewPeriod.id }, type: QueryTypes.SELECT }
    ),
    Term.findAll({
      where: { schoolPeriodId: viewPeriod.id },
      order: [['order', 'ASC']],
      attributes: ['id', 'name', 'order', 'isBlocked', 'isActive', 'openDate', 'closeDate']
    })
  ]);

  const closureStatus = await PeriodClosureService.getStatus(viewPeriod.id);

  const assignments = (await TeacherAssignment.findAll({
    include: [
      {
        model: PeriodGradeSubject,
        as: 'periodGradeSubject',
        required: true,
        include: [
          {
            model: PeriodGrade,
            as: 'periodGrade',
            required: true,
            where: { schoolPeriodId: viewPeriod.id },
            attributes: ['id', 'schoolPeriodId', 'gradeId', 'color'],
            include: [{ model: Grade, as: 'grade', attributes: ['id', 'name', 'order'] }]
          },
          { model: Subject, as: 'subject', attributes: ['id', 'name', 'icon', 'color', 'abbreviation'] }
        ]
      },
      { model: Section, as: 'section', attributes: ['id', 'name'] },
      { model: Person, as: 'teacher', attributes: ['id', 'firstName', 'lastName'] }
    ]
  })) as TeacherAssignmentWithRelations[];

  const termIds = terms.map(term => term.id);

  // For the dashboard summary cards (plans, grades, content), only consider the active term
  const activeTerm = terms.find(t => t.isActive);
  const activeTermId = activeTerm?.id ?? null;

  const teachersWithoutAssignments = Number((teachersWithoutAssignmentsRows as Array<{ cnt: number | string }>)?.[0]?.cnt ?? 0);
  const periodGradeSubjectIds = assignments.map(a => a.periodGradeSubjectId);
  const sectionIds = assignments.map(a => a.sectionId);

  if (periodGradeSubjectIds.length === 0 || sectionIds.length === 0) {
    return {
      period: { id: viewPeriod.id, name: viewPeriod.name, period: viewPeriod.period },
      students: {
        matriculated: matriculatedCount,
        pending: pendingMatriculations,
        total: Number((uniqueStudentsRows as Array<{ cnt: number | string }>)?.[0]?.cnt ?? 0)
      },
      lapses: {
        total: terms.length,
        blocked: terms.filter(term => term.isBlocked).length,
        terms
      },
      council: {
        checklist: closureStatus.checklist,
        blockedTerms: closureStatus.blockedTerms,
        totalTerms: closureStatus.totalTerms
      },
      teachers: {
        totalAssignments: assignments.length,
        activeTeachers: new Set(assignments.map(a => a.teacherId)).size,
        registeredTeachers,
        withoutAssignments: teachersWithoutAssignments,
        withoutPlans: 0,
        withoutGrades: 0,
        sampleWithoutPlans: [],
        sampleWithoutGrades: [],
        byGrade: [],
        byGradeContent: []
      }
    };
  }

  const [evaluationPlanCountsRaw, qualificationCountsRaw, enrolledCountsRaw] = await Promise.all([
    EvaluationPlan.findAll({
      attributes: [
        'periodGradeSubjectId',
        'sectionId',
        [fn('COUNT', literal('*')), 'planCount'],
        [fn('SUM', col('percentage')), 'planWeightSum'],
        [fn('COUNT', fn('DISTINCT', col('termId'))), 'planTermCount']
      ],
      where: {
        periodGradeSubjectId: { [Op.in]: periodGradeSubjectIds },
        sectionId: { [Op.in]: sectionIds },
        ...(activeTermId ? { termId: activeTermId } : {})
      },
      group: ['periodGradeSubjectId', 'sectionId'],
      raw: true
    }),
    Qualification.findAll({
      attributes: [
        [col('evaluationPlan.periodGradeSubjectId'), 'periodGradeSubjectId'],
        [col('evaluationPlan.sectionId'), 'sectionId'],
        [fn('COUNT', literal('*')), 'qualificationCount']
      ],
      include: [
        {
          model: EvaluationPlan,
          as: 'evaluationPlan',
          attributes: [],
          required: true,
          where: activeTermId ? { termId: activeTermId } : {}
        }
      ],
      group: ['evaluationPlan.periodGradeSubjectId', 'evaluationPlan.sectionId'],
      raw: true
    }),
    // Enrolled (non-withdrawn) students per subject + current section — the
    // denominator for grade coverage: each enrolled student is expected to
    // receive one qualification per evaluation plan.
    // Sections are shared across grades (A, B, U...) and so are subjects, so the
    // count must be per grade too or every year's students pile up in one denominator.
    // Subjects flagged "no cursada" (repeaters who already passed them) expect no grades.
    InscriptionSubject.findAll({
      attributes: [
        'subjectId',
        [col('inscription.gradeId'), 'gradeId'],
        [col('inscription.sectionId'), 'sectionId'],
        [fn('COUNT', literal('*')), 'studentCount']
      ],
      where: { notTaken: false },
      include: [
        {
          model: Inscription,
          as: 'inscription',
          attributes: [],
          required: true,
          where: { schoolPeriodId: viewPeriod.id, withdrawnAt: null }
        }
      ],
      group: ['InscriptionSubject.subjectId', 'inscription.gradeId', 'inscription.sectionId'],
      raw: true
    })
  ]);
  const evaluationPlanCounts = evaluationPlanCountsRaw as unknown as {
    periodGradeSubjectId: number;
    sectionId: number;
    planCount: number;
    planWeightSum: number | string | null;
    planTermCount: number;
  }[];
  const qualificationCounts = qualificationCountsRaw as unknown as {
    periodGradeSubjectId: number;
    sectionId: number;
    qualificationCount: number;
  }[];
  const enrolledCounts = enrolledCountsRaw as unknown as {
    subjectId: number;
    gradeId: number;
    sectionId: number;
    studentCount: number;
  }[];

  const planMap = new Map<string, { planCount: number; planWeightSum: number; planTermCount: number }>();
  evaluationPlanCounts.forEach(record => {
    const key = assignmentKey(record.periodGradeSubjectId, record.sectionId);
    planMap.set(key, {
      planCount: Number(record.planCount) || 0,
      planWeightSum: Number(record.planWeightSum) || 0,
      planTermCount: Math.max(1, Number(record.planTermCount) || 0)
    });
  });

  const enrolledMap = new Map<string, number>();
  enrolledCounts.forEach(record => {
    enrolledMap.set(`${record.gradeId}:${record.subjectId}:${record.sectionId}`, Number(record.studentCount) || 0);
  });

  // Group subjects (one per group per term): every student holds a row for each subject of the group
  // but takes only ONE per lapso, so the expected grades count only the students who chose that subject.
  const groupRows = await InscriptionSubject.findAll({
    attributes: ['inscriptionId', 'subjectId'],
    where: { notTaken: false },
    include: [
      { model: Inscription, as: 'inscription', attributes: ['gradeId', 'sectionId'], required: true, where: { schoolPeriodId: viewPeriod.id, withdrawnAt: null } },
      { model: Subject, as: 'subject', attributes: ['subjectGroupId'], required: true, where: { subjectGroupId: { [Op.ne]: null } } },
    ],
    raw: true,
  }) as unknown as Record<string, any>[];
  if (groupRows.length > 0) {
    const inscriptionsByGroup = new Map<number, Set<number>>();
    groupRows.forEach(r => {
      const groupId = Number(r['subject.subjectGroupId']);
      if (!inscriptionsByGroup.has(groupId)) inscriptionsByGroup.set(groupId, new Set());
      inscriptionsByGroup.get(groupId)!.add(Number(r.inscriptionId));
    });
    const activeSubjectOf = new Map<number, Map<number, number>>();
    for (const [groupId, ids] of inscriptionsByGroup) {
      activeSubjectOf.set(groupId, await resolveActiveGroupSubjectIds([...ids], groupId, activeTermId));
    }
    const groupCounts = new Map<string, number>();
    groupRows.forEach(r => {
      const key = `${r['inscription.gradeId']}:${r.subjectId}:${r['inscription.sectionId']}`;
      if (!groupCounts.has(key)) groupCounts.set(key, 0);
      if (activeSubjectOf.get(Number(r['subject.subjectGroupId']))?.get(Number(r.inscriptionId)) === Number(r.subjectId)) {
        groupCounts.set(key, groupCounts.get(key)! + 1);
      }
    });
    groupCounts.forEach((count, key) => enrolledMap.set(key, count));
  }

  const qualificationMap = new Map<string, number>();
  qualificationCounts.forEach(record => {
    const key = assignmentKey(record.periodGradeSubjectId, record.sectionId);
    qualificationMap.set(key, record.qualificationCount);
  });

  // ── Materia Pendiente: check completion via PendingSubject + encounters ──
  // Rules for a MP subject (assignment in the "MATERIA PENDIENTE" section):
  //   1. No students enrolled in MP for that subject+grade → disabled (not counted)
  //   2. Plan progress → the MP encounters already have dates assigned
  //   3. Grades progress → all students approved (aprobada/convalidada), OR
  //      all encounters exhausted AND all students presented
  //      (even if nobody approved — they ran out of chances)
  //   4. Otherwise → incomplete (still in progress)
  // Key: must group by subjectId + gradeId, because the same subject (e.g. Inglés)
  // can have pending subjects in different grades (3rd year MP vs 4th year MP).
  const mpSection = await Section.findOne({ where: { isMateriaPendiente: true } });
  const mpSectionId = mpSection?.id ?? null;
  // Map: `${subjectId}:${gradeId}` → { hasStudents, allApproved, allDone, hasEncounterDates }
  const mpCompletionMap = new Map<string, { hasStudents: boolean; allApproved: boolean; allDone: boolean; hasEncounterDates: boolean }>();
  if (mpSectionId) {
    const mpAssignments = assignments.filter(a => a.sectionId === mpSectionId);
    // Collect (subjectId, gradeId) pairs from the assignments
    const mpPairs = new Set<string>();
    mpAssignments.forEach(a => {
      const subjId = a.periodGradeSubject?.subjectId;
      const gradeId = a.periodGradeSubject?.periodGrade?.gradeId;
      if (subjId && gradeId) mpPairs.add(`${subjId}:${gradeId}`);
    });
    const mpSubjectIds = [...new Set([...mpPairs].map(p => Number(p.split(':')[0])))];

    if (mpSubjectIds.length > 0) {
      // Get max encounters setting
      const maxEncSetting = await Setting.findOne({ where: { key: 'pending_subject_max_encounters' } });
      const maxEnc = maxEncSetting && Number.isFinite(parseInt(maxEncSetting.value, 10))
        ? Math.max(1, parseInt(maxEncSetting.value, 10)) : 4;
      // Locked encounter numbers don't require a date
      const lockedEncSetting = await Setting.findOne({ where: { key: 'pending_subject_locked_encounters' } });
      const lockedEncounters = (lockedEncSetting?.value || '')
        .split(',')
        .map(s => parseInt(s.trim(), 10))
        .filter(n => Number.isFinite(n));

      // Fetch all PendingSubjects for these subjects, with their encounters + inscription (for gradeId)
      // Only count records whose inscription belongs to the VIEWED period —
      // resolved/pending rows from other periods must not affect progress.
      const mpRecords = await PendingSubject.findAll({
        where: { subjectId: { [Op.in]: mpSubjectIds } },
        include: [
          { model: PendingSubjectEncounter, as: 'encounters' },
          { model: Inscription, as: 'inscription', attributes: ['gradeId', 'schoolPeriodId'] },
        ],
      }) as any[];

      // Group by subjectId + gradeId (from the inscription)
      const byPair = new Map<string, any[]>();
      mpRecords.forEach(ps => {
        if (ps.inscription?.schoolPeriodId !== viewPeriod.id) return;
        const gradeId = ps.inscription?.gradeId;
        if (gradeId == null) return;
        const pairKey = `${ps.subjectId}:${gradeId}`;
        const arr = byPair.get(pairKey) || [];
        arr.push(ps);
        byPair.set(pairKey, arr);
      });

      for (const [pairKey, psList] of byPair.entries()) {
        const allApproved = psList.every(ps => ps.status === 'aprobada' || ps.status === 'convalidada');
        // A student "presented all encounters" if their last scored encounter is #maxEnc
        // (i.e., they went through all chances without approving)
        const allDone = psList.every(ps => {
          if (ps.status === 'aprobada' || ps.status === 'convalidada') return true;
          const encs = (ps.encounters || []).sort((a: any, b: any) => a.encounterNumber - b.encounterNumber);
          const lastScored = [...encs].reverse().find((e: any) => e.score !== null || e.isAbsent);
          return lastScored && lastScored.encounterNumber >= maxEnc;
        });
        // Plan progress for MP = the encounters have dates assigned.
        // Every student's non-locked encounters must exist and be dated.
        const hasEncounterDates = psList.every(ps => {
          const encs = (ps.encounters || []).filter((e: any) => !lockedEncounters.includes(e.encounterNumber));
          return encs.length > 0 && encs.every((e: any) => e.date != null);
        });
        mpCompletionMap.set(pairKey, { hasStudents: true, allApproved, allDone, hasEncounterDates });
      }
    }
  }

  const assignmentsWithoutPlan: AssignmentInsight[] = [];
  const assignmentsWithoutGrades: AssignmentInsight[] = [];

  assignments.forEach(assignment => {
    const key = assignmentKey(assignment.periodGradeSubjectId, assignment.sectionId);
    const baseInfo: AssignmentInsight = {
      teacher: assignment.teacher ? `${assignment.teacher.firstName} ${assignment.teacher.lastName}` : 'Sin asignar',
      subject: assignment.periodGradeSubject?.subject?.name || 'Materia',
      grade: assignment.periodGradeSubject?.periodGrade?.grade?.name || 'Grado',
      section: assignment.section?.name || '—'
    };

    // For Materia Pendiente section, use PendingSubject + encounters logic
    const isMP = mpSectionId && assignment.sectionId === mpSectionId;
    const subjectId = assignment.periodGradeSubject?.subjectId;
    const gradeId = assignment.periodGradeSubject?.periodGrade?.gradeId;
    const mpKey = isMP && subjectId != null && gradeId != null ? `${subjectId}:${gradeId}` : null;
    const mpData = mpKey ? mpCompletionMap.get(mpKey) : null;

    // MP with no students → disabled, skip from "without plan/grades" lists
    const mpDisabled = isMP && !(mpData && mpData.hasStudents);

    if (!mpDisabled) {
      const hasPlan = isMP ? (mpData ? mpData.hasEncounterDates : !!planMap.get(key)) : !!planMap.get(key);
      const hasGrades = isMP
        ? (mpData ? (mpData.hasStudents && (mpData.allApproved || mpData.allDone)) : false)
        : !!qualificationMap.get(key);

      if (!hasPlan) {
        assignmentsWithoutPlan.push(baseInfo);
      }

      if (!hasGrades) {
        assignmentsWithoutGrades.push(baseInfo);
      }
    }
  });

  // Fetch section colors from PeriodGradeSection for all periodGradeId + sectionId pairs
  const periodGradeIds = [...new Set(assignments.map(a => a.periodGradeSubject?.periodGradeId).filter(Boolean) as number[])];
  const sectionColorMap = new Map<string, string>();
  if (periodGradeIds.length > 0) {
    const pgsRecords = await PeriodGradeSection.findAll({
      where: { periodGradeId: { [Op.in]: periodGradeIds } },
      attributes: ['periodGradeId', 'sectionId', 'color'],
    });
    pgsRecords.forEach(r => {
      sectionColorMap.set(`${r.periodGradeId}:${r.sectionId}`, r.color);
    });
  }

  // Build byGrade structure: group assignments by grade → subject → sections
  const gradeMap = new Map<number, { gradeName: string; gradeColor: string | null; gradeOrder: number; subjects: Map<number, SubjectProgress> }>();

  assignments.forEach(assignment => {
    const periodGrade = assignment.periodGradeSubject?.periodGrade;
    const grade = periodGrade?.grade;
    const subject = assignment.periodGradeSubject?.subject;
    const pgsOrder = assignment.periodGradeSubject?.order ?? Number.MAX_SAFE_INTEGER;
    if (!grade || !subject) return;

    if (!gradeMap.has(grade.id)) {
      gradeMap.set(grade.id, {
        gradeName: grade.name,
        gradeColor: periodGrade?.color ?? null,
        gradeOrder: grade.order ?? Number.MAX_SAFE_INTEGER,
        subjects: new Map(),
      });
    }
    const gradeEntry = gradeMap.get(grade.id)!;

    if (!gradeEntry.subjects.has(subject.id)) {
      gradeEntry.subjects.set(subject.id, {
        subjectId: subject.id,
        subjectName: subject.name,
        subjectIcon: subject.icon ?? null,
        subjectColor: subject.color ?? null,
        subjectAbbreviation: subject.abbreviation ?? null,
        order: pgsOrder,
        totalSections: 0,
        withPlan: 0,
        withoutPlan: 0,
        withGrades: 0,
        withoutGrades: 0,
        sections: [],
      });
    }
    const subjProgress = gradeEntry.subjects.get(subject.id)!;

    const key = assignmentKey(assignment.periodGradeSubjectId, assignment.sectionId);
    const planInfo = planMap.get(key);
    const planCount = planInfo?.planCount ?? 0;
    const qualCount = Number(qualificationMap.get(key) ?? 0);
    let hasPlan = planCount > 0;
    let hasGrades = qualCount > 0;

    // Plan coverage: plans carry weight percentages that must sum ≤ 100 per
    // term, so the per-term average of the summed weight is the coverage %.
    let planPct = hasPlan
      ? Math.min(100, Math.round(planInfo!.planWeightSum / planInfo!.planTermCount))
      : 0;
    // Grades coverage: loaded qualifications over the expected matrix
    // (plans × enrolled, non-withdrawn students).
    const enrolledCount = enrolledMap.get(`${periodGrade?.gradeId}:${subject.id}:${assignment.sectionId}`) ?? 0;
    const expectedGrades = planCount * enrolledCount;
    let gradesPct = expectedGrades > 0
      ? Math.min(100, Math.round((qualCount * 100) / expectedGrades))
      : 0;

    // For Materia Pendiente section, use PendingSubject + encounters logic
    let mpDisabled = false;
    if (mpSectionId && assignment.sectionId === mpSectionId) {
      const gradeId = assignment.periodGradeSubject?.periodGrade?.gradeId;
      const mpKey = gradeId != null ? `${subject.id}:${gradeId}` : null;
      const mpData = mpKey ? mpCompletionMap.get(mpKey) : null;
      if (mpData && mpData.hasStudents) {
        hasPlan = mpData.hasEncounterDates;
        hasGrades = mpData.allApproved || mpData.allDone;
      } else {
        // No students enrolled in MP for this subject+grade → disabled
        mpDisabled = true;
        hasPlan = false;
        hasGrades = false;
      }
      planPct = hasPlan ? 100 : 0;
      gradesPct = hasGrades ? 100 : 0;
    }
    const teacherName = assignment.teacher
      ? `${assignment.teacher.firstName} ${assignment.teacher.lastName}`
      : 'Sin asignar';
    const sectionName = assignment.section?.name || '—';
    const sectionId = assignment.sectionId;
    const sectionColor = sectionColorMap.get(`${periodGrade?.id}:${sectionId}`) || '#cccccc';

    // Disabled sections (MP with no students) don't count in totals
    if (!mpDisabled) {
      subjProgress.totalSections += 1;
      if (hasPlan) subjProgress.withPlan += 1; else subjProgress.withoutPlan += 1;
      if (hasGrades) subjProgress.withGrades += 1; else subjProgress.withoutGrades += 1;
    }
    subjProgress.sections.push({ sectionId, sectionName, sectionColor, teacherName, hasPlan, hasGrades, planPct, gradesPct, disabled: mpDisabled });
  });

  // Convert maps to sorted arrays: grades by Grade.order, sections alphabetically
  const byGrade: GradeProgress[] = Array.from(gradeMap.entries())
    .map(([gradeId, entry]) => ({
      gradeId,
      gradeName: entry.gradeName,
      gradeColor: entry.gradeColor,
      gradeOrder: entry.gradeOrder,
      subjects: Array.from(entry.subjects.values())
        .map(s => ({
          ...s,
          sections: s.sections.sort((a, b) => a.sectionName.localeCompare(b.sectionName, 'es')),
        }))
        .sort((a, b) => a.order - b.order),
    }))
    .sort((a, b) => a.gradeOrder - b.gradeOrder);

  // ===== Content progress: check which pgsIds have the full chain Component → Content → Learning =====
  const pgsIdsInPeriod = [...new Set(assignments.map(a => a.periodGradeSubject?.id).filter(Boolean) as number[])];

  // Content is per teacher: a subject/year is complete only when every teacher
  // assigned to it has built their own chain.
  const pgsWithContent = new Set<number>();
  const contentMissingByPgs = new Map<number, ContentMissing[]>();
  if (pgsIdsInPeriod.length > 0) {
    // Everything each teacher has built (components → contents → learnings), so a
    // pending subject can say exactly which piece is missing.
    const components = await ThematicComponent.findAll({
      attributes: ['id', 'periodGradeSubjectId', 'teacherId'],
      where: {
        periodGradeSubjectId: { [Op.in]: pgsIdsInPeriod },
        ...(activeTermId ? { termId: activeTermId } : {})
      },
      include: [{
        association: 'contents',
        attributes: ['id'],
        required: false,
        include: [{
          association: 'learnings',
          attributes: ['id'],
          required: false,
          through: { attributes: [] },
        }],
      }],
    });
    const statsByTeacher = new Map<string, { components: number; contents: number; withLearnings: number }>();
    for (const comp of components as any[]) {
      const key = `${comp.periodGradeSubjectId}:${comp.teacherId}`;
      const stats = statsByTeacher.get(key) ?? { components: 0, contents: 0, withLearnings: 0 };
      stats.components += 1;
      for (const content of comp.contents ?? []) {
        stats.contents += 1;
        if ((content.learnings ?? []).length > 0) stats.withLearnings += 1;
      }
      statsByTeacher.set(key, stats);
    }
    const teachersByPgs = new Map<number, Map<number, string>>();
    assignments.forEach(a => {
      if (!a.periodGradeSubjectId || !a.teacherId) return;
      if (!teachersByPgs.has(a.periodGradeSubjectId)) teachersByPgs.set(a.periodGradeSubjectId, new Map());
      teachersByPgs.get(a.periodGradeSubjectId)!.set(
        a.teacherId,
        a.teacher ? `${a.teacher.firstName} ${a.teacher.lastName}` : 'Profesor sin nombre',
      );
    });
    for (const pgsId of pgsIdsInPeriod) {
      const teachers = teachersByPgs.get(pgsId);
      if (!teachers || teachers.size === 0) {
        contentMissingByPgs.set(pgsId, [{ teacher: null, code: 'no_teacher', count: 0 }]);
        continue;
      }
      const missing: ContentMissing[] = [];
      teachers.forEach((name, teacherId) => {
        const stats = statsByTeacher.get(`${pgsId}:${teacherId}`);
        if (stats && stats.withLearnings > 0) return;
        if (!stats) missing.push({ teacher: name, code: 'no_content', count: 0 });
        else if (stats.contents === 0) missing.push({ teacher: name, code: 'no_contents', count: stats.components });
        else missing.push({ teacher: name, code: 'no_learnings', count: stats.contents });
      });
      if (missing.length === 0) pgsWithContent.add(pgsId);
      else contentMissingByPgs.set(pgsId, missing);
    }
  }

  // Build pgsId → grade/subject info map from assignments
  const pgsInfoMap = new Map<number, {
    gradeId: number; gradeName: string; gradeColor: string | null; gradeOrder: number;
    subjectId: number; subjectName: string; subjectIcon: string | null;
    subjectColor: string | null; subjectAbbreviation: string | null; order: number;
  }>();
  assignments.forEach(a => {
    const pgs = a.periodGradeSubject;
    const grade = pgs?.periodGrade?.grade;
    const subject = pgs?.subject;
    if (!grade || !subject || !pgs?.id || pgsInfoMap.has(pgs.id)) return;
    pgsInfoMap.set(pgs.id, {
      gradeId: grade.id,
      gradeName: grade.name,
      gradeColor: pgs.periodGrade?.color ?? null,
      gradeOrder: grade.order ?? Number.MAX_SAFE_INTEGER,
      subjectId: subject.id,
      subjectName: subject.name,
      subjectIcon: subject.icon ?? null,
      subjectColor: subject.color ?? null,
      subjectAbbreviation: subject.abbreviation ?? null,
      order: a.periodGradeSubject?.order ?? Number.MAX_SAFE_INTEGER,
    });
  });

  // Group by grade
  const contentGradeMap = new Map<number, ContentGradeProgress>();
  pgsInfoMap.forEach((info, pgsId) => {
    if (!contentGradeMap.has(info.gradeId)) {
      contentGradeMap.set(info.gradeId, {
        gradeId: info.gradeId,
        gradeName: info.gradeName,
        gradeColor: info.gradeColor,
        gradeOrder: info.gradeOrder,
        subjects: [],
      });
    }
    contentGradeMap.get(info.gradeId)!.subjects.push({
      subjectId: info.subjectId,
      subjectName: info.subjectName,
      subjectIcon: info.subjectIcon,
      subjectColor: info.subjectColor,
      subjectAbbreviation: info.subjectAbbreviation,
      order: info.order,
      hasContent: pgsWithContent.has(pgsId),
      missing: contentMissingByPgs.get(pgsId) ?? [],
    });
  });

  const byGradeContent: ContentGradeProgress[] = Array.from(contentGradeMap.values())
    .map(g => ({
      ...g,
      subjects: g.subjects.sort((a, b) => a.order - b.order),
    }))
    .sort((a, b) => a.gradeOrder - b.gradeOrder);

  return {
    period: { id: viewPeriod.id, name: viewPeriod.name, period: viewPeriod.period },
    students: {
      matriculated: matriculatedCount,
      pending: pendingMatriculations,
      total: Number((uniqueStudentsRows as Array<{ cnt: number | string }>)?.[0]?.cnt ?? 0)
    },
    lapses: {
      total: terms.length,
      blocked: terms.filter(term => term.isBlocked).length,
      terms
    },
    council: {
      checklist: closureStatus.checklist,
      blockedTerms: closureStatus.blockedTerms,
      totalTerms: closureStatus.totalTerms
    },
    teachers: {
      totalAssignments: assignments.length,
      activeTeachers: new Set(assignments.map(a => a.teacherId)).size,
      registeredTeachers,
      withoutAssignments: teachersWithoutAssignments,
      withoutPlans: assignmentsWithoutPlan.length,
      withoutGrades: assignmentsWithoutGrades.length,
      sampleWithoutPlans: assignmentsWithoutPlan.slice(0, 6),
      sampleWithoutGrades: assignmentsWithoutGrades.slice(0, 6),
      byGrade,
      byGradeContent
    }
  };
};

/**
 * GET /api/dashboard/admin-stats
 *
 * Returns the aggregate metrics consumed by the Admin Dashboard
 * (`frontend/src/pages/admin/Dashboard.tsx`) WITHOUT downloading the full
 * inscriptions / matriculations / teachers lists.
 *
 * Replaces the previous flow that did 3 full-table downloads + in-memory
 * aggregation with SQL COUNT / GROUP BY queries. The response shape matches
 * exactly the `AdminOverviewData` interface the frontend already builds, so
 * the only change on the frontend is the data source.
 *
 * Query params:
 *  - schoolPeriodId (optional, defaults to the active period)
 */
export const getAdminDashboardStats = async (req: Request, res: Response) => {
  try {
    const userRoles: string[] = (req.session as any).user?.roles || [];
    const isPrivileged = userRoles.includes('Master') || userRoles.includes('Administrador');

    // Resolve target period: explicit param → active period.
    let schoolPeriodId: number | undefined;
    if (req.query.schoolPeriodId) {
      schoolPeriodId = Number(req.query.schoolPeriodId);
    } else {
      const active = await SchoolPeriod.findOne({ where: { status: 'activo' } });
      if (!active) {
        return res.json(null);
      }
      schoolPeriodId = active.id;
    }

    // Structure (PeriodGrade → Grade, Sections, Subjects) and grade catalog.
    // These are small and already needed for coverage analysis.
    const [structure, gradeCatalog] = await Promise.all([
      PeriodGrade.findAll({
        where: { schoolPeriodId },
        include: [
          { model: Grade, as: 'grade' },
          { model: Section, as: 'sections' },
          { model: Subject, as: 'subjects' },
        ],
      }),
      Grade.findAll({ order: [['order', 'ASC'], ['name', 'ASC']] }),
    ]);

    // Inscription counts and derived metrics via SQL.
    // Hidden students are excluded for non-privileged roles (mirrors getInscriptions)
    // inside each query below.
    const [
      uniqueStudents,
      matriculatedStudents,
      pendingMatriculations,
      studentsWithoutSection,
      studentsWithoutSubjects,
      activeTeachers,
      registeredTeachers,
      teachersWithoutAssignments,
      representativeCount,
    ] = await Promise.all([
      // total students = distinct persons in the period (inscriptions ∪ matriculations)
      // — pending matriculations are already "inscritos" awaiting section assignment
      sequelize.query(
        `SELECT COUNT(DISTINCT personId) AS \`cnt\` FROM (
           SELECT i.personId FROM inscriptions i
           LEFT JOIN matriculations m ON m.inscriptionId = i.id
           WHERE i.schoolPeriodId = :spId
             AND i.withdrawnAt IS NULL
             AND (m.id IS NULL OR m.status <> 'withdrawn')
             ${isPrivileged ? '' : 'AND m.hiddenFromControlEstudios = false'}
           UNION
           SELECT m2.personId FROM matriculations m2
           WHERE m2.schoolPeriodId = :spId
             AND m2.status <> 'withdrawn'
             ${isPrivileged ? '' : 'AND m2.hiddenFromControlEstudios = false'}
         ) AS t`,
        { replacements: { spId: schoolPeriodId }, type: QueryTypes.SELECT }
      ).then((r: any) => Number(r?.[0]?.cnt ?? 0)),
      // matriculated = completed matriculations (each is a distinct student)
      Matriculation.count({
        where: { schoolPeriodId, status: 'completed', ...(isPrivileged ? {} : { hiddenFromControlEstudios: false }) },
      }),
      // pending matriculations
      Matriculation.count({
        where: { schoolPeriodId, status: 'pending', ...(isPrivileged ? {} : { hiddenFromControlEstudios: false }) },
      }),
      // students without section = period students (inscriptions ∪ matriculations)
      // with no section-bearing inscription — pending matriculations count too
      sequelize.query(
        `SELECT COUNT(*) AS \`cnt\` FROM (
           SELECT i.personId FROM inscriptions i
           LEFT JOIN matriculations m ON m.inscriptionId = i.id
           WHERE i.schoolPeriodId = :spId
             AND i.withdrawnAt IS NULL
             AND (m.id IS NULL OR m.status <> 'withdrawn')
             ${isPrivileged ? '' : 'AND m.hiddenFromControlEstudios = false'}
           UNION
           SELECT m2.personId FROM matriculations m2
           WHERE m2.schoolPeriodId = :spId
             AND m2.status <> 'withdrawn'
             ${isPrivileged ? '' : 'AND m2.hiddenFromControlEstudios = false'}
         ) t
         WHERE NOT EXISTS (
           SELECT 1 FROM inscriptions i2
           WHERE i2.schoolPeriodId = :spId AND i2.personId = t.personId AND i2.sectionId IS NOT NULL AND i2.withdrawnAt IS NULL
         )`,
        { replacements: { spId: schoolPeriodId }, type: QueryTypes.SELECT }
      ).then((r: any) => Number(r?.[0]?.cnt ?? 0)),
      // students without subjects = students WITH a section whose inscriptions
      // have zero subjects — pending students lack subjects by definition
      sequelize.query(
        `SELECT COUNT(DISTINCT i.personId) AS \`cnt\`
           FROM inscriptions i
           LEFT JOIN matriculations m ON m.inscriptionId = i.id
           WHERE i.schoolPeriodId = :spId AND i.sectionId IS NOT NULL
             AND i.withdrawnAt IS NULL
             AND (m.id IS NULL OR m.status <> 'withdrawn')
             ${isPrivileged ? '' : 'AND m.hiddenFromControlEstudios = false'}
             AND NOT EXISTS (
               SELECT 1 FROM inscriptions i3
               JOIN inscription_subjects ins ON ins.inscriptionId = i3.id
               WHERE i3.schoolPeriodId = :spId AND i3.personId = i.personId AND i3.withdrawnAt IS NULL
             )`,
        { replacements: { spId: schoolPeriodId }, type: QueryTypes.SELECT }
      ).then((r: any) => Number(r?.[0]?.cnt ?? 0)),
      // teachers with at least one assignment in this period
      sequelize.query(
        `SELECT COUNT(DISTINCT ta.teacherId) AS \`cnt\`
           FROM teacher_assignments ta
           JOIN period_grade_subjects pgs ON pgs.id = ta.periodGradeSubjectId
           JOIN period_grades pg ON pg.id = pgs.periodGradeId
           WHERE pg.schoolPeriodId = :spId`,
        { replacements: { spId: schoolPeriodId }, type: QueryTypes.SELECT }
      ).then((r: any) => Number(r?.[0]?.cnt ?? 0)),
      // all registered teachers (Person with role Profesor, global)
      Person.count({
        include: [{ model: Role, as: 'roles', where: { name: 'Profesor' }, through: { attributes: [] } }],
      }),
      // teachers without assignments in this period — NOT EXISTS (assignments in
      // other periods must not mark the teacher as unassigned)
      sequelize.query(
        `SELECT COUNT(*) AS \`cnt\` FROM people p
           INNER JOIN person_roles pr ON pr.personId = p.id
           INNER JOIN roles r ON r.id = pr.roleId AND r.name = 'Profesor'
           WHERE NOT EXISTS (
             SELECT 1 FROM teacher_assignments ta
             JOIN period_grade_subjects pgs ON pgs.id = ta.periodGradeSubjectId
             JOIN period_grades pg ON pg.id = pgs.periodGradeId
             WHERE ta.teacherId = p.id AND pg.schoolPeriodId = :spId
           )`,
        { replacements: { spId: schoolPeriodId }, type: QueryTypes.SELECT }
      ).then((r: any) => Number(r?.[0]?.cnt ?? 0)),
      // distinct representatives (GuardianProfile) referenced by inscriptions
      // in this period with isRepresentative=true on StudentGuardian.
      StudentGuardian.count({
        distinct: true,
        col: 'guardianId',
        where: { isRepresentative: true },
        include: [{
          model: Person,
          as: 'student',
          required: true,
          include: [{
            model: Inscription,
            as: 'inscriptions',
            required: true,
            where: { schoolPeriodId, withdrawnAt: null },
          }],
        }],
      }),
    ]);

    // Coverage analysis (mirrors the in-memory logic exactly).
    const configuredGradeIds = new Set(
      structure.map((pg: any) => pg.grade?.id).filter((id: any): id is number => typeof id === 'number')
    );
    const totalGrades = gradeCatalog.length;
    const missingGrades = gradeCatalog
      .filter((g: any) => !configuredGradeIds.has(g.id))
      .map((g: any) => g.name);
    const gradesWithoutSections = structure
      .filter((pg: any) => pg.grade && (!pg.sections || pg.sections.length === 0))
      .map((pg: any) => pg.grade?.name ?? `ID ${pg.id}`);
    const gradesWithoutSubjects = structure
      .filter((pg: any) => pg.grade && (!pg.subjects || pg.subjects.length === 0))
      .map((pg: any) => pg.grade?.name ?? `ID ${pg.id}`);
    const coveragePercentage = totalGrades === 0 ? 0 : (configuredGradeIds.size / totalGrades) * 100;

    const alerts: string[] = [];
    if (missingGrades.length) alerts.push(`Faltan ${missingGrades.length} grados por configurar: ${missingGrades.join(', ')}`);
    if (gradesWithoutSections.length) alerts.push(`Hay ${gradesWithoutSections.length} grados sin secciones asignadas.`);
    if (gradesWithoutSubjects.length) alerts.push(`Hay ${gradesWithoutSubjects.length} grados sin materias configuradas.`);
    if (studentsWithoutSection > 0) alerts.push(`${studentsWithoutSection} estudiantes del período no tienen sección asignada.`);
    if (studentsWithoutSubjects > 0) alerts.push(`${studentsWithoutSubjects} estudiantes con sección no tienen materias asignadas.`);

    const period = await SchoolPeriod.findByPk(schoolPeriodId);

    return res.json({
      period,
      counts: {
        representatives: representativeCount,
        activeTeachers,
        registeredTeachers,
        teachersWithoutAssignments,
        studentsWithoutSection,
        studentsWithoutSubjects,
      },
      students: {
        total: uniqueStudents,
        matriculated: matriculatedStudents,
        pending: pendingMatriculations,
      },
      coverage: {
        percentage: Number(coveragePercentage.toFixed(1)),
        configuredGrades: configuredGradeIds.size,
        totalGrades,
        missingGrades,
        gradesWithoutSections,
        gradesWithoutSubjects,
      },
      alerts,
    });
  } catch (error) {
    console.error('[getAdminDashboardStats] Error:', error);
    return res.status(500).json({ message: 'Error obteniendo métricas del panel administrativo' });
  }
};

/**
 * GET /api/dashboard/admin-inconsistencies
 *
 * Drill-down behind the Admin Dashboard "Inconsistencias" card: the actual
 * students counted by studentsWithoutSection / studentsWithoutSubjects, so the
 * staff can see exactly who needs fixing. Person selection mirrors the COUNT
 * queries in getAdminDashboardStats (including the hiddenFromControlEstudios
 * filter for non-privileged roles).
 *
 * Query params:
 *  - schoolPeriodId (optional, defaults to the active period)
 */
export const getAdminInconsistencies = async (req: Request, res: Response) => {
  try {
    const userRoles: string[] = (req.session as any).user?.roles || [];
    const isPrivileged = userRoles.includes('Master') || userRoles.includes('Administrador');

    let schoolPeriodId: number | undefined;
    if (req.query.schoolPeriodId) {
      schoolPeriodId = Number(req.query.schoolPeriodId);
    } else {
      const active = await SchoolPeriod.findOne({ where: { status: 'activo' } });
      if (!active) {
        return res.json({ withoutSection: [], withoutSubjects: [] });
      }
      schoolPeriodId = active.id;
    }

    const hiddenFilter = isPrivileged ? '' : 'AND m.hiddenFromControlEstudios = false';

    const [withoutSectionRows, withoutSubjectsRows] = await Promise.all([
      // Same person set as studentsWithoutSection (no section-bearing inscription)
      sequelize.query<{ personId: number }>(
        `SELECT t.personId FROM (
           SELECT i.personId FROM inscriptions i
           LEFT JOIN matriculations m ON m.inscriptionId = i.id
           WHERE i.schoolPeriodId = :spId
             AND i.withdrawnAt IS NULL
             AND (m.id IS NULL OR m.status <> 'withdrawn')
             ${isPrivileged ? '' : 'AND m.hiddenFromControlEstudios = false'}
           UNION
           SELECT m2.personId FROM matriculations m2
           WHERE m2.schoolPeriodId = :spId
             AND m2.status <> 'withdrawn'
             ${isPrivileged ? '' : 'AND m2.hiddenFromControlEstudios = false'}
         ) t
         WHERE NOT EXISTS (
           SELECT 1 FROM inscriptions i2
           WHERE i2.schoolPeriodId = :spId AND i2.personId = t.personId AND i2.sectionId IS NOT NULL AND i2.withdrawnAt IS NULL
         )`,
        { replacements: { spId: schoolPeriodId }, type: QueryTypes.SELECT }
      ),
      // Same person set as studentsWithoutSubjects (has section, zero subjects)
      sequelize.query<{ personId: number }>(
        `SELECT DISTINCT i.personId
           FROM inscriptions i
           LEFT JOIN matriculations m ON m.inscriptionId = i.id
           WHERE i.schoolPeriodId = :spId AND i.sectionId IS NOT NULL
             AND i.withdrawnAt IS NULL
             AND (m.id IS NULL OR m.status <> 'withdrawn')
             ${hiddenFilter}
             AND NOT EXISTS (
               SELECT 1 FROM inscriptions i3
               JOIN inscription_subjects ins ON ins.inscriptionId = i3.id
               WHERE i3.schoolPeriodId = :spId AND i3.personId = i.personId AND i3.withdrawnAt IS NULL
             )`,
        { replacements: { spId: schoolPeriodId }, type: QueryTypes.SELECT }
      ),
    ]);

    const loadStudents = async (rows: { personId: number }[]) => {
      const ids = rows.map(r => r.personId);
      if (ids.length === 0) return [];
      const people = await Person.findAll({
        where: { id: ids },
        attributes: ['id', 'firstName', 'lastName', 'documentType', 'document'],
        include: [
          {
            model: Inscription, as: 'inscriptions', required: false, where: { schoolPeriodId },
            include: [
              { model: Grade, as: 'grade', attributes: ['id', 'name'] },
              { model: Section, as: 'section', attributes: ['id', 'name'] },
            ],
          },
          {
            model: Matriculation, as: 'matriculations', required: false, where: { schoolPeriodId },
            include: [
              { model: Grade, as: 'grade', attributes: ['id', 'name'] },
              { model: Section, as: 'section', attributes: ['id', 'name'] },
            ],
          },
        ],
        order: [['lastName', 'ASC'], ['firstName', 'ASC']],
      });
      return people.map(p => {
        const ins = (p as any).inscriptions?.[0];
        const mat = (p as any).matriculations?.[0];
        return {
          personId: p.id,
          firstName: p.firstName,
          lastName: p.lastName,
          documentType: p.documentType,
          document: p.document,
          gradeName: ins?.grade?.name ?? mat?.grade?.name ?? null,
          sectionName: ins?.section?.name ?? mat?.section?.name ?? null,
          matriculationStatus: mat?.status ?? null,
        };
      });
    };

    const [withoutSection, withoutSubjects] = await Promise.all([
      loadStudents(withoutSectionRows),
      loadStudents(withoutSubjectsRows),
    ]);

    return res.json({ withoutSection, withoutSubjects });
  } catch (error) {
    console.error('[getAdminInconsistencies] Error:', error);
    return res.status(500).json({ message: 'Error obteniendo el detalle de inconsistencias' });
  }
};

export const getControlPanelMetrics = async (req: Request, res: Response) => {
  try {
    const userRoles: string[] = (req.session as any).user?.roles || [];
    const isPrivileged = userRoles.includes('Master') || userRoles.includes('Administrador');
    const snapshot = await buildAcademicSnapshot(Number(req.query.schoolPeriodId) || undefined, isPrivileged);
    return res.json(snapshot);
  } catch (error) {
    console.error('Error fetching control panel metrics:', error);
    return res.status(500).json({ message: 'Error obteniendo métricas del panel de control' });
  }
};

// A user counts as "connected" when their session is valid (not expired) and the
// session row was touched recently — rolling sessions update `updatedAt` on every
// request, so activity within this window means the user is online right now.
const CONNECTED_WINDOW_MS = 15 * 60 * 1000;

interface ConnectedUser {
  id: number;
  username: string;
  name: string;
  roles: string[];
  lastActivity: string;
}

const getConnectedUsers = async (): Promise<ConnectedUser[]> => {
  const rows = (await sequelize.query(
    'SELECT data, updatedAt FROM sessions WHERE expires > NOW()',
    { type: QueryTypes.SELECT }
  )) as Array<{ data: string | null; updatedAt: string }>;

  const now = Date.now();
  const byUser = new Map<number, ConnectedUser>();
  for (const row of rows) {
    const lastActivity = new Date(row.updatedAt).getTime();
    if (!Number.isFinite(lastActivity) || now - lastActivity > CONNECTED_WINDOW_MS) continue;
    try {
      const user = JSON.parse(row.data ?? '{}')?.user;
      if (!user?.id) continue;
      const prev = byUser.get(user.id);
      if (!prev || new Date(prev.lastActivity).getTime() < lastActivity) {
        byUser.set(user.id, {
          id: user.id,
          username: user.username,
          name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.username,
          roles: Array.isArray(user.roles) ? user.roles : [],
          lastActivity: row.updatedAt,
        });
      }
    } catch {
      // skip malformed session payloads
    }
  }
  return Array.from(byUser.values())
    .sort((a, b) => new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime());
};

export const getMasterDashboardMetrics = async (req: Request, res: Response) => {
  try {
    const userRoles: string[] = (req.session as any).user?.roles || [];
    const isPrivileged = userRoles.includes('Master') || userRoles.includes('Administrador');
    const [academic, totalUsers, connectedUsers, settingsList] = await Promise.all([
      buildAcademicSnapshot(Number(req.query.schoolPeriodId) || undefined, isPrivileged),
      User.count(),
      getConnectedUsers(),
      Setting.findAll({
        where: { key: { [Op.in]: ['institution_name', 'institution_logo_shape', 'institution_motto', 'institution_code'] } }
      })
    ]);

    const settingsMap = settingsList.reduce<Record<string, string>>((acc, curr) => {
      acc[curr.key] = curr.value;
      return acc;
    }, {});

    const institution = {
      name: settingsMap.institution_name || 'Institución Educativa',
      logoShape: (settingsMap.institution_logo_shape as 'circle' | 'square') || 'square',
      logoUrl: `/api/upload/logo?t=${Date.now()}`,
      motto: settingsMap.institution_motto || '',
      code: settingsMap.institution_code || ''
    };

    return res.json({
      academic,
      users: { total: totalUsers },
      connectedUsers: { total: connectedUsers.length, list: connectedUsers },
      institution
    });
  } catch (error) {
    console.error('Error fetching master dashboard metrics:', error);
    return res.status(500).json({ message: 'Error obteniendo métricas del panel maestro' });
  }
};

/* ============================================================
 * Activity Log — últimos 50 cambios en planes, notas y contenidos
 * ============================================================ */

interface ActivityLogEntry {
  id: string;
  timestamp: string;
  action: string;
  actorName: string;
  actorFirstName: string;
  actorLastName: string;
  actorRole: string;
  description: string;
  subjectName: string | null;
  gradeName: string | null;
  sectionName: string | null;
}

const ACTION_COLORS: Record<string, string> = {
  plan_created: '#2563eb',
  plan_updated: '#2563eb',
  grade_entered: '#16a34a',
  grade_updated: '#16a34a',
  content_added: '#f59e0b',
  content_updated: '#f59e0b',
  grade_edited_audit: '#9333ea',
};

const isCreate = (createdAt: Date, updatedAt: Date): boolean => {
  return Math.abs(new Date(createdAt).getTime() - new Date(updatedAt).getTime()) < 2000;
};

const shortName = (firstName?: string, lastName?: string): string => {
  if (!firstName && !lastName) return 'Usuario';
  return `${firstName || ''} ${lastName || ''}`.trim();
};

export const getActivityLog = async (req: Request, res: Response) => {
  try {
    // Serve an explicit period when requested, else the active period.
    const requestedId = Number(req.query.schoolPeriodId);
    const viewPeriod = Number.isFinite(requestedId)
      ? await SchoolPeriod.findByPk(requestedId)
      : await SchoolPeriod.findOne({ where: { status: 'activo' } });
    if (!viewPeriod) {
      return res.json([]);
    }

    const periodId = viewPeriod.id;
    const entries: ActivityLogEntry[] = [];

    /* ---------- 1. EvaluationPlan ---------- */
    const plans = await EvaluationPlan.findAll({
      where: {},
      include: [
        {
          model: PeriodGradeSubject,
          as: 'periodGradeSubject',
          required: true,
          include: [
            {
              model: PeriodGrade,
              as: 'periodGrade',
              required: true,
              where: { schoolPeriodId: periodId },
              include: [{ model: Grade, as: 'grade', attributes: ['id', 'name'] }],
            },
            { model: Subject, as: 'subject', attributes: ['id', 'name'] },
          ],
        },
        { model: Term, as: 'term', attributes: ['id', 'name'] },
      ],
      order: [['updatedAt', 'DESC']],
      limit: 50,
    });

    /* ---------- 2. Qualification ---------- */
    const qualifications = await Qualification.findAll({
      where: { schoolPeriodId: periodId },
      include: [
        {
          model: EvaluationPlan,
          as: 'evaluationPlan',
          required: true,
          include: [
            {
              model: PeriodGradeSubject,
              as: 'periodGradeSubject',
              include: [
                {
                  model: PeriodGrade,
                  as: 'periodGrade',
                  include: [{ model: Grade, as: 'grade', attributes: ['id', 'name'] }],
                },
                { model: Subject, as: 'subject', attributes: ['id', 'name'] },
              ],
            },
          ],
        },
        {
          model: InscriptionSubject,
          as: 'inscriptionSubject',
          required: false,
          include: [
            {
              model: Inscription,
              as: 'inscription',
              required: false,
              include: [{ model: Person, as: 'student', attributes: ['id', 'firstName', 'lastName'] }],
            },
          ],
        },
      ],
      order: [['updatedAt', 'DESC']],
      limit: 50,
    });

    /* ---------- 3. ThematicContent ---------- */
    const contents = await ThematicContent.findAll({
      include: [
        {
          model: ThematicComponent,
          as: 'thematicComponent',
          required: true,
          include: [
            {
              model: PeriodGradeSubject,
              as: 'periodGradeSubject',
              required: true,
              include: [
                {
                  model: PeriodGrade,
                  as: 'periodGrade',
                  required: true,
                  where: { schoolPeriodId: periodId },
                  include: [{ model: Grade, as: 'grade', attributes: ['id', 'name'] }],
                },
                { model: Subject, as: 'subject', attributes: ['id', 'name'] },
              ],
            },
          ],
        },
      ],
      order: [['updatedAt', 'DESC']],
      limit: 50,
    });

    /* ---------- 4. GradeChangeLog ---------- */
    const audits = await GradeChangeLog.findAll({
      include: [
        { model: User, as: 'editor', include: [{ model: Person, as: 'person', attributes: ['id', 'firstName', 'lastName'] }] },
      ],
      order: [['editedAt', 'DESC']],
      limit: 50,
    });

    /* ---------- Batch-resolve teachers ---------- */
    const pgsIds = new Set<number>();
    const sectionIds = new Set<number>();

    plans.forEach((p) => {
      const pgs = (p as any).periodGradeSubject;
      if (pgs) pgsIds.add(pgs.id);
      if ((p as any).sectionId) sectionIds.add((p as any).sectionId);
    });
    qualifications.forEach((q) => {
      const pgs = (q as any).evaluationPlan?.periodGradeSubject;
      if (pgs) pgsIds.add(pgs.id);
      if ((q as any).sectionId) sectionIds.add((q as any).sectionId);
      if ((q as any).evaluationPlan?.sectionId) sectionIds.add((q as any).evaluationPlan.sectionId);
    });
    contents.forEach((c) => {
      const pgs = (c as any).thematicComponent?.periodGradeSubject;
      if (pgs) pgsIds.add(pgs.id);
    });

    const teacherMap = new Map<string, { firstName: string; lastName: string }>();
    if (pgsIds.size > 0) {
      const teachers = await TeacherAssignment.findAll({
        where: {
          periodGradeSubjectId: { [Op.in]: [...pgsIds] },
          ...(sectionIds.size > 0 ? { sectionId: { [Op.in]: [...sectionIds] } } : {}),
        },
        include: [{ model: Person, as: 'teacher', attributes: ['id', 'firstName', 'lastName'] }],
      });
      teachers.forEach((t) => {
        teacherMap.set(`${t.periodGradeSubjectId}:${t.sectionId}`, {
          firstName: (t as any).teacher?.firstName || '',
          lastName: (t as any).teacher?.lastName || '',
        });
      });
    }

    const contentTeacherIds = [...new Set(contents.map((c) => (c as any).thematicComponent?.teacherId).filter(Boolean))] as number[];
    const contentTeacherMap = new Map<number, { firstName: string; lastName: string }>();
    if (contentTeacherIds.length > 0) {
      const people = await Person.findAll({ where: { id: { [Op.in]: contentTeacherIds } }, attributes: ['id', 'firstName', 'lastName'] });
      people.forEach((p) => contentTeacherMap.set(p.id, { firstName: p.firstName, lastName: p.lastName }));
    }

    /* ---------- Batch-resolve sections ---------- */
    const sectionMap = new Map<number, string>();
    if (sectionIds.size > 0) {
      const sections = await Section.findAll({
        where: { id: { [Op.in]: [...sectionIds] } },
        attributes: ['id', 'name'],
      });
      sections.forEach((s) => sectionMap.set(s.id, s.name));
    }

    /* ---------- Build entries: EvaluationPlan ---------- */
    for (const p of plans) {
      const pgs = (p as any).periodGradeSubject;
      const subjectName = pgs?.subject?.name || null;
      const gradeName = pgs?.periodGrade?.grade?.name || null;
      const sectionId = (p as any).sectionId;
      const sectionName = sectionId ? sectionMap.get(sectionId) || null : null;
      const teacherKey = `${pgs?.id}:${sectionId}`;
      const teacher = teacherMap.get(teacherKey);
      const actorFirstName = teacher?.firstName || '';
      const actorLastName = teacher?.lastName || '';
      const actorName = shortName(actorFirstName, actorLastName) || 'Profesor';
      const created = isCreate(p.createdAt, p.updatedAt);
      const action = created ? 'plan_created' : 'plan_updated';
      const verb = created ? 'agregó' : 'actualizó';
      const desc = pgs?.subject?.name
        ? `${verb} evaluación "${p.description}" al plan de ${subjectName}${gradeName ? ` (${gradeName}${sectionName ? ' - ' + sectionName : ''})` : ''}`
        : `${verb} evaluación "${p.description}" al plan`;

      entries.push({
        id: `plan-${p.id}-${created ? 'c' : 'u'}`,
        timestamp: p.updatedAt.toISOString(),
        action,
        actorName,
        actorFirstName,
        actorLastName,
        actorRole: 'Profesor',
        description: desc,
        subjectName,
        gradeName,
        sectionName,
      });
    }

    /* ---------- Build entries: Qualification ---------- */
    for (const q of qualifications) {
      const ep = (q as any).evaluationPlan;
      const pgs = ep?.periodGradeSubject;
      const subjectName = pgs?.subject?.name || null;
      const gradeName = pgs?.periodGrade?.grade?.name || null;
      const sectionId = (q as any).sectionId || ep?.sectionId;
      const sectionName = sectionId ? sectionMap.get(sectionId) || null : null;
      const teacherKey = `${pgs?.id}:${sectionId}`;
      const teacher = teacherMap.get(teacherKey);
      const actorFirstName = teacher?.firstName || '';
      const actorLastName = teacher?.lastName || '';
      const actorName = shortName(actorFirstName, actorLastName) || 'Profesor';
      const student = (q as any).inscriptionSubject?.inscription?.student;
      const studentName = student ? shortName(student.firstName, student.lastName) : null;
      const created = isCreate(q.createdAt, q.updatedAt);
      const action = created ? 'grade_entered' : 'grade_updated';
      const verb = created ? 'registró' : 'actualizó';
      const score = q.score != null ? Number(q.score) : null;
      const desc = studentName
        ? `${verb} nota${score != null ? ` ${score}` : ''} para ${studentName} en ${subjectName || 'materia'}${gradeName ? ` (${gradeName}${sectionName ? ' - ' + sectionName : ''})` : ''}`
        : `${verb} nota${score != null ? ` ${score}` : ''} en ${subjectName || 'materia'}${gradeName ? ` (${gradeName})` : ''}`;

      entries.push({
        id: `qual-${q.id}-${created ? 'c' : 'u'}`,
        timestamp: q.updatedAt.toISOString(),
        action,
        actorName,
        actorFirstName,
        actorLastName,
        actorRole: 'Profesor',
        description: desc,
        subjectName,
        gradeName,
        sectionName,
      });
    }

    /* ---------- Build entries: ThematicContent ---------- */
    for (const c of contents) {
      const tc = (c as any).thematicComponent;
      const pgs = tc?.periodGradeSubject;
      const subjectName = pgs?.subject?.name || null;
      const gradeName = pgs?.periodGrade?.grade?.name || null;
      // Content is owned by a teacher (not a section)
      const owner = tc?.teacherId ? contentTeacherMap.get(tc.teacherId) : undefined;
      const actorFirstName = owner?.firstName || '';
      const actorLastName = owner?.lastName || '';
      const actorName = shortName(actorFirstName, actorLastName) || 'Profesor';
      const created = isCreate(c.createdAt, c.updatedAt);
      const action = created ? 'content_added' : 'content_updated';
      const verb = created ? 'agregó' : 'actualizó';
      const desc = `${verb} contenido "${c.title}" a ${subjectName || 'materia'}${gradeName ? ` (${gradeName})` : ''}`;

      entries.push({
        id: `content-${c.id}-${created ? 'c' : 'u'}`,
        timestamp: c.updatedAt.toISOString(),
        action,
        actorName,
        actorFirstName,
        actorLastName,
        actorRole: 'Profesor',
        description: desc,
        subjectName,
        gradeName,
        sectionName: null,
      });
    }

    /* ---------- Build entries: GradeChangeLog ---------- */
    for (const a of audits) {
      const meta = a.metadata || {};
      // GradeChangeLog rows are global — skip audits attributable to a different period
      const metaPeriodId = Number(meta.schoolPeriodId);
      if (Number.isFinite(metaPeriodId) && metaPeriodId !== periodId) continue;
      const editor = (a as any).editor;
      const editorPerson = editor?.person;
      const actorFirstName = editorPerson?.firstName || '';
      const actorLastName = editorPerson?.lastName || '';
      const actorName = editorPerson ? shortName(actorFirstName, actorLastName) : 'Usuario';
      const subjectName = meta.subjectName || null;
      const gradeName = meta.gradeName || null;
      const sectionName = meta.sectionName || null;
      const prevScore = a.previousScore != null ? Number(a.previousScore) : null;
      const newScore = a.newScore != null ? Number(a.newScore) : null;
      const desc = `editó nota${prevScore != null ? ` de ${prevScore}` : ''}${newScore != null ? ` a ${newScore}` : ''} en ${subjectName || 'materia'}${a.gradeType ? ` (${a.gradeType})` : ''}`;

      entries.push({
        id: `audit-${a.id}`,
        timestamp: a.editedAt.toISOString(),
        action: 'grade_edited_audit',
        actorName,
        actorFirstName,
        actorLastName,
        actorRole: a.editorRole || 'Control de Estudios',
        description: desc,
        subjectName,
        gradeName,
        sectionName,
      });
    }

    /* ---------- Sort + limit 50 ---------- */
    entries.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    const result = entries.slice(0, 50);

    return res.json(result);
  } catch (error) {
    console.error('Error fetching activity log:', error);
    return res.status(500).json({ message: 'Error obteniendo el log de actividad' });
  }
};
