import React, { useState, useEffect, useCallback, Component, useMemo, useRef } from 'react';
import type { ReactNode, ErrorInfo } from 'react';
import { Tabs, Card, Table, Button, message, Space, Tag, Alert, Empty, Tooltip, Modal, Checkbox, DatePicker, Spin, InputNumber, Popconfirm } from 'antd';
import { BookOutlined, PlusOutlined, DeleteOutlined, EditOutlined, LockOutlined, FilePdfOutlined, DownloadOutlined, ToolOutlined, CopyOutlined, PrinterOutlined, CalendarOutlined, SaveOutlined, FormOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { isAxiosError } from 'axios';
import api from '@/services/api';
import dayjs from 'dayjs';
import { compareNominaStudents } from '@/utils/studentSort';
import { useSchool } from '@/context/SchoolContext';
import { generateSingleNomina } from '@/utils/generateNomina';
import EvaluationPlanPDFModal from '@/components/pdf/EvaluationPlanPDFModal';
import type { EvaluationPlanHeaderData, EvaluationPlanRowData } from '@/components/pdf/EvaluationPlanPDF';
import EvaluationPlanItemModal, { type CatalogOption } from '@/components/EvaluationPlanItemModal';
import { getSubjectVisual, withAlpha } from '@/utils/subjectVisuals';
import { roundGrade } from '@/utils/gradeFormat';
import { useDragScroll } from '@/utils/useDragScroll';
import ContentTab from './ContentTab';

/** Extracts a numeric order from grade names like "Primer Año", "Segundo Año", etc. */
const GRADE_ORDINALS: Record<string, number> = {
  primer: 1, primero: 1,
  segundo: 2,
  tercer: 3, tercero: 3,
  cuarto: 4,
  quinto: 5,
  sexto: 6,
  septimo: 7,
  octavo: 8,
  noveno: 9,
  decimo: 10,
};
const gradeOrder = (name: string): number => {
  const lower = name.toLowerCase().trim();
  const firstWord = lower.split(/\s+/)[0];
  return GRADE_ORDINALS[firstWord] ?? 99;
};


// Error Boundary Component
interface ErrorBoundaryState {
  hasError: boolean;
  error?: Error;
}

interface ErrorBoundaryProps {
  children: ReactNode;
}

class TeacherPanelErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('TeacherPanel Error Boundary caught an error:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: '20px', textAlign: 'center' }}>
          <Alert
            message="Error en el Panel del Profesor"
            description={
              <div>
                <p>Ha ocurrido un error al cargar el panel del profesor.</p>
                <p>Error: {this.state.error?.message}</p>
                <p>Por favor, recarga la página o contacta al administrador.</p>
                <Button
                  type="primary"
                  onClick={() => window.location.reload()}
                  style={{ marginTop: 16 }}
                >
                  Recargar Página
                </Button>
              </div>
            }
            type="error"
            showIcon
          />
        </div>
      );
    }

    return this.props.children;
  }
}



interface Qualification {
  id: number;
  evaluationPlanId: number;
  score: number;
  schoolPeriodId?: number | null;
  termId?: number | null;
  subjectId?: number | null;
  gradeId?: number | null;
  sectionId?: number | null;
  date?: string | null;
  observations?: string;
  remedialScore?: number | null;
  isAbsent?: boolean;
  editedByOther?: boolean;
  lastEditDate?: string | null;
  lastEditUser?: string;
  isLockedByTimer?: boolean;
  isRemedialLockedByTimer?: boolean;
  scoreSetAt?: string | null;
  remedialScoreSetAt?: string | null;
}

interface InscriptionSubject {
  id: number;
  schoolPeriodId?: number | null;
  gradeId?: number | null;
  sectionId?: number | null;
  subjectId?: number | null;
  qualifications: Qualification[];
  /** Lapso grade typed by hand by Control de Estudios: it replaces the total computed from the evaluations. */
  termOverride?: { score: number; overriddenAt?: string | null } | null;
  /** Enrolled but not taken (repeater who already passed it): his grades here are ignored by averages. */
  notTaken?: boolean;
}

interface Student {
  firstName: string;
  lastName: string;
  document: string;
}

interface StudentEnrollment {
  id: number;
  schoolPeriodId?: number | null;
  gradeId?: number | null;
  sectionId?: number | null;
  withdrawnAt?: string | null;
  /** Position in the section's nómina (null for withdrawn students). */
  rosterNumber?: number | null;
  student: Student;
  inscriptionSubjects: InscriptionSubject[];
}

interface EvaluationPlanItem {
  id: number;
  description: string;
  percentage: number;
  date: string;
  thematicComponentId?: number | null;
  thematicComponent?: { id: number; title: string } | null;
  thematicContentIds?: number[] | null;
  thematicContents?: { id: number; title: string; thematicComponent?: { id: number; title: string } }[];
  criteria?: { id: number; name: string; points: number; indicators?: { id: number; name: string; points: number }[] }[];
  evaluationType?: string | null;
  tecnicaId?: number | null;
  instrumentoId?: number | null;
  estrategiaId?: number | null;
  tecnicaCatalog?: { id: number; name: string } | null;
  instrumentoCatalog?: { id: number; name: string } | null;
  estrategiaCatalog?: { id: number; name: string } | null;
  shortDescription?: string | null;
}

interface Subject {
  id: number;
  name: string;
  subjectGroupId?: number | null;
}

interface Grade {
  id: number;
  name: string;
}

interface SchoolPeriod {
  id: number;
  name: string;
}

interface PeriodGrade {
  id: number;
  grade: Grade;
  schoolPeriod: SchoolPeriod;
}

interface PeriodGradeSubject {
  id: number;
  order?: number | null;
  subject: Subject;
  periodGrade: PeriodGrade;
}

interface Section {
  id: number;
  name: string;
}

interface Term {
  id: number;
  name: string;
  isBlocked: boolean;
  isActive: boolean;
  openDate?: string;
  closeDate?: string;
  schoolPeriodId: number;
  order: number;
}

interface Assignment {
  id: number;
  periodGradeSubjectId: number;
  sectionId: number;
  periodGradeSubject: PeriodGradeSubject;
  section: Section;
  teacher?: {
    id: number;
    firstName: string;
    lastName: string;
  };
}

interface RevisionItem {
  id: number;
  opportunity: number;
  score: number | null;
  status: string;
  isAbsent?: boolean;
}

interface StudentRevisionData {
  inscriptionSubjectId: number;
  studentId: number;
  studentName: string;
  document: string;
  documentType: string;
  originalScore: number | null;
  maxOpportunities: number;
  revisions: RevisionItem[];
}

interface RevisionAssignmentDetail {
  periodGradeSubjectId: number;
  subjectName: string;
  passingGrade: number;
  maxOpportunities: number;
  currentOpportunity: number;
  students: StudentRevisionData[];
}

interface RevisionAssignment {
  periodGradeSubjectId: number;
  subjectName: string;
  gradeName: string;
  sectionName: string;
  sectionId: number;
}

interface ThematicComponentData {
  id: number;
  title: string;
  order: number;
  contents?: ThematicContentData[];
}

interface ThematicContentData {
  id: number;
  title: string;
  order: number;
  learnings?: ExpectedLearningData[];
}

interface ExpectedLearningData {
  id: number;
  description: string;
  order: number;
}

