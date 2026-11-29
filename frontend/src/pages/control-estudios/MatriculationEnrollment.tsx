import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '@/context/AuthContext';
import { useSchool } from '@/context/SchoolContext';
import {
  Button,
  Card,
  Checkbox,
  Col,
  Dropdown,
  Input,
  Menu,
  message,
  Modal,
  Popover,
  Radio,
  Row,
  Select,
  Space,
  Tooltip,
  Typography,
} from 'antd';
import type { MenuProps } from 'antd';
import {
  ReloadOutlined,
  SearchOutlined,
  UserOutlined,
  UserAddOutlined,
  CheckCircleOutlined,
  BookOutlined,
  EyeOutlined,
  CloseOutlined,
  TableOutlined,
  EditOutlined,
  FileExcelOutlined,
  UserSwitchOutlined,
  PrinterOutlined,
  VerticalRightOutlined,
  VerticalLeftOutlined,
  ColumnWidthOutlined,
  MoreOutlined,
  DownOutlined,
  LogoutOutlined,
  LoginOutlined,
  UnlockOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { parseDateLocal } from '@/utils/dateHelpers';
import { guardianHasPersonData, sameGuardianPerson } from '@/utils/personFields';
import { useNavigate } from 'react-router-dom';
import api from '@/services/api';
import type { EnrollmentQuestionResponse } from '@/services/enrollmentQuestions';
import StudentSubjectsModal from '../admin/StudentSubjectsModal';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import { generateMultiNomina } from '@/utils/generateNomina';
import SearchGuardianModal from '@/components/shared/SearchGuardianModal';
import EditStudentModal, { type EditStudentData } from '@/components/EditStudentModal';
import EnrollmentReportModal from '@/components/pdf/EnrollmentReportModal';
import { generateReport } from '@/services/enrollmentReportService';
import type { GuardianProfileResponse } from '@/services/guardians';
import MatriculationAgGrid, { type MatriculationAgGridHandle } from './MatriculationAgGrid';
import WithdrawStudentModal from './components/WithdrawStudentModal';
import { releasePapers } from '@/services/paymentsService';
import { billingMonthsOf } from '@/utils/billingMonths';
import {
  BASE_COLUMN_OPTIONS as AG_BASE_COLUMN_OPTIONS,
  COLUMN_GROUPS,
  getQuestionColumnKey as agGetQuestionColumnKey,
  type VenezuelaState,
  type MatriculationRow as AgGridMatriculationRow,
} from './matriculationColumns';

const { Text, Title } = Typography;
const { Option } = Select;

type RepresentativeType = 'mother' | 'father' | 'sibling' | 'grandparent' | 'uncle_aunt' | 'other';

interface GuardianProfile {
  id?: number;
  document?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  phone2?: string;
  whatsapp?: string;
  documentType?: string;
  residenceState?: string;
  residenceMunicipality?: string;
  residenceParish?: string;
  address?: string;
  email?: string;
  occupation?: string;
  birthdate?: string | null;
  /** Pays for the student (a flag of the guardian link, merged here for the edit form). */
  isBenefactor?: boolean;
}

interface ContactInfo {
  phone1?: string;
  whatsapp?: string;
  address?: string;
  email?: string;
}

interface ResidenceInfo {
  birthState?: string;
  birthMunicipality?: string;
  birthParish?: string;
  residenceState?: string;
  residenceMunicipality?: string;
  residenceParish?: string;
}

interface EnrollmentAnswerRecord {
  questionId: number;
  answer: string | string[] | null;
}

type EnrollmentAnswersMap = Record<number, string | string[] | undefined>;

const normalizeRelationship = (value: unknown): string => String(value ?? '')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .trim();

const isTruthyRepresentative = (value: unknown): boolean => (
  value === true || value === 1 || value === '1' || normalizeRelationship(value) === 'true' || normalizeRelationship(value) === 'si'
);

interface StudentGuardian {
  relationship: string;
  isRepresentative?: boolean | number | string;
  is_representative?: boolean | number | string;
  isBenefactor?: boolean | number | string;
  profile?: GuardianProfile;
}

interface StudentData {
  id: number;
  firstName: string;
  lastName: string;
  documentType: string;
  document: string;
  gender?: string;
  contact?: ContactInfo;
  guardians: StudentGuardian[];
  birthdate?: string | null;
  residence?: ResidenceInfo;
  enrollmentAnswers?: EnrollmentAnswerRecord[];
  pathology?: string;
  livingWith?: string;
}

type EscolaridadStatus = 'regular' | 'repitiente' | 'materia_pendiente';

/** The backend PATCH rebuilds every StudentGuardian link from the buckets sent,
 *  so any guardian write must include ALL populated buckets plus the vínculo
 *  (which decides each link's isRepresentative flag). The generic
 *  `representative` bucket is only sent for non-parent vínculos — the backend
 *  always marks it as the representative, which would otherwise create a
 *  phantom second rep link when a parent holds that role. */
const guardianSavePayload = (td: TempData): Record<string, unknown> => {
  const payload: Record<string, unknown> = { representativeType: td.representativeType };
  if (guardianHasPersonData(td.mother)) payload.mother = td.mother;
  if (guardianHasPersonData(td.father)) payload.father = td.father;
  const parentIsRep = td.representativeType === 'mother' || td.representativeType === 'father';
  if (!parentIsRep && guardianHasPersonData(td.representative)) payload.representative = td.representative;
  return payload;
};

interface SchoolPeriod {
  id: number;
  name: string;
  status: 'preinscripcion' | 'activo' | 'historico' | 'externo';
  isActive: boolean;
  billingStartMonth?: number | null;
  billingEndMonth?: number | null;
}

interface TempData {
  id: number;
  firstName: string;
  lastName: string;
  documentType: string;
  document: string;
  gender?: string;
  gradeId: number;
  sectionId?: number | null;
  subjectIds: number[];
  escolaridad: EscolaridadStatus;
  phone1?: string;
  whatsapp?: string;
  birthdate: dayjs.Dayjs | null;
  mother?: GuardianProfile;
  father?: GuardianProfile;
  representative?: GuardianProfile;
  benefactor?: GuardianProfile;
  representativeType: RepresentativeType;
  enrollmentAnswers: EnrollmentAnswersMap;
  address: string;
  birthState: string;
  birthMunicipality: string;
  birthParish: string;
  residenceState: string;
  residenceMunicipality: string;
  residenceParish: string;
  pathology?: string;
  livingWith?: string;
  [key: string]: unknown;
}

interface MatriculationRow {
  id: number;
  gradeId: number;
  schoolPeriodId: number;
  sectionId?: number | null;
  status: 'pending' | 'completed' | 'withdrawn';
  inscriptionId?: number | null;
  rosterNumber?: number | null;
  student: StudentData;
  tempData: TempData;
  hiddenFromControlEstudios?: boolean;
  documents?: EnrollmentDocumentInfo | null;
  matriculation?: { documents?: EnrollmentDocumentInfo | null } | null;
  notasCertificadasPending?: boolean;
}

interface EnrollmentDocumentInfo {
  receivedCertificadoAprendizaje?: boolean;
  receivedCartaBuenaConducta?: boolean;
  receivedNotasCertificadas?: boolean;
  receivedPartidaNacimiento?: boolean;
  receivedCopiaCedulaEstudiante?: boolean;
  receivedCopiaCedulaRepresentante?: boolean;
  receivedInformesMedicos?: boolean;
  receivedFotoCarnetEstudiante?: boolean;
}

interface MatriculationApiResponse {
  id: number;
  gradeId: number;
  schoolPeriodId: number;
  sectionId?: number | null;
  status: 'pending' | 'completed';
  inscriptionId?: number | null;
  student: StudentData;
  escolaridad?: EscolaridadStatus;
  rosterNumber?: number | null;
  inscription?: { rosterNumber?: number | null } | null;
  matriculation?: MatriculationApiResponse | null;
  subjects?: { id: number; name: string; subjectGroupId?: number | null }[];
  documents?: EnrollmentDocumentInfo | null;
  hiddenFromControlEstudios?: boolean;
}

interface EnrollStructureEntry {
  id: number;
  gradeId: number;
  order?: number | null;
  grade?: { id: number; name: string; order?: number | null };
  sections?: { id: number; name: string; isMateriaPendiente?: boolean }[];
  subjects?: { id: number; name: string; subjectGroupId?: number | null; subjectGroup?: { name: string } }[];
}

// Fixed height reserved for the bulk action bar. The space is always taken up
// so the grid below never jumps when the bar appears/disappears.
const BULK_BAR_HEIGHT = 56;

const MatriculationEnrollment: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { settings } = useSchool();
  const canManageVisibility = !!user?.roles.some(r => r === 'Administrador' || r === 'Master');
  // "Sacar de Matrícula" is also allowed for Control de Estudios — unlike
  // retirar/reactivar, which stay restricted to Admin/Master.
  const canUnmatriculate = !!user?.roles.some(r => r === 'Administrador' || r === 'Master' || r === 'Control de Estudios');
  const [activePeriod, setActivePeriod] = useState<SchoolPeriod | null>(null);
  const [viewStatus, setViewStatus] = useState<'pending' | 'completed'>('completed');
  const [matriculations, setMatriculations] = useState<MatriculationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [structure, setStructure] = useState<EnrollStructureEntry[]>([]);
  const [locations, setLocations] = useState<VenezuelaState[]>([]);
  const [selectedRowKeys, setSelectedRowKeys] = useState<number[]>([]);
  const [visibilityMenuOpen, setVisibilityMenuOpen] = useState(false);
  const [visibilityOverrides, setVisibilityOverrides] = useState<Record<number, boolean>>({});
  const [subjectModalVisible, setSubjectModalVisible] = useState(false);
  const [selectedStudentForSubjects, setSelectedStudentForSubjects] = useState<{
    inscriptionId: number;
    studentName: string;
    gradeId: number;
    schoolPeriodId: number;
  } | null>(null);
  const [contextMenuState, setContextMenuState] = useState<{ visible: boolean; x: number; y: number; rowId: number | null; colId: string | null; rowIndex: number | null }>({
    visible: false,
    x: 0,
    y: 0,
    rowId: null,
    colId: null,
    rowIndex: null
  });
  const [floatingButton, setFloatingButton] = useState<{ visible: boolean; x: number; y: number; rowId: number | null; colId: string | null; rowIndex: number | null }>({
    visible: false,
    x: 0,
    y: 0,
    rowId: null,
    colId: null,
    rowIndex: null
  });
  const [guardianModalVisible, setGuardianModalVisible] = useState(false);
  const [editStudentModalVisible, setEditStudentModalVisible] = useState(false);
  const [editStudentRowId, setEditStudentRowId] = useState<number | null>(null);
  const [withdrawTarget, setWithdrawTarget] = useState<{ url: string; studentName: string; inscriptionId: number; schoolPeriodId: number | null } | null>(null);
  const [withdrawSubmitting, setWithdrawSubmitting] = useState(false);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const agGridRef = useRef<MatriculationAgGridHandle>(null);
  // Mirror of selectedRowKeys that survives async clears (e.g. AG-Grid
  // firing onSelectionChanged with empty rows when a dropdown steals focus).
  const selectedRowKeysRef = useRef<number[]>([]);
  // Snapshot of selected IDs captured when a dropdown opens, so the
  // menu onClick can use them even after the grid clears the selection.
  const visibilityCapturedIds = useRef<number[]>([]);
  const preserveVisibilitySelectionRef = useRef(false);
  // Only the column selection survives navigation — the data filters always
  // start clean so returning to this page never shows a silently filtered list.
  const savedColumnKeys: string[] | undefined = (() => {
    try {
      return JSON.parse(localStorage.getItem('matriculation-filters') || '{}').visibleColumnKeys;
    } catch {
      return undefined;
    }
  })();

  const [searchValue, setSearchValue] = useState('');
  const [questions, setQuestions] = useState<EnrollmentQuestionResponse[]>([]);
  const [visibleColumnKeys, setVisibleColumnKeys] = useState<string[]>(() => {
    const base = AG_BASE_COLUMN_OPTIONS.map((option: { key: string }) => option.key);
    const saved = savedColumnKeys;
    // Columns added after a filter set was saved (e.g. rosterNumber) must still
    // appear — merge missing base keys into the saved selection.
    return saved ? [...saved, ...base.filter(k => !saved.includes(k))] : base;
  });
  const [columnPopoverOpen, setColumnPopoverOpen] = useState(false);
  const [filterGrade, setFilterGrade] = useState<number | null>(null);
  const [filterSection, setFilterSection] = useState<number | null>(null);
  const [filterGender, setFilterGender] = useState<string | null>(null);
  const [filterEscolaridad, setFilterEscolaridad] = useState<'regular' | 'repitiente' | 'materia_pendiente' | null>(null);
  const [filterSchoolPeriod, setFilterSchoolPeriod] = useState<number | null>(null);
  const [allPeriods, setAllPeriods] = useState<SchoolPeriod[]>([]);
  const [groupTerms, setGroupTerms] = useState<{ id: number; name: string; order: number; isActive: boolean }[]>([]);
  const [groupChangeFromTermId, setGroupChangeFromTermId] = useState<number | null>(null);
  const [filterMissing, setFilterMissing] = useState<string | null>(null);
  const [filterInscription, setFilterInscription] = useState<'inscrito' | 'no_inscrito' | 'retirado' | null>(null);
  const [nominaModalOpen, setNominaModalOpen] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportUuid, setReportUuid] = useState<string | null>(null);
  const [nominaSelectedGradeIds, setNominaSelectedGradeIds] = useState<number[]>([]);
  const [nominaSelectedSectionIds, setNominaSelectedSectionIds] = useState<number[]>([]);
  const [nominaGenerating, setNominaGenerating] = useState(false);
  const [scrollY, setScrollY] = useState(500);
  const headerRef = useRef<HTMLDivElement>(null);
  const gridWrapperRef = useRef<HTMLDivElement>(null);
  const bulkActionRef = useRef<HTMLDivElement>(null);

  // Persist the column selection only — filters intentionally reset on mount.
  useEffect(() => {
    localStorage.setItem('matriculation-filters', JSON.stringify({ visibleColumnKeys }));
  }, [visibleColumnKeys]);

  useEffect(() => {
    const updateScrollY = () => {
      const wrapper = gridWrapperRef.current;
      if (!wrapper) return;
      const rect = wrapper.getBoundingClientRect();
      // Clamp to the visible viewport: on mobile the page can be taller than the
      // screen (100vh ignores the browser toolbar), which left the last rows
      // below the fold with no way to scroll to them.
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      const visibleHeight = Math.min(rect.height, viewportHeight - rect.top - 8);
      setScrollY(Math.max(120, Math.floor(visibleHeight) - 2));
    };

    updateScrollY();
    const timer = setTimeout(updateScrollY, 50);
    window.addEventListener('resize', updateScrollY);
    window.visualViewport?.addEventListener('resize', updateScrollY);
    // Capture phase reaches scroll events from the layout's inner scroll containers.
    window.addEventListener('scroll', updateScrollY, true);
    const observer = new ResizeObserver(updateScrollY);
    if (gridWrapperRef.current) observer.observe(gridWrapperRef.current);
    return () => {
      window.removeEventListener('resize', updateScrollY);
      window.visualViewport?.removeEventListener('resize', updateScrollY);
      window.removeEventListener('scroll', updateScrollY, true);
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [selectedRowKeys.length, viewStatus, structure.length]);

  useEffect(() => {
    const periodId = filterSchoolPeriod || activePeriod?.id;
    if (!periodId) {
      setGroupTerms([]);
      setGroupChangeFromTermId(null);
      return;
    }
    api.get(`/terms?schoolPeriodId=${periodId}`).then(res => {
      const terms = (res.data || []).sort((a: any, b: any) => a.order - b.order);
      setGroupTerms(terms);
      setGroupChangeFromTermId(current => current && terms.some((term: any) => term.id === current)
        ? current
        : terms.find((term: any) => term.isActive)?.id ?? terms[0]?.id ?? null);
    }).catch(() => setGroupTerms([]));
  }, [filterSchoolPeriod, activePeriod]);

  useEffect(() => {
    const fetchInitialData = async () => {
      try {
        const [periodRes, allPeriodsRes, questionsRes] = await Promise.all([
          api.get('/academic/periods/active'),
          api.get('/academic/periods'),
          api.get('/enrollment-questions')
        ]);
        if (periodRes.data) setActivePeriod(periodRes.data);
        else message.warning('No hay un período académico activo configurado.');
        if (allPeriodsRes.data) {
          setAllPeriods(allPeriodsRes.data);
        }
        if (questionsRes.data) setQuestions(questionsRes.data);
      } catch (error) {
        console.error('Error fetching initial data:', error);
        message.error('Error al cargar datos iniciales.');
      } finally {
        setLoading(false);
      }
    };
    fetchInitialData();
  }, []);

  // Only the LAST load may touch the screen: with a slow server an older response (another view, filter or
  // period) can arrive after a newer one and would overwrite it with the wrong list.
  const fetchSeq = useRef(0);
  const fetchAbort = useRef<AbortController | null>(null);

  const fetchData = useCallback(async () => {
    const seq = ++fetchSeq.current;
    fetchAbort.current?.abort();
    const controller = new AbortController();
    fetchAbort.current = controller;
    const isStale = () => seq !== fetchSeq.current;
    setLoading(true);
    try {
      // "Retirados" come from /matriculations?status=withdrawn so that students
      // withdrawn before ever being matriculated (no inscription yet) are included.
      const isWithdrawnView = filterInscription === 'retirado';
      const endpoint = (viewStatus === 'completed' && !isWithdrawnView) ? '/inscriptions' : '/matriculations';
      const params: any = {
        status: isWithdrawnView ? 'withdrawn' : viewStatus === 'pending' ? 'pending' : undefined,
        schoolPeriodId: filterSchoolPeriod || activePeriod?.id || undefined, // Empty filter falls back to the active period
      };
      const [dataRes, structRes, locRes] = await Promise.all([
        api.get(endpoint, { params, signal: controller.signal }),
        api.get(`/academic/structure/${filterSchoolPeriod || activePeriod?.id}`, { signal: controller.signal }),
        api.get('/locations/venezuela', { signal: controller.signal }),
      ]);
      if (isStale()) return;
      if (locRes.data) setLocations(locRes.data);
      if (dataRes.data) {
        const mapped = dataRes.data.map((item: MatriculationApiResponse) => {
          const isInscription = endpoint === '/inscriptions';
          const m = isInscription ? {
            ...item.matriculation,
            id: item.matriculation?.id || -item.id,
            student: item.student || {},
            gradeId: item.gradeId,
            sectionId: item.sectionId,
            schoolPeriodId: item.schoolPeriodId,
            status: (item.matriculation?.status || 'completed') as 'pending' | 'completed' | 'withdrawn',
            inscriptionId: item.id,
            escolaridad: item.escolaridad
          } : item;

          const student = m.student || {};
          const guardians: StudentGuardian[] = student.guardians || [];
          const findGuardianProfile = (relationship: string): GuardianProfile => {
            const profile = (guardians.find((g: StudentGuardian) => (
              normalizeRelationship(g.relationship) === normalizeRelationship(relationship)
            ))?.profile || {}) as GuardianProfile;
            return profile;
          };

          // Whether the link of a parent is flagged as the one who pays.
          const isBenefactorLink = (relationship: string) => isTruthyRepresentative(
            guardians.find((g: StudentGuardian) => normalizeRelationship(g.relationship) === normalizeRelationship(relationship))?.isBenefactor
          );

          // Find the representative by the isRepresentative flag, not by relationship name.
          // The relationship could be 'mother', 'father', 'grandparent', 'sibling', etc.
          const findRepresentativeProfile = (): GuardianProfile => {
            const repGuardian = guardians.find((g: StudentGuardian) => {
              const rawGuardian = g as StudentGuardian & {
                dataValues?: { isRepresentative?: unknown; is_representative?: unknown };
              };
              return isTruthyRepresentative(g.isRepresentative)
                || isTruthyRepresentative(g.is_representative)
                || isTruthyRepresentative(rawGuardian.dataValues?.isRepresentative)
                || isTruthyRepresentative(rawGuardian.dataValues?.is_representative);
            });
            return (repGuardian?.profile || {}) as GuardianProfile;
          };

          // The API may serialize the boolean flag as boolean, 0/1, or a
          // string depending on the database driver. Support all formats and
          // normalize relationship names before mapping the Vínculo column.
          const representativeAssignment = guardians.find((g: StudentGuardian) => {
            const rawGuardian = g as StudentGuardian & {
              dataValues?: { isRepresentative?: unknown; is_representative?: unknown; relationship?: unknown };
            };
            return isTruthyRepresentative(g.isRepresentative)
              || isTruthyRepresentative(g.is_representative)
              || isTruthyRepresentative(rawGuardian.dataValues?.isRepresentative)
              || isTruthyRepresentative(rawGuardian.dataValues?.is_representative);
          });
          const representativeRelationship = representativeAssignment
            ? (
              representativeAssignment.relationship
              || (representativeAssignment as StudentGuardian & { dataValues?: { relationship?: unknown } }).dataValues?.relationship
            )
            : undefined;
          const rawRepresentativeType = (
            representativeRelationship
            ?? (m as unknown as { representativeType?: unknown }).representativeType
            ?? (student as unknown as { representativeType?: unknown }).representativeType
          );
          const normalizedRepresentativeType = normalizeRelationship(rawRepresentativeType);
          const representativeType: RepresentativeType =
            normalizedRepresentativeType === 'mother' || normalizedRepresentativeType === 'madre'
              ? 'mother'
              : normalizedRepresentativeType === 'father' || normalizedRepresentativeType === 'padre'
                ? 'father'
                : normalizedRepresentativeType === 'sibling' || normalizedRepresentativeType === 'hermano'
                  ? 'sibling'
                  : normalizedRepresentativeType === 'grandparent' || normalizedRepresentativeType === 'abuelo'
                    ? 'grandparent'
                    : normalizedRepresentativeType === 'uncle_aunt' || normalizedRepresentativeType === 'tio'
                      ? 'uncle_aunt'
                      : 'other';

          const enrollmentAnswersList = student.enrollmentAnswers ?? [];
          const enrollmentAnswers = enrollmentAnswersList.reduce<EnrollmentAnswersMap>((acc, curr) => {
            acc[curr.questionId] = curr.answer ?? undefined;
            return acc;
          }, {});

          const assignedSubjects = isInscription ? (item.subjects || []) : [];
          const groupSubjectIds = assignedSubjects
            .filter(s => s.subjectGroupId)
            .map(s => s.id);

          return {
            ...m,
            rosterNumber: isInscription ? item.rosterNumber : item.inscription?.rosterNumber,
            documents: item.documents ?? item.matriculation?.documents ?? null,
            tempData: {
              ...student,
              id: student.id,
              documentType: student.documentType || 'Venezolano',
              gender: student.gender,
              gradeId: m.gradeId,
              sectionId: m.sectionId,
              subjectIds: groupSubjectIds,
              escolaridad: m.escolaridad ?? 'regular',
              phone1: student.contact?.phone1,
              whatsapp: student.contact?.whatsapp,
              birthdate: parseDateLocal(student.birthdate),
              mother: { ...findGuardianProfile('mother'), isBenefactor: isBenefactorLink('mother') },
              father: { ...findGuardianProfile('father'), isBenefactor: isBenefactorLink('father') },
              representative: { ...findRepresentativeProfile(), isBenefactor: !!representativeAssignment && isTruthyRepresentative(representativeAssignment.isBenefactor) },
              benefactor: findGuardianProfile('benefactor'),
              representativeType,
              enrollmentAnswers,
              address: student.contact?.address || 'N/A',
              birthState: student.residence?.birthState || 'N/A',
              birthMunicipality: student.residence?.birthMunicipality || 'N/A',
              birthParish: student.residence?.birthParish || 'N/A',
              residenceState: student.residence?.residenceState || 'N/A',
              residenceMunicipality: student.residence?.residenceMunicipality || 'N/A',
              residenceParish: student.residence?.residenceParish || 'N/A',
              pathology: student.pathology || 'N/A',
              livingWith: student.livingWith || 'N/A',
            }
          } as MatriculationRow;
        });
        const uniqueMap = new Map<string, MatriculationRow>();

        mapped.forEach((row: MatriculationRow) => {
          const uniqueKey = row.tempData.document || String(row.tempData.id);
          const existing = uniqueMap.get(uniqueKey);

          if (existing) {
            // Priority: Regular > Materia Pendiente
            const isCurrentPrimary = row.tempData.escolaridad !== 'materia_pendiente';
            const isExistingPrimary = existing.tempData.escolaridad !== 'materia_pendiente';

            if (isCurrentPrimary && !isExistingPrimary) {
              // Replace MP entry with Regular entry, keeping the MP flag AND override status to MP for display
              row.tempData['hasPendingInscription'] = true;
              row.tempData.escolaridad = 'materia_pendiente';
              uniqueMap.set(uniqueKey, row);
            } else if (!isCurrentPrimary && isExistingPrimary) {
              // Keep Regular entry, add MP flag AND override status to MP for display
              existing.tempData['hasPendingInscription'] = true;
              existing.tempData.escolaridad = 'materia_pendiente';
            } else {
              // Should not happen (two regulars or two MPs), keep first
            }
          } else {
            if (row.tempData.escolaridad === 'materia_pendiente') {
              row.tempData['hasPendingInscription'] = true;
            }
            uniqueMap.set(uniqueKey, row);
          }
        });

        setMatriculations(Array.from(uniqueMap.values()));
      }

      if (structRes.data) {
        const structureData = (structRes.data || []) as EnrollStructureEntry[];
        const sortedStructure = [...structureData].sort((a, b) => {
          const orderA = a.grade?.order ?? a.order ?? Number.MAX_SAFE_INTEGER;
          const orderB = b.grade?.order ?? b.order ?? Number.MAX_SAFE_INTEGER;
          if (orderA !== orderB) return orderA - orderB;
          const nameA = a.grade?.name || '';
          const nameB = b.grade?.name || '';
          return nameA.localeCompare(nameB, 'es');
        }).map(entry => ({
          ...entry,
          // The Materia Pendiente auxiliary section is managed by its own
          // module — never offered for enrollment/reactivation here.
          sections: [...(entry.sections || [])]
            .filter(sec => !sec.isMateriaPendiente)
            .sort((a, b) => a.name.localeCompare(b.name, 'es')),
        }));
        setStructure(sortedStructure);
      }
    } catch (error) {
      // A newer load replaced this one: its cancellation is not an error.
      const code = (error as { code?: string; name?: string })?.code;
      if (isStale() || code === 'ERR_CANCELED' || (error as { name?: string })?.name === 'CanceledError') return;
      console.error('[MatriculationEnrollment] Error fetching data:', error);
      message.error('Error cargando información');
    } finally {
      if (!isStale()) setLoading(false);
    }
  }, [viewStatus, filterSchoolPeriod, activePeriod, filterInscription]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Changing the list (enrolled / not enrolled / withdrawn, period, filter) empties the grid at once, so the
  // previous list never shows under the new title while the new one loads.
  useEffect(() => {
    setMatriculations([]);
  }, [viewStatus, filterSchoolPeriod, filterInscription]);

  // Leaving the page cancels the load in flight.
  useEffect(() => () => { fetchAbort.current?.abort(); }, []);

  // Deseleccionar estudiantes al cambiar entre matriculados y no matriculados
  useEffect(() => {
    setSelectedRowKeys([]);
  }, [viewStatus]);

  // Save a single field change to the backend immediately (AG-Grid native editing)
  const saveFieldChange = useCallback(async (
    rowId: number,
    changes: Record<string, unknown>,
    options: { reloadOnError?: boolean } = {},
  ): Promise<boolean> => {
    const row = matriculations.find(r => r.id === rowId);
    if (!row) return false;
    // Matriculated rows keep using the inscription endpoint; pending/withdrawn
    // rows (and any row with a real matriculation id) use the matriculation one.
    const endpoint = (row.status === 'completed' && row.inscriptionId) || rowId < 0
      ? `/inscriptions/${row.inscriptionId || -rowId}`
      : `/matriculations/${rowId}`;
    try {
      await api.patch(endpoint, changes);
      return true;
    } catch (error) {
      console.error('Error saving field change:', error);
      // Show the server's reason when it gave one (e.g. incomplete guardian data).
      const reason = (error as { response?: { data?: { error?: string; message?: string } } })?.response?.data;
      message.error(reason?.error || reason?.message || 'Error al guardar cambio');
      if (options.reloadOnError !== false) await fetchData();
      return false;
    }
  }, [matriculations, fetchData]);

  const handleUpdateRow = useCallback(<K extends keyof TempData>(id: number, field: K, value: TempData[K]) => {
    setMatriculations(prev => prev.map(row => {
      if (row.id !== id) return row;
      return {
        ...row,
        // phone1 also drives whatsapp on the backend (same payload rule) —
        // mirror it in tempData so a stale whatsapp can't be emitted later.
        tempData: { ...row.tempData, [field]: value, ...(field === 'phone1' ? { whatsapp: value as TempData['whatsapp'] } : {}) },
        // Student email is displayed from tempData but the edit modal reads
        // student.contact.email — keep both in sync so the modal never opens
        // with a stale value that would then overwrite the cell edit on save.
        ...(field === 'email'
          ? { student: { ...row.student, contact: { ...row.student.contact, email: value as string } } }
          : {}),
      };
    }));
    const payload: Record<string, unknown> = {};
    if (field === 'birthdate' && value) {
      payload[field as string] = (value as dayjs.Dayjs).format('YYYY-MM-DD');
    } else {
      payload[field as string] = value;
    }
    if (field === 'phone1') payload.whatsapp = value; // El teléfono principal es el WhatsApp
    saveFieldChange(id, payload);
  }, [saveFieldChange]);

  // Batch update of multiple tempData fields (used by cascading location selects)
  const handleUpdateFields = useCallback((id: number, changes: Partial<TempData>) => {
    setMatriculations(prev => prev.map(row => {
      if (row.id !== id) return row;
      return {
        ...row,
        tempData: { ...row.tempData, ...changes },
        ...(changes.email !== undefined
          ? { student: { ...row.student, contact: { ...row.student.contact, email: changes.email as string } } }
          : {}),
      };
    }));
    const payload: Record<string, unknown> = {};
    Object.entries(changes).forEach(([k, v]) => {
      if (k === 'birthdate' && v) {
        payload[k] = (v as dayjs.Dayjs).format('YYYY-MM-DD');
      } else {
        payload[k] = v;
      }
    });
    saveFieldChange(id, payload);
  }, [saveFieldChange]);

  const handleUpdateGuardianField = useCallback(<
    K extends keyof GuardianProfile
  >(
    rowId: number,
    parentKey: 'mother' | 'father' | 'representative',
    field: K,
    value: GuardianProfile[K]
  ) => {
    const row = matriculations.find(r => r.id === rowId);
    if (!row) return;
    const guardian = { ...(row.tempData[parentKey] || {}), [field]: value } as GuardianProfile;
    const nextTempData = { ...row.tempData, [parentKey]: guardian };
    setMatriculations(prev => prev.map(r => (r.id === rowId ? { ...r, tempData: nextTempData } : r)));
    // Send the full guardian set: the backend recreates every link from the
    // buckets sent, so sending only this one would wipe the other vínculos.
    saveFieldChange(rowId, guardianSavePayload(nextTempData));
  }, [matriculations, saveFieldChange]);

  // Batch update of multiple guardian fields (used by cascading location selects)
  const handleUpdateGuardianFields = useCallback((
    rowId: number,
    parentKey: 'mother' | 'father' | 'representative',
    changes: Partial<GuardianProfile>
  ) => {
    const row = matriculations.find(r => r.id === rowId);
    if (!row) return;
    const guardian = { ...(row.tempData[parentKey] || {}), ...changes } as GuardianProfile;
    const nextTempData = { ...row.tempData, [parentKey]: guardian };
    setMatriculations(prev => prev.map(r => (r.id === rowId ? { ...r, tempData: nextTempData } : r)));
    saveFieldChange(rowId, guardianSavePayload(nextTempData));
  }, [matriculations, saveFieldChange]);

  // Changing the vínculo moves the current representative's data to the bucket
  // the new vínculo points to (the same person keeps being the rep). When the
  // destination already holds a different person, the user decides whether to
  // overwrite it. Madre ↔ Padre never copy — they are different real people.
  const handleRepresentativeTypeChange = useCallback((rowId: number, newType: RepresentativeType) => {
    const row = matriculations.find(r => r.id === rowId);
    if (!row) return;
    const td = row.tempData;
    const sourceKey = (td.representativeType === 'mother' || td.representativeType === 'father'
      ? td.representativeType : 'representative') as 'mother' | 'father' | 'representative';
    const targetKey = (newType === 'mother' || newType === 'father'
      ? newType : 'representative') as 'mother' | 'father' | 'representative';

    const apply = (carryProfile?: GuardianProfile) => {
      const nextTempData: TempData = { ...td, representativeType: newType };
      if (carryProfile) nextTempData[targetKey] = { ...carryProfile };
      setMatriculations(prev => prev.map(r => (r.id === rowId ? { ...r, tempData: nextTempData } : r)));
      saveFieldChange(rowId, guardianSavePayload(nextTempData));
    };

    if (sourceKey === targetKey
      || (sourceKey !== 'representative' && targetKey !== 'representative')) {
      apply();
      return;
    }
    const source = td[sourceKey];
    if (!guardianHasPersonData(source)) { apply(); return; }
    const target = td[targetKey];
    if (!guardianHasPersonData(target) || sameGuardianPerson(source, target)) {
      apply(source);
      return;
    }
    const name = (g?: GuardianProfile) => `${g?.firstName ?? ''} ${g?.lastName ?? ''}`.trim() || 'la persona registrada';
    const targetLabel = targetKey === 'mother' ? 'La Madre' : targetKey === 'father' ? 'El Padre' : 'El Representante';
    Modal.confirm({
      title: 'Cambiar vínculo del representante',
      content: `${targetLabel} ya tiene datos de ${name(target)}. ¿Reemplazarlos con los datos de ${name(source)}?`,
      okText: 'Reemplazar',
      cancelText: 'Conservar existentes',
      onOk: () => apply(source),
      onCancel: () => apply(),
    });
  }, [matriculations, saveFieldChange]);

  const handleUpdateAnswer = useCallback((
    rowId: number,
    questionId: number,
    value: EnrollmentAnswersMap[number]
  ) => {
    let updatedAnswers: EnrollmentAnswersMap = {};
    setMatriculations(prev => prev.map(row => {
      if (row.id !== rowId) return row;
      const answers = { ...(row.tempData.enrollmentAnswers || {}) };
      answers[questionId] = value;
      updatedAnswers = answers;
      return { ...row, tempData: { ...row.tempData, enrollmentAnswers: answers } };
    }));
    const formattedAnswers = Object.entries(updatedAnswers).map(([qId, ans]) => ({
      questionId: Number(qId),
      answer: ans
    }));
    saveFieldChange(rowId, { enrollmentAnswers: formattedAnswers });
  }, [saveFieldChange]);

  const handleBulkToggleVisibility = async (hidden: boolean, capturedIds?: number[]) => {
    const ids = (capturedIds?.length ? capturedIds : selectedRowKeysRef.current).map(k => Number(k));
    if (ids.length === 0) {
      message.warning('Seleccione al menos un estudiante');
      return;
    }

    message.loading({ content: hidden ? 'Marcando como no inscritos...' : 'Marcando como inscritos...', key: 'vis' });
    try {
      await api.post('/matriculations/bulk-visibility', { ids, hidden });
      preserveVisibilitySelectionRef.current = true;
      const selectedIds = new Set(ids);
      setMatriculations(prev => prev.map(row => (
        selectedIds.has(row.id) ? { ...row, hiddenFromControlEstudios: hidden } : row
      )));
      setVisibilityOverrides(prev => {
        const next = { ...prev };
        ids.forEach(id => { next[id] = hidden; });
        return next;
      });
      selectedRowKeysRef.current = ids;
      setSelectedRowKeys([...ids]);
      setVisibilityMenuOpen(false);
      requestAnimationFrame(() => {
        selectedRowKeysRef.current = ids;
        setSelectedRowKeys([...ids]);
        requestAnimationFrame(() => { preserveVisibilitySelectionRef.current = false; });
      });
      message.success({ content: hidden ? 'Estado cambiado a No Inscrito' : 'Estado cambiado a Inscrito', key: 'vis' });
    } catch (err: any) {
      const apiErr = err as { response?: { data?: { error?: string } } };
      message.error({ content: apiErr?.response?.data?.error || 'Error al cambiar inscripción', key: 'vis' });
    }
  };

  const handleToggleInscription = async (id: number, hidden: boolean) => {
    try {
      await api.patch(`/matriculations/${id}/visibility`, { hidden });
      setMatriculations(prev => prev.map(r => r.id === id ? { ...r, hiddenFromControlEstudios: hidden } : r));
    } catch (err: any) {
      const apiErr = err as { response?: { data?: { error?: string } } };
      message.error(apiErr?.response?.data?.error || 'Error al cambiar inscripción');
    }
  };

  const handleBulkEnroll = async () => {
    const selectedRows = matriculations.filter(r => selectedRowKeys.includes(r.id));
    if (selectedRows.length === 0) return;

    // Matricular = asignar a una sección: no se permite sin sección.
    const withoutSection = selectedRows.filter(r => !r.tempData.sectionId);
    if (withoutSection.length > 0) {
      message.warning(`Asigne una sección antes de matricular (${withoutSection.length} estudiante(s) sin sección).`);
      return;
    }

    message.loading({ content: `Matriculando ${selectedRows.length} estudiante(s)...`, key: 'bulk' });
    let successCount = 0;
    for (const row of selectedRows) {
      try {
        const { tempData } = row;
        const fixGuardian = (g?: GuardianProfile): GuardianProfile => ({
          ...(g || {}),
          documentType: g?.documentType || 'Venezolano',
          residenceState: g?.residenceState || 'N/A',
          residenceMunicipality: g?.residenceMunicipality || 'N/A',
          residenceParish: g?.residenceParish || 'N/A',
          address: g?.address || 'N/A',
          email: g?.email || 'no@email.com',
          phone: g?.phone || '0000000000'
        });

        const formattedAnswers = Object.entries(tempData.enrollmentAnswers || {}).map(([qId, ans]) => ({
          questionId: Number(qId),
          answer: ans
        }));

        const payload = {
          ...tempData,
          whatsapp: tempData.phone1 || tempData.whatsapp,
          birthdate: tempData.birthdate ? tempData.birthdate.format('YYYY-MM-DD') : null,
          mother: fixGuardian(tempData.mother),
          father: fixGuardian(tempData.father),
          representative: fixGuardian(tempData.representative),
          enrollmentAnswers: formattedAnswers
        };
        await api.post(`/matriculations/${row.id}/enroll`, payload);
        successCount++;
      } catch (e: any) {
        const apiErr = e as { response?: { data?: { error?: string; details?: string } } };
        const errMsg = apiErr?.response?.data?.details || apiErr?.response?.data?.error || e?.message || 'Error desconocido';
        console.error('[handleBulkEnroll] Error enrolling row', row.id, errMsg, e);
        message.error({ content: `Error con ${row.tempData.firstName} ${row.tempData.lastName}: ${errMsg}`, key: `err-${row.id}`, duration: 10 });
      }
    }
    message.success({ content: `${successCount} estudiante(s) matriculado(s) correctamente`, key: 'bulk' });
    fetchData();
    setSelectedRowKeys([]);
  };

  const handleBulkUnmatriculate = async () => {
    const selectedRows = matriculations.filter(r => selectedRowKeys.includes(r.id));
    if (selectedRows.length === 0) return;

    Modal.confirm({
      title: 'Sacar de Matrícula',
      content: `¿Confirmar que ${selectedRows.length} estudiante(s) serán enviados a "No Matriculados"? Se les quitará la sección pero NO se borrarán sus datos académicos (notas, materias).`,
      okText: 'Sacar de Matrícula',
      okType: 'danger',
      cancelText: 'Cancelar',
      onOk: async () => {
        message.loading({ content: `Procesando ${selectedRows.length}...`, key: 'unmat' });
        let successCount = 0;
        for (const row of selectedRows) {
          const inscriptionId = row.inscriptionId;
          if (!inscriptionId) continue;
          try {
            await api.post(`/inscriptions/${inscriptionId}/unmatriculate`);
            successCount++;
          } catch (e: any) {
            const errMsg = e?.response?.data?.error || 'Error desconocido';
            message.error({ content: `Error con ${row.tempData.firstName} ${row.tempData.lastName}: ${errMsg}`, key: `err-${row.id}`, duration: 10 });
          }
        }
        message.success({ content: `${successCount} estudiante(s) enviados a No Matriculados`, key: 'unmat' });
        fetchData();
        setSelectedRowKeys([]);
      },
    });
  };

  const handleBulkUpdate = <K extends keyof TempData>(field: K, value: TempData[K]) => {
    setMatriculations(prev => prev.map(row => {
      if (selectedRowKeys.includes(row.id)) {
        return { ...row, tempData: { ...row.tempData, [field]: value } };
      }
      return row;
    }));
  };

  const handleBulkSubjectSave = useCallback(async (subjectIds: number[]) => {
    const rows = matriculations.filter(r => selectedRowKeys.includes(r.id));
    if (!groupChangeFromTermId) {
      message.warning('Seleccione el lapso desde el cual aplicará el cambio');
      return;
    }
    if (rows.length === 0) return;

    message.loading({ content: `Asignando materia de grupo a ${rows.length} estudiante(s)...`, key: 'bulk-subject' });

    let errors = 0;
    for (const row of rows) {
      const inscriptionId = row.inscriptionId;
      if (!inscriptionId) { errors++; continue; }
      try {
        // The backend applies the change from the active term onwards.
        // Notes for the old subject are preserved — if the student switches
        // back, the old notes reappear automatically.
        await api.patch(`/inscriptions/${inscriptionId}`, {
          subjectIds,
          fromTermId: groupChangeFromTermId,
        });
      } catch (error) {
        console.error(`[handleBulkSubjectSave] Error para inscripción ${inscriptionId}:`, error);
        errors++;
      }
    }

    if (errors === 0) {
      message.success({ content: 'Materia de grupo asignada correctamente', key: 'bulk-subject', duration: 2 });
    } else {
      message.warning({ content: `Asignada con ${errors} error(es)`, key: 'bulk-subject', duration: 3 });
    }

    await fetchData();
  }, [matriculations, selectedRowKeys, fetchData, groupChangeFromTermId]);

  const handleOpenSubjectModal = () => {
    if (selectedRowKeys.length !== 1) return;
    const record = matriculations.find(r => r.id === selectedRowKeys[0]);
    if (record && record.inscriptionId) {
      setSelectedStudentForSubjects({
        inscriptionId: record.inscriptionId,
        studentName: `${record.student.firstName} ${record.student.lastName}`,
        gradeId: record.gradeId,
        schoolPeriodId: record.schoolPeriodId
      });
      setSubjectModalVisible(true);
    } else {
      message.warning('El estudiante debe estar inscrito para gestionar sus materias');
    }
  };

  const handleViewProfile = () => {
    if (selectedRowKeys.length !== 1) return;
    const record = matriculations.find(r => r.id === selectedRowKeys[0]);
    if (record && record.student) {
      const personId = record.student.id;
      if (personId) {
        navigate(`/student/${personId}`);
      }
    }
  };

  const selectedRowsToManage = useMemo(
    () => matriculations.filter(row => selectedRowKeys.includes(row.id)),
    [matriculations, selectedRowKeys]
  );

  const selectedGradeIds = useMemo(
    () => Array.from(new Set(selectedRowsToManage.map(row => row.tempData.gradeId))),
    [selectedRowsToManage]
  );

  const hasMixedGrades = selectedGradeIds.length > 1;

  const bulkGroupSubjects = useMemo(() => {
    if (hasMixedGrades || selectedRowsToManage.length === 0) return [];
    const gradeId = selectedRowsToManage[0].tempData.gradeId;
    const gradeStruct = structure.find(s => s.gradeId === gradeId);
    return gradeStruct?.subjects?.filter(s => s.subjectGroupId) || [];
  }, [hasMixedGrades, selectedRowsToManage, structure]);

  const bulkSections = useMemo(() => {
    if (hasMixedGrades || selectedRowsToManage.length === 0) return [];
    const gradeId = selectedRowsToManage[0].tempData.gradeId;
    const gradeStruct = structure.find(s => s.gradeId === gradeId);
    return gradeStruct?.sections || [];
  }, [hasMixedGrades, selectedRowsToManage, structure]);

  const getRepresentativeInfo = (row: MatriculationRow) => {
    if (row.tempData.representativeType === 'mother') {
      return { profile: row.tempData.mother, label: 'Madre', editable: false };
    }
    if (row.tempData.representativeType === 'father') {
      return { profile: row.tempData.father, label: 'Padre', editable: false };
    }
    const labels: Record<string, string> = { sibling: 'Hermano/a', grandparent: 'Abuelo/a', uncle_aunt: 'Tío/a', other: 'Otro' };
    return { profile: row.tempData.representative, label: labels[row.tempData.representativeType] || 'Otro', editable: true };
  };

  const closeContextMenu = useCallback(() => setContextMenuState(prev => ({ ...prev, visible: false })), []);

  // Reposition context menu if it would overflow the viewport (bottom or right edges)
  useLayoutEffect(() => {
    if (!contextMenuState.visible || !contextMenuRef.current) return;
    const el = contextMenuRef.current;
    const rect = el.getBoundingClientRect();
    const margin = 8;
    let shiftX = 0;
    let shiftY = 0;
    // Right overflow: menu extends beyond right edge
    if (rect.right + margin > window.innerWidth) {
      shiftX = window.innerWidth - rect.right - margin;
    }
    // Left overflow (after translate(-50%) the left half may go off-screen)
    if (rect.left < margin) {
      shiftX = margin - rect.left;
    }
    // Bottom overflow: flip menu above the click point
    if (rect.bottom + margin > window.innerHeight) {
      shiftY = window.innerHeight - rect.bottom - margin;
    }
    if (shiftX !== 0 || shiftY !== 0) {
      el.style.transform = `translate(calc(-50% + ${shiftX}px), ${4 + shiftY}px)`;
    }
  }, [contextMenuState.visible, contextMenuState.x, contextMenuState.y]);

  const handleGridContextMenu = useCallback((rowId: number, colId: string, rowIndex: number, x: number, y: number) => {
    setFloatingButton(prev => ({ ...prev, visible: false }));
    setContextMenuState({ visible: true, x, y, rowId, colId, rowIndex });
  }, []);

  const handleShowFloatingButton = useCallback((rowId: number, colId: string, rowIndex: number, x: number, y: number) => {
    setFloatingButton({ visible: true, x, y, rowId, colId, rowIndex });
  }, []);

  const handleHideFloatingButton = useCallback(() => {
    setFloatingButton(prev => ({ ...prev, visible: false }));
  }, []);

  const handleContextEdit = useCallback(() => {
    // Start editing the specific cell that was right-clicked / long-pressed
    if (contextMenuState.rowIndex !== null && contextMenuState.colId) {
      agGridRef.current?.startEditingCell(contextMenuState.rowIndex, contextMenuState.colId);
    }
    closeContextMenu();
  }, [closeContextMenu, contextMenuState.rowIndex, contextMenuState.colId]);

  const handleContextMenuClick = useCallback<NonNullable<MenuProps['onClick']>>(async ({ key }) => {
    if (key === 'edit') {
      await handleContextEdit();
    }
    if (key === 'cancel') {
      closeContextMenu();
    }
    if (key === 'change-representative') {
      if (contextMenuState.rowId !== null) {
        setGuardianModalVisible(true);
      }
      closeContextMenu();
    }
    if (key === 'edit-student') {
      if (contextMenuState.rowId !== null) {
        agGridRef.current?.stopEditing();
        setEditStudentRowId(contextMenuState.rowId);
        setEditStudentModalVisible(true);
      }
      closeContextMenu();
    }
    if (key === 'pin-left' && contextMenuState.colId) {
      agGridRef.current?.pinColumn(contextMenuState.colId, 'left');
      closeContextMenu();
    }
    if (key === 'pin-right' && contextMenuState.colId) {
      agGridRef.current?.pinColumn(contextMenuState.colId, 'right');
      closeContextMenu();
    }
    if (key === 'unpin' && contextMenuState.colId) {
      agGridRef.current?.pinColumn(contextMenuState.colId, null);
      closeContextMenu();
    }
    if (key === 'generate-enrollment-report') {
      const row = contextMenuState.rowId !== null
        ? matriculations.find(r => r.id === contextMenuState.rowId)
        : null;
      closeContextMenu();
      if (!row || row.status !== 'pending' || row.id <= 0 || viewStatus !== 'pending') return;

      message.loading({ content: 'Generando planilla de inscripción...', key: 'enrollment-report', duration: 0 });
      try {
        const report = await generateReport(row.id);
        setReportUuid(report.uuid);
        setReportModalOpen(true);
        message.destroy('enrollment-report');
      } catch (error: unknown) {
        const apiError = error as { response?: { data?: { error?: string } }; message?: string };
        message.error({
          content: apiError.response?.data?.error || apiError.message || 'Error al generar la planilla de inscripción',
          key: 'enrollment-report',
        });
      }
    }
    if (key === 'withdraw' || key === 'reactivate') {
      const row = contextMenuState.rowId !== null
        ? matriculations.find(r => r.id === contextMenuState.rowId)
        : null;
      // Prefer the matriculation endpoint (works for never-matriculated students);
      // negative ids are legacy inscriptions without a matriculation record.
      const action = key === 'withdraw' ? 'withdraw' : 'reactivate';
      const url = row && row.id > 0
        ? `/matriculations/${row.id}/${action}`
        : row?.inscriptionId ? `/inscriptions/${row.inscriptionId}/${action}` : null;
      const studentName = row ? `${row.tempData.firstName} ${row.tempData.lastName}` : 'este estudiante';
      if (url) {
        const isWithdraw = key === 'withdraw';
        // With an inscription there may be debt: the administrator decides
        // what happens with it in the dedicated dialog.
        if (isWithdraw && row?.inscriptionId) {
          setWithdrawTarget({
            url,
            studentName,
            inscriptionId: row.inscriptionId,
            schoolPeriodId: (row as any).schoolPeriodId ?? null,
          });
          closeContextMenu();
          return;
        }
        Modal.confirm({
          title: isWithdraw ? 'Retirar estudiante' : 'Reactivar estudiante',
          content: isWithdraw
            ? `¿Confirmar que ${studentName} será retirado del sistema académico? No se borra ningún dato (notas, materias, expediente) y podrá ser reactivado.`
            : `¿Reactivar a ${studentName}? Quedará en "No Matriculados", sin sección, para que Control de Estudios decida dónde matricularlo.`,
          okText: isWithdraw ? 'Retirar' : 'Reactivar',
          okType: isWithdraw ? 'danger' : 'primary',
          cancelText: 'Cancelar',
          onOk: async () => {
            try {
              const res = await api.post(url);
              message.success(res.data?.message || (isWithdraw ? 'Estudiante retirado correctamente' : 'Estudiante reactivado'));
              await fetchData();
            } catch (e: any) {
              message.error(e?.response?.data?.error || (isWithdraw ? 'Error al retirar estudiante' : 'Error al reactivar estudiante'));
            }
          },
        });
      }
      closeContextMenu();
    }
    if (key === 'release-papers') {
      const row = contextMenuState.rowId !== null
        ? matriculations.find(r => r.id === contextMenuState.rowId)
        : null;
      const inscriptionId = row?.inscriptionId ?? (row as any)?.inscription?.id;
      closeContextMenu();
      if (!inscriptionId) return;
      Modal.confirm({
        title: 'Liberar documentos',
        content: 'Se levanta la retención de documentos aunque quede deuda pendiente. ¿Continuar?',
        okText: 'Liberar',
        cancelText: 'Cancelar',
        onOk: async () => {
          try {
            await releasePapers(inscriptionId);
            message.success('Documentos liberados');
            await fetchData();
          } catch {
            message.error('Error al liberar los documentos');
          }
        },
      });
    }
  }, [handleContextEdit, closeContextMenu, contextMenuState.rowId, contextMenuState.colId, matriculations, fetchData, viewStatus]);

  const handleWithdrawConfirm = useCallback(async (debtAction: string, debtUntilMonth: string | null) => {
    if (!withdrawTarget) return;
    setWithdrawSubmitting(true);
    try {
      const res = await api.post(withdrawTarget.url, { debtAction, debtUntilMonth });
      message.success(`${withdrawTarget.studentName} retirado del sistema académico`);
      if (res.data?.papersHold) {
        message.warning('Documentos retenidos hasta saldar la deuda', 6);
      }
      setWithdrawTarget(null);
      await fetchData();
    } catch (err: any) {
      message.error(err?.response?.data?.error || 'Error al retirar estudiante');
    } finally {
      setWithdrawSubmitting(false);
    }
  }, [withdrawTarget, fetchData]);

  // Billing months of the target inscription's period (for "mantener hasta")
  const withdrawPeriodMonths = useMemo(() => {
    if (!withdrawTarget) return [];
    const period = allPeriods.find((p: any) => p.id === withdrawTarget.schoolPeriodId);
    return billingMonthsOf(period);
  }, [withdrawTarget, allPeriods]);

  // Build context menu items dynamically — add withdraw/reactivate based on row state
  const dynamicContextMenuItems = useMemo<MenuProps['items']>(() => {
    const row = contextMenuState.rowId !== null
      ? matriculations.find(r => r.id === contextMenuState.rowId)
      : null;
    const isWithdrawn = row?.tempData.status === 'withdrawn' || (row as any)?.status === 'withdrawn';
    const canTransition = !!row && (row.id > 0 || !!row.inscriptionId);

    const rowActions: MenuProps['items'] = [
      {
        key: 'edit',
        icon: <EditOutlined />,
        label: 'Editar celda'
      },
      {
        key: 'cancel',
        icon: <CloseOutlined />,
        label: 'Cancelar'
      },
      {
        key: 'change-representative',
        icon: <UserSwitchOutlined />,
        label: 'Cambiar Representante'
      },
      {
        key: 'edit-student',
        icon: <EditOutlined />,
        label: 'Editar estudiante'
      },
    ];

    if (viewStatus === 'pending' && row?.status === 'pending' && row.id > 0) {
      rowActions.push({ type: 'divider' });
      rowActions.push({
        key: 'generate-enrollment-report',
        icon: <PrinterOutlined />,
        label: 'Generar planilla de inscripción',
      });
    }

    // Retirar/Reactivar: Admin/Master only (Control de Estudios can matricular but
    // not withdraw). Available for matriculated and not-yet-matriculated students.
    if (canTransition && canManageVisibility) {
      if (isWithdrawn) {
        rowActions.push({
          type: 'divider',
        });
        rowActions.push({
          key: 'reactivate',
          icon: <LoginOutlined />,
          label: 'Reactivar estudiante',
          danger: false,
        });
        if ((row as any)?.inscription?.papersHold) {
          rowActions.push({
            key: 'release-papers',
            icon: <UnlockOutlined />,
            label: 'Liberar documentos (retenidos por deuda)',
          });
        }
      } else {
        rowActions.push({
          type: 'divider',
        });
        rowActions.push({
          key: 'withdraw',
          icon: <LogoutOutlined />,
          label: 'Retirar estudiante',
          danger: true,
        });
      }
    }

    return [
      {
        type: 'group' as const,
        label: <span className="text-[11px] text-slate-400 uppercase tracking-wide">Acciones de fila</span>,
        children: rowActions,
      },
      {
        type: 'group' as const,
        label: <span className="text-[11px] text-slate-400 uppercase tracking-wide">Acciones de columna</span>,
        children: [
          {
            key: 'pin-left',
            icon: <VerticalRightOutlined />,
            label: 'Fijar a la izquierda'
          },
          {
            key: 'pin-right',
            icon: <VerticalLeftOutlined />,
            label: 'Fijar a la derecha'
          },
          {
            key: 'unpin',
            icon: <ColumnWidthOutlined />,
            label: 'Quitar fijación'
          }
        ]
      }
    ];
  }, [contextMenuState.rowId, matriculations, viewStatus, canManageVisibility]);

  // The vínculo chosen in the modal decides where the person lands: mother/father
  // fill that parent's bucket (they ARE the parent, acting as representative);
  // every other vínculo goes to the generic representative bucket with its type.
  const handleGuardianSelected = useCallback((guardian: GuardianProfileResponse, relationship?: string) => {
    if (contextMenuState.rowId === null) return;
    const rowId = contextMenuState.rowId;

    const row = matriculations.find(r => r.id === rowId);
    if (!row) return;

    let newType: RepresentativeType;
    if (relationship && ['mother', 'father', 'sibling', 'grandparent', 'uncle_aunt', 'other'].includes(relationship)) {
      newType = relationship as RepresentativeType;
    } else {
      // Legacy fallback (no vínculo chosen): infer from matching parent documents.
      newType = 'other';
      const isMother = row.tempData.mother?.document === guardian.document && row.tempData.mother?.documentType === guardian.documentType;
      const isFather = row.tempData.father?.document === guardian.document && row.tempData.father?.documentType === guardian.documentType;
      if (isMother) newType = 'mother';
      else if (isFather) newType = 'father';
    }

    const nextTempData: TempData = { ...row.tempData, representativeType: newType };
    const profile = { ...guardian, id: guardian.id };
    if (newType === 'mother') nextTempData.mother = profile;
    else if (newType === 'father') nextTempData.father = profile;
    else nextTempData.representative = profile;

    setMatriculations(prev => prev.map(r => (r.id === rowId ? { ...r, tempData: nextTempData } : r)));

    saveFieldChange(rowId, guardianSavePayload(nextTempData));
    message.success('Representante actualizado');
  }, [contextMenuState.rowId, matriculations, saveFieldChange]);

  const handleOpenMissingEditor = useCallback((rowId: number) => {
    agGridRef.current?.stopEditing();
    setEditStudentRowId(rowId);
    setEditStudentModalVisible(true);
  }, []);

  const handleEditStudentSave = useCallback(async (data: Partial<EditStudentData>): Promise<boolean> => {
    if (editStudentRowId === null) return false;
    const rowId = editStudentRowId;

    // Build payload for backend
    const payload: Record<string, unknown> = {};
    Object.entries(data).forEach(([k, v]) => {
      if (k === 'birthdate') {
        payload[k] = v ? (v as dayjs.Dayjs).format('YYYY-MM-DD') : null;
      } else if (k === 'mother' || k === 'father' || k === 'representative' || k === 'benefactor') {
        // A guardian saved with an all-zeros document is a shared "pending"
        // placeholder profile — updating it by id would rewrite the same
        // profile for every student linked to it. Strip the id so a new
        // profile is created from the real document instead.
        const g = v as Record<string, unknown> | null | undefined;
        if (g) {
          const digits = (x: unknown) => String(x ?? '').replace(/\D/g, '');
          const isBlankPh = (x: unknown) => { const d = digits(x); return !d || /^0+$/.test(d); };
          const normalized = { ...g };
          // The canonical phone column is `phone`; if it holds a placeholder
          // but whatsapp has a real number, promote it so the grid shows it.
          if (isBlankPh(normalized.phone) && !isBlankPh(normalized.whatsapp)) {
            normalized.phone = normalized.whatsapp;
          }
          // Placeholder docs: '0'/all-zeros or a single digit (e.g. the legacy
          // '7' convention) — never a real cédula.
          const docDigits = digits(normalized.document);
          if (/^0+$/.test(docDigits) || /^\d$/.test(docDigits)) {
            const { id: _placeholderId, ...rest } = normalized;
            payload[k] = rest;
          } else {
            payload[k] = normalized;
          }
        } else {
          payload[k] = v;
        }
      } else {
        payload[k] = v;
      }
    });
    // Wait for the server: if it rejects the data the modal stays open with everything typed.
    const saved = await saveFieldChange(rowId, payload, { reloadOnError: false });
    if (!saved) return false;

    setMatriculations(prev => prev.map(row => {
      if (row.id !== rowId) return row;
      const updatedTempData = { ...row.tempData, ...data } as TempData;
      return {
        ...row,
        tempData: updatedTempData,
        documents: (data.documents as MatriculationRow['documents']) ?? row.documents,
        student: data.email !== undefined
          ? { ...row.student, contact: { ...row.student.contact, email: data.email } }
          : row.student,
      };
    }));
    setEditStudentModalVisible(false);
    setEditStudentRowId(null);
    message.success('Datos del estudiante actualizados');
    // Guardian links (representative, benefactor…) are rebuilt by the server: reload them.
    await fetchData();
    return true;
  }, [editStudentRowId, saveFieldChange, fetchData]);

  // Cerrar menú contextual con Escape o click fuera
  useEffect(() => {
    if (!contextMenuState.visible) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeContextMenu();
      }
    };

    const handleClickOutside = (event: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(event.target as Node)) {
        closeContextMenu();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleClickOutside);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [contextMenuState.visible, closeContextMenu]);

  const filteredData = useMemo(() => {
    return matriculations.filter(item => {
      if (searchValue) {
        // Búsqueda insensible a tildes y mayúsculas/minúsculas; cada palabra
        // debe aparecer en algún campo (nombre, apellido o cédula)
        const fields = [
          item.student.firstName,
          item.student.lastName,
          item.student.document,
        ].map(normalizeRelationship);
        const tokens = normalizeRelationship(searchValue).split(/\s+/).filter(Boolean);
        const matches = tokens.every(tok => fields.some(f => f.includes(tok)));
        if (!matches) return false;
      }
      if (filterGrade && item.gradeId !== filterGrade) return false;
      if (filterSection && item.sectionId !== filterSection) return false;
      if (filterGender && item.student.gender !== filterGender) return false;
      if (filterEscolaridad && item.tempData.escolaridad !== filterEscolaridad) return false;
      const effectivePeriodId = filterSchoolPeriod ?? activePeriod?.id;
      if (effectivePeriodId && item.schoolPeriodId !== effectivePeriodId) return false;
      if (canManageVisibility && filterInscription && filterInscription !== 'retirado') {
        const isHidden = !!item.hiddenFromControlEstudios;
        if (filterInscription === 'inscrito' && isHidden) return false;
        if (filterInscription === 'no_inscrito' && !isHidden) return false;
      }
      if (filterMissing) {
        if (filterMissing === 'guardians' && item.student.guardians?.some(g => g.isRepresentative)) return false;
        if (filterMissing === 'contact' && item.student.contact?.phone1) return false;
        if (filterMissing === 'questions' && questions.every(q => item.tempData.enrollmentAnswers?.[q.id])) return false;
        if (filterMissing === 'all') {
          const hasRep = item.student.guardians?.some(g => g.isRepresentative);
          const hasPhone = !!item.student.contact?.phone1;
          const allAnswered = questions.every(q => item.tempData.enrollmentAnswers?.[q.id]);
          if (hasRep && hasPhone && allAnswered) return false;
        }
      }
      return true;
    });
  }, [matriculations, searchValue, filterGrade, filterSection, filterGender, filterEscolaridad, filterSchoolPeriod, activePeriod, filterMissing, filterInscription, canManageVisibility, questions]);

  const exportToExcel = useCallback(async () => {
    try {
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Matrículas');

      // Exportar las filas en el orden que muestra AG-Grid (respeta ordenamiento y filtros de columna)
      const displayedRows = agGridRef.current?.getDisplayedRows();
      const dataToExport = displayedRows
        ? (displayedRows as unknown as MatriculationRow[])
        : [...filteredData];

      // Mapeo de columnas con sus extractores y formateadores
      const columnConfig: Record<string, { header: string; getValue: (record: MatriculationRow) => string }> = {
        rosterNumber: { header: 'N°', getValue: (r) => r.rosterNumber?.toString() || '' },
        nationality: { header: 'Nac.', getValue: (r) => r.tempData.documentType === 'Venezolano' ? 'V' : 'E' },
        document: { header: 'Cédula', getValue: (r) => r.tempData.document || '' },
        firstName: { header: 'Nombres', getValue: (r) => r.tempData.firstName || '' },
        lastName: { header: 'Apellidos', getValue: (r) => r.tempData.lastName || '' },
        gender: { header: 'Género', getValue: (r) => r.tempData.gender === 'M' ? 'Masculino' : r.tempData.gender === 'F' ? 'Femenino' : '' },
        birthdate: { header: 'Fecha Nacimiento', getValue: (r) => r.tempData.birthdate ? r.tempData.birthdate.format('DD/MM/YYYY') : '' },
        age: { header: 'Edad', getValue: (r) => {
          const bd = r.tempData.birthdate;
          return bd && bd.isValid() && bd.year() > 1900 ? String(dayjs().diff(bd, 'year')) : '';
        }},
        pathology: { header: 'Patología', getValue: (r) => r.tempData.pathology || 'N/A' },
        livingWith: { header: 'Vive Con', getValue: (r) => r.tempData.livingWith || 'N/A' },
        birthState: { header: 'Estado Nacimiento', getValue: (r) => r.tempData.birthState || '' },
        birthMunicipality: { header: 'Municipio Nacimiento', getValue: (r) => r.tempData.birthMunicipality || '' },
        birthParish: { header: 'Parroquia Nacimiento', getValue: (r) => r.tempData.birthParish || '' },
        residenceState: { header: 'Estado Residencia', getValue: (r) => r.tempData.residenceState || '' },
        residenceMunicipality: { header: 'Municipio Residencia', getValue: (r) => r.tempData.residenceMunicipality || '' },
        residenceParish: { header: 'Parroquia Residencia', getValue: (r) => r.tempData.residenceParish || '' },
        address: { header: 'Dirección', getValue: (r) => r.tempData.address || '' },
        gradeId: { header: 'Grado', getValue: (r) => structure.find(s => s.gradeId === r.tempData.gradeId)?.grade?.name || 'N/A' },
        sectionId: {
          header: 'Sección',
          getValue: (r) => {
            const gradeStruct = structure.find(s => s.gradeId === r.tempData.gradeId);
            return gradeStruct?.sections?.find(s => s.id === r.tempData.sectionId)?.name || 'N/A';
          }
        },
        subjectIds: {
          header: 'Materia',
          getValue: (r) => {
            const gradeStruct = structure.find(s => s.gradeId === r.tempData.gradeId);
            const subjectId = r.tempData.subjectIds?.[0];
            return gradeStruct?.subjects?.find(s => s.id === subjectId)?.name || '';
          }
        },
        escolaridad: {
          header: 'Escolaridad',
          getValue: (r) => {
            const map: Record<EscolaridadStatus, string> = {
              regular: 'Regular',
              repitiente: 'Repitiente',
              materia_pendiente: 'Materia pendiente'
            };
            return map[r.tempData.escolaridad] || r.tempData.escolaridad;
          }
        },
        phone1: { header: 'Teléfono', getValue: (r) => r.tempData.phone1 || '' },
        whatsapp: { header: 'WhatsApp', getValue: (r) => r.tempData.whatsapp || '' },
        // Representante
        representativeType: { header: 'Vínculo', getValue: (r) => {
          const map: Record<string, string> = { mother: 'Madre', father: 'Padre', sibling: 'Hermano/a', grandparent: 'Abuelo/a', uncle_aunt: 'Tío/a', other: 'Otro' };
          return map[r.tempData.representativeType] || r.tempData.representativeType || '';
        }},
        representativeDocumentType: { header: 'Tipo Doc. Rep.', getValue: (r) => {
          const { profile } = getRepresentativeInfo(r);
          return profile?.documentType || '';
        }},
        representativeDocument: { header: 'Cédula Rep.', getValue: (r) => {
          const { profile } = getRepresentativeInfo(r);
          return profile?.document || '';
        }},
        representativeFirstName: { header: 'Nombres Rep.', getValue: (r) => {
          const { profile } = getRepresentativeInfo(r);
          return profile?.firstName || '';
        }},
        representativeLastName: { header: 'Apellidos Rep.', getValue: (r) => {
          const { profile } = getRepresentativeInfo(r);
          return profile?.lastName || '';
        }},
        representativePhone: { header: 'Teléfono Rep.', getValue: (r) => {
          const { profile } = getRepresentativeInfo(r);
          return profile?.phone || '';
        }},
        representativeEmail: { header: 'Email Rep.', getValue: (r) => {
          const { profile } = getRepresentativeInfo(r);
          return profile?.email || '';
        }},
        representativeOccupation: { header: 'Ocupación Rep.', getValue: (r) => {
          const { profile } = getRepresentativeInfo(r);
          return profile?.occupation || '';
        }},
        representativeAddress: { header: 'Dirección Rep.', getValue: (r) => {
          const { profile } = getRepresentativeInfo(r);
          return profile?.address || '';
        }},
        representativeResidenceState: { header: 'Estado Rep.', getValue: (r) => {
          const { profile } = getRepresentativeInfo(r);
          return profile?.residenceState || '';
        }},
        representativeResidenceMunicipality: { header: 'Municipio Rep.', getValue: (r) => {
          const { profile } = getRepresentativeInfo(r);
          return profile?.residenceMunicipality || '';
        }},
        representativeResidenceParish: { header: 'Parroquia Rep.', getValue: (r) => {
          const { profile } = getRepresentativeInfo(r);
          return profile?.residenceParish || '';
        }},
        // Madre
        motherDocumentType: { header: 'Tipo Doc. Madre', getValue: (r) => r.tempData.mother?.documentType || '' },
        motherDocument: { header: 'Cédula Madre', getValue: (r) => r.tempData.mother?.document || '' },
        motherFirstName: { header: 'Nombres Madre', getValue: (r) => r.tempData.mother?.firstName || '' },
        motherLastName: { header: 'Apellidos Madre', getValue: (r) => r.tempData.mother?.lastName || '' },
        motherPhone: { header: 'Teléfono Madre', getValue: (r) => r.tempData.mother?.phone || '' },
        motherEmail: { header: 'Email Madre', getValue: (r) => r.tempData.mother?.email || '' },
        motherOccupation: { header: 'Ocupación Madre', getValue: (r) => r.tempData.mother?.occupation || '' },
        motherAddress: { header: 'Dirección Madre', getValue: (r) => r.tempData.mother?.address || '' },
        motherResidenceState: { header: 'Estado Madre', getValue: (r) => r.tempData.mother?.residenceState || '' },
        motherResidenceMunicipality: { header: 'Municipio Madre', getValue: (r) => r.tempData.mother?.residenceMunicipality || '' },
        motherResidenceParish: { header: 'Parroquia Madre', getValue: (r) => r.tempData.mother?.residenceParish || '' },
        // Padre
        fatherDocumentType: { header: 'Tipo Doc. Padre', getValue: (r) => r.tempData.father?.documentType || '' },
        fatherDocument: { header: 'Cédula Padre', getValue: (r) => r.tempData.father?.document || '' },
        fatherFirstName: { header: 'Nombres Padre', getValue: (r) => r.tempData.father?.firstName || '' },
        fatherLastName: { header: 'Apellidos Padre', getValue: (r) => r.tempData.father?.lastName || '' },
        fatherPhone: { header: 'Teléfono Padre', getValue: (r) => r.tempData.father?.phone || '' },
        fatherEmail: { header: 'Email Padre', getValue: (r) => r.tempData.father?.email || '' },
        fatherOccupation: { header: 'Ocupación Padre', getValue: (r) => r.tempData.father?.occupation || '' },
        fatherAddress: { header: 'Dirección Padre', getValue: (r) => r.tempData.father?.address || '' },
        fatherResidenceState: { header: 'Estado Padre', getValue: (r) => r.tempData.father?.residenceState || '' },
        fatherResidenceMunicipality: { header: 'Municipio Padre', getValue: (r) => r.tempData.father?.residenceMunicipality || '' },
        fatherResidenceParish: { header: 'Parroquia Padre', getValue: (r) => r.tempData.father?.residenceParish || '' },
      };

      // Agregar columnas de preguntas personalizadas
      questions.forEach(q => {
        const key = agGetQuestionColumnKey(q.id);
        columnConfig[key] = {
          header: q.prompt,
          getValue: (r) => {
            const value = r.tempData.enrollmentAnswers?.[q.id];
            if (Array.isArray(value)) return value.join(', ');
            return value?.toString() || '';
          }
        };
      });

      // Filtrar solo las columnas visibles, en el orden que muestra AG-Grid
      const gridColumnOrder = agGridRef.current?.getVisibleColumnIds() ?? visibleColumnKeys;
      const visibleColumns = gridColumnOrder
        .map(key => ({ key, config: columnConfig[key] }))
        .filter(col => col.config);

      const headers = visibleColumns.map(c => c.config.header);

      // --- CONFIGURACIÓN DEL ENCABEZADO ---
      // Determinamos el nombre del grado y sección si hay un filtro aplicado
      let gradeName = '';
      let sectionName = '';
      if (filterGrade) {
        gradeName = structure.find(s => s.gradeId === filterGrade)?.grade?.name || '';
      }
      if (filterSection && filterGrade) {
        sectionName = structure.find(s => s.gradeId === filterGrade)?.sections?.find(s => s.id === filterSection)?.name || '';
      }

      const headerTitle = settings.name;
      const reportTitle = viewStatus === 'completed' ? "NÓMINA DE ESTUDIANTES INSCRITOS" : "NÓMINA DE ESTUDIANTES (PRE-MATRÍCULA)";
      const gradeSectionText = (gradeName || sectionName) ? `${gradeName} ${sectionName}`.trim() : "";
      const periodText = activePeriod ? `PERÍODO ESCOLAR ${activePeriod.name}` : "";

      // --- LOGO ---
      try {
        const logoRes = await api.get('/upload/logo', { responseType: 'arraybuffer' });
        const logoId = workbook.addImage({
          buffer: logoRes.data,
          extension: 'png',
        });

        // Ajustar posición del logo (lado izquierdo) - Aumentado de tamaño
        worksheet.addImage(logoId, {
          tl: { col: 0.1, row: 0.2 },
          ext: { width: 110, height: 110 }
        });
      } catch (e) {
        console.error('No se pudo cargar el logo para el Excel', e);
      }

      // Añadimos filas de encabezado (5 filas iniciales)
      worksheet.addRow([]); // Espacio 
      worksheet.addRow(['', '', headerTitle]); // Fila 2
      worksheet.addRow(['', '', reportTitle]); // Fila 3
      if (gradeSectionText) worksheet.addRow(['', '', gradeSectionText]); // Fila 4
      if (periodText) worksheet.addRow(['', '', periodText]); // Fila 5
      worksheet.addRow([]); // Espacio en blanco antes de la tabla

      // Estilo para el encabezado (al lado del logo)
      const headerRows = [2, 3, 4, 5];
      headerRows.forEach(rowIdx => {
        const row = worksheet.getRow(rowIdx);
        // Mezclamos desde la columna 3 hasta el final para dejar espacio al logo
        const startCol = 3;
        const endCol = Math.max(startCol, headers.length);

        if (row.getCell(startCol).value) {
          worksheet.mergeCells(rowIdx, startCol, rowIdx, endCol);
          row.getCell(startCol).alignment = { horizontal: 'left', vertical: 'middle' };
          row.getCell(startCol).font = { bold: true, size: rowIdx === 2 ? 14 : 11 };
        }
        row.height = 24; // Aumentar altura para que el logo más grande luzca mejor
      });

      // --- TABLA ---
      // Añadir fila de encabezado de tabla
      const tableHeaderRow = worksheet.addRow(headers);
      tableHeaderRow.eachCell((cell) => {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFE0E0E0' }
        };
        cell.font = { bold: true };
        cell.border = {
          top: { style: 'thin' },
          left: { style: 'thin' },
          bottom: { style: 'thin' },
          right: { style: 'thin' }
        };
      });

      // Añadir datos
      dataToExport.forEach(record => {
        const rowValues = visibleColumns.map(col => col.config.getValue(record));
        const row = worksheet.addRow(rowValues);
        row.eachCell((cell) => {
          cell.border = {
            top: { style: 'thin' },
            left: { style: 'thin' },
            bottom: { style: 'thin' },
            right: { style: 'thin' }
          };
          cell.font = { size: 10 };
        });
      });

      // Auto-ajustar anchos
      worksheet.columns = headers.map((h, i) => {
        let maxLen = h.length;
        // Revisar las primeras 100 filas para el ancho
        for (let j = 0; j < Math.min(dataToExport.length, 100); j++) {
          const val = columnConfig[visibleColumns[i].key].getValue(dataToExport[j]);
          if (val && val.length > maxLen) maxLen = val.length;
        }
        return { width: Math.min(maxLen + 4, 40) };
      });

      // Generar y descargar el archivo
      const buffer = await workbook.xlsx.writeBuffer();
      const timestamp = dayjs().format('YYYY-MM-DD_HH-mm-ss');
      const fileName = `matriculas_${viewStatus}_${timestamp}.xlsx`;
      saveAs(new Blob([buffer]), fileName);

      message.success(`Exportados ${dataToExport.length} registros a Excel`);
    } catch (error) {
      console.error('Error exportando a Excel:', error);
      message.error('Error al exportar a Excel');
    }
  }, [filteredData, visibleColumnKeys, structure, questions, viewStatus, activePeriod, filterGrade, filterSection, settings.name]);

  const generateNominaExcel = useCallback(async (combinations: { gradeId: number; sectionId: number }[]) => {
    if (combinations.length === 0) {
      message.warning('Seleccione al menos un grado y sección');
      return;
    }
    setNominaGenerating(true);
    try {
      const periodId = filterSchoolPeriod || activePeriod?.id;
      const periodName = allPeriods.find(p => p.id === periodId)?.name || activePeriod?.name || '';

      const inputs = combinations.map(({ gradeId, sectionId }) => {
        const gradeEntry = structure.find(s => s.gradeId === gradeId);
        const gradeName = gradeEntry?.grade?.name || '';
        const sectionName = gradeEntry?.sections?.find(s => s.id === sectionId)?.name || '';
        return { gradeId, sectionId, schoolPeriodId: periodId!, gradeName, sectionName, periodName, institutionName: settings.name };
      });

      const { sheetsCreated, totalStudents } = await generateMultiNomina(inputs);
      message.success(`${sheetsCreated} nómina(s) generada(s), ${totalStudents} estudiantes en total`);
    } catch (error) {
      console.error('Error generando nómina:', error);
      message.error('Error al generar las nóminas');
    } finally {
      setNominaGenerating(false);
    }
  }, [activePeriod, allPeriods, filterSchoolPeriod, structure, settings.name]);

  const handleOpenNominaModal = () => {
    // Pre-select grade and section if filters are set
    setNominaSelectedGradeIds(filterGrade ? [filterGrade] : []);
    setNominaSelectedSectionIds(filterSection ? [filterSection] : []);
    setNominaModalOpen(true);
  };

  const handleToggleGroup = (group: string, checked: boolean) => {
    let groupKeys: string[] = [];
    if (group === 'Preguntas Personalizadas') {
      groupKeys = questions.map(q => agGetQuestionColumnKey(q.id));
    } else {
      groupKeys = AG_BASE_COLUMN_OPTIONS.filter((o: { group: string }) => o.group === group).map((o: { key: string }) => o.key);
    }

    if (checked) {
      setVisibleColumnKeys(prev => Array.from(new Set([...prev, ...groupKeys])));
    } else {
      setVisibleColumnKeys(prev => prev.filter(key => !groupKeys.includes(key)));
    }
  };

  const columnMenuContent = (
    <div style={{ maxHeight: '450px', overflowY: 'auto', padding: '12px', width: '280px' }} className="custom-scrollbar">
      <div className="mb-4 pb-2 border-b border-slate-100 flex justify-between items-center sticky top-0 bg-white z-10">
        <Text strong style={{ color: '#1e293b' }}>Gestión de Columnas</Text>
        <Space>
          <Button size="small" type="link" onClick={() => setVisibleColumnKeys(AG_BASE_COLUMN_OPTIONS.map(o => o.key).concat(questions.map(q => agGetQuestionColumnKey(q.id))))}>Todas</Button>
          <Button size="small" type="link" onClick={() => setVisibleColumnKeys(['document', 'firstName', 'lastName'])}>Mínimas</Button>
        </Space>
      </div>
      <div className="flex flex-col gap-4">
        {[...COLUMN_GROUPS, 'Preguntas Personalizadas'].map(group => {
          const groupOptions = AG_BASE_COLUMN_OPTIONS.filter(o => o.group === group);
          const groupKeys = group === 'Preguntas Personalizadas'
            ? questions.map(q => agGetQuestionColumnKey(q.id))
            : groupOptions.map(o => o.key);

          if (groupKeys.length === 0) return null;

          const visibleInGroup = groupKeys.filter(k => visibleColumnKeys.includes(k));
          const allChecked = visibleInGroup.length === groupKeys.length;
          const indeterminate = visibleInGroup.length > 0 && visibleInGroup.length < groupKeys.length;

          return (
            <div key={group} className="bg-slate-50/50 p-2 rounded-lg border border-slate-100/50">
              <div className="flex items-center justify-between mb-2 pb-1 border-b border-slate-200/50">
                <Checkbox
                  indeterminate={indeterminate}
                  checked={allChecked}
                  onChange={(e) => handleToggleGroup(group, e.target.checked)}
                >
                  <span className="text-[10px] uppercase font-extrabold text-slate-500 tracking-wider">
                    {group}
                  </span>
                </Checkbox>
              </div>
              <div className="grid grid-cols-1 gap-1.5 pl-1">
                <Checkbox.Group
                  style={{ width: '100%' }}
                  // Each group manages only its own keys: merging keeps the
                  // selections made in the other groups instead of wiping them.
                  value={groupKeys.filter(k => visibleColumnKeys.includes(k))}
                  onChange={(checked) =>
                    setVisibleColumnKeys(prev => [
                      ...prev.filter(k => !groupKeys.includes(k)),
                      ...(checked as string[]),
                    ])
                  }
                >
                  <div className="flex flex-col gap-1">
                    {group === 'Preguntas Personalizadas' ? (
                      questions.map(q => (
                        <Checkbox key={agGetQuestionColumnKey(q.id)} value={agGetQuestionColumnKey(q.id)} className="text-[11px] text-slate-600">
                          {q.prompt}
                        </Checkbox>
                      ))
                    ) : (
                      groupOptions.map(opt => (
                        <Checkbox key={opt.key} value={opt.key} className="text-[11px] text-slate-600">
                          {opt.label}
                        </Checkbox>
                      ))
                    )}
                  </div>
                </Checkbox.Group>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="ce-page ce-matriculation-page flex flex-col gap-2 h-full max-h-screen overflow-hidden p-1">
      <div ref={headerRef} className="ce-matriculation-toolbar flex flex-col gap-2 shrink-0">
        <Card
          size="small"
          styles={{ body: { padding: '2px 12px' } }}
          className="glass-card !bg-white/50 border-none shrink-0"
        >
          <Row justify="space-between" align="middle" gutter={[4, 4]}>
            <Col xs={24} lg={8}>
              <div className="flex flex-col items-start gap-1">
                <Space>
                  <Title level={5} style={{ margin: 0 }}>Matrícula Estudiantes</Title>
                  {canManageVisibility && (
                    <Button type="primary" size="small" icon={<UserAddOutlined />} onClick={() => navigate('/admin/inscribir-estudiante')}>
                      Inscribir Estudiante
                    </Button>
                  )}
                </Space>
                <div className="flex items-center gap-2">
                  <Radio.Group
                    value={viewStatus}
                    onChange={e => {
                      setViewStatus(e.target.value);
                    }}
                    size="small"
                    buttonStyle="solid"
                  >
                    <Radio.Button value="pending">No Matriculados</Radio.Button>
                    <Radio.Button value="completed">Matriculados</Radio.Button>
                  </Radio.Group>
                  <span className="text-[10px] text-slate-400 font-normal ml-2">
                    {filteredData.length} registro(s)
                  </span>
                </div>
              </div>
            </Col>
            <Col xs={24} lg={16}>
              <Row gutter={[4, 4]} justify="end">
                <Col>
                  <Select
                    placeholder="Período Escolar"
                    size="small"
                    style={{ width: 160 }}
                    allowClear
                    value={filterSchoolPeriod}
                    onChange={setFilterSchoolPeriod}
                  >
                    {allPeriods.map(p => (
                      <Option key={p.id} value={p.id}>
                        {p.name}
                        {p.status === 'activo' && ' (Activo)'}
                        {p.status === 'preinscripcion' && ' (Preinscripción)'}
                      </Option>
                    ))}
                  </Select>
                </Col>
                <Col>
                  <Select
                    placeholder="Grado"
                    size="small"
                    style={{ width: 140 }}
                    allowClear
                    value={filterGrade}
                    onChange={v => { setFilterGrade(v); setFilterSection(null); }}
                  >
                    {structure.map(s => <Option key={s.gradeId} value={s.gradeId}>{s.grade?.name}</Option>)}
                  </Select>
                </Col>
                <Col>
                  <Select
                    placeholder="Sección"
                    size="small"
                    style={{ width: 120 }}
                    allowClear
                    value={filterSection}
                    disabled={!filterGrade}
                    onChange={setFilterSection}
                  >
                    {structure.find(s => s.gradeId === filterGrade)?.sections?.map(sec => (
                      <Option key={sec.id} value={sec.id}>{sec.name}</Option>
                    ))}
                  </Select>
                </Col>
                <Col>
                  <Select
                    placeholder="Género"
                    size="small"
                    style={{ width: 100 }}
                    allowClear
                    value={filterGender}
                    onChange={setFilterGender}
                  >
                    <Option value="M">Masc</Option>
                    <Option value="F">Fem</Option>
                  </Select>
                </Col>
                <Col>
                  <Select
                    placeholder="Escolaridad"
                    size="small"
                    style={{ width: 140 }}
                    allowClear
                    value={filterEscolaridad}
                    onChange={setFilterEscolaridad}
                  >
                    <Option value="regular">Regular</Option>
                    <Option value="repitiente">Repitiente</Option>
                    <Option value="materia_pendiente">Materia pendiente</Option>
                  </Select>
                </Col>
                <Col>
                  <Select
                    placeholder="Datos Faltantes"
                    size="small"
                    style={{ width: 140 }}
                    allowClear
                    value={filterMissing}
                    onChange={setFilterMissing}
                  >
                    <Option value="guardians">Sin Representantes</Option>
                    <Option value="contact">Sin Teléfono</Option>
                    <Option value="questions">Preguntas Pendientes</Option>
                    <Option value="all">Cualquier Dato Faltante</Option>
                  </Select>
                </Col>
                {canManageVisibility && (
                  <Col>
                    <Select
                      placeholder="Inscripción"
                      size="small"
                      style={{ width: 130 }}
                      allowClear
                      value={filterInscription}
                      onChange={setFilterInscription}
                    >
                      <Option value="inscrito">Inscritos</Option>
                      <Option value="no_inscrito">No Inscritos</Option>
                      <Option value="retirado">Retirados</Option>
                    </Select>
                  </Col>
                )}
                <Col>
                  <Input
                    placeholder="Buscar..."
                    size="small"
                    prefix={<SearchOutlined />}
                    style={{ width: 180 }}
                    value={searchValue}
                    onChange={e => setSearchValue(e.target.value)}
                    allowClear
                  />
                </Col>
                <Col>
                  <Popover
                    content={columnMenuContent}
                    trigger="click"
                    open={columnPopoverOpen}
                    onOpenChange={setColumnPopoverOpen}
                    placement="bottomRight"
                  >
                    <Button icon={<TableOutlined />} type="default" size="small">
                      Columnas
                    </Button>
                  </Popover>
                </Col>
                <Col>
                  <Tooltip title={`Exportar ${filteredData.length} registros a Excel con filtros aplicados`}>
                    <Button
                      icon={<FileExcelOutlined />}
                      onClick={exportToExcel}
                      size="small"
                      className="border-green-400 text-green-600 hover:bg-green-50"
                    >
                      Excel ({filteredData.length})
                    </Button>
                  </Tooltip>
                </Col>
                <Col>
                  <Tooltip title="Generar nómina de estudiantes por sección">
                    <Button
                      icon={<PrinterOutlined />}
                      onClick={handleOpenNominaModal}
                      size="small"
                      className="border-blue-400 text-blue-600 hover:bg-blue-50"
                    >
                      Imprimir Nómina
                    </Button>
                  </Tooltip>
                </Col>
                <Col>
                  <Button icon={<ReloadOutlined />} onClick={fetchData} loading={loading} size="small">Actualizar</Button>
                </Col>
                <Col>
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '4px 12px',
                    background: '#f1f5f9',
                    borderRadius: 6,
                    fontSize: 12,
                    fontWeight: 600,
                    color: '#475569',
                    whiteSpace: 'nowrap',
                  }}>
                    <span>{filteredData.length} {filteredData.length === 1 ? 'estudiante' : 'estudiantes'}</span>
                    {selectedRowKeys.length > 0 && (
                      <>
                        <span style={{ color: '#cbd5e1' }}>|</span>
                        <span style={{ color: '#2563eb' }}>{selectedRowKeys.length} seleccionado{selectedRowKeys.length === 1 ? '' : 's'}</span>
                      </>
                    )}
                  </div>
                </Col>
              </Row>
            </Col>
          </Row>
        </Card>

        {/* Space is always reserved so that showing/hiding the bulk action bar
            never shifts the grid below it. */}
        <div ref={bulkActionRef} className="shrink-0 bulk-action-bar" style={{ height: BULK_BAR_HEIGHT }}>
          {selectedRowKeys.length > 0 && (
            <Card
              size="small"
              className="glass-card border-none shadow-md overflow-hidden bg-blue-50/90 ring-1 ring-blue-100"
              style={{ height: '100%' }}
              styles={{ body: { padding: '8px 16px', height: '100%' } }}
            >
              <Button
                type="text"
                size="small"
                icon={<CloseOutlined />}
                onClick={() => setSelectedRowKeys([])}
                style={{
                  position: 'absolute',
                  top: '4px',
                  right: '4px',
                  color: '#888',
                  zIndex: 10
                }}
              />

              <div className="bulk-action-row flex items-center gap-6 h-full">
                {/* Section 1: Counter / Student Info */}
                <div className="bulk-action-info flex items-center gap-2 pr-4 border-r border-slate-300/50 min-w-max">
                  {selectedRowKeys.length === 1 ? (
                    <>
                      <div className="bulk-action-avatar flex items-center justify-center w-8 h-8 rounded-full bg-blue-600 text-white shadow-sm">
                        <UserOutlined />
                      </div>
                      <div className="flex flex-col justify-center">
                        <span className="text-xs font-bold text-blue-900 leading-tight">
                          {(() => {
                            const r = matriculations.find(m => m.id === selectedRowKeys[0]);
                            return r ? `${r.tempData.firstName} ${r.tempData.lastName}` : 'Estudiante';
                          })()}
                        </span>
                        <span className="text-[10px] text-blue-700 leading-none mt-0.5">
                          {(() => {
                            const r = matriculations.find(m => m.id === selectedRowKeys[0]);
                            return r ? `${r.tempData.document}` : '';
                          })()}
                        </span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex items-center justify-center w-8 h-8 rounded-full bg-blue-500 text-white shadow-sm font-bold text-sm">
                        {selectedRowKeys.length}
                      </div>
                      <div className="flex flex-col leading-tight font-bold text-[10px] uppercase tracking-wide text-blue-900">
                        <span>Estudiantes</span>
                        <span>Seleccionados</span>
                      </div>
                    </>
                  )}
                </div>

                {/* Controls wrapper: display:contents on desktop (no layout change),
                    its own horizontally-scrollable row on mobile */}
                <div className="bulk-action-controls">
                {/* Section 2: Actions / Inputs */}
                <div className="flex-1 flex gap-4 items-center">
                  {viewStatus === 'pending' ? (
                    <div className="bulk-action-fields grid grid-cols-2 gap-4 flex-1">
                      <div className="flex flex-col gap-0.5">
                        <span className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Asignar Sección</span>
                        <Tooltip title={hasMixedGrades ? 'Seleccione estudiantes del mismo grado' : undefined}>
                          <Select
                            disabled={hasMixedGrades || bulkSections.length === 0}
                            placeholder="Seleccionar..."
                            size="small"
                            style={{ width: '100%' }}
                            onChange={v => handleBulkUpdate('sectionId', v)}
                            allowClear
                          >
                            {bulkSections.map(sec => <Option key={sec.id} value={sec.id}>{sec.name}</Option>)}
                          </Select>
                        </Tooltip>
                      </div>
                      <div className="flex flex-col gap-0.5">
                        <span className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Materias de Grupo</span>
                        <Tooltip title={hasMixedGrades ? 'Seleccione estudiantes del mismo grado' : undefined}>
                          <Select
                            disabled={hasMixedGrades || bulkGroupSubjects.length === 0}
                            placeholder="Asignar Materia..."
                            size="small"
                            style={{ width: '100%' }}
                            className="group-subject-select"
                            popupClassName="group-subject-select-dropdown"
                            onChange={v => {
                              const newIds = v !== undefined && v !== null ? [Number(v)] : [];
                              handleBulkUpdate('subjectIds', newIds);
                              handleBulkSubjectSave(newIds);
                            }}
                            allowClear
                            options={bulkGroupSubjects.map(s => ({ label: s.name, value: s.id }))}
                          />
                        </Tooltip>
                      </div>
                    </div>
                  ) : (
                    <div className="flex gap-2 items-center flex-1">
                      {selectedRowKeys.length === 1 && (
                        <>
                          <Button icon={<BookOutlined />} size="small" onClick={handleOpenSubjectModal}>Gestionar Materias</Button>
                          <Button icon={<EyeOutlined />} size="small" onClick={handleViewProfile}>Ver Expediente</Button>
                        </>
                      )}
                      {!hasMixedGrades && bulkGroupSubjects.length > 0 && (
                        <div className="flex flex-col gap-0.5 ml-auto">
                          <span className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Aplicar desde lapso</span>
                          <Select
                            placeholder="Seleccionar lapso..."
                            size="small"
                            style={{ width: 160 }}
                            value={groupChangeFromTermId ?? undefined}
                            options={groupTerms.map(term => ({
                              label: `${term.name}${term.isActive ? ' (activo)' : ''}`,
                              value: term.id,
                            }))}
                            onChange={setGroupChangeFromTermId}
                          />
                        </div>
                      )}
                      {!hasMixedGrades && bulkGroupSubjects.length > 0 && (
                        <div className="flex flex-col gap-0.5">
                          <span className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Materia de Grupo</span>
                          <Select
                            placeholder="Asignar..."
                            size="small"
                            style={{ width: 160 }}
                            className="group-subject-select"
                            popupClassName="group-subject-select-dropdown"
                            onChange={v => {
                              const newIds = v !== undefined && v !== null ? [Number(v)] : [];
                              handleBulkUpdate('subjectIds', newIds);
                              handleBulkSubjectSave(newIds);
                            }}
                            allowClear
                            options={bulkGroupSubjects.map(s => ({ label: s.name, value: s.id }))}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Section 2b: Inscription controls (Admin/Master only) */}
                {canManageVisibility && (() => {
                  const selectedRows = matriculations.filter(r => selectedRowKeys.includes(r.id));
                  const isHidden = (row: MatriculationRow) => visibilityOverrides[row.id] ?? !!row.hiddenFromControlEstudios;
                  const isWithdrawnRow = (row: MatriculationRow) => row.status === 'withdrawn';
                  const allHidden = selectedRows.length > 0 && selectedRows.every(isHidden);
                  const allVisible = selectedRows.length > 0 && selectedRows.every(r => !isHidden(r));
                  const allWithdrawn = selectedRows.length > 0 && selectedRows.every(isWithdrawnRow);
                  const currentLabel = selectedRows.length === 0
                    ? 'Visibilidad'
                    : allWithdrawn ? 'Retirado'
                    : allVisible ? 'Inscrito'
                    : allHidden ? 'No Inscrito'
                    : 'Visibilidad';
                  const currentColor = allWithdrawn ? '#faad14' : allVisible ? '#16a34a' : allHidden ? '#dc2626' : undefined;
                  const preventGridBlur = (event: React.MouseEvent) => {
                    event.preventDefault();
                    event.stopPropagation();
                  };
                  const menuItems: MenuProps['items'] = [
                    {
                      key: 'inscrito',
                      label: <span onMouseDown={preventGridBlur} style={{ color: '#16a34a', fontWeight: 600 }}>Inscrito</span>,
                    },
                    {
                      key: 'no_inscrito',
                      label: <span onMouseDown={preventGridBlur} style={{ color: '#dc2626', fontWeight: 600 }}>No Inscrito</span>,
                    },
                  ];
                  return (
                    <div className="pl-4 border-l border-slate-300/50">
                      <Dropdown
                        menu={{
                          items: menuItems,
                          onClick: ({ key }) => {
                            handleBulkToggleVisibility(
                              key === 'no_inscrito',
                              visibilityCapturedIds.current
                            );
                          },
                        }}
                        trigger={['click']}
                        open={visibilityMenuOpen}
                        onOpenChange={(open) => {
                          if (open) {
                            visibilityCapturedIds.current = [...selectedRowKeysRef.current];
                          }
                          setVisibilityMenuOpen(open);
                        }}
                      >
                        <Button size="small" icon={<DownOutlined />} disabled={selectedRows.length === 0}>
                          <span style={currentColor ? { color: currentColor, fontWeight: 600 } : undefined}>{currentLabel}</span>
                        </Button>
                      </Dropdown>
                    </div>
                  );
                })()}

                {/* Section 3: Primary Action */}
                {viewStatus === 'pending' && filterInscription !== 'retirado' && (() => {
                  const missingSection = matriculations.filter(
                    r => selectedRowKeys.includes(r.id) && !r.tempData.sectionId
                  ).length;
                  return (
                    <div className="pl-4 border-l border-slate-300/50">
                      <Tooltip title={missingSection > 0 ? `Asigne una sección para matricular (${missingSection} sin sección)` : undefined}>
                        <Button
                          type="primary"
                          icon={<CheckCircleOutlined />}
                          onClick={handleBulkEnroll}
                          disabled={missingSection > 0}
                          className={`transition-all duration-300 ${missingSection > 0
                            ? '!bg-slate-200 !text-slate-400 !border-slate-200 shadow-none'
                            : 'bg-blue-600 hover:bg-blue-500 border-none shadow-md shadow-blue-500/30'}`}
                        >
                          Matricular
                        </Button>
                      </Tooltip>
                    </div>
                  );
                })()}
                {viewStatus === 'completed' && canUnmatriculate && filterInscription !== 'retirado' && (
                  <div className="pl-4 border-l border-slate-300/50">
                    <Button
                      danger
                      icon={<LogoutOutlined />}
                      onClick={handleBulkUnmatriculate}
                    >
                      Sacar de Matrícula
                    </Button>
                  </div>
                )}
                </div>
              </div>
            </Card>
          )}
        </div>
      </div>

      <div ref={gridWrapperRef} className="flex-1 overflow-hidden min-h-0">
        <MatriculationAgGrid
          ref={agGridRef}
          rowData={filteredData as unknown as AgGridMatriculationRow[]}
          structure={structure}
          questions={questions}
          canManageVisibility={canManageVisibility}
          visibleColumnKeys={visibleColumnKeys}
          locations={locations}
          selectedRowIds={selectedRowKeys}
          onSelectionChanged={(ids: number[]) => {
            if ((visibilityMenuOpen || preserveVisibilitySelectionRef.current) && ids.length === 0) return;
            selectedRowKeysRef.current = ids;
            setSelectedRowKeys(ids);
          }}
          height={scrollY}
          onUpdateField={handleUpdateRow}
          onUpdateFields={handleUpdateFields}
          onUpdateGuardianField={handleUpdateGuardianField}
          onUpdateGuardianFields={handleUpdateGuardianFields}
          onRepresentativeTypeChange={handleRepresentativeTypeChange}
          onUpdateAnswer={handleUpdateAnswer}
          onToggleInscription={handleToggleInscription}
          onContextMenu={handleGridContextMenu}
          onOpenMissingEditor={handleOpenMissingEditor}
          onShowFloatingButton={handleShowFloatingButton}
          onHideFloatingButton={handleHideFloatingButton}
        />
      </div>

      {selectedStudentForSubjects && (
        <StudentSubjectsModal
          visible={subjectModalVisible}
          onClose={() => setSubjectModalVisible(false)}
          inscriptionId={selectedStudentForSubjects.inscriptionId}
          studentName={selectedStudentForSubjects.studentName}
          gradeId={selectedStudentForSubjects.gradeId}
          schoolPeriodId={selectedStudentForSubjects.schoolPeriodId}
        />
      )}

      {floatingButton.visible && createPortal(
        <button
          onClick={() => {
            if (floatingButton.rowId !== null && floatingButton.colId !== null && floatingButton.rowIndex !== null) {
              setContextMenuState({
                visible: true,
                x: floatingButton.x,
                y: floatingButton.y + 30,
                rowId: floatingButton.rowId,
                colId: floatingButton.colId,
                rowIndex: floatingButton.rowIndex,
              });
            }
            setFloatingButton(prev => ({ ...prev, visible: false }));
          }}
          style={{
            position: 'fixed',
            top: floatingButton.y,
            left: floatingButton.x,
            transform: 'translate(-50%, -50%)',
            width: 36,
            height: 36,
            borderRadius: '50%',
            background: '#1677ff',
            color: '#fff',
            border: 'none',
            boxShadow: '0 4px 12px rgba(22, 119, 255, 0.4)',
            zIndex: 2001,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 18,
          }}
        >
          <MoreOutlined />
        </button>,
        document.body
      )}

      {contextMenuState.visible && createPortal(
        <div
          ref={contextMenuRef}
          className="context-menu ant-dropdown"
          style={{
            position: 'fixed',
            top: contextMenuState.y,
            left: contextMenuState.x,
            transform: 'translate(-50%, 4px)',
            background: '#fff',
            borderRadius: 8,
            boxShadow: '0 12px 30px rgba(15, 23, 42, 0.18)',
            zIndex: 2000,
            minWidth: 200,
            overflow: 'hidden',
            border: '1px solid #e2e8f0'
          }}
          onContextMenu={e => e.preventDefault()}
        >
          <Menu
            selectable={false}
            items={dynamicContextMenuItems}
            onClick={handleContextMenuClick}
          />
        </div>,
        document.body
      )}

      <style>{`
        /* AG-Grid custom styles for matriculation table */
        .ag-theme-quartz .ag-header {
          --ag-header-background-color: #f1f5f9;
        }
        .ag-theme-quartz .ag-header-cell-label {
          font-weight: 700;
          font-size: 11px;
          text-transform: uppercase;
          color: #475569;
        }
        .ag-theme-quartz .ag-row {
          --ag-row-hover-color: #e6eefb;
        }
        .ag-theme-quartz .ag-row-even {
          --ag-row-background-color: #f8fafc;
        }
        .ag-theme-quartz .ag-row-selected {
          --ag-row-background-color: #cfe3fb;
        }
        .ag-theme-quartz .ag-cell {
          font-size: 12px;
          padding: 2px 4px;
          border-right: 1px solid #e2e8f0;
        }
        /* Column divider lines */
        .ag-theme-quartz .ag-header-cell,
        .ag-theme-quartz .ag-header-group-cell {
          border-right: 1px solid #cbd5e1;
        }
        .ag-theme-quartz .ag-header-row:not(:last-child) .ag-header-cell,
        .ag-theme-quartz .ag-header-row:not(:last-child) .ag-header-group-cell {
          border-bottom: 1px solid #cbd5e1;
        }
        .ag-theme-quartz .ag-row {
          border-bottom: 1px solid #e2e8f0;
        }
        /* Stronger separator at the edge of each pinned section */
        .ag-theme-quartz .ag-pinned-left-cols-container,
        .ag-theme-quartz .ag-pinned-left-header {
          border-right: 2px solid #94a3b8;
        }
        /* Tint for the two column groups — headers + body cells */
        .ag-theme-quartz .ag-group-header-estudiante {
          background: #bfdbfe;
        }
        .ag-theme-quartz .ag-group-header-estudiante .ag-header-cell-label {
          color: #1e3a8a;
          font-weight: 700;
        }
        .ag-theme-quartz .ag-group-header-representante {
          background: #ddd6fe;
        }
        .ag-theme-quartz .ag-group-header-representante .ag-header-cell-label {
          color: #5b21b6;
          font-weight: 700;
        }
        /* Child column headers get a visible tint of their group's color. */
        .ag-theme-quartz .col-estudiante {
          background: #dbeafe;
        }
        .ag-theme-quartz .col-representante {
          background: #ede9fe;
        }
        /* Apply the distinction to the data cells as well as the headers. */
        .ag-theme-quartz .cell-estudiante {
          background-color: #eef6ff;
        }
        .ag-theme-quartz .cell-representante {
          background-color: #f5efff;
        }
        /* Hover and selection reuse each group's own hue, just darker. The
           cell background is opaque, so the row-level hover/selected color
           would otherwise be hidden behind it. */
        .ag-theme-quartz .ag-row-hover .cell-estudiante {
          background-color: #dbeafe;
        }
        .ag-theme-quartz .ag-row-hover .cell-representante {
          background-color: #e9e2ff;
        }
        .ag-theme-quartz .ag-row-selected .cell-estudiante {
          background-color: #bfdbfe;
        }
        .ag-theme-quartz .ag-row-selected .cell-representante {
          background-color: #d7cbff;
        }
        .ag-theme-quartz .ag-row-selected.ag-row-hover .cell-estudiante {
          background-color: #a9cffc;
        }
        .ag-theme-quartz .ag-row-selected.ag-row-hover .cell-representante {
          background-color: #c8b8ff;
        }
        .custom-scrollbar::-webkit-scrollbar {
          width: 6px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: #cbd5e1;
          border-radius: 3px;
        }
      `}</style>
      <SearchGuardianModal
        visible={guardianModalVisible}
        onCancel={() => setGuardianModalVisible(false)}
        onSelect={handleGuardianSelected}
        askRelationship
      />

      {editStudentRowId !== null && (() => {
        const row = matriculations.find(r => r.id === editStudentRowId);
        if (!row) return null;
        const td = row.tempData;
        // The real phone may live in `phone` while the modal edits `whatsapp`
        // — prefill the visible field with whichever one has a value.
        const toModalGuardian = (g?: GuardianProfile | null) =>
          g ? { ...g, whatsapp: g.whatsapp || g.phone } : g;
        const initialData: EditStudentData = {
          id: td.id,
          firstName: td.firstName,
          lastName: td.lastName,
          documentType: td.documentType,
          document: td.document,
          gender: td.gender,
          birthdate: td.birthdate,
          birthState: td.birthState,
          birthMunicipality: td.birthMunicipality,
          birthParish: td.birthParish,
          residenceState: td.residenceState,
          residenceMunicipality: td.residenceMunicipality,
          residenceParish: td.residenceParish,
          address: td.address,
          pathology: td.pathology,
          livingWith: td.livingWith,
          phone1: td.phone1,
          whatsapp: td.whatsapp,
          email: (td.email as string) ?? row.student.contact?.email,
          documents: row.documents ?? row.matriculation?.documents ?? undefined,
          escolaridad: td.escolaridad,
          mother: toModalGuardian(td.mother),
          father: toModalGuardian(td.father),
          representative: toModalGuardian(td.representative),
          benefactor: toModalGuardian(td.benefactor),
          representativeType: td.representativeType,
        };
        return (
          <EditStudentModal
            visible={editStudentModalVisible}
            onCancel={() => {
              setEditStudentModalVisible(false);
              setEditStudentRowId(null);
            }}
            onSave={handleEditStudentSave}
            studentName={`${td.firstName} ${td.lastName}`}
            initialData={initialData}
            locations={locations}
            documentsDisabled={!(row.id > 0 || row.matriculation)}
          />
        );
      })()}

      <Modal
        rootClassName="ce-responsive-modal"
        title="Imprimir Nóminas"
        open={nominaModalOpen}
        onCancel={() => setNominaModalOpen(false)}
        onOk={() => {
          // Build combinations from selected grades and sections
          const combos: { gradeId: number; sectionId: number }[] = [];
          for (const gradeId of nominaSelectedGradeIds) {
            const gradeStructure = structure.find(s => s.gradeId === gradeId);
            if (!gradeStructure?.sections) continue;
            for (const sec of gradeStructure.sections) {
              if (nominaSelectedSectionIds.includes(sec.id)) {
                combos.push({ gradeId, sectionId: sec.id });
              }
            }
          }
          if (combos.length === 0) {
            message.warning('Seleccione al menos un grado y una sección');
            return;
          }
          generateNominaExcel(combos);
          setNominaModalOpen(false);
        }}
        okText="Generar Excel"
        confirmLoading={nominaGenerating}
      >
        <div className="flex flex-col gap-4 py-2">
          <div>
            <label className="text-xs font-bold uppercase text-slate-500 mb-2 block">Grados</label>
            <div className="flex flex-wrap gap-2">
              {structure.map(s => (
                <Button
                  key={s.gradeId}
                  type={nominaSelectedGradeIds.includes(s.gradeId) ? 'primary' : 'default'}
                  onClick={() => {
                    setNominaSelectedGradeIds(prev =>
                      prev.includes(s.gradeId)
                        ? prev.filter(id => id !== s.gradeId)
                        : [...prev, s.gradeId]
                    );
                  }}
                  style={{ borderRadius: 8 }}
                >
                  {s.grade?.name}
                </Button>
              ))}
            </div>
          </div>
          <div>
            <label className="text-xs font-bold uppercase text-slate-500 mb-2 block">Secciones</label>
            <div className="flex flex-wrap gap-2">
              {Array.from(new Set(
                structure
                  .filter(s => nominaSelectedGradeIds.length === 0 || nominaSelectedGradeIds.includes(s.gradeId))
                  .flatMap(s => s.sections || [])
                  .map(sec => sec.id)
              )).map(secId => {
                const sec = structure.flatMap(s => s.sections || []).find(x => x.id === secId);
                if (!sec) return null;
                return sec;
              }).sort((a, b) => (a!.name.localeCompare(b!.name, 'es'))).map(sec => {
                if (!sec) return null;
                return (
                  <Button
                    key={sec.id}
                    type={nominaSelectedSectionIds.includes(sec.id) ? 'primary' : 'default'}
                    onClick={() => {
                      setNominaSelectedSectionIds(prev =>
                        prev.includes(sec.id)
                          ? prev.filter(id => id !== sec.id)
                          : [...prev, sec.id]
                      );
                    }}
                    style={{ borderRadius: 8 }}
                  >
                    {sec.name}
                  </Button>
                );
              })}
            </div>
            {nominaSelectedGradeIds.length === 0 && (
              <p className="text-xs text-slate-400 mt-1">Seleccione grados para ver las secciones disponibles</p>
            )}
          </div>
          {nominaSelectedGradeIds.length > 0 && nominaSelectedSectionIds.length > 0 && (
            <div className="text-xs text-slate-500 bg-slate-50 rounded-lg p-2">
              Se generarán nóminas para las combinaciones de los grados y secciones seleccionados.
            </div>
          )}
        </div>
      </Modal>
      <EnrollmentReportModal
        open={reportModalOpen}
        uuid={reportUuid}
        onClose={() => {
          setReportModalOpen(false);
          setReportUuid(null);
        }}
      />
      <WithdrawStudentModal
        open={withdrawTarget !== null}
        studentName={withdrawTarget?.studentName ?? ''}
        inscriptionId={withdrawTarget?.inscriptionId ?? null}
        periodMonths={withdrawPeriodMonths}
        submitting={withdrawSubmitting}
        onCancel={() => setWithdrawTarget(null)}
        onConfirm={handleWithdrawConfirm}
      />
    </div>
  );
};

export default MatriculationEnrollment;