const TeacherPanel: React.FC = () => {
  const { viewPeriod, isReadOnly, settings } = useSchool();
  const [loading, setLoading] = useState(false);
  const [assignments, setAssignments] = useState<Assignment[]>([]);

  // Persist key selections so mobile browser suspensions/reloads don't lose context
  const TP_KEY = 'tp_state';
  const saved = (() => { try { return JSON.parse(sessionStorage.getItem(TP_KEY) || '{}'); } catch { return {}; } })();
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<number | null>(saved.assignmentId ?? null);
  const [selectedSubjectId, setSelectedSubjectId] = useState<number | null>(saved.subjectId ?? null);
  const [selectedGradeId, setSelectedGradeId] = useState<number | null>(saved.gradeId ?? null);
  const [selectedTerm, setSelectedTerm] = useState<number | null>(saved.termId ?? null);
  const [activeTab, setActiveTab] = useState(saved.tab ?? '1');

  useEffect(() => {
    sessionStorage.setItem(TP_KEY, JSON.stringify({
      assignmentId: selectedAssignmentId,
      subjectId: selectedSubjectId,
      gradeId: selectedGradeId,
      termId: selectedTerm,
      tab: activeTab,
    }));
  }, [selectedAssignmentId, selectedSubjectId, selectedGradeId, selectedTerm, activeTab]);

  const [availableTerms, setAvailableTerms] = useState<Term[]>([]);
  const [evaluationPlan, setEvaluationPlan] = useState<EvaluationPlanItem[]>([]);
  const [students, setStudents] = useState<StudentEnrollment[]>([]);
  // Server-computed: blocked term ∪ section closure ∪ council done → grades read-only
  const [sectionReadOnly, setSectionReadOnly] = useState(false);
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [editingItem, setEditingItem] = useState<EvaluationPlanItem | null>(null);
  const [maxGrade, setMaxGrade] = useState<number>(20);
  const [passingGrade, setPassingGrade] = useState<number>(10);
  const [remedialFailurePercentage, setRemedialFailurePercentage] = useState<number>(30);
  const [remedialMinGrade, setRemedialMinGrade] = useState<number>(1);
  const [remedialMaxGrade, setRemedialMaxGrade] = useState<number>(9);
  const [showPDFModal, setShowPDFModal] = useState(false);
  const [thematicComponents, setThematicComponents] = useState<ThematicComponentData[]>([]);
  const [tecnicaOptions, setTecnicaOptions] = useState<CatalogOption[]>([]);
  const [instrumentoOptions, setInstrumentoOptions] = useState<CatalogOption[]>([]);
  const [estrategiaOptions, setEstrategiaOptions] = useState<CatalogOption[]>([]);
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [revisionGradesFinalized, setRevisionGradesFinalized] = useState(false);
  // Repair mode state
  const [repairMode, setRepairMode] = useState(false);
  const [revisionAssignments, setRevisionAssignments] = useState<RevisionAssignment[]>([]);
  const [selectedRevisionKey, setSelectedRevisionKey] = useState<string | null>(null);
  const [revisionDetail, setRevisionDetail] = useState<RevisionAssignmentDetail | null>(null);
  const [revisionGrades, setRevisionGrades] = useState<Record<number, number | null>>({});
  const [revisionAbsent, setRevisionAbsent] = useState<Record<number, boolean>>({});
  const [opportunityDates, setOpportunityDates] = useState<Record<number, string | null>>({});
  const [revisionSaving, setRevisionSaving] = useState(false);
  const [datesSaving, setDatesSaving] = useState(false);
  const [revisionLoading, setRevisionLoading] = useState(false);
  const [copyModalOpen, setCopyModalOpen] = useState(false);
  const [copyTargetAssignmentIds, setCopyTargetAssignmentIds] = useState<number[]>([]);
  const [contentCopyModalOpen, setContentCopyModalOpen] = useState(false);
  const [contentCopySubmitting, setContentCopySubmitting] = useState(false);
  const [copySubmitting, setCopySubmitting] = useState(false);
  const [editRequestModalOpen, setEditRequestModalOpen] = useState(false);
  const [editRequestQualificationId, setEditRequestQualificationId] = useState<number | null>(null);
  const [editRequestJustification, setEditRequestJustification] = useState('');
  const [editRequestSubmitting, setEditRequestSubmitting] = useState(false);
  const [editRequestCurrentScore, setEditRequestCurrentScore] = useState<number | null>(null);
  const [editRequestRequestedScore, setEditRequestRequestedScore] = useState<number | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [nominaGenerating, setNominaGenerating] = useState(false);
  const dragScroll = useDragScroll<HTMLDivElement>();
  // null = all closed (term globally blocked), array = specific { sectionId, gradeId } closed
  const [closedSections, setClosedSections] = useState<{ sectionId: number; gradeId: number }[] | null>(null);

  // Pad grade to fixed number of digits based on maxGrade (20 → 2 digits, 100 → 3 digits)
  const gradeDigits = Math.max(2, String(maxGrade).length);
  const padGrade = (val: number | null | undefined): string => {
    if (val === null || val === undefined) return '';
    return String(roundGrade(val)).padStart(gradeDigits, '0');
  };

  const isSelectedTermBlocked = useMemo(() => {
    if (sectionReadOnly) return true;
    if (!selectedTerm) return false;
    const term = availableTerms.find(t => t.id === selectedTerm);
    if (term?.isBlocked) return true;
    // Check section-aware closure
    const assignment = assignments.find(a => a.id === selectedAssignmentId);
    if (!assignment) return false;
    const gradeId = assignment.periodGradeSubject?.periodGrade?.grade?.id;
    if (!gradeId) return false;
    if (closedSections === null) return true; // all closed
    return closedSections.some(c => c.sectionId === assignment.sectionId && c.gradeId === gradeId);
  }, [availableTerms, selectedTerm, selectedAssignmentId, assignments, closedSections, sectionReadOnly]);

  const selectedTermDateRange = useMemo(() => {
    if (!selectedTerm) return { openDate: null as dayjs.Dayjs | null, closeDate: null as dayjs.Dayjs | null };
    const term = availableTerms.find(t => t.id === selectedTerm);
    return {
      openDate: term?.openDate ? dayjs(term.openDate) : null,
      closeDate: term?.closeDate ? dayjs(term.closeDate) : null,
    };
  }, [availableTerms, selectedTerm]);

  const matchesSelectedTerm = (qualification: Qualification) => (
    qualification.termId == null || qualification.termId === selectedTerm
  );

  const pendingGradesCount = useMemo(() => {
    if (evaluationPlan.length === 0 || students.length === 0) return { missing: 0, total: 0 };
    let missing = 0;
    students.forEach(enrollment => {
      const insSub = enrollment.inscriptionSubjects?.[0];
      const quals = insSub?.qualifications || [];
      const hasAll = evaluationPlan.every(plan => {
        return quals.some((q: Qualification) => q.evaluationPlanId === plan.id && matchesSelectedTerm(q) && (!!q.isAbsent || (q.score !== null && q.score > 0)));
      });
      if (!hasAll) missing++;
    });
    return { missing, total: students.length };
  }, [evaluationPlan, students]);

  const evalStats = useMemo(() => {
    const map = new Map<number, { failed: number; failedPct: number; missing: number; missingPct: number; date: string }>();
    if (students.length === 0) return map;
    evaluationPlan.forEach(ep => {
      let failed = 0;
      let missing = 0;
      students.forEach(enrollment => {
        const insSub = enrollment.inscriptionSubjects?.[0];
        const q = insSub?.qualifications?.find((sq: Qualification) => sq.evaluationPlanId === ep.id && matchesSelectedTerm(sq));
        if (!!q?.isAbsent) {
          missing++;
        } else if (!q || q.score === null) {
          // No grade at all — neither failed nor absent
        } else if (q.score <= 0) {
          // Score is 0 — count as failed (reprobado)
          failed++;
        } else if (q.score < passingGrade) {
          failed++;
        }
      });
      map.set(ep.id, {
        failed,
        failedPct: students.length > 0 ? Math.round((failed / students.length) * 100) : 0,
        missing,
        missingPct: students.length > 0 ? Math.round((missing / students.length) * 100) : 0,
        date: ep.date,
      });
    });
    return map;
  }, [evaluationPlan, students, passingGrade]);

  const contentIndexLabel = useMemo(() => {
    const map = new Map<number, string>();
    thematicComponents.forEach((comp, compIdx) => {
      (comp.contents || []).forEach((content, contentIdx) => {
        map.set(content.id, `${compIdx + 1}.${contentIdx + 1}`);
      });
    });
    return map;
  }, [thematicComponents]);

  const planningPDFRows = useMemo<EvaluationPlanRowData[]>(() => {
    const contentMap = new Map<number, {
      label: string;
      componentTitle: string;
      contentTitle: string;
      learnings: string[];
    }>();
    thematicComponents.forEach((component, componentIndex) => {
      (component.contents || []).forEach((content, contentIndex) => {
        contentMap.set(content.id, {
          label: `${componentIndex + 1}.${contentIndex + 1}`,
          componentTitle: component.title,
          contentTitle: content.title,
          learnings: (content.learnings || []).map(learning => learning.description),
        });
      });
    });

    return evaluationPlan.flatMap(plan => {
      const linkedContents = (Array.isArray(plan.thematicContentIds) ? plan.thematicContentIds : [])
        .map(contentId => contentMap.get(contentId))
        .filter((content): content is NonNullable<typeof content> => Boolean(content));
      const component = [...new Set(linkedContents.map(content => content.componentTitle))].join('\\n')
        || plan.thematicComponent?.title
        || '';
      const content = linkedContents.map(item => `${item.label} ${item.contentTitle}`).join('\\n');
      const learnings = [...new Set(linkedContents.flatMap(item => item.learnings))]
        .map(learning => `• ${learning}`)
        .join('\\n');
      const types = (plan.evaluationType || '').toLowerCase().split(',').filter(Boolean);
      const criteria = plan.criteria?.length ? plan.criteria : [null];

      return criteria.flatMap(criterion => {
        const indicators = criterion?.indicators?.length ? criterion.indicators : [null];
        return indicators.map((indicator, criterionIndex) => ({
          component: criterionIndex === 0 ? component : '',
          content: criterionIndex === 0 ? content : '',
          learnings: criterionIndex === 0 ? learnings : '',
          strategy: criterionIndex === 0 ? plan.description : '',
          tecnica: criterionIndex === 0 ? plan.tecnicaCatalog?.name || '' : '',
          instrumento: criterionIndex === 0 ? plan.instrumentoCatalog?.name || '' : '',
          criterion: criterionIndex === 0 ? criterion?.name || '' : '',
          indicator: indicator?.name || '',
          points: indicator?.points ?? '',
          criterionTotalPoints: criterionIndex === 0 && criterion
            ? criterion.indicators?.reduce((sum, item) => sum + Number(item.points || 0), 0) || 0
            : '',
          intra: criterionIndex === 0 && types.includes('intra'),
          inter: criterionIndex === 0 && types.includes('inter'),
          trans: criterionIndex === 0 && types.includes('trans'),
          date: criterionIndex === 0 ? dayjs(plan.date).format('DD/MM/YYYY') : '',
          percentage: criterionIndex === 0 ? Number(plan.percentage) : '',
        }));
      });
    });
  }, [evaluationPlan, thematicComponents]);

  useEffect(() => {
    const fetchMaxGrade = async () => {
      try {
        const res = await api.get('/settings');
        if (res.data?.max_grade) setMaxGrade(Number(res.data.max_grade));
        if (res.data?.passing_grade) setPassingGrade(Number(res.data.passing_grade));
        if (res.data?.remedial_failure_percentage !== undefined) {
          setRemedialFailurePercentage(Number(res.data.remedial_failure_percentage));
        }
        if (res.data?.remedial_min_grade !== undefined) {
          setRemedialMinGrade(Number(res.data.remedial_min_grade));
        }
        if (res.data?.remedial_max_grade !== undefined) {
          setRemedialMaxGrade(Number(res.data.remedial_max_grade));
        }
      } catch {
        console.error('Error fetching settings');
      }
    };
    fetchMaxGrade();
  }, []);

  const fetchAssignments = useCallback(async () => {
    setLoading(true);
    try {
      const params: any = {};
      if (viewPeriod?.id) params.schoolPeriodId = viewPeriod.id;
      const res = await api.get('/evaluation/my-assignments', { params });
      setAssignments(res.data);
      // Don't auto-select assignment on load; let the user pick a subject/grade/section
      setSelectedAssignmentId(null);
    } catch {
      message.error('Error al cargar asignaciones');
    } finally {
      setLoading(false);
    }
  }, [viewPeriod]);

  const fetchTerms = useCallback(async () => {
    try {
      console.log('Fetching terms...');
      if (viewPeriod) {
        const termsRes = await api.get(`/terms?schoolPeriodId=${viewPeriod.id}`);
        console.log('Terms response:', termsRes.data);
        setAvailableTerms(termsRes.data);
        // Preserve a restored term if it still exists in the fetched list
        setSelectedTerm(prev => {
          if (prev != null && termsRes.data.some((t: Term) => t.id === prev)) {
            return prev;
          }
          const activeTerm = termsRes.data.find((t: Term) => t.isActive);
          if (activeTerm) return activeTerm.id;
          const firstOpen = termsRes.data.find((t: Term) => !t.isBlocked);
          if (firstOpen) return firstOpen.id;
          if (termsRes.data.length > 0) return termsRes.data[0].id;
          return null;
        });
      }
    } catch (error) {
      console.error('Error fetching terms', error);
    }
  }, [viewPeriod]);

  const fetchPlanAndStudents = useCallback(async () => {
    if (!selectedAssignmentId || !selectedTerm) {
      console.log('fetchPlanAndStudents: Missing selectedAssignmentId or selectedTerm', { selectedAssignmentId, selectedTerm });
      return;
    }

    const assignment = assignments.find(a => a.id === selectedAssignmentId);
    if (!assignment) {
      console.log('fetchPlanAndStudents: Assignment not found', { selectedAssignmentId, assignments });
      return;
    }

    console.log('fetchPlanAndStudents: Starting API calls', { assignment, selectedTerm });

    setLoading(true);
    try {
      const [planRes, studentsRes] = await Promise.all([
        api.get(`/evaluation/plan/${assignment.periodGradeSubjectId}?term=${selectedTerm}&sectionId=${assignment.sectionId}`),
        api.get(`/evaluation/students/${selectedAssignmentId}`, {
          params: { termId: selectedTerm },
        })
      ]);

      console.log('fetchPlanAndStudents: API responses received', {
        planData: planRes.data,
        studentsData: studentsRes.data
      });

      setEvaluationPlan(planRes.data || []);
      setStudents(studentsRes.data || []);
      // Server-computed read-only flag: blocked term ∪ section closure ∪ council done
      setSectionReadOnly(!!(studentsRes.data as any[])?.[0]?.sectionReadOnly);
    } catch (error: unknown) {
      if (isAxiosError(error)) {
        console.error('fetchPlanAndStudents: API call failed', error);
        console.error('Error details:', {
          message: error.message,
          response: error.response?.data,
          status: error.response?.status
        });
      } else if (error instanceof Error) {
        console.error('fetchPlanAndStudents: API call failed', error);
        console.error('Error details:', {
          message: error.message
        });
      } else {
        console.error('Unexpected error', error);
      }

      // Set empty arrays on error to prevent rendering issues
      setEvaluationPlan([]);
      setStudents([]);

      message.error('Error al cargar datos del lapso');
    } finally {
      setLoading(false);
    }
  }, [selectedAssignmentId, assignments, selectedTerm]);

  const prevViewPeriodId = useRef<number | null>(null);
  useEffect(() => {
    // Reset selections only when the view period actually changes (not on first mount
    // or when fetchAssignments identity changes due to an unrelated re-render).
    // On first mount, restore from sessionStorage instead of clearing.
    if (prevViewPeriodId.current === viewPeriod?.id) return;
    if (prevViewPeriodId.current === null && viewPeriod?.id) {
      // First load with a real period — don't wipe restored selections
      prevViewPeriodId.current = viewPeriod.id;
      fetchAssignments();
      return;
    }
    prevViewPeriodId.current = viewPeriod?.id ?? null;
    setSelectedAssignmentId(null);
    setSelectedSubjectId(null);
    setSelectedGradeId(null);
    setSelectedTerm(null);
    setEvaluationPlan([]);
    setStudents([]);
    fetchAssignments();
  }, [fetchAssignments, viewPeriod]);

  useEffect(() => {
    fetchTerms();
  }, [fetchTerms]);

  // Fetch section closures when the selected term changes
  useEffect(() => {
    if (!selectedTerm) {
      setClosedSections(null);
      return;
    }
    const term = availableTerms.find(t => t.id === selectedTerm);
    if (!term) {
      setClosedSections(null);
      return;
    }
    if (term.isBlocked) {
      setClosedSections(null); // all closed
      return;
    }
    let cancelled = false;
    api.get(`/terms/${selectedTerm}/section-closures`)
      .then(res => {
        if (cancelled) return;
        setClosedSections(res.data?.closedSections ?? []);
      })
      .catch(() => {
        if (!cancelled) setClosedSections([]);
      });
    return () => { cancelled = true; };
  }, [selectedTerm, availableTerms]);

  useEffect(() => {
    if (repairMode) return;
    fetchPlanAndStudents();
  }, [fetchPlanAndStudents, repairMode]);

  const fetchThematicComponents = useCallback(async () => {
    if (!selectedAssignmentId || !selectedTerm) {
      setThematicComponents([]);
      return;
    }
    const assignment = assignments.find(a => a.id === selectedAssignmentId);
    if (!assignment) {
      setThematicComponents([]);
      return;
    }
    try {
      const res = await api.get(`/thematic-components`, {
        params: {
          pgsId: assignment.periodGradeSubjectId,
          sectionId: assignment.sectionId,
          termId: selectedTerm,
        },
      });
      setThematicComponents(res.data || []);
    } catch {
      setThematicComponents([]);
    }
  }, [selectedAssignmentId, assignments, selectedTerm]);

  useEffect(() => {
    fetchThematicComponents();
  }, [fetchThematicComponents]);

  useEffect(() => {
    const fetchCatalogs = async () => {
      try {
        const [tecRes, instRes, estRes] = await Promise.all([
          api.get('/evaluation/catalogs?type=tecnica'),
          api.get('/evaluation/catalogs?type=instrumento'),
          api.get('/evaluation/catalogs?type=estrategia'),
        ]);
        setTecnicaOptions(tecRes.data);
        setInstrumentoOptions(instRes.data);
        setEstrategiaOptions(estRes.data);
      } catch {
        // silent
      }
    };
    fetchCatalogs();
  }, []);

  useEffect(() => {
    const fetchRevisionStatus = async () => {
      if (!viewPeriod) return;
      try {
        const revRes = await api.get(`/revision-periods/${viewPeriod.id}`);
        setRevisionOpen(revRes.data?.revisionPeriod?.status === 'open');
        setRevisionGradesFinalized(revRes.data?.revisionPeriod?.gradesFinalized === true);
      } catch {
        setRevisionOpen(false);
        setRevisionGradesFinalized(false);
      }
    };
    fetchRevisionStatus();
  }, [viewPeriod]);

  // ── Repair mode: load revision assignments + detail ──────────────
  const loadRevisionAssignments = useCallback(async () => {
    setRevisionLoading(true);
    try {
      const res = await api.get('/revision-grades/my-assignments');
      const loaded: RevisionAssignment[] = res.data.assignments || [];
      setRevisionAssignments(loaded);
      if (loaded.length > 0) {
        setSelectedRevisionKey(`${loaded[0].periodGradeSubjectId}-${loaded[0].sectionId}`);
      } else {
        setSelectedRevisionKey(null);
      }
    } catch (error: any) {
      message.error(error?.response?.data?.message || 'Error al cargar asignaciones de revisión');
      setRevisionAssignments([]);
    } finally {
      setRevisionLoading(false);
    }
  }, []);

  const selectedRevisionAssignment = useMemo(() => {
    return revisionAssignments.find(
      a => `${a.periodGradeSubjectId}-${a.sectionId}` === selectedRevisionKey
    ) || null;
  }, [revisionAssignments, selectedRevisionKey]);

  const revisionSubjects = useMemo(() => {
    return Array.from(new Set(revisionAssignments.map(a => a.subjectName)))
      .sort((a, b) => a.localeCompare(b, 'es'));
  }, [revisionAssignments]);

  const revisionGradesBySubject = useMemo(() => {
    const subjectName = selectedRevisionAssignment?.subjectName;
    if (!subjectName) return [];
    return Array.from(new Set(
      revisionAssignments
        .filter(a => a.subjectName === subjectName)
        .map(a => a.gradeName)
    )).sort((a, b) => gradeOrder(a) - gradeOrder(b));
  }, [revisionAssignments, selectedRevisionAssignment]);

  const revisionSections = useMemo(() => {
    const subjectName = selectedRevisionAssignment?.subjectName;
    const gradeName = selectedRevisionAssignment?.gradeName;
    if (!subjectName || !gradeName) return [];
    return revisionAssignments
      .filter(a => a.subjectName === subjectName && a.gradeName === gradeName)
      .sort((a, b) => a.sectionName.localeCompare(b.sectionName, 'es'));
  }, [revisionAssignments, selectedRevisionAssignment]);

  useEffect(() => {
    if (!repairMode || !selectedRevisionKey) {
      setRevisionDetail(null);
      setRevisionGrades({});
      setRevisionAbsent({});
      setOpportunityDates({});
      return;
    }
    const pgsId = selectedRevisionAssignment?.periodGradeSubjectId;
    const sectionId = selectedRevisionAssignment?.sectionId;
    if (!pgsId || !sectionId) return;

    let cancelled = false;
    const loadDetail = async () => {
      setRevisionLoading(true);
      try {
        const [detailRes, datesRes] = await Promise.all([
          api.get(`/revision-grades/my-assignments/${pgsId}`, { params: { sectionId } }),
          api.get('/revision-grades/opportunity-dates', { params: { pgsId } }),
        ]);
        if (cancelled) return;
        setRevisionDetail(detailRes.data);
        const initialGrades: Record<number, number | null> = {};
        const initialAbsent: Record<number, boolean> = {};
        (detailRes.data.students || []).forEach((s: StudentRevisionData) => {
          (s.revisions || []).forEach((r: RevisionItem) => {
            initialGrades[r.id] = r.score != null ? roundGrade(Number(r.score)) : null;
            initialAbsent[r.id] = !!r.isAbsent || Number(r.score) === 0;
          });
        });
        setRevisionGrades(initialGrades);
        setRevisionAbsent(initialAbsent);
        const datesMap: Record<number, string | null> = {};
        (datesRes.data.dates || []).forEach((d: { opportunity: number; date: string | null }) => {
          datesMap[d.opportunity] = d.date;
        });
        setOpportunityDates(datesMap);
      } catch (error: any) {
        if (!cancelled) message.error(error?.response?.data?.message || 'Error al cargar detalle de revisión');
      } finally {
        if (!cancelled) setRevisionLoading(false);
      }
    };
    loadDetail();
    return () => { cancelled = true; };
  }, [repairMode, selectedRevisionKey, selectedRevisionAssignment]);

  const handleSaveRevisionGrades = async () => {
    if (!revisionDetail || !viewPeriod) return;
    setRevisionSaving(true);
    try {
      const allowedRevisionIds = new Set(
        (revisionDetail.students || []).flatMap(student =>
          student.revisions
            .filter(revision => revision.opportunity === (revisionDetail.currentOpportunity ?? 1))
            .map(revision => revision.id)
        )
      );
      // Include entries that have either a score or an absent flag
      const gradesList = Object.entries(revisionGrades)
        .filter(([id, score]) => allowedRevisionIds.has(Number(id)) && (score != null || !!revisionAbsent[Number(id)]))
        .map(([id, score]) => ({
          revisionId: Number(id),
          score: revisionAbsent[Number(id)] ? 0 : score,
          isAbsent: !!revisionAbsent[Number(id)],
        }));

      if (gradesList.length === 0) {
        message.warning('No hay notas para guardar');
        setRevisionSaving(false);
        return;
      }

      const res = await api.put(`/revision-periods/${viewPeriod.id}/revisions/bulk`, { grades: gradesList });
      if (res.data.skipped && res.data.skipped.length > 0) {
        message.warning(res.data.message || 'Notas guardadas con advertencias');
      } else {
        message.success(res.data.message || 'Notas guardadas');
      }
      // Reload detail
      const pgsId = selectedRevisionAssignment?.periodGradeSubjectId;
      const sectionId = selectedRevisionAssignment?.sectionId;
      if (pgsId && sectionId) {
        const detailRes = await api.get(`/revision-grades/my-assignments/${pgsId}`, { params: { sectionId } });
        setRevisionDetail(detailRes.data);
        const updated: Record<number, number | null> = {};
        const updatedAbsent: Record<number, boolean> = {};
        (detailRes.data.students || []).forEach((s: StudentRevisionData) => {
          (s.revisions || []).forEach((r: RevisionItem) => {
            updated[r.id] = r.score;
            updatedAbsent[r.id] = !!r.isAbsent || Number(r.score) === 0;
          });
        });
        setRevisionGrades(updated);
        setRevisionAbsent(updatedAbsent);
      }
    } catch (error: any) {
      message.error(error?.response?.data?.message || 'Error al guardar notas');
    } finally {
      setRevisionSaving(false);
    }
  };

  const handleSaveOpportunityDates = async () => {
    const pgsId = selectedRevisionAssignment?.periodGradeSubjectId;
    const sectionId = selectedRevisionAssignment?.sectionId;
    if (!pgsId || !sectionId || !revisionDetail) return;
    setDatesSaving(true);
    try {
      const dates = Array.from({ length: revisionDetail.maxOpportunities }, (_, i) => ({
        opportunity: i + 1,
        date: opportunityDates[i + 1] || null,
      }));
      await api.put('/revision-grades/opportunity-dates', {
        periodGradeSubjectId: pgsId,
        dates,
      });
      message.success('Fechas guardadas');
    } catch (error: any) {
      message.error(error?.response?.data?.message || 'Error al guardar fechas');
    } finally {
      setDatesSaving(false);
    }
  };

  const enterRepairMode = () => {
    setRepairMode(true);
    setSelectedTerm(null);
    setActiveTab('1');
    loadRevisionAssignments();
  };

  const exitRepairMode = () => {
    setRepairMode(false);
    setRevisionDetail(null);
    setRevisionGrades({});
    setRevisionAbsent({});
    setOpportunityDates({});
    setRevisionAssignments([]);
    setSelectedRevisionKey(null);
  };

  // Derive unique subjects from all assignments (sorted by PeriodGradeSubject.order)
  const availableSubjects = useMemo(() => {
    const map = new Map<number, { id: number; pgsId: number; name: string; order: number }>();
    assignments.forEach(a => {
      const s = a.periodGradeSubject?.subject;
      const order = a.periodGradeSubject?.order ?? Number.MAX_SAFE_INTEGER;
      if (s && !map.has(s.id)) {
        map.set(s.id, { id: s.id, pgsId: a.periodGradeSubjectId, name: s.name, order });
      } else if (s && map.has(s.id)) {
        // Keep the minimum order (most prioritized) across grades
        const existing = map.get(s.id)!;
        if (order < existing.order) {
          map.set(s.id, { id: s.id, pgsId: existing.pgsId, name: s.name, order });
        }
      }
    });
    return Array.from(map.values()).sort((a, b) => a.order - b.order);
  }, [assignments]);

  // Derive unique grades for the selected subject (sorted by ordinal extracted from name)
  const availableGrades = useMemo(() => {
    if (!selectedSubjectId) return [];
    const map = new Map<number, { id: number; name: string }>();
    assignments.forEach(a => {
      if (a.periodGradeSubject?.subject?.id !== selectedSubjectId) return;
      const g = a.periodGradeSubject?.periodGrade?.grade;
      if (g && !map.has(g.id)) map.set(g.id, { id: g.id, name: g.name });
    });
    return Array.from(map.values()).sort((a, b) => gradeOrder(a.name) - gradeOrder(b.name));
  }, [assignments, selectedSubjectId]);

  // Derive available sections for the selected subject + grade
  const availableSections = useMemo(() => {
    if (!selectedSubjectId || !selectedGradeId) return [];
    return assignments
      .filter(a =>
        a.periodGradeSubject?.subject?.id === selectedSubjectId &&
        a.periodGradeSubject?.periodGrade?.grade?.id === selectedGradeId
      )
      .map(a => ({ assignmentId: a.id, sectionId: a.sectionId, sectionName: a.section.name }))
      .sort((a, b) => a.sectionName.localeCompare(b.sectionName, 'es'));
  }, [assignments, selectedSubjectId, selectedGradeId]);

  // Auto-select: if only one subject, select it; if only one grade, select it; if only one section, select it
  useEffect(() => {
    if (selectedSubjectId === null && availableSubjects.length === 1) {
      setSelectedSubjectId(availableSubjects[0].id);
    }
  }, [availableSubjects, selectedSubjectId]);

  useEffect(() => {
    if (selectedSubjectId && availableGrades.length === 1 && selectedGradeId === null) {
      setSelectedGradeId(availableGrades[0].id);
    }
  }, [availableGrades, selectedSubjectId, selectedGradeId]);

  useEffect(() => {
    if (availableSections.length === 1 && selectedAssignmentId !== availableSections[0].assignmentId) {
      setSelectedAssignmentId(availableSections[0].assignmentId);
    }
  }, [availableSections, selectedAssignmentId]);

  // If the selected assignment is no longer valid for the current subject+grade
  // (e.g. the teacher changed the year and doesn't teach that section there),
  // try to preserve the same section name; otherwise clear the selection.
  useEffect(() => {
    if (!selectedAssignmentId) return;
    if (availableSections.length === 0) return;

    const current = assignments.find(a => a.id === selectedAssignmentId);
    const currentSectionName = current?.section?.name;
    const stillValid = availableSections.some(s => s.assignmentId === selectedAssignmentId);

    if (!stillValid && currentSectionName) {
      // Try to find the same section name in the new year
      const match = availableSections.find(s => s.sectionName === currentSectionName);
      if (match) {
        setSelectedAssignmentId(match.assignmentId);
      } else {
        setSelectedAssignmentId(null);
      }
    }
  }, [availableSections, selectedAssignmentId, assignments]);

  // Target sections for plan copy: same subject + same grade + same teacher,
  // excluding the current section. Group subjects can also target other grades
  // (the same Subject exists as a different PeriodGradeSubject per grade).
  const copyTargetAssignments = useMemo(() => {
    if (!selectedAssignmentId) return [];
    const current = assignments.find(a => a.id === selectedAssignmentId);
    if (!current) return [];
    const subjectId = current.periodGradeSubject?.subject?.id;
    const isGroupSubject = current.periodGradeSubject?.subject?.subjectGroupId != null;
    return assignments.filter(a => {
      if (a.id === selectedAssignmentId) return false;
      if (a.periodGradeSubjectId === current.periodGradeSubjectId) {
        return a.sectionId !== current.sectionId;
      }
      return isGroupSubject && a.periodGradeSubject?.subject?.id === subjectId;
    });
  }, [assignments, selectedAssignmentId]);

  // Targets for content copy: one entry per other-grade PeriodGradeSubject of
  // the same group subject taught by this teacher (content is per teacher).
  const contentCopyTargets = useMemo(() => {
    if (!selectedAssignmentId) return [];
    const current = assignments.find(a => a.id === selectedAssignmentId);
    if (!current) return [];
    const subjectId = current.periodGradeSubject?.subject?.id;
    if (current.periodGradeSubject?.subject?.subjectGroupId == null) return [];
    const seen = new Set<number>();
    return assignments
      .filter(a =>
        a.id !== selectedAssignmentId &&
        a.periodGradeSubjectId !== current.periodGradeSubjectId &&
        a.periodGradeSubject?.subject?.id === subjectId &&
        !seen.has(a.periodGradeSubjectId) && !!seen.add(a.periodGradeSubjectId)
      )
      .map(a => ({
        periodGradeSubjectId: a.periodGradeSubjectId,
        sectionId: a.sectionId,
        gradeName: a.periodGradeSubject?.periodGrade?.grade?.name || '',
      }));
  }, [assignments, selectedAssignmentId]);

  if (!loading && assignments.length === 0) {
    return (
      <div className="teacher-panel h-full overflow-y-auto theme-page-bg p-4 md:p-8">
        <div className="app-page-header">
          <h1 className="font-headline">Panel Académico</h1>
          <p>Gestión de planificación, contenidos y calificaciones</p>
        </div>
        <div className="app-card p-12 flex flex-col items-center justify-center" style={{ minHeight: 400 }}>
          <div className="w-16 h-16 rounded-2xl flex items-center justify-center mb-6" style={{ backgroundColor: 'color-mix(in srgb, var(--color-accent) 8%, transparent)' }}>
            <BookOutlined style={{ fontSize: 28, color: 'var(--color-accent)' }} />
          </div>
          <h2 className="text-xl font-bold mb-2" style={{ color: 'var(--color-text-main)' }}>No tienes materias asignadas</h2>
          <p className="text-sm max-w-md text-center" style={{ color: 'var(--color-text-muted)' }}>
            Actualmente no tienes asignaciones de materia y sección para el período académico activo.
            Si consideras que esto es un error, por favor contacta al personal administrativo o de control de estudios.
          </p>
        </div>
      </div>
    );
  }



  const handleDeletePlanItem = async (id: number) => {
    if (isSelectedTermBlocked) {
      message.warning('Este lapso está bloqueado. No puedes modificar el plan de evaluación.');
      return;
    }
    try {
      await api.delete(`/evaluation/plan/${id}`);
      message.success('Item eliminado');
      fetchPlanAndStudents();
    } catch {
      message.error('Error al eliminar');
    }
  };


  const getQualificationContext = (assignment: Assignment) => ({
    schoolPeriodId: assignment.periodGradeSubject.periodGrade.schoolPeriod.id,
    gradeId: assignment.periodGradeSubject.periodGrade.grade.id,
    sectionId: assignment.sectionId,
    termId: selectedTerm,
    subjectId: assignment.periodGradeSubject.subject.id,
  });

  const handleSaveScoreInGrid = async (enrollment: StudentEnrollment, evalPlanId: number, score: number | null, remedialScore?: number | null) => {
    if (isSelectedTermBlocked) {
      message.warning('Este lapso está bloqueado. No puedes modificar calificaciones.');
      return;
    }
    const inscriptionSubjectId = enrollment.inscriptionSubjects?.[0]?.id;
    const assignment = assignments.find(a => a.id === selectedAssignmentId);
    if (!assignment || !selectedTerm) return;

    try {
      const payload: any = {
        evaluationPlanId: evalPlanId,
        inscriptionSubjectId,
        inscriptionId: enrollment.id,
        ...getQualificationContext(assignment),
        score: score === null ? 0 : score,
        isAbsent: false,
        observations: ''
      };
      if (remedialScore !== undefined) {
        payload.remedialScore = remedialScore;
      }
      await api.post('/evaluation/qualifications', payload);
      fetchPlanAndStudents();
    } catch {
      message.error('Error al guardar nota');
    }
  };

const handleToggleAbsent = async (enrollment: StudentEnrollment, evalPlanId: number, currentIsAbsent?: boolean) => {
    if (isSelectedTermBlocked) {
      message.warning('Este lapso está bloqueado.');
      return;
    }

    const insSub = enrollment.inscriptionSubjects?.[0];
    const existingQ = insSub?.qualifications?.find(q => q.evaluationPlanId === evalPlanId && matchesSelectedTerm(q));
    const previousScore = existingQ?.score;
    const previousRemedial = existingQ?.remedialScore;

    // Optimistic update: toggle locally immediately
    setStudents(prev => prev.map(s => {
      if (s.id !== enrollment.id) return s;
      const insSubS = s.inscriptionSubjects?.[0];
      if (!insSubS) return s;
      const quals = insSubS.qualifications?.some(q => q.evaluationPlanId === evalPlanId && matchesSelectedTerm(q))
        ? insSubS.qualifications.map(q => q.evaluationPlanId === evalPlanId && matchesSelectedTerm(q)
          ? { ...q, isAbsent: !currentIsAbsent, score: !currentIsAbsent ? 0 : (previousScore ?? q.score), remedialScore: !currentIsAbsent ? null : (previousRemedial ?? q.remedialScore) }
          : q)
        : [...(insSubS.qualifications || []), {
            id: 0, evaluationPlanId: evalPlanId, score: 0, isAbsent: !currentIsAbsent
          }];
      return {
        ...s,
        inscriptionSubjects: [{ ...insSubS, qualifications: quals }]
      };
    }));

    // Sync with backend
    const inscriptionSubjectId = enrollment.inscriptionSubjects?.[0]?.id;
    const assignment = assignments.find(a => a.id === selectedAssignmentId);
    if (!assignment || !selectedTerm) return;
    try {
      await api.post('/evaluation/qualifications', {
        evaluationPlanId: evalPlanId,
        inscriptionSubjectId,
        inscriptionId: enrollment.id,
        ...getQualificationContext(assignment),
        isAbsent: !currentIsAbsent,
        score: !currentIsAbsent ? 0 : (previousScore ?? undefined),
        remedialScore: !currentIsAbsent ? null : (previousRemedial ?? undefined),
        observations: ''
      });
    } catch {
      message.error('Error al cambiar estado de inasistencia');
      fetchPlanAndStudents(); // revert to server state on error
    }
  };

  const handleSaveRemedialScoreInGrid = async (enrollment: StudentEnrollment, evalPlanId: number, remedialScore: number | null) => {
    if (isSelectedTermBlocked) {
      message.warning('Este lapso está bloqueado. No puedes modificar calificaciones.');
      return;
    }
    const inscriptionSubjectId = enrollment.inscriptionSubjects?.[0]?.id;
    const assignment = assignments.find(a => a.id === selectedAssignmentId);
    if (!assignment || !selectedTerm) return;

    try {
      await api.post('/evaluation/qualifications', {
        evaluationPlanId: evalPlanId,
        inscriptionSubjectId,
        inscriptionId: enrollment.id,
        ...getQualificationContext(assignment),
        remedialScore: remedialScore,
        observations: ''
      });
      // message.success(`Nota remedial guardada para ${enrollment.student?.lastName}`);
      fetchPlanAndStudents();
    } catch {
      message.error('Error al guardar nota remedial');
    }
  };

  const handleOpenEditRequest = (qualificationId: number, currentScore: number | null) => {
    setEditRequestQualificationId(qualificationId);
    setEditRequestJustification('');
    setEditRequestCurrentScore(currentScore);
    setEditRequestRequestedScore(null);
    setEditRequestModalOpen(true);
  };

  const handleSubmitEditRequest = async () => {
    if (!editRequestQualificationId) return;
    if (!editRequestJustification.trim()) {
      message.warning('La justificación es obligatoria');
      return;
    }
    if (editRequestRequestedScore == null) {
      message.warning('Debe indicar la nota que desea colocar');
      return;
    }
    setEditRequestSubmitting(true);
    try {
      await api.post('/evaluation/grade-edit-request', {
        qualificationId: editRequestQualificationId,
        justification: editRequestJustification.trim(),
        currentScore: editRequestCurrentScore,
        requestedScore: editRequestRequestedScore,
      });
      message.success('Solicitud enviada a Control de Estudios');
      setEditRequestModalOpen(false);
      setEditRequestJustification('');
      setEditRequestQualificationId(null);
      setEditRequestCurrentScore(null);
      setEditRequestRequestedScore(null);
    } catch (err: any) {
      const msg = err?.response?.data?.message || 'Error al enviar solicitud';
      message.error(msg);
    } finally {
      setEditRequestSubmitting(false);
    }
  };

  const planColumns: ColumnsType<EvaluationPlanItem> = [
    { title: '#', key: 'rowIndex', width: 40, fixed: 'left' as const, align: 'center' as const,
      render: (_: unknown, __: EvaluationPlanItem, idx: number) => idx + 1
    },
    { title: 'Descripción Breve', key: 'shortDescription', width: 180,
      render: (_: unknown, r: EvaluationPlanItem) => r.shortDescription || <span style={{ color: '#999' }}>—</span>
    },
    { title: 'Estrategia de Evaluación', key: 'description', width: 200,
      render: (_: unknown, r: EvaluationPlanItem) => <span style={{ fontWeight: 600 }}>{r.estrategiaCatalog?.name || r.description}</span>
    },
    { title: 'Técnica', key: 'tecnica', width: 120,
      render: (_: unknown, r: EvaluationPlanItem) => r.tecnicaCatalog?.name || <span style={{ color: '#999' }}>—</span>
    },
    { title: 'Instrumento', key: 'instrumento', width: 120,
      render: (_: unknown, r: EvaluationPlanItem) => r.instrumentoCatalog?.name || <span style={{ color: '#999' }}>—</span>
    },
    { title: 'Contenidos Temáticos', key: 'thematicContents', width: 220,
      render: (_: unknown, r: EvaluationPlanItem) => {
        if (!r.thematicContents || r.thematicContents.length === 0)
          return <span style={{ color: '#999' }}>—</span>;
        return (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
            {r.thematicContents.map(c => (
              <li key={c.id}>{contentIndexLabel.get(c.id) ? `${contentIndexLabel.get(c.id)} ` : ''}{c.title}{c.thematicComponent ? <span style={{ color: '#999', fontSize: 10 }}> ({c.thematicComponent.title})</span> : null}</li>
            ))}
          </ul>
        );
      }
    },
    { title: 'Criterios', key: 'criteria', width: 280,
      render: (_: unknown, r: EvaluationPlanItem) => {
        if (!r.criteria || r.criteria.length === 0) return <span style={{ color: '#999' }}>—</span>;
        return (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
            {r.criteria.map(c => (
              <li key={c.id}>
                <span style={{ fontWeight: 500 }}>{c.name}</span> ({c.points} pts)
                {c.indicators && c.indicators.length > 0 && (
                  <ul style={{ margin: '2px 0 0 0', paddingLeft: 16, fontSize: 11, color: 'var(--color-text-muted, #888)' }}>
                    {c.indicators.map(ind => (
                      <li key={ind.id}>{ind.name} ({ind.points} pts)</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        );
      }
    },
    { title: 'Porcentaje', dataIndex: 'percentage', key: 'percentage', render: (val: number) => `${val}%`, width: 90 },
    { title: 'Puntaje', key: 'points', width: 90, render: (_: unknown, r: EvaluationPlanItem) => `${((r.percentage / 100) * maxGrade).toFixed(1)} pts` },
    {
      title: 'Tipo de Evaluación',
      key: 'evaluationType',
      children: [
        { title: 'Intra', key: 'intra', width: 60, align: 'center' as const, render: (_: unknown, r: EvaluationPlanItem) => (r.evaluationType || '').split(',').includes('intra') ? <Tag color="blue" style={{ margin: 0 }}>✓</Tag> : <span style={{ color: '#ccc' }}>—</span> },
        { title: 'Inter', key: 'inter', width: 60, align: 'center' as const, render: (_: unknown, r: EvaluationPlanItem) => (r.evaluationType || '').split(',').includes('inter') ? <Tag color="green" style={{ margin: 0 }}>✓</Tag> : <span style={{ color: '#ccc' }}>—</span> },
        { title: 'Trans', key: 'trans', width: 60, align: 'center' as const, render: (_: unknown, r: EvaluationPlanItem) => (r.evaluationType || '').split(',').includes('trans') ? <Tag color="purple" style={{ margin: 0 }}>✓</Tag> : <span style={{ color: '#ccc' }}>—</span> },
      ],
    },
    { title: 'Fecha', dataIndex: 'date', key: 'date', render: (val: string) => dayjs(val).format('DD/MM/YYYY'), width: 100 },
    {
      title: 'Acciones',
      key: 'actions',
      width: 90,
      render: (_: unknown, record: EvaluationPlanItem) => (
        <Space>
          {!isSelectedTermBlocked && !isReadOnly && (
            <>
              <Button
                icon={<EditOutlined />}
                onClick={() => {
                  setEditingItem(record);
                  setShowPlanModal(true);
                }}
              />
              <Popconfirm
                title="¿Eliminar esta evaluación del plan?"
                description={`"${record.shortDescription || record.estrategiaCatalog?.name || record.description}" — se eliminarán también sus criterios y calificaciones asociadas.`}
                okText="Eliminar"
                cancelText="Cancelar"
                okButtonProps={{ danger: true }}
                onConfirm={() => handleDeletePlanItem(record.id)}
              >
                <Button icon={<DeleteOutlined />} danger />
              </Popconfirm>
            </>
          )}
        </Space>
      )
    }
  ];


const totalPercentage = evaluationPlan?.reduce((acc, curr) => acc + Number(curr?.percentage || 0), 0) || 0;

  const handleCopyPlan = async () => {
    if (!selectedAssignmentId || copyTargetAssignmentIds.length === 0) return;
    const current = assignments.find(a => a.id === selectedAssignmentId);
    if (!current || !selectedTerm) return;
    setCopySubmitting(true);
    try {
      // Selected checkboxes are assignment ids — group sections by their
      // PeriodGradeSubject so cross-grade targets go in separate groups.
      const selected = copyTargetAssignments.filter(a => copyTargetAssignmentIds.includes(a.id));
      const byPgs = new Map<number, number[]>();
      for (const a of selected) {
        const list = byPgs.get(a.periodGradeSubjectId) || [];
        list.push(a.sectionId);
        byPgs.set(a.periodGradeSubjectId, list);
      }
      const res = await api.post('/evaluation/copy-plan', {
        sourcePeriodGradeSubjectId: current.periodGradeSubjectId,
        sourceSectionId: current.sectionId,
        targets: [...byPgs.entries()].map(([periodGradeSubjectId, sectionIds]) => ({
          periodGradeSubjectId,
          sectionIds,
        })),
        termId: selectedTerm,
      });
      const data = res.data;
      const created = data.results?.filter((r: any) => r.created > 0).length || 0;
      const skipped = data.results?.filter((r: any) => r.skipped > 0).length || 0;
      if (created > 0 && skipped === 0) {
        message.success(`Plan copiado a ${created} sección${created > 1 ? 'es' : ''}`);
      } else if (created > 0 && skipped > 0) {
        message.warning(`Copiado a ${created} sección${created > 1 ? 'es' : ''}, ${skipped} ya tenían plan y se omitieron`);
      } else if (created === 0 && skipped > 0) {
        message.info('Las secciones seleccionadas ya tenían un plan de evaluación');
      }
      setCopyModalOpen(false);
      setCopyTargetAssignmentIds([]);
    } catch (error: any) {
      message.error(error.response?.data?.message || 'Error al copiar el plan');
    } finally {
      setCopySubmitting(false);
    }
  };

  const handleCopyContent = async (target: { periodGradeSubjectId: number; sectionId: number; gradeName: string }) => {
    const current = assignments.find(a => a.id === selectedAssignmentId);
    if (!current || !selectedTerm) return;
    setContentCopySubmitting(true);
    try {
      const res = await api.post('/thematic-components/copy', {
        sourcePeriodGradeSubjectId: current.periodGradeSubjectId,
        sourceSectionId: current.sectionId,
        targetPeriodGradeSubjectId: target.periodGradeSubjectId,
        targetSectionId: target.sectionId,
        termId: selectedTerm,
      });
      const d = res.data;
      const parts: string[] = [];
      if (d.createdComponents) parts.push(`${d.createdComponents} componente${d.createdComponents > 1 ? 's' : ''}`);
      if (d.createdContents) parts.push(`${d.createdContents} contenido${d.createdContents > 1 ? 's' : ''}`);
      if (d.createdLearnings) parts.push(`${d.createdLearnings} aprendizaje${d.createdLearnings > 1 ? 's' : ''}`);
      if (parts.length === 0) {
        message.info(`${target.gradeName} ya tenía este contenido`);
      } else {
        message.success(`Copiado a ${target.gradeName}: ${parts.join(', ')}`);
      }
      setContentCopyModalOpen(false);
    } catch (error: any) {
      message.error(error.response?.data?.message || 'Error al copiar el contenido');
    } finally {
      setContentCopySubmitting(false);
    }
  };

  const downloadOfficialGradeReport = async () => {
    if (!selectedAssignmentId) return;
    try {
      const res = await api.get(`/evaluation/export-grades-oficial/${selectedAssignmentId}`, {
        params: { filled: 'true', term: selectedTerm ?? undefined },
        responseType: 'blob',
      });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', 'acta-de-notas.xlsx');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch {
      message.error('Error al descargar el acta de notas');
    }
  };

  const downloadPlanningExcel = async () => {
    if (!selectedAssignmentId || !selectedTerm) return;
    try {
      const res = await api.get(`/evaluation/export-planning/${selectedAssignmentId}`, {
        params: { term: selectedTerm },
        responseType: 'blob',
      });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', 'planificacion.xlsx');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch {
      message.error('Error al generar el Excel de planificación');
    }
  };

  const handlePrintNomina = async () => {
    if (!selectedAssignmentId) return;
    const assignment = assignments.find(a => a.id === selectedAssignmentId);
    if (!assignment) return;
    const grade = assignment.periodGradeSubject?.periodGrade?.grade;
    const schoolPeriod = assignment.periodGradeSubject?.periodGrade?.schoolPeriod;
    if (!grade || !schoolPeriod) return;
    setNominaGenerating(true);
    try {
      const count = await generateSingleNomina({
        gradeId: grade.id,
        sectionId: assignment.sectionId,
        schoolPeriodId: schoolPeriod.id,
        gradeName: grade.name,
        sectionName: assignment.section?.name || '',
        periodName: schoolPeriod.name || '',
        institutionName: settings.name,
      });
      message.success(`Nómina generada (${count} estudiantes)`);
    } catch (error) {
      console.error('Error generando nómina:', error);
      message.error('Error al generar la nómina');
    } finally {
      setNominaGenerating(false);
    }
  };

  // ── Paste handler: distribute clipboard values across grade cells ──
  const handleGradePaste = (e: React.ClipboardEvent<HTMLInputElement>, startRow: number, startCol: number) => {
    if (isReadOnly || isSelectedTermBlocked) return;
    e.preventDefault();

    const raw = e.clipboardData.getData('text');
    if (!raw) return;

    // Parse clipboard into a 2D grid (rows separated by \n, columns by \t)
    // Only trim trailing empty lines (e.g. final newline); keep blank rows in the middle
    // so that empty cells from Excel/Word are respected as null grades.
    const allLines = raw.split(/\r?\n/);
    let grid: string[][] = allLines.map(line => line.split(/\t/).map(c => c.trim()));
    // Remove trailing empty lines
    while (grid.length > 0 && grid[grid.length - 1].every(c => c === '')) {
      grid.pop();
    }
    // Remove leading empty lines
    while (grid.length > 0 && grid[0].every(c => c === '')) {
      grid.shift();
    }

    if (grid.length === 0) return;

    const isVertical = grid.length > 1 && (grid[0].length === 1 || grid.every(row => row.length === 1));
    const isHorizontal = grid.length === 1 && grid[0].length > 1;

    // Flatten values into a simple list
    const values: string[] = isVertical
      ? grid.map(row => row[0])
      : isHorizontal
        ? grid[0]
        : grid.flat();

    if (values.length === 0) return;

    // Use the same canonical sort as the nómina: document type → document number → lastName → firstName
    const sortedStudents = [...students].sort(compareNominaStudents);

    const targets: { row: number; col: number; enrollment: StudentEnrollment; evalPlanId: number }[] = [];

    if (isVertical || (!isHorizontal && !isVertical)) {
      for (let i = 0; i < values.length; i++) {
        const row = startRow + i;
        const col = startCol;
        if (row >= sortedStudents.length) break;
        const enrollment = sortedStudents[row];
        if (!enrollment || !evaluationPlan[col]) break;
        targets.push({ row, col, enrollment, evalPlanId: evaluationPlan[col].id });
      }
    } else {
      for (let i = 0; i < values.length; i++) {
        const row = startRow;
        const col = startCol + i;
        if (col >= evaluationPlan.length) break;
        const enrollment = sortedStudents[row];
        if (!enrollment || !evaluationPlan[col]) break;
        targets.push({ row, col, enrollment, evalPlanId: evaluationPlan[col].id });
      }
    }

    if (targets.length === 0) return;

    // Parse and validate all values first
    // Empty values are respected as null (blank cell), not skipped.
    const parsed: { target: typeof targets[0]; score: number | null }[] = [];
    let skippedCount = 0;

    for (let i = 0; i < targets.length; i++) {
      const valStr = values[i].replace(/[^0-9]/g, '');
      if (valStr === '') {
        // Empty cell from clipboard → blank grade (null)
        parsed.push({ target: targets[i], score: null });
        continue;
      }
      const val = parseInt(valStr, 10);
      if (isNaN(val) || val < 0 || val > maxGrade) { skippedCount++; continue; }
      parsed.push({ target: targets[i], score: val === 0 ? null : val });
    }

    if (parsed.length === 0) {
      if (skippedCount > 0) message.warning(`${skippedCount} valor(es) inválido(s) o vacío(s)`);
      return;
    }

    // Optimistic update: update all qualifications in the students state at once
    setStudents(prev => prev.map(s => {
      const updates = parsed.filter(p => p.target.enrollment.id === s.id);
      if (updates.length === 0) return s;
      const insSub = s.inscriptionSubjects?.[0];
      if (!insSub) return s;
      const quals = [...(insSub.qualifications || [])];
      for (const u of updates) {
        const idx = quals.findIndex(q => q.evaluationPlanId === u.target.evalPlanId);
        if (idx >= 0) {
          quals[idx] = { ...quals[idx], score: u.score ?? 0, isAbsent: false };
        } else {
          quals.push({ id: 0, evaluationPlanId: u.target.evalPlanId, score: u.score ?? 0, isAbsent: false, remedialScore: null });
        }
      }
      return { ...s, inscriptionSubjects: [{ ...insSub, qualifications: quals }] };
    }));

    // Update input elements visually
    for (const p of parsed) {
      const inputEl = document.getElementById(`grade-${p.target.row}-${p.target.col}`) as HTMLInputElement | null;
      if (inputEl) inputEl.value = p.score === null ? '' : padGrade(p.score);
    }

    // Save all notes to backend in sequential batches, then refresh once
    const assignment = assignments.find(a => a.id === selectedAssignmentId);
    if (!assignment || !selectedTerm) return;
    const BATCH_SIZE = 3;
    let failedCount = 0;
    const saveOne = async (p: typeof parsed[number], retries = 2): Promise<boolean> => {
      const inscriptionSubjectId = p.target.enrollment.inscriptionSubjects?.[0]?.id;
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          await api.post('/evaluation/qualifications', {
            evaluationPlanId: p.target.evalPlanId,
            inscriptionSubjectId,
            inscriptionId: p.target.enrollment.id,
            ...getQualificationContext(assignment),
            score: p.score === null ? 0 : p.score,
            isAbsent: false,
            observations: '',
          });
          return true;
        } catch {
          if (attempt < retries) {
            await new Promise(r => setTimeout(r, 200 * (attempt + 1)));
          }
        }
      }
      return false;
    };
    const saveBatch = async (items: typeof parsed) => {
      await Promise.all(items.map(p => saveOne(p).then(ok => { if (!ok) failedCount++; })));
    };
    (async () => {
      for (let i = 0; i < parsed.length; i += BATCH_SIZE) {
        await saveBatch(parsed.slice(i, i + BATCH_SIZE));
      }
      if (failedCount > 0) {
        message.warning(`${failedCount} nota(s) no se pudieron guardar`);
      }
      setTimeout(() => fetchPlanAndStudents(), 100);
    })();

    // Move focus to the last processed cell
    const lastTarget = parsed[parsed.length - 1].target;
    setTimeout(() => {
      const lastInput = document.getElementById(`grade-${lastTarget.row}-${lastTarget.col}`) as HTMLInputElement | null;
      if (lastInput) lastInput.focus();
    }, 0);

    message.success(`${parsed.length} nota(s) pegada(s)${skippedCount > 0 ? `, ${skippedCount} omitida(s)` : ''}`);
  };

  // ── Thematic Component handlers ──────────────────────────────────
  const handleCreateComponent = async (title: string) => {
    if (!selectedAssignmentId || !selectedTerm) return;
    const assignment = assignments.find(a => a.id === selectedAssignmentId);
    if (!assignment) return;
    try {
      await api.post('/thematic-components', {
        periodGradeSubjectId: assignment.periodGradeSubjectId,
        sectionId: assignment.sectionId,
        termId: selectedTerm,
        title,
      });
      fetchThematicComponents();
    } catch {
      message.error('Error al crear componente');
    }
  };

  const handleUpdateComponent = async (id: number, title: string) => {
    try {
      await api.put(`/thematic-components/${id}`, { title });
      fetchThematicComponents();
    } catch {
      message.error('Error al actualizar componente');
    }
  };

  const handleDeleteComponent = async (id: number) => {
    try {
      await api.delete(`/thematic-components/${id}`);
      fetchThematicComponents();
    } catch {
      message.error('Error al eliminar componente');
    }
  };

  const handleCreateContent = async (componentId: number, title: string) => {
    try {
      await api.post(`/thematic-components/${componentId}/contents`, { title });
      fetchThematicComponents();
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Error al crear contenido');
      throw err;
    }
  };

  const handleUpdateContent = async (contentId: number, title: string) => {
    try {
      await api.put(`/thematic-components/contents/${contentId}`, { title });
      fetchThematicComponents();
    } catch {
      message.error('Error al actualizar contenido');
    }
  };

  const handleDeleteContent = async (contentId: number) => {
    try {
      await api.delete(`/thematic-components/contents/${contentId}`);
      fetchThematicComponents();
    } catch {
      message.error('Error al eliminar contenido');
    }
  };

  const handleReorderContents = async (componentId: number, contentIds: number[]) => {
    void componentId;
    try {
      await api.patch('/thematic-components/contents/reorder', { contentIds });
      fetchThematicComponents();
      fetchPlanAndStudents();
    } catch {
      message.error('Error al reordenar contenidos');
      fetchThematicComponents();
    }
  };

  const handleReorderComponents = async (componentIds: number[]) => {
    try {
      await api.patch('/thematic-components/reorder', { componentIds });
      fetchThematicComponents();
      fetchPlanAndStudents();
    } catch {
      message.error('Error al reordenar componentes');
      fetchThematicComponents();
    }
  };

  const handleCreateLearning = async (contentIds: number[], description: string) => {
    try {
      await api.post('/thematic-components/learnings', { contentIds, description });
      fetchThematicComponents();
    } catch {
      message.error('Error al crear aprendizaje esperado');
    }
  };

  const handleDeleteLearning = async (learningId: number) => {
    try {
      await api.delete(`/thematic-components/learnings/${learningId}`);
      fetchThematicComponents();
    } catch {
      message.error('Error al eliminar aprendizaje');
    }
  };

  const handleUpdateLearning = async (learningId: number, description: string, contentIds?: number[]) => {
    try {
      await api.put(`/thematic-components/learnings/${learningId}`, { description, contentIds });
      fetchThematicComponents();
    } catch {
      message.error('Error al actualizar aprendizaje');
    }
  };

  const playBeep = () => {
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = 800;
      gain.gain.value = 0.1;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.15);
    } catch { /* audio not available */ }
  };

  return (
    <div className="teacher-panel h-full overflow-y-auto theme-page-bg p-4 md:p-8">
      <style>{`
        .grading-row:hover td { background-color: color-mix(in srgb, var(--color-accent) 8%, transparent) !important; }
        .grading-row td { transition: background-color 0.2s; }
        .grading-cell .ant-input-number-input { text-align: center !important; padding: 0 !important; }
        @keyframes flash-red {
          0%, 100% { outline: 3px solid #ef4444; }
          50% { outline: 3px solid transparent; }
        }
        .grade-invalid { animation: flash-red 0.5s ease-in-out 3; }
        .grading-absent { position: relative; }
        .grading-absent::before {
          content: 'NP';
          position: absolute;
          inset: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          background: #fef2f2;
          color: #dc2626;
          font-weight: 700;
          font-size: 14px;
          pointer-events: none;
          z-index: 1;
        }
        .grading-absent input { opacity: 0; }
        /* Lapso grade typed by hand: the evaluations are struck out and hatched — they do not count */
        .grading-overridden { background-image: repeating-linear-gradient(135deg, rgba(180, 83, 9, 0.14) 0 4px, transparent 4px 9px); }
        .grading-overridden input, .grading-overridden .ant-input-number-input {
          text-decoration: line-through; text-decoration-thickness: 2px; text-decoration-color: #b45309; opacity: 0.55;
        }
        /* table row hover handled by global theme rules */
        /* Luxury Scrollbar */
        .grading-table-container::-webkit-scrollbar { height: 8px; width: 8px; }
        .grading-table-container::-webkit-scrollbar-thumb { background: rgba(15, 23, 42, 0.18); border-radius: 4px; }
        .grading-table-container::-webkit-scrollbar-track { background: rgba(15, 23, 42, 0.04); }

        /* Hide scrollbar on drag-scroll containers (Chrome/Safari/Edge) */
        .drag-scroll-container::-webkit-scrollbar { display: none; }
        
        .luxury-segmented .ant-segmented-item-selected {
          background-color: var(--color-accent) !important;
          color: white !important;
          font-weight: 600;
          box-shadow: 0 4px 6px -1px rgb(0 0 0 / 0.1);
        }
        .ant-table-thead > tr > th {
          background-color: color-mix(in srgb, var(--color-text-main) 4%, var(--color-content-bg)) !important;
          color: var(--color-text-main) !important;
        }
        .ant-table-tbody > tr > td {
          background-color: var(--color-content-bg) !important;
        }
      `}</style>
      
      {/* Header */}
      <div className="app-page-header">
        <h1 className="font-headline">Configuración del Plan de Evaluación</h1>
        <p>Gestiona contenidos, evaluaciones y calificaciones por lapso académico</p>
      </div>

      {/* Top Grid Panels */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 mb-8">
        {/* Subjects & Terms combined in a single card-like block or flex */}
        <div className="teacher-top-grid xl:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-6 min-w-0">
          {/* Asignaturas Seleccionables — 3 niveles: materia → año → sección */}
          <div className="app-card app-card-hover p-5 flex flex-col min-w-0">
            <span className="text-[10px] font-bold uppercase tracking-widest mb-2" style={{ color: 'var(--color-text-muted)' }}>Seleccionar Asignatura</span>

            {repairMode ? (
              <Spin spinning={revisionLoading}>
                {revisionAssignments.length === 0 ? (
                  <Empty description="No tienes materias con estudiantes pendientes de revisión" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                ) : (
                  <>
                    <div className="flex gap-2.5 overflow-x-auto pb-2 shrink-0" style={{ minHeight: 64, scrollbarWidth: 'none', msOverflowStyle: 'none', overscrollBehaviorX: 'contain' }}>
                      {revisionSubjects.map(subjectName => {
                        const isSelected = selectedRevisionAssignment?.subjectName === subjectName;
                        const { Icon, color } = getSubjectVisual({ name: subjectName });
                        const firstAssignment = revisionAssignments.find(a => a.subjectName === subjectName);
                        return (
                          <div
                            key={subjectName}
                            onClick={() => firstAssignment && setSelectedRevisionKey(`${firstAssignment.periodGradeSubjectId}-${firstAssignment.sectionId}`)}
                            className="cursor-pointer min-w-[180px] rounded-xl p-3 transition-all flex items-center gap-3 border-none"
                            style={{ backgroundColor: isSelected ? 'var(--color-accent)' : 'var(--color-inactive)', color: isSelected ? 'var(--color-header-text)' : 'var(--color-text-main)' }}
                          >
                            <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0" style={{ backgroundColor: isSelected ? 'rgba(255,255,255,0.2)' : withAlpha(color, 0.12) }}>
                              <Icon style={{ color: isSelected ? '#fff' : color, fontSize: 18 }} />
                            </div>
                            <div className="font-bold text-sm leading-tight line-clamp-2 min-w-0" style={{ color: 'inherit' }}>{subjectName}</div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="tp-selector-row flex gap-2 mt-3 w-full" style={{ minHeight: 40 }}>
                      {revisionGradesBySubject.map(gradeName => {
                        const isSelected = selectedRevisionAssignment?.gradeName === gradeName;
                        const firstAssignment = revisionAssignments.find(a => a.subjectName === selectedRevisionAssignment?.subjectName && a.gradeName === gradeName);
                        return (
                          <button
                            key={gradeName}
                            onClick={() => firstAssignment && setSelectedRevisionKey(`${firstAssignment.periodGradeSubjectId}-${firstAssignment.sectionId}`)}
                            className="flex-1 min-w-0 py-2.5 text-sm font-bold rounded-lg transition-all border-none cursor-pointer truncate"
                            style={{ backgroundColor: isSelected ? 'var(--color-accent)' : 'var(--color-inactive)', color: isSelected ? 'var(--color-header-text)' : 'var(--color-text-main)' }}
                          >
                            {gradeName}
                          </button>
                        );
                      })}
                    </div>
                    <div className="tp-selector-row flex gap-2 mt-2 w-full" style={{ minHeight: 40 }}>
                      {revisionSections.map(assignment => {
                        const isSelected = `${assignment.periodGradeSubjectId}-${assignment.sectionId}` === selectedRevisionKey;
                        return (
                          <button
                            key={`${assignment.periodGradeSubjectId}-${assignment.sectionId}`}
                            onClick={() => setSelectedRevisionKey(`${assignment.periodGradeSubjectId}-${assignment.sectionId}`)}
                            className="flex-1 min-w-0 py-2.5 text-sm font-bold rounded-lg transition-all border-none cursor-pointer truncate"
                            style={{ backgroundColor: isSelected ? 'var(--color-accent)' : 'var(--color-inactive)', color: isSelected ? 'var(--color-header-text)' : 'var(--color-text-main)' }}
                          >
                            {assignment.sectionName}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </Spin>
            ) : (
            <>

            {/* Nivel 1: Materia (scroll horizontal con drag, sin repetir, con icono+color) */}
            <div
              ref={dragScroll.ref}
              onMouseDown={dragScroll.onMouseDown}
              onMouseMove={dragScroll.onMouseMove}
              onMouseUp={dragScroll.onMouseUp}
              onMouseLeave={dragScroll.onMouseLeave}
              onClickCapture={dragScroll.onClickCapture}
              className="flex gap-2.5 overflow-x-auto pb-2 shrink-0 drag-scroll-container"
              style={{ minHeight: 64, cursor: 'grab', scrollbarWidth: 'none', msOverflowStyle: 'none', userSelect: 'none', WebkitUserSelect: 'none', overscrollBehaviorX: 'contain' }}
            >
              {availableSubjects.map(s => {
                const isSelected = s.id === selectedSubjectId;
                const { Icon, color } = getSubjectVisual({ name: s.name });
                return (
                  <div
                    key={s.id}
                    onClick={() => {
                      setSelectedSubjectId(s.id);
                      setSelectedGradeId(null);
                      setSelectedAssignmentId(null);
                    }}
                    className="cursor-pointer min-w-[180px] rounded-xl p-3 transition-all flex items-center gap-3 border-none"
                    style={{
                      backgroundColor: isSelected ? 'var(--color-accent)' : 'var(--color-inactive)',
                      color: isSelected ? 'var(--color-header-text)' : 'var(--color-text-main)',
                    }}
                  >
                    <div
                      className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: isSelected ? 'rgba(255,255,255,0.2)' : withAlpha(color, 0.12),
                      }}
                    >
                      <Icon style={{ color: isSelected ? '#fff' : color, fontSize: 18 }} />
                    </div>
                    <div className="font-bold text-sm leading-tight line-clamp-2 min-w-0" style={{ color: 'inherit' }}>
                      {s.name}
                    </div>
                  </div>
                );
              })}
              {availableSubjects.length === 0 && (
                <span className="text-xs self-center" style={{ color: 'var(--color-text-muted)' }}>Sin materias</span>
              )}
            </div>

            {/* Nivel 2: Año — altura fija para evitar layout shift */}
            <div className="tp-selector-row flex gap-2 mt-3 w-full" style={{ minHeight: 40 }}>
              {selectedSubjectId && availableGrades.map(g => {
                const isSelected = g.id === selectedGradeId;
                return (
                  <button
                    key={g.id}
                    onClick={() => {
                      setSelectedGradeId(g.id);
                    }}
                    className="flex-1 min-w-0 py-2.5 text-sm font-bold rounded-lg transition-all border-none cursor-pointer truncate"
                    style={{
                      backgroundColor: isSelected ? 'var(--color-accent)' : 'var(--color-inactive)',
                      color: isSelected ? 'var(--color-header-text)' : 'var(--color-text-main)',
                    }}
                  >
                    {g.name}
                  </button>
                );
              })}
            </div>

            {/* Nivel 3: Sección — altura fija para evitar layout shift */}
            <div className="tp-selector-row flex gap-2 mt-2 w-full" style={{ minHeight: 40 }}>
              {selectedGradeId && availableSections.map(sec => {
                const isSelected = sec.assignmentId === selectedAssignmentId;
                return (
                  <button
                    key={sec.assignmentId}
                    onClick={() => setSelectedAssignmentId(sec.assignmentId)}
                    className="flex-1 min-w-0 py-2.5 text-sm font-bold rounded-lg transition-all border-none cursor-pointer truncate"
                    style={{
                      backgroundColor: isSelected ? 'var(--color-accent)' : 'var(--color-inactive)',
                      color: isSelected ? 'var(--color-header-text)' : 'var(--color-text-main)',
                    }}
                  >
                    {sec.sectionName}
                  </button>
                );
              })}
            </div>
            </>
            )}
          </div>

          {/* Lazos */}
          <div className="app-card app-card-hover p-5 flex flex-col justify-center min-w-0">
            <div className="flex items-center justify-between mb-3">
              <span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: 'var(--color-text-muted)' }}>Lapso Académico</span>
              {isSelectedTermBlocked && <Tag color="error">Cerrado</Tag>}
            </div>
            <div className="term-selector flex p-1 gap-2 rounded-xl w-full" style={{ backgroundColor: 'var(--color-input-bg)' }}>
              {availableTerms.map(term => {
                const isSelected = !repairMode && selectedTerm === term.id;
                const activeTerm = availableTerms.find(t => t.isActive);
                const activeOrder = activeTerm?.order ?? null;
                // Future terms (order > active) are disabled/greyed out
                const isFuture = activeOrder !== null && term.order > activeOrder;
                // Past terms (order < active) are clickable but attenuated
                const isPast = activeOrder !== null && term.order < activeOrder;
                return (
                  <button
                    key={term.id}
                    onClick={() => { if (!isFuture) { if (repairMode) exitRepairMode(); setSelectedTerm(term.id); } }}
                    disabled={isFuture}
                    className="flex-1 min-w-0 py-2 text-sm font-bold rounded-lg transition-all flex justify-center items-center gap-2 border-none"
                    style={{
                      backgroundColor: isSelected ? 'var(--color-accent)' : 'var(--color-inactive)',
                      color: isSelected ? 'var(--color-header-text)' : 'var(--color-text-main)',
                      opacity: isFuture ? 0.4 : (isPast && !isSelected ? 0.65 : 1),
                      cursor: isFuture ? 'not-allowed' : 'pointer'
                    }}
                  >
                    <span className="truncate">{term.name}</span>
                    {term.isBlocked && <LockOutlined style={{ opacity: 0.8 }} />}
                  </button>
                );
              })}
              {revisionOpen && (
                <button
                  key="repair-period"
                  onClick={enterRepairMode}
                  className="flex-1 min-w-0 py-2 text-sm font-bold rounded-lg transition-all flex justify-center items-center gap-2 border-none"
                  style={{
                    backgroundColor: repairMode ? 'var(--color-accent)' : 'var(--color-inactive)',
                    color: repairMode ? 'var(--color-header-text)' : 'var(--color-text-main)',
                    cursor: 'pointer',
                  }}
                >
                  <ToolOutlined />
                  Revisión
                </button>
              )}
              {availableTerms.length === 0 && !revisionOpen && <div className="text-[var(--color-text-muted)] text-sm text-center w-full py-2">Sin lapsos</div>}
            </div>
          </div>
        </div>

        {/* Progress Planificado */}
        <div className="app-card app-card-hover p-6 flex flex-col justify-center relative overflow-hidden min-w-0">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-black text-lg m-0" style={{ color: 'var(--color-text-main)' }}>Total Planificado</h3>
            <span className={`text-[10px] uppercase font-bold px-3 py-1 rounded-full ${totalPercentage === 100 ? 'bg-green-100 text-green-700' : totalPercentage > 100 ? 'bg-red-100 text-red-700' : 'bg-orange-100 text-orange-700'}`}>
              {totalPercentage}% Completado
            </span>
          </div>
          <p className="text-xs font-semibold text-[var(--color-text-muted)] mb-2">Avance del periodo actual</p>
          
          <div className="h-3 w-full rounded-full mt-2 mb-2 relative overflow-hidden" style={{ backgroundColor: 'var(--color-inactive)' }}>
            <div 
              className={`h-full rounded-full transition-all duration-1000 ${totalPercentage === 100 ? 'bg-green-500' : totalPercentage > 100 ? 'bg-red-500' : ''}`} 
              style={{ 
                width: `${Math.min(totalPercentage, 100)}%`,
                backgroundColor: (totalPercentage <= 100 && totalPercentage !== 100) ? 'var(--color-accent)' : undefined 
              }} 
            />
          </div>
          <div className="flex justify-between text-[11px] font-bold text-[var(--color-text-muted)] mb-4">
            <span>0%</span>
            <span style={{ color: 'var(--color-accent)' }}>{totalPercentage}% de 100%</span>
            <span>100%</span>
          </div>
          
          {totalPercentage < 100 && (
            <div className="bg-orange-50 text-orange-700 text-xs p-3 rounded-xl border border-orange-100 font-medium flex gap-2 items-start mt-auto">
               <span>ℹ️</span> Faltan {100 - totalPercentage}% por asignar para completar el plan de evaluación.
            </div>
          )}
          {totalPercentage === 100 && (
             <div className="bg-green-50 text-green-700 text-xs p-3 rounded-xl border border-green-100 font-medium flex gap-2 items-start mt-auto">
               <span>✅</span> Exito. Planificación distribuida correctamente al 100%.
            </div>
          )}
        </div>
      </div>

      {isSelectedTermBlocked && (
        <Alert
          message="Lapso bloqueado"
          description="Este lapso está bloqueado. No puedes modificar la planificación ni las notas."
          type="warning"
          showIcon
           className="mb-8 rounded-xl border-orange-200 bg-orange-50"
        />
      )}

      {/* Main Tabs content equivalent */}
      <div className="app-card p-6 mb-8">
        <Tabs
          activeKey={activeTab}
          tabBarExtraContent={(
            <div className="tp-tab-extra flex items-center gap-4">
              {repairMode && activeTab === 'repair-grades' && revisionDetail && (
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  onClick={handleSaveRevisionGrades}
                  loading={revisionSaving}
                  disabled={revisionGradesFinalized}
                >
                  Guardar notas
                </Button>
              )}
              {repairMode && activeTab === 'repair-grades' && selectedRevisionAssignment && (
                <Button
                  icon={<DownloadOutlined />}
                  onClick={async () => {
                    try {
                      const res = await api.get(`/revision-grades/export/${selectedRevisionAssignment.periodGradeSubjectId}`, {
                        params: { sectionId: selectedRevisionAssignment.sectionId },
                        responseType: 'blob',
                      });
                      const url = window.URL.createObjectURL(new Blob([res.data]));
                      const link = document.createElement('a');
                      link.href = url;
                      link.setAttribute('download', `reparacion-${selectedRevisionAssignment.periodGradeSubjectId}-${selectedRevisionAssignment.sectionId}.xlsx`);
                      document.body.appendChild(link);
                      link.click();
                      link.remove();
                      window.URL.revokeObjectURL(url);
                    } catch {
                      message.error('Error al generar Excel de revisión');
                    }
                  }}
                >
                  Crear Excel de revisión
                </Button>
              )}
              {repairMode && activeTab === 'repair-dates' && revisionDetail && (
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  onClick={handleSaveOpportunityDates}
                  loading={datesSaving}
                  disabled={revisionGradesFinalized}
                >
                  Guardar fechas
                </Button>
              )}
              {!repairMode && (
                <>
              {false && (
                <Button
                  icon={<FilePdfOutlined />}
                  onClick={() => setShowPDFModal(true)}
                  disabled={!selectedAssignmentId || evaluationPlan.length === 0}
                >
                  Generar PDF
                </Button>
              )}
              <Button
                icon={<DownloadOutlined />}
                onClick={downloadPlanningExcel}
                disabled={!selectedAssignmentId || !selectedTerm}
                className={(!selectedAssignmentId || !selectedTerm) ? 'opacity-40 cursor-not-allowed' : ''}
              >
                Crear Excel de planificación
              </Button>
              <Button
                icon={<PrinterOutlined />}
                onClick={handlePrintNomina}
                disabled={!selectedAssignmentId}
                loading={nominaGenerating}
                className={!selectedAssignmentId ? 'opacity-40 cursor-not-allowed' : ''}
              >
                Imprimir Nómina
              </Button>
                </>
              )}
            </div>
          )}
          onChange={(key) => {
            setActiveTab(key);
            if (!repairMode && (key === '2' || key === '3')) {
              fetchPlanAndStudents();
            }
          }}
          items={[
            {
              key: '1',
              label: <span className="font-bold text-[15px] px-4 py-1">Contenido</span>,
              children: (
                <div className="pt-4">
                  <ContentTab
                    thematicComponents={thematicComponents}
                    isBlocked={isSelectedTermBlocked || isReadOnly}
                    extraHeaderAction={
                      contentCopyTargets.length > 0 && !isSelectedTermBlocked && !isReadOnly ? (
                        <Button size="small" icon={<CopyOutlined />} onClick={() => setContentCopyModalOpen(true)}>
                          Copiar a otro año
                        </Button>
                      ) : undefined
                    }
                    onCreateComponent={handleCreateComponent}
                    onUpdateComponent={handleUpdateComponent}
                    onDeleteComponent={handleDeleteComponent}
                    onCreateContent={handleCreateContent}
                    onUpdateContent={handleUpdateContent}
                    onDeleteContent={handleDeleteContent}
                    onCreateLearning={handleCreateLearning}
                    onUpdateLearning={handleUpdateLearning}
                    onDeleteLearning={handleDeleteLearning}
                    onReorderContents={handleReorderContents}
                    onReorderComponents={handleReorderComponents}
                  />
                </div>
              )
            },
            ...(repairMode ? [
            {
              key: 'repair-dates',
              label: <span className="font-bold text-[15px] px-4 py-1"><CalendarOutlined /> Fechas de Oportunidades</span>,
              children: (
                <div className="pt-4">
                  {!revisionDetail ? (
                    <Empty description="Seleccione una materia y sección con estudiantes pendientes" />
                  ) : (
                    <Card bodyStyle={{ padding: 16 }} style={{ backgroundColor: 'var(--color-content-bg)', border: '1px solid rgba(15, 23, 42, 0.08)' }}>
                      <div className="flex items-center justify-between mb-4">
                        <h3 className="font-bold text-base m-0" style={{ color: 'var(--color-text-main)' }}>Fechas de cada oportunidad</h3>
                        <span className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
                          {selectedRevisionAssignment?.gradeName} — {selectedRevisionAssignment?.sectionName} — {selectedRevisionAssignment?.subjectName}
                        </span>
                      </div>
                      <div className="flex flex-col gap-4">
                        {Array.from({ length: revisionDetail.maxOpportunities }, (_, i) => i + 1).map(opp => {
                          const minDate = (() => {
                            for (let p = opp - 1; p >= 1; p--) {
                              if (opportunityDates[p]) return dayjs(opportunityDates[p]);
                            }
                            return null;
                          })();
                          const maxDate = (() => {
                            for (let p = opp + 1; p <= revisionDetail.maxOpportunities; p++) {
                              if (opportunityDates[p]) return dayjs(opportunityDates[p]);
                            }
                            return null;
                          })();
                          return (
                          <div key={opp} className="flex items-center gap-4">
                            <span className="font-bold text-sm w-40" style={{ color: 'var(--color-text-main)' }}>Oportunidad {opp}:</span>
                            <DatePicker
                              format="DD/MM/YYYY"
                              value={opportunityDates[opp] ? dayjs(opportunityDates[opp]) : null}
                              disabled={revisionGradesFinalized}
                              onChange={(date) => {
                                const newDate = date ? date.format('YYYY-MM-DD') : null;
                                if (newDate) {
                                  for (let p = 1; p < opp; p++) {
                                    if (opportunityDates[p] && dayjs(newDate).isBefore(dayjs(opportunityDates[p]))) {
                                      message.warning(`La Oportunidad ${opp} no puede ser anterior a la Oportunidad ${p}`);
                                      return;
                                    }
                                  }
                                  for (let p = opp + 1; p <= revisionDetail.maxOpportunities; p++) {
                                    if (opportunityDates[p] && dayjs(newDate).isAfter(dayjs(opportunityDates[p]))) {
                                      message.warning(`La Oportunidad ${opp} no puede ser posterior a la Oportunidad ${p}`);
                                      return;
                                    }
                                  }
                                  for (let p = 1; p <= revisionDetail.maxOpportunities; p++) {
                                    if (p !== opp && opportunityDates[p] && dayjs(newDate).isSame(dayjs(opportunityDates[p]), 'day')) {
                                      message.warning(`La Oportunidad ${opp} no puede tener la misma fecha que la Oportunidad ${p}`);
                                      return;
                                    }
                                  }
                                }
                                setOpportunityDates(prev => ({ ...prev, [opp]: newDate }));
                              }}
                              disabledDate={(current) => {
                                if (!current) return false;
                                if (minDate && current.isBefore(minDate, 'day')) return true;
                                if (maxDate && current.isAfter(maxDate, 'day')) return true;
                                // No repeats: disable dates already used by other opportunities
                                for (let p = 1; p <= revisionDetail.maxOpportunities; p++) {
                                  if (p !== opp && opportunityDates[p] && current.isSame(dayjs(opportunityDates[p]), 'day')) return true;
                                }
                                return false;
                              }}
                              style={{ width: 200 }}
                            />
                          </div>
                          );
                        })}
                      </div>
                    </Card>
                  )}
                </div>
              )
            },
            {
              key: 'repair-grades',
              label: <span className="font-bold text-[15px] px-4 py-1"><FormOutlined /> Notas</span>,
              children: (
                <div className="pt-4">
                  {!revisionDetail ? (
                    <Empty description="Seleccione una materia y sección con estudiantes pendientes" />
                  ) : revisionDetail.students.length === 0 ? (
                    <Empty description="No hay estudiantes pendientes de revisión en esta materia" />
                  ) : (
                    <>
                      <Alert
                        type="info"
                        message={
                          <Space>
                            <span>Nota de aprobación: <strong>{revisionDetail.passingGrade}</strong></span>
                            <span>·</span>
                            <span>Intentos: <strong>{revisionDetail.maxOpportunities}</strong></span>
                            <span>·</span>
                            <span>Oportunidad activa: <strong>{revisionDetail.currentOpportunity ?? 1}</strong></span>
                          </Space>
                        }
                        style={{ marginBottom: 16 }}
                      />
                      <Card bodyStyle={{ padding: 0 }} style={{ overflow: 'hidden', backgroundColor: 'var(--color-content-bg)', border: '1px solid rgba(15, 23, 42, 0.08)' }}>
                        <div className="grading-table-container" style={{ overflowX: 'auto', maxHeight: 'calc(100vh - 350px)' }}>
                          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, border: '1px solid rgba(15, 23, 42, 0.08)' }}>
                            <thead style={{ position: 'sticky', top: 0, zIndex: 10 }}>
                              <tr>
                                <th style={{ padding: '4px 6px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', backgroundColor: 'color-mix(in srgb, var(--color-text-main) 6%, var(--color-content-bg))', fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap', color: 'var(--color-text-main)', width: 36 }}>#</th>
                                <th style={{ padding: '4px 6px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', backgroundColor: 'color-mix(in srgb, var(--color-text-main) 6%, var(--color-content-bg))', fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap', color: 'var(--color-text-main)' }}>Cédula</th>
                                <th style={{ padding: '4px 6px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'left', backgroundColor: 'color-mix(in srgb, var(--color-text-main) 6%, var(--color-content-bg))', fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap', color: 'var(--color-text-main)' }}>Estudiante</th>
                                {Array.from({ length: revisionDetail.maxOpportunities }, (_, i) => i + 1).map(opp => (
                                  <th key={opp} style={{ padding: '4px 6px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', backgroundColor: 'color-mix(in srgb, var(--color-text-main) 6%, var(--color-content-bg))', fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap', color: 'var(--color-text-main)' }}>
                                    <div>Oport. {opp}</div>
                                    <div style={{ fontSize: 9, marginTop: 2, fontWeight: 600 }}>
                                      {opportunityDates[opp] ? dayjs(opportunityDates[opp]).format('DD/MM/YYYY') : '\u00A0'}
                                    </div>
                                  </th>
                                ))}
                                <th style={{ padding: '4px 6px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', backgroundColor: 'color-mix(in srgb, var(--color-text-main) 6%, var(--color-content-bg))', fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap', color: 'var(--color-text-main)' }}>Nota Final</th>
                                <th style={{ padding: '4px 6px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', backgroundColor: 'color-mix(in srgb, var(--color-text-main) 6%, var(--color-content-bg))', fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap', color: 'var(--color-text-main)' }}>Resultado</th>
                              </tr>
                            </thead>
                            <tbody>
                              {revisionDetail.students.map((student, rowIndex) => {
                                const nationalityMap: Record<string, string> = {
                                  'Venezolano': 'V', 'Extranjero': 'E', 'Pasaporte': 'P', 'Cedula Escolar': 'CE'
                                };
                                const natPrefix = nationalityMap[student.documentType] || 'V';
                                // Overlay the teacher's unsaved edits on top of the stored data.
                                const localRevisions = student.revisions.map(r => {
                                  const hasLocalScore = Object.prototype.hasOwnProperty.call(revisionGrades, r.id);
                                  const hasLocalAbsent = Object.prototype.hasOwnProperty.call(revisionAbsent, r.id);
                                  const isAbsent = hasLocalAbsent ? !!revisionAbsent[r.id] : !!r.isAbsent;
                                  const score = isAbsent ? 0 : hasLocalScore ? revisionGrades[r.id] : r.score;
                                  const serverScore = r.score == null ? null : Number(r.score);
                                  const localScore = score == null ? null : Number(score);
                                  const isDirty = localScore !== serverScore || isAbsent !== !!r.isAbsent;
                                  return { ...r, score, isAbsent, status: isAbsent ? 'failed' : r.status, isDirty };
                                });
                                // Saving an opportunity clears every later attempt, so preview that here.
                                const editedOpps = localRevisions.filter(r => r.isDirty).map(r => r.opportunity);
                                const firstEditedOpp = editedOpps.length > 0 ? Math.min(...editedOpps) : null;
                                const displayRevisions = localRevisions.map(r => (
                                  firstEditedOpp != null && r.opportunity > firstEditedOpp
                                    ? { ...r, score: null, isAbsent: false, status: 'pending' }
                                    : r
                                ));
                                const revisionsByOpp = new Map<number, RevisionItem>();
                                displayRevisions.forEach(r => revisionsByOpp.set(r.opportunity, r));
                                const hasApproved = displayRevisions.some(r => r.status === 'approved');
                                const allFailed = displayRevisions.length > 0 && displayRevisions.every(r => r.status === 'failed' || (r.score === null && r.status === 'pending'));
                                const resultStatus = hasApproved ? 'approved' : allFailed ? 'failed' : 'pending';
                                // Final grade: approved score if any, otherwise the last non-null score
                                const approvedRev = displayRevisions.find(r => r.status === 'approved');
                                const scoredRevs = displayRevisions.filter(r => r.score != null).sort((a, b) => a.opportunity - b.opportunity);
                                const finalGrade = approvedRev ? approvedRev.score : (scoredRevs.length > 0 ? scoredRevs[scoredRevs.length - 1].score : null);
                                return (
                                  <tr key={student.inscriptionSubjectId} className="grading-row">
                                    <td style={{ padding: '2px 4px', border: '1px solid var(--color-text-muted)', textAlign: 'center', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', fontSize: 11, fontWeight: 600, color: 'var(--color-text-muted)' }}>
                                      {rowIndex + 1}
                                    </td>
                                    <td style={{ padding: '2px 4px', border: '1px solid var(--color-text-muted)', textAlign: 'center', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', fontSize: 11, fontWeight: 500 }}>
                                      {natPrefix}-{student.document || '-'}
                                    </td>
                                    <td style={{ padding: '2px 6px', border: '1px solid var(--color-text-muted)', textAlign: 'left', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', fontSize: 12 }}>
                                      {student.studentName}
                                    </td>
                                    {Array.from({ length: revisionDetail.maxOpportunities }, (_, i) => i + 1).map(opp => {
                                      const rev = revisionsByOpp.get(opp);
                                      const currentOpp = revisionDetail.currentOpportunity ?? 1;
                                      const earlierApproved = student.revisions.some(r => r.opportunity < opp && r.status === 'approved');
                                      const isLocked = !rev || rev.opportunity !== currentOpp || earlierApproved || revisionGradesFinalized;
                                      const isCellAbsent = !!revisionAbsent[rev?.id ?? 0];
                                      if (!rev || opp > currentOpp) {
                                        return <td key={opp} style={{ padding: '2px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', width: '60px' }}>—</td>;
                                      }
                                      if (earlierApproved) {
                                        return <td key={opp} style={{ padding: '2px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', width: '60px', color: '#999' }}>
                                          <LockOutlined style={{ fontSize: 10 }} />
                                        </td>;
                                      }
                                      return (
                                        <td key={opp} className={`grading-cell${isCellAbsent ? ' grading-absent' : ''}`}
                                          style={{ padding: '2px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', width: '60px', cursor: isLocked ? 'default' : 'context-menu' }}
                                          title={isLocked ? undefined : 'Click derecho: marcar/desmarcar inasistente. Click izquierdo: quitar NP'}
                                          onContextMenu={(e) => {
                                            if (isLocked) return;
                                            e.preventDefault();
                                            e.stopPropagation();
                                            const newAbsent = !isCellAbsent;
                                            setRevisionAbsent(prev => ({ ...prev, [rev.id]: newAbsent }));
                                            if (newAbsent) {
                                              setRevisionGrades(prev => ({ ...prev, [rev.id]: 0 }));
                                            }
                                          }}
                                          onClick={() => {
                                            if (isLocked) return;
                                            if (isCellAbsent) {
                                              setRevisionAbsent(prev => ({ ...prev, [rev.id]: false }));
                                              setRevisionGrades(prev => ({ ...prev, [rev.id]: null }));
                                              setTimeout(() => {
                                                const input = document.getElementById(`rev-${rowIndex}-${opp}`);
                                                if (input) (input as HTMLInputElement).focus();
                                              }, 0);
                                            }
                                          }}
                                        >
                                          <input
                                            type="text"
                                            inputMode="numeric"
                                            pattern="[0-9]*"
                                            id={`rev-${rowIndex}-${opp}`}
                                            tabIndex={opp * 10000 + rowIndex + 1}
                                            value={revisionGrades[rev.id] != null ? padGrade(Number(revisionGrades[rev.id])) : ''}
                                            disabled={isLocked}
                                            onChange={(e) => {
                                              const raw = e.target.value;
                                              if (raw === '' || /^\d*$/.test(raw)) {
                                                const numericValue = raw === '' ? null : Number(raw);
                                                setRevisionGrades(prev => ({ ...prev, [rev.id]: numericValue }));
                                                setRevisionAbsent(prev => ({ ...prev, [rev.id]: numericValue === 0 }));
                                              }
                                            }}
                                            onInput={(e) => {
                                              (e.target as HTMLInputElement).value = (e.target as HTMLInputElement).value.replace(/[^0-9]/g, '');
                                            }}
                                            onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                                              if (e.key === '.' || e.key === ',' || e.key === 'e' || e.key === 'E' || e.key === '-' || e.key === '+') {
                                                e.preventDefault();
                                                return;
                                              }
                                              if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(e.key)) {
                                                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                                                  e.preventDefault();
                                                }

                                                let nextRow = rowIndex;
                                                let nextOpp = opp;

                                                if (e.key === 'ArrowUp') nextRow--;
                                                if (e.key === 'ArrowDown' || e.key === 'Enter') {
                                                  if (e.key === 'Enter') e.preventDefault();
                                                  nextRow++;
                                                }
                                                if (e.key === 'ArrowLeft') {
                                                  nextOpp = opp - 1;
                                                }
                                                if (e.key === 'ArrowRight') {
                                                  nextOpp = opp + 1;
                                                }

                                                const nextInputId = `rev-${nextRow}-${nextOpp}`;
                                                setTimeout(() => {
                                                  const nextInput = document.getElementById(nextInputId);
                                                  if (nextInput && !(nextInput as HTMLInputElement).disabled) {
                                                    nextInput.focus();
                                                  }
                                                }, 0);
                                              }
                                            }}
                                            onBlur={(e) => {
                                              const raw = e.target.value.replace(/[^0-9]/g, '');
                                              if (raw === '') return;
                                              const val = parseInt(raw, 10);
                                              if (val < 0 || val > maxGrade) {
                                                playBeep();
                                                const wrapper = e.target.closest('.grading-cell');
                                                if (wrapper) {
                                                  e.target.value = '';
                                                  wrapper.classList.add('grade-invalid');
                                                  setTimeout(() => wrapper.classList.remove('grade-invalid'), 1500);
                                                }
                                                setRevisionGrades(prev => ({ ...prev, [rev.id]: null }));
                                                return;
                                              }
                                              e.target.value = padGrade(val);
                                            }}
                                            onFocus={(e) => {
                                              const raw = e.target.value;
                                              if (raw !== '') {
                                                e.target.value = String(Number(raw));
                                              }
                                              e.target.select();
                                            }}
                                            style={{
                                              width: '48px',
                                              textAlign: 'center',
                                              border: 'none',
                                              outline: 'none',
                                              background: 'transparent',
                                              fontSize: 12,
                                              padding: 0,
                                              color: revisionGrades[rev.id] != null && Number(revisionGrades[rev.id]) > 0 && Number(revisionGrades[rev.id]) < revisionDetail.passingGrade ? '#dc2626' : undefined,
                                              fontWeight: revisionGrades[rev.id] != null && Number(revisionGrades[rev.id]) > 0 && Number(revisionGrades[rev.id]) < revisionDetail.passingGrade ? 700 : undefined,
                                            }}
                                          />
                                          {isLocked && <LockOutlined style={{ fontSize: 9, color: '#999', marginLeft: 2 }} />}
                                        </td>
                                      );
                                    })}
                                    <td style={{ padding: '2px 4px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', fontWeight: 700, fontSize: 12, color: finalGrade != null && Number(finalGrade) > 0 && Number(finalGrade) < revisionDetail.passingGrade ? '#dc2626' : undefined }}>
                                      {finalGrade != null ? padGrade(Number(finalGrade)) : '—'}
                                    </td>
                                    <td style={{ padding: '2px 4px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', fontWeight: 700, fontSize: 12 }}>
                                      <Tag color={resultStatus === 'approved' ? 'green' : resultStatus === 'failed' ? 'red' : 'default'} style={{ margin: 0 }}>
                                        {resultStatus === 'approved' ? 'Aprobado' : resultStatus === 'failed' ? 'Reprobado' : 'Pendiente'}
                                      </Tag>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </Card>
                    </>
                  )}
                </div>
              )
            },
            ] : [
            {
              key: '2',
              label: <span className="font-bold text-[15px] px-4 py-1">Evaluaciones Programadas</span>,
              children: (
                <div className="pt-4">
                  <Table<EvaluationPlanItem>
                    loading={loading}
                    columns={planColumns}
                    dataSource={evaluationPlan}
                    rowKey="id"
                    pagination={false}
                    bordered
                    size="small"
                    scroll={{ x: 'max-content' }}
                    rowClassName={(_, idx) => idx % 2 === 0 ? '' : 'ant-table-row-zebra'}
                    className="rounded-xl overflow-hidden"
                    style={{ backgroundColor: 'var(--color-content-bg)', border: '1px solid rgba(15, 23, 42, 0.06)' }}
                  />
                  
                  {totalPercentage < 100 && (
                    <div
                      className={`mt-4 w-full h-14 flex items-center justify-center rounded-xl transition-all cursor-pointer border-none shadow-sm ${isSelectedTermBlocked || !selectedAssignmentId || isReadOnly ? 'opacity-50 pointer-events-none' : 'hover:scale-[1.01]'}`}
                      style={{ backgroundColor: isSelectedTermBlocked || !selectedAssignmentId || isReadOnly ? 'var(--color-inactive)' : 'var(--color-accent)',
                        color: isSelectedTermBlocked || !selectedAssignmentId || isReadOnly ? 'var(--color-text-main)' : 'var(--color-header-text)' }}
                      onClick={() => {
                        if(isSelectedTermBlocked || !selectedAssignmentId || isReadOnly) return;
                        setEditingItem(null);
                        setShowPlanModal(true);
                      }}
                    >
                      <PlusOutlined className="text-3xl font-bold" />
                    </div>
                  )}

                  {totalPercentage === 100 && copyTargetAssignments.length > 0 && !isSelectedTermBlocked && !isReadOnly && (
                    <div
                      className="mt-3 w-full h-14 flex items-center justify-center gap-3 rounded-xl transition-all cursor-pointer border-none shadow-sm hover:scale-[1.01]"
                      style={{ backgroundColor: '#16a34a', color: '#fff' }}
                      onClick={() => { setCopyTargetAssignmentIds([]); setCopyModalOpen(true); }}
                    >
                      <CopyOutlined className="text-2xl font-bold" />
                      <span className="text-lg font-bold">Listo 100% — Copiar a otras secciones</span>
                    </div>
                  )}

<div className="mt-6 flex justify-between items-center px-2">
                      <span className="font-medium text-sm" style={{ color: 'var(--color-text-main)' }}>Mostrando {evaluationPlan.length} evaluaciones registradas</span>
                      <span className="font-black" style={{ color: 'var(--color-text-main)' }}>Total Puntaje Acumulado: {totalPercentage}%</span>
                   </div>
                </div>
              )
            },
          {
            key: '3',
            label: <span className="font-bold text-[15px] px-4 py-1">Calificaciones</span>,
            children: evaluationPlan.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16">
                <div className="w-14 h-14 rounded-2xl flex items-center justify-center mb-4" style={{ backgroundColor: 'color-mix(in srgb, var(--color-accent) 8%, transparent)' }}>
                  <BookOutlined style={{ fontSize: 24, color: 'var(--color-accent)' }} />
                </div>
                <h3 className="text-lg font-bold mb-2" style={{ color: 'var(--color-text-main)' }}>No hay Plan de Evaluación definido</h3>
                <p className="text-sm mb-6" style={{ color: 'var(--color-text-muted)' }}>Para poder calificar este lapso, primero debe definir las actividades y sus porcentajes.</p>
                <Button type="primary" size="large" onClick={() => setActiveTab('2')} className="rounded-xl">
                  Crear Plan de Evaluación
                </Button>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
                  <div className="flex items-center gap-3">
                    {students.length > 0 && (
                      <span style={{
                        fontSize: '13px',
                        color: pendingGradesCount.missing > 0 ? 'var(--color-brand-primary)' : '#16a34a',
                        fontWeight: 600,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4
                      }}>
                        {pendingGradesCount.missing > 0
                          ? `⚠ ${pendingGradesCount.missing} de ${pendingGradesCount.total} alumnos con notas pendientes`
                          : `✓ Todos los alumnos calificados (${pendingGradesCount.total})`
                        }
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      icon={<FilePdfOutlined />}
                      size="small"
                      onClick={downloadOfficialGradeReport}
                      disabled={!selectedAssignmentId || !selectedTerm || students.length === 0}
                    >
                      Acta de notas
                    </Button>
                  </div>
                </div>
                <Card bodyStyle={{ padding: 0 }} style={{ overflow: 'hidden', backgroundColor: 'var(--color-content-bg)', border: '1px solid rgba(15, 23, 42, 0.08)' }}>
                <div className="grading-table-container" style={{ overflowX: 'auto', maxHeight: 'calc(100vh - 350px)' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, border: '1px solid rgba(15, 23, 42, 0.08)' }}>
                    <thead style={{ position: 'sticky', top: 0, zIndex: 10 }}>
                      <tr>
                        <th className="grading-col-num" title="Número de lista" style={{ padding: '4px 6px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', backgroundColor: 'color-mix(in srgb, var(--color-text-main) 6%, var(--color-content-bg))', fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap', color: 'var(--color-text-main)', width: 36 }}>N°</th>
                        <th className="grading-col-doc" style={{ padding: '4px 6px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', backgroundColor: 'color-mix(in srgb, var(--color-text-main) 6%, var(--color-content-bg))', fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap', color: 'var(--color-text-main)' }}>Cédula</th>
                        <th className="grading-col-student" style={{ padding: '4px 6px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'left', backgroundColor: 'color-mix(in srgb, var(--color-text-main) 6%, var(--color-content-bg))', fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap', color: 'var(--color-text-main)', position: 'sticky', left: 0, zIndex: 15, boxShadow: '2px 0 4px rgba(15,23,42,0.06)' }}>Estudiante</th>
                        {evaluationPlan.map((item, colIndex) => {
                          const stats = evalStats.get(item.id);
                          const hasRemedial = (stats?.failedPct ?? 0) >= remedialFailurePercentage;
                          return (
                          <th key={item.id} colSpan={hasRemedial ? 2 : 1} style={{ padding: '3px 4px', border: '1px solid rgba(15, 23, 42, 0.08)', borderLeft: colIndex > 0 ? '2px solid color-mix(in srgb, var(--color-text-main) 35%, transparent)' : undefined, textAlign: 'center', backgroundColor: 'color-mix(in srgb, var(--color-text-main) 6%, var(--color-content-bg))', verticalAlign: 'top', whiteSpace: 'nowrap', color: 'var(--color-text-main)' }}>
                            <div style={{ fontSize: 9, color: '#b45309', lineHeight: 1.2 }}>
                              Apl. {stats?.failed ?? 0} ({stats?.failedPct ?? 0}%)
                            </div>
                            <div style={{ fontSize: 9, color: '#dc2626', lineHeight: 1.2, marginTop: 1 }}>
                              Ina. ({stats?.missingPct ?? 0}%)
                            </div>
                            <br />
                            <div style={{ fontSize: 9, fontWeight: 600, lineHeight: 1.2 }}>
                              {item.date ? new Date(item.date).toLocaleDateString('es-VE') : '—'}
                            </div>
                            <div style={{ fontSize: 9, fontWeight: 700, lineHeight: 1.2, marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={item.shortDescription || item.description}>
                              {item.shortDescription || item.description || '—'}
                            </div>
                            <div style={{ fontSize: 9, color: 'var(--color-text-muted)', lineHeight: 1.2, marginTop: 1 }}>
                              {item.percentage}%
                            </div>
                          </th>
                          );
                        })}
                        <th style={{ padding: '3px 6px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', backgroundColor: 'color-mix(in srgb, var(--color-text-main) 6%, var(--color-content-bg))', fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap', color: 'var(--color-text-main)' }}>Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...students]
                        .sort(compareNominaStudents)
                        .map((enrollment, rowIndex) => {
                          const insSub = enrollment.inscriptionSubjects?.[0];
                          const studentQuals = insSub?.qualifications || [];

                          let rowTotal = 0;
                          let hasAnyScore = false;
                          evaluationPlan.forEach(item => {
                            const q = studentQuals.find((sq: Qualification) => sq.evaluationPlanId === item.id);
                              if (q) {
                                if (q.isAbsent) {
                                  // absent counts as 0
                                  hasAnyScore = true;
                                } else {
                                  const effectiveScore = q.remedialScore != null && q.remedialScore > 0 ? q.remedialScore : q.score;
                                  rowTotal += (Number(effectiveScore) * Number(item.percentage)) / 100;
                                  hasAnyScore = true;
                                }
                              }
                          });
                          // Minimum final grade is 01 — even if all evaluations are 0/absent
                          if (hasAnyScore && rowTotal < 1) rowTotal = 1;
                          // A lapso grade typed by hand by Control de Estudios replaces the whole calculation
                          const termOverride = insSub?.termOverride ?? null;
                          const isOverridden = termOverride != null;
                          if (isOverridden) rowTotal = termOverride!.score;

                          return (
                            <tr key={enrollment.id} className="grading-row">
                              <td className="grading-col-num" style={{ padding: '2px 4px', border: '1px solid var(--color-text-muted)', textAlign: 'center', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', fontSize: 11, fontWeight: 600, color: 'var(--color-text-muted)' }}>
                                {enrollment.rosterNumber != null ? String(enrollment.rosterNumber).padStart(2, '0') : '—'}
                              </td>
                              <td className="grading-col-doc" style={{ padding: '2px 4px', border: '1px solid var(--color-text-muted)', textAlign: 'center', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', fontSize: 11, fontWeight: 500 }}>
                                {enrollment.student?.document || '-'}
                              </td>
                              <td className={`grading-col-student${rowIndex % 2 !== 0 ? ' grading-col-zebra' : ''}`} style={{ padding: '2px 6px', border: '1px solid var(--color-text-muted)', textAlign: 'left', fontSize: 12, position: 'sticky', left: 0, zIndex: 5, boxShadow: '2px 0 4px rgba(15,23,42,0.06)' }}>
                                {enrollment.student?.lastName}, {enrollment.student?.firstName}
                                {insSub?.notTaken && (
                                  <Tooltip title="No cursa esta materia (ya la aprobó): sus notas aquí se conservan pero no cuentan para promedio ni aprobación">
                                    <Tag color="gold" style={{ marginLeft: 4, marginRight: 0, fontSize: 10 }}>No cursada</Tag>
                                  </Tooltip>
                                )}
                                {enrollment.withdrawnAt && (
                                  <Tag color="orange" style={{ marginLeft: 4, marginRight: 0, fontSize: 10 }}>Retirado</Tag>
                                )}
                              </td>
                              {evaluationPlan.map((item, colIndex) => {
                                const q = studentQuals.find((sq: Qualification) => sq.evaluationPlanId === item.id);
                                const currentScore = q ? q.score : null;
                                const isAbsent = !!(q?.isAbsent);
                                const stats = evalStats.get(item.id);
                                const hasRemedial = (stats?.failedPct ?? 0) >= remedialFailurePercentage;
                                const isRemedialEligible = !isAbsent && currentScore !== null && currentScore > 0 && currentScore >= remedialMinGrade && currentScore <= remedialMaxGrade;

                                return (
                                  <React.Fragment key={item.id}>
                                  <td key={`${item.id}-a`} className={`grading-cell${isAbsent ? ' grading-absent' : ''}${isOverridden ? ' grading-overridden' : ''}`} style={{ padding: '2px', border: '1px solid rgba(15, 23, 42, 0.08)', borderLeft: colIndex > 0 ? '2px solid color-mix(in srgb, var(--color-text-main) 35%, transparent)' : undefined, textAlign: 'center', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', width: '50px', cursor: (isReadOnly || q?.isLockedByTimer) ? 'default' : 'context-menu', position: 'relative' }}
                                    title={(isReadOnly || q?.isLockedByTimer) ? (q?.isLockedByTimer ? 'Mantén presionado para solicitar permiso de edición' : undefined) : "Click derecho: marcar/desmarcar inasistente. Click izquierdo: desmarcar NP"}
                                    onContextMenu={(e) => {
                                      if (isReadOnly || q?.isLockedByTimer) return;
                                      e.preventDefault();
                                      e.stopPropagation();
                                      handleToggleAbsent(enrollment, item.id, q?.isAbsent);
                                    }}
                                    onClick={() => {
                                      if (isReadOnly || q?.isLockedByTimer) return;
                                      if (isAbsent) {
                                        handleToggleAbsent(enrollment, item.id, true);
                                        setTimeout(() => {
                                          const input = document.getElementById(`grade-${rowIndex}-${colIndex}`);
                                          if (input) (input as HTMLInputElement).focus();
                                        }, 0);
                                      }
                                    }}
                                  >
                                    {q?.isLockedByTimer && q?.id && !isSelectedTermBlocked && (
                                      <div
                                        style={{ position: 'absolute', inset: 0, zIndex: 10, cursor: 'pointer', background: 'transparent' }}
                                        title="Mantén presionado para solicitar permiso de edición"
                                        onMouseDown={(e) => {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          longPressTimerRef.current = setTimeout(() => {
                                            handleOpenEditRequest(q.id, q.score != null ? Number(q.score) : null);
                                          }, 500);
                                        }}
                                        onMouseUp={() => {
                                          if (longPressTimerRef.current) {
                                            clearTimeout(longPressTimerRef.current);
                                            longPressTimerRef.current = null;
                                          }
                                        }}
                                        onMouseLeave={() => {
                                          if (longPressTimerRef.current) {
                                            clearTimeout(longPressTimerRef.current);
                                            longPressTimerRef.current = null;
                                          }
                                        }}
                                        onTouchStart={(e) => {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          longPressTimerRef.current = setTimeout(() => {
                                            handleOpenEditRequest(q.id, q.score != null ? Number(q.score) : null);
                                          }, 500);
                                        }}
                                        onTouchEnd={() => {
                                          if (longPressTimerRef.current) {
                                            clearTimeout(longPressTimerRef.current);
                                            longPressTimerRef.current = null;
                                          }
                                        }}
                                      />
                                    )}
                                    <input
                                      type="text"
                                      id={`grade-${rowIndex}-${colIndex}`}
                                      min={0}
                                      max={maxGrade}
                                      step={1}
                                      inputMode="numeric"
                                      pattern="[0-9]*"
                                      tabIndex={colIndex * 10000 + rowIndex * 2 + 1}
                                      onPaste={(e) => handleGradePaste(e, rowIndex, colIndex)}
                                      defaultValue={isAbsent ? '' : (currentScore !== null ? padGrade(currentScore) : '')}
                                      key={`${enrollment.id}-${item.id}${isAbsent ? '-a' : ''}`}
                                      style={{
                                        width: '48px',
                                        textAlign: 'center',
                                        border: 'none',
                                        outline: 'none',
                                        background: q?.isLockedByTimer ? '#f5f5f5' : 'transparent',
                                        fontSize: 12,
                                        padding: 0,
                                        color: currentScore !== null && currentScore > 0 && currentScore < passingGrade ? '#dc2626' : undefined,
                                        fontWeight: currentScore !== null && currentScore > 0 && currentScore < passingGrade ? 700 : undefined,
                                        cursor: q?.isLockedByTimer ? 'not-allowed' : 'text',
                                      }}
                                      title={q?.isLockedByTimer
                                        ? 'Mantén presionado para solicitar permiso de edición'
                                        : undefined}
                                      disabled={isReadOnly || isSelectedTermBlocked || q?.isLockedByTimer || (q?.remedialScore != null && q.remedialScore > 0 && isRemedialEligible)}
                                      onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                                        if (e.key === '.' || e.key === ',' || e.key === 'e' || e.key === 'E' || e.key === '-' || e.key === '+') {
                                          e.preventDefault();
                                          return;
                                        }
                                        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(e.key)) {
                                          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                                            e.preventDefault();
                                          }

                                          let nextRow = rowIndex;
                                          let nextCol = colIndex;
                                          let targetType = 'grade';

                                          if (e.key === 'ArrowUp') nextRow--;
                                          if (e.key === 'ArrowDown' || e.key === 'Enter') {
                                            if (e.key === 'Enter') e.preventDefault();
                                            nextRow++;
                                          }
                                          if (e.key === 'ArrowLeft') {
                                            const prevCol = colIndex - 1;
                                            if (prevCol >= 0) {
                                              const prevItem = evaluationPlan[prevCol];
                                              const prevStats = evalStats.get(prevItem.id);
                                              const prevHasRemedial = (prevStats?.failedPct ?? 0) >= remedialFailurePercentage;
                                              nextCol = prevCol;
                                              if (prevHasRemedial) {
                                                targetType = 'remedial';
                                              } else {
                                                targetType = 'grade';
                                              }
                                            }
                                          }
                                          if (e.key === 'ArrowRight') {
                                            if (hasRemedial) {
                                              targetType = 'remedial';
                                            } else {
                                              nextCol = colIndex + 1;
                                              targetType = 'grade';
                                            }
                                          }

                                          const nextInputId = `${targetType}-${nextRow}-${nextCol}`;
                                          setTimeout(() => {
                                            const nextInput = document.getElementById(nextInputId);
                                            if (nextInput) nextInput.focus();
                                          }, 0);
                                        }
                                      }}
                                      onInput={(e: React.FormEvent<HTMLInputElement>) => {
                                        (e.target as HTMLInputElement).value = (e.target as HTMLInputElement).value.replace(/[^0-9]/g, '');
                                      }}
                                      onBlur={(e: React.FocusEvent<HTMLInputElement>) => {
                                        const raw = (e.target as HTMLInputElement).value.replace(/[^0-9]/g, '');
                                        if (raw === '') return;
                                        const val = parseInt(raw, 10);
                                        if (val < 0 || val > maxGrade) {
                                          playBeep();
                                          const wrapper = e.target.closest('.grading-cell');
                                          if (wrapper) {
                                            e.target.value = '';
                                            wrapper.classList.add('grade-invalid');
                                            setTimeout(() => wrapper.classList.remove('grade-invalid'), 1500);
                                          }
                                          return;
                                        }
                                        if (val === 0) {
                                          // Score 0 is treated as NP (absent)
                                          handleToggleAbsent(enrollment, item.id, q?.isAbsent);
                                          return;
                                        }
                                        (e.target as HTMLInputElement).value = padGrade(val);
                                        if (val !== currentScore) {
                                          // Clear remedial if grade is no longer eligible
                                          const needsRemedialClear = val < remedialMinGrade || val > remedialMaxGrade;
                                          handleSaveScoreInGrid(enrollment, item.id, val, needsRemedialClear ? null : undefined);
                                        }
                                      }}
                                    />
                                  </td>
                                  {hasRemedial && (
                                    <td key={`${item.id}-b`} className={`grading-cell remedial-cell${isOverridden ? ' grading-overridden' : ''}`} style={{ padding: '2px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', width: '50px', position: 'relative' }}
                                      onContextMenu={(e) => e.preventDefault()}
                                    >
                                      {q?.isRemedialLockedByTimer && q?.id && !isSelectedTermBlocked && (
                                        <div
                                          style={{ position: 'absolute', inset: 0, zIndex: 10, cursor: 'pointer', background: 'transparent' }}
                                          title="Mantén presionado para solicitar permiso de edición"
                                          onMouseDown={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            longPressTimerRef.current = setTimeout(() => {
                                              handleOpenEditRequest(q.id, q.remedialScore != null ? Number(q.remedialScore) : null);
                                            }, 500);
                                          }}
                                          onMouseUp={() => {
                                            if (longPressTimerRef.current) {
                                              clearTimeout(longPressTimerRef.current);
                                              longPressTimerRef.current = null;
                                            }
                                          }}
                                          onMouseLeave={() => {
                                            if (longPressTimerRef.current) {
                                              clearTimeout(longPressTimerRef.current);
                                              longPressTimerRef.current = null;
                                            }
                                          }}
                                          onTouchStart={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            longPressTimerRef.current = setTimeout(() => {
                                              handleOpenEditRequest(q.id, q.remedialScore != null ? Number(q.remedialScore) : null);
                                            }, 500);
                                          }}
                                          onTouchEnd={() => {
                                            if (longPressTimerRef.current) {
                                              clearTimeout(longPressTimerRef.current);
                                              longPressTimerRef.current = null;
                                            }
                                          }}
                                        />
                                      )}
                                      <Tooltip
                                        mouseEnterDelay={0}
                                        title={
                                          !isRemedialEligible && (currentScore !== null || (q?.isAbsent))
                                            ? (isAbsent || (currentScore !== null && currentScore < remedialMinGrade)
                                                ? `Nota por debajo de la mínima para remedial (${remedialMinGrade})`
                                                : currentScore !== null && currentScore > remedialMaxGrade
                                                  ? `Nota por encima de la máxima para remedial (${remedialMaxGrade})`
                                                  : '')
                                            : undefined
                                        }
                                      >
                                      <input
                                        type="text"
                                        id={`remedial-${rowIndex}-${colIndex}`}
                                        min={0}
                                        max={maxGrade}
                                        step={1}
                                        inputMode="numeric"
                                        pattern="[0-9]*"
                                        tabIndex={colIndex * 10000 + rowIndex * 2 + 2}
                                        defaultValue={q?.remedialScore != null ? padGrade(q.remedialScore) : ''}
                                        key={`rem-${enrollment.id}-${item.id}-${q?.remedialScore ?? 'n'}`}
                                        style={{
                                          width: '48px',
                                          textAlign: 'center',
                                          border: 'none',
                                          outline: 'none',
                                          background: q?.isRemedialLockedByTimer ? '#f5f5f5' : 'transparent',
                                          fontSize: 12,
                                          padding: 0,
                                          backgroundColor: !isRemedialEligible && currentScore !== null && currentScore > 0
                                            ? (currentScore < remedialMinGrade ? '#fef2f2' : currentScore > remedialMaxGrade ? '#f0fdf4' : undefined)
                                            : undefined,
                                          color: q?.remedialScore != null && q.remedialScore > 0 && q.remedialScore < passingGrade ? '#dc2626' : undefined,
                                          fontWeight: q?.remedialScore != null && q.remedialScore > 0 && q.remedialScore < passingGrade ? 700 : undefined,
                                          cursor: !isRemedialEligible && currentScore !== null && currentScore > 0 ? 'not-allowed' : undefined,
                                        }}
                                        title={q?.isRemedialLockedByTimer
                                          ? 'Mantén presionado para solicitar permiso de edición'
                                          : undefined}
                                        disabled={isReadOnly || isSelectedTermBlocked || !isRemedialEligible || q?.isRemedialLockedByTimer}
                                        onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                                          if (e.key === '.' || e.key === ',' || e.key === 'e' || e.key === 'E' || e.key === '-' || e.key === '+') {
                                            e.preventDefault();
                                            return;
                                          }
                                          if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(e.key)) {
                                            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                                              e.preventDefault();
                                            }

                                            let nextRow = rowIndex;
                                            let nextCol = colIndex;
                                            let targetType = 'remedial';

                                            if (e.key === 'ArrowUp') nextRow--;
                                            if (e.key === 'ArrowDown' || e.key === 'Enter') {
                                              if (e.key === 'Enter') e.preventDefault();
                                              nextRow++;
                                            }
                                            if (e.key === 'ArrowLeft') {
                                              // Focus the regular grade input of the same evaluation on the same row
                                              targetType = 'grade';
                                            }
                                            if (e.key === 'ArrowRight') {
                                              // Focus the regular grade input of the next evaluation on the same row
                                              nextCol++;
                                              targetType = 'grade';
                                            }

                                            const nextInputId = `${targetType}-${nextRow}-${nextCol}`;
                                            setTimeout(() => {
                                              const nextInput = document.getElementById(nextInputId);
                                              if (nextInput) nextInput.focus();
                                            }, 0);
                                          }
                                        }}
                                        onInput={(e: React.FormEvent<HTMLInputElement>) => {
                                          (e.target as HTMLInputElement).value = (e.target as HTMLInputElement).value.replace(/[^0-9]/g, '');
                                        }}
                                        onBlur={(e: React.FocusEvent<HTMLInputElement>) => {
                                          const raw = (e.target as HTMLInputElement).value.replace(/[^0-9]/g, '');
                                          
                                          const currentRemedialScore = q ? q.remedialScore : null;
                                          if (raw === '') {
                                            if (currentRemedialScore !== null) {
                                              handleSaveRemedialScoreInGrid(enrollment, item.id, null);
                                            }
                                            return;
                                          }
                                          
                                          const val = parseInt(raw, 10);
                                          if (val < 0 || val > maxGrade) {
                                            playBeep();
                                            const wrapper = e.target.closest('.grading-cell');
                                            if (wrapper) {
                                              e.target.value = currentRemedialScore !== null ? padGrade(currentRemedialScore) : '';
                                              wrapper.classList.add('grade-invalid');
                                              setTimeout(() => wrapper.classList.remove('grade-invalid'), 1500);
                                            }
                                            return;
                                          }
                                          (e.target as HTMLInputElement).value = padGrade(val);
                                          if (val !== currentRemedialScore) {
                                            handleSaveRemedialScoreInGrid(enrollment, item.id, val);
                                          }
                                        }}
                                      />
                                      </Tooltip>
                                    </td>
                                  )}
                                  </React.Fragment>
                                );
                              })}
                              <td style={{ padding: '2px 4px', border: '1px solid rgba(15, 23, 42, 0.08)', textAlign: 'center', background: rowIndex % 2 === 0 ? 'var(--color-content-bg)' : 'color-mix(in srgb, var(--color-text-main) 2%, var(--color-content-bg))', fontWeight: 700, fontSize: 12 }}>
                                <Tooltip title={isOverridden ? 'Nota colocada por Control de Estudios: reemplaza el cálculo de las evaluaciones de este lapso' : undefined}>
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    {isOverridden && <LockOutlined style={{ fontSize: 11, color: '#b45309' }} />}
                                    <Tag color={roundGrade(rowTotal) >= passingGrade ? 'green' : 'red'} style={{ margin: 0, outline: isOverridden ? '1px dashed #b45309' : undefined, outlineOffset: 1 }}>
                                      {padGrade(rowTotal)}
                                    </Tag>
                                  </span>
                                </Tooltip>
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
                {students.length === 0 && (
                  <div style={{ padding: '40px', textAlign: 'center' }}>
                    <Empty description="No hay estudiantes inscritos en esta sección" />
                  </div>
                )}
              </Card>
              </>
            )
          }
        ])]}
        />
      </div>

      {selectedAssignmentId && selectedTerm && (() => {
        const assignment = assignments.find(a => a.id === selectedAssignmentId);
        if (!assignment) return null;
        return (
          <EvaluationPlanItemModal
            open={showPlanModal}
            onClose={() => setShowPlanModal(false)}
            onSaved={fetchPlanAndStudents}
            editingItem={editingItem}
            periodGradeSubjectId={assignment.periodGradeSubjectId}
            sectionId={assignment.sectionId}
            termId={selectedTerm}
            selectedTermDateRange={selectedTermDateRange}
            schoolPeriod={assignment.periodGradeSubject?.periodGrade?.schoolPeriod}
            existingItems={evaluationPlan}
            thematicComponents={thematicComponents}
            tecnicaOptions={tecnicaOptions}
            instrumentoOptions={instrumentoOptions}
            estrategiaOptions={estrategiaOptions}
            maxGrade={maxGrade}
          />
        );
      })()}

      <EvaluationPlanPDFModal
        open={showPDFModal}
        onClose={() => setShowPDFModal(false)}
        header={(() => {
          const assignment = assignments.find(a => a.id === selectedAssignmentId);
          if (!assignment) return null as unknown as EvaluationPlanHeaderData;
          const termObj = availableTerms.find(t => t.id === selectedTerm);
          return {
            periodName: assignment.periodGradeSubject?.periodGrade?.schoolPeriod?.name || '-',
            gradeName: assignment.periodGradeSubject?.periodGrade?.grade?.name || '-',
            subjectName: assignment.periodGradeSubject?.subject?.name || '-',
            sectionName: assignment.section?.name || '-',
            termName: termObj?.name || '-',
            teacherName: assignment.teacher
              ? `${assignment.teacher.firstName} ${assignment.teacher.lastName}`
              : '-',
          };
        })()}
        rows={planningPDFRows}
        totalPercentage={totalPercentage}
      />

      <Modal
        title="Copiar plan de evaluación a otras secciones"
        open={copyModalOpen}
        onCancel={() => { setCopyModalOpen(false); setCopyTargetAssignmentIds([]); }}
        onOk={handleCopyPlan}
        confirmLoading={copySubmitting}
        okText="Copiar"
        cancelText="Cancelar"
        okButtonProps={{ disabled: copyTargetAssignmentIds.length === 0 }}
      >
        <p className="mb-4" style={{ color: 'var(--color-text-muted)', fontSize: 13 }}>
          Selecciona las secciones donde quieres copiar el plan actual ({totalPercentage}% completado).
          Las secciones que ya tengan un plan serán omitidas.
        </p>
        <Checkbox.Group
          value={copyTargetAssignmentIds}
          onChange={(values) => setCopyTargetAssignmentIds(values as number[])}
          className="flex flex-col gap-2"
        >
          {(() => {
            const current = assignments.find(a => a.id === selectedAssignmentId);
            const currentGradeName = current?.periodGradeSubject?.periodGrade?.grade?.name;
            const groups = new Map<string, typeof copyTargetAssignments>();
            copyTargetAssignments.forEach(a => {
              const gradeName = a.periodGradeSubject?.periodGrade?.grade?.name || '';
              const list = groups.get(gradeName) || [];
              list.push(a);
              groups.set(gradeName, list);
            });
            return [...groups.entries()].map(([gradeName, items]) => (
              <div key={gradeName}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: 4 }}>
                  {gradeName === currentGradeName ? 'Este año' : gradeName}
                </div>
                {items.map(a => (
                  <Checkbox key={a.id} value={a.id} style={{ marginInlineStart: 0 }}>
                    {gradeName === currentGradeName
                      ? `Sección ${a.section.name}`
                      : `Sección ${a.section.name}`}
                  </Checkbox>
                ))}
              </div>
            ));
          })()}
        </Checkbox.Group>
        {copyTargetAssignments.length === 0 && (
          <Empty description="No hay otras secciones con esta materia asignada a ti" />
        )}
      </Modal>

      <Modal
        title="Copiar contenido a otro año"
        open={contentCopyModalOpen}
        onCancel={() => setContentCopyModalOpen(false)}
        footer={null}
      >
        <p className="mb-4" style={{ color: 'var(--color-text-muted)', fontSize: 13 }}>
          Copia los componentes, contenidos y aprendizajes del lapso actual a otro año donde das esta misma materia.
          Los elementos que ya existan en el destino se omiten; los planes de evaluación copiados después se vincularán por título.
        </p>
        <div className="flex flex-col gap-2">
          {contentCopyTargets.map(t => (
            <Button
              key={t.periodGradeSubjectId}
              onClick={() => handleCopyContent(t)}
              loading={contentCopySubmitting}
              disabled={contentCopySubmitting}
            >
              Copiar a {t.gradeName}
            </Button>
          ))}
        </div>
      </Modal>

      <Modal
        title="Solicitar permiso para editar nota"
        open={editRequestModalOpen}
        onCancel={() => setEditRequestModalOpen(false)}
        onOk={handleSubmitEditRequest}
        okText="Enviar solicitud"
        cancelText="Cancelar"
        confirmLoading={editRequestSubmitting}
        okButtonProps={{ disabled: !editRequestJustification.trim() || editRequestRequestedScore == null }}
      >
        <div style={{ marginBottom: 12 }}>
          <Alert
            type="info"
            showIcon
            message="El tiempo de edición de esta nota ha expirado."
            description="Indique la nota que desea colocar y una justificación. Control de Estudios revisará la solicitud y, al aprobarla, el cambio se aplicará automáticamente."
          />
        </div>
        <div style={{ display: 'flex', gap: 16, marginBottom: 12, alignItems: 'center' }}>
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Nota actual</label>
            <InputNumber
              value={editRequestCurrentScore}
              disabled
              style={{ width: 80 }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Nota nueva</label>
            <InputNumber
              value={editRequestRequestedScore}
              onChange={(val) => setEditRequestRequestedScore(val)}
              min={0}
              max={maxGrade}
              style={{ width: 80 }}
              placeholder="—"
            />
          </div>
        </div>
        <textarea
          style={{ width: '100%', minHeight: 100, padding: '8px', borderRadius: 6, border: '1px solid #d9d9d9' }}
          placeholder="Explique por qué necesita modificar esta nota..."
          value={editRequestJustification}
          onChange={(e) => setEditRequestJustification(e.target.value)}
          maxLength={500}
        />
      </Modal>
    </div>
  );
};

export default function TeacherPanelWithErrorBoundary() {
  return (
    <TeacherPanelErrorBoundary>
      <TeacherPanel />
    </TeacherPanelErrorBoundary>
  );
}
