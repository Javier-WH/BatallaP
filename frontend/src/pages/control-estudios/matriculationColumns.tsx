import type { ColDef, ColGroupDef, ICellEditorParams } from 'ag-grid-community';
import type { EnrollmentQuestionResponse } from '@/services/enrollmentQuestions';
import dayjs, { type Dayjs } from 'dayjs';
import { Tooltip, Popover, DatePicker, Button } from 'antd';
import React, { useRef, useEffect, useState } from 'react';

// Custom select cell editor that auto-opens the dropdown on edit.
// The built-in agSelectCellEditor requires an extra click to open because
// the native <select> element has no API to open programmatically.
// This editor uses showPicker() (supported in modern browsers) to open
// the dropdown automatically when editing starts.
const AutoOpenSelectEditor = React.forwardRef<any, ICellEditorParams<any, any>>((props, ref) => {
  const selectRef = useRef<HTMLSelectElement>(null);
  const [value, setValue] = useState<string>(props.value ?? '');

  useEffect(() => {
    // Auto-open the dropdown when the editor mounts
    const select = selectRef.current;
    if (select) {
      select.focus();
      // showPicker() is the modern API to open a <select> programmatically
      if (typeof select.showPicker === 'function') {
        try { select.showPicker(); } catch { /* ignore */ }
      }
    }
  }, []);

  const onChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setValue(e.target.value);
    (props as any).onValueChange?.(e.target.value);
  };

  // Expose getValue to AG-Grid
  React.useImperativeHandle(ref, () => ({
    getValue: () => value,
    isCancelBeforeStart: () => false,
  }));

  const values: string[] = (props as any).values ?? [];

  return (
    <select
      ref={selectRef}
      value={value}
      onChange={onChange}
      style={{ width: '100%', height: '100%', border: 'none', outline: 'none', padding: '0 4px', fontSize: 14 }}
    >
      {values.map(v => (
        <option key={v} value={v}>{v}</option>
      ))}
    </select>
  );
});
AutoOpenSelectEditor.displayName = 'AutoOpenSelectEditor';

// Custom date cell editor using Ant Design's DatePicker.
// Opens the calendar automatically when editing starts.
const DatePickerEditor = React.forwardRef<any, ICellEditorParams<any, any>>((props, ref) => {
  const [value, setValue] = useState<Dayjs | null>(
    props.value ? dayjs(props.value, ['DD-MM-YYYY', 'YYYY-MM-DD']) : null
  );
  const [open, setOpen] = useState(true);
  // Keep a ref in sync so getValue() always reads the latest value
  const valueRef = useRef<Dayjs | null>(value);
  valueRef.current = value;

  const onChange = (val: Dayjs | null) => {
    setValue(val);
    valueRef.current = val;
    const formatted = val ? val.format('YYYY-MM-DD') : '';
    // Notify AG-Grid of the new value directly
    if ((props as any).onValueChange) (props as any).onValueChange(formatted);
    setOpen(false);
    setTimeout(() => {
      if (props.stopEditing) props.stopEditing();
    }, 50);
  };

  React.useImperativeHandle(ref, () => ({
    getValue: () => {
      const v = valueRef.current;
      return v ? v.format('YYYY-MM-DD') : '';
    },
    isCancelBeforeStart: () => false,
    isCancelAfterEnd: () => false,
  }), []);

  return (
    <DatePicker
      value={value}
      onChange={onChange}
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setTimeout(() => {
            if (props.stopEditing) props.stopEditing();
          }, 0);
        }
      }}
      format="DD-MM-YYYY"
      size="small"
      autoFocus
      style={{ width: '100%', height: '100%' }}
      getPopupContainer={(node) => node.parentElement ?? document.body}
    />
  );
});
DatePickerEditor.displayName = 'DatePickerEditor';

// Re-export types needed by the parent
export type EscolaridadStatus = 'regular' | 'repitiente' | 'materia_pendiente';
export type RepresentativeType = 'mother' | 'father' | 'sibling' | 'grandparent' | 'uncle_aunt' | 'other';

export interface GuardianProfile {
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
}

// Venezuela location catalog (GET /locations/venezuela)
export interface VenezuelaMunicipality {
  municipio: string;
  parroquias: string[];
}

export interface VenezuelaState {
  estado: string;
  municipios: VenezuelaMunicipality[];
}

export interface TempData {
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
  representativeType: RepresentativeType;
  enrollmentAnswers: Record<number, string | string[] | undefined>;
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

export interface EnrollmentDocumentInfo {
  receivedCertificadoAprendizaje?: boolean;
  receivedCartaBuenaConducta?: boolean;
  receivedNotasCertificadas?: boolean;
  receivedPartidaNacimiento?: boolean;
  receivedCopiaCedulaEstudiante?: boolean;
  receivedCopiaCedulaRepresentante?: boolean;
  receivedInformesMedicos?: boolean;
  receivedFotoCarnetEstudiante?: boolean;
}

export interface MatriculationRow {
  id: number;
  gradeId: number;
  schoolPeriodId: number;
  sectionId?: number | null;
  status: 'pending' | 'completed' | 'withdrawn';
  inscriptionId?: number | null;
  rosterNumber?: number | null;
  student: {
    id: number;
    firstName: string;
    lastName: string;
    document: string;
    documentType: string;
    gender?: string;
    guardians: { relationship: string; isRepresentative?: boolean; profile?: GuardianProfile }[];
    contact?: { phone1?: string; whatsapp?: string; address?: string; email?: string };
    residence?: {
      birthState?: string;
      birthMunicipality?: string;
      birthParish?: string;
      residenceState?: string;
      residenceMunicipality?: string;
      residenceParish?: string;
    };
    enrollmentAnswers?: { questionId: number; answer: string | string[] | null }[];
    pathology?: string;
    livingWith?: string;
    birthdate?: string | null;
  };
  tempData: TempData;
  hiddenFromControlEstudios?: boolean;
  documents?: EnrollmentDocumentInfo | null;
  matriculation?: { documents?: EnrollmentDocumentInfo | null } | null;
  // Backend-computed: the student has grade years studied outside this
  // institution that were never covered by a delivered notas certificadas.
  notasCertificadasPending?: boolean;
}

export interface EnrollStructureEntry {
  id: number;
  gradeId: number;
  order?: number | null;
  grade?: { id: number; name: string; order?: number | null };
  sections?: { id: number; name: string }[];
  subjects?: { id: number; name: string; subjectGroupId?: number | null; subjectGroup?: { name: string } }[];
}

export interface ColumnOption {
  key: string;
  label: string;
  group: 'Estudiante' | 'Representante';
}

// Column options organized in two groups
export const BASE_COLUMN_OPTIONS: ColumnOption[] = [
  // Estudiante
  { key: 'rosterNumber', label: 'N° Lista', group: 'Estudiante' },
  { key: 'nationality', label: 'Nacionalidad', group: 'Estudiante' },
  { key: 'document', label: 'Cédula', group: 'Estudiante' },
  { key: 'firstName', label: 'Nombres', group: 'Estudiante' },
  { key: 'lastName', label: 'Apellidos', group: 'Estudiante' },
  { key: 'gender', label: 'Género', group: 'Estudiante' },
  { key: 'status', label: 'Status', group: 'Estudiante' },
  { key: 'birthdate', label: 'Fecha Nacimiento', group: 'Estudiante' },
  { key: 'age', label: 'Edad', group: 'Estudiante' },
  { key: 'pathology', label: 'Patología', group: 'Estudiante' },
  { key: 'livingWith', label: 'Vive Con', group: 'Estudiante' },
  { key: 'email', label: 'Correo', group: 'Estudiante' },
  { key: 'birthState', label: 'Estado Nacimiento', group: 'Estudiante' },
  { key: 'birthMunicipality', label: 'Municipio Nacimiento', group: 'Estudiante' },
  { key: 'birthParish', label: 'Parroquia Nacimiento', group: 'Estudiante' },
  { key: 'residenceState', label: 'Estado Residencia', group: 'Estudiante' },
  { key: 'residenceMunicipality', label: 'Municipio Residencia', group: 'Estudiante' },
  { key: 'residenceParish', label: 'Parroquia Residencia', group: 'Estudiante' },
  { key: 'address', label: 'Dirección', group: 'Estudiante' },
  { key: 'gradeId', label: 'Grado', group: 'Estudiante' },
  { key: 'sectionId', label: 'Sección', group: 'Estudiante' },
  { key: 'subjectIds', label: 'Materias de Grupo', group: 'Estudiante' },
  { key: 'escolaridad', label: 'Escolaridad', group: 'Estudiante' },
  // Representante
  { key: 'representativeType', label: 'Vínculo', group: 'Representante' },
  { key: 'representativeDocumentType', label: 'Tipo Doc. Representante', group: 'Representante' },
  { key: 'representativeDocument', label: 'Cédula Representante', group: 'Representante' },
  { key: 'representativeFirstName', label: 'Nombres Representante', group: 'Representante' },
  { key: 'representativeLastName', label: 'Apellidos Representante', group: 'Representante' },
  { key: 'representativePhone', label: 'Teléfono / WhatsApp Rep.', group: 'Representante' },
  { key: 'representativeEmail', label: 'Email Representante', group: 'Representante' },
  { key: 'representativeOccupation', label: 'Ocupación Representante', group: 'Representante' },
  { key: 'representativeAddress', label: 'Dirección Representante', group: 'Representante' },
  { key: 'representativeResidenceState', label: 'Estado Representante', group: 'Representante' },
  { key: 'representativeResidenceMunicipality', label: 'Municipio Representante', group: 'Representante' },
  { key: 'representativeResidenceParish', label: 'Parroquia Representante', group: 'Representante' },
  { key: 'motherDocumentType', label: 'Tipo Doc. Madre', group: 'Representante' },
  { key: 'motherDocument', label: 'Cédula Madre', group: 'Representante' },
  { key: 'motherFirstName', label: 'Nombres Madre', group: 'Representante' },
  { key: 'motherLastName', label: 'Apellidos Madre', group: 'Representante' },
  { key: 'motherPhone', label: 'Teléfono Madre', group: 'Representante' },
  { key: 'motherEmail', label: 'Email Madre', group: 'Representante' },
  { key: 'motherOccupation', label: 'Ocupación Madre', group: 'Representante' },
  { key: 'motherAddress', label: 'Dirección Madre', group: 'Representante' },
  { key: 'motherResidenceState', label: 'Estado Madre', group: 'Representante' },
  { key: 'motherResidenceMunicipality', label: 'Municipio Madre', group: 'Representante' },
  { key: 'motherResidenceParish', label: 'Parroquia Madre', group: 'Representante' },
  { key: 'fatherDocumentType', label: 'Tipo Doc. Padre', group: 'Representante' },
  { key: 'fatherDocument', label: 'Cédula Padre', group: 'Representante' },
  { key: 'fatherFirstName', label: 'Nombres Padre', group: 'Representante' },
  { key: 'fatherLastName', label: 'Apellidos Padre', group: 'Representante' },
  { key: 'fatherPhone', label: 'Teléfono Padre', group: 'Representante' },
  { key: 'fatherEmail', label: 'Email Padre', group: 'Representante' },
  { key: 'fatherOccupation', label: 'Ocupación Padre', group: 'Representante' },
  { key: 'fatherAddress', label: 'Dirección Padre', group: 'Representante' },
  { key: 'fatherResidenceState', label: 'Estado Padre', group: 'Representante' },
  { key: 'fatherResidenceMunicipality', label: 'Municipio Padre', group: 'Representante' },
  { key: 'fatherResidenceParish', label: 'Parroquia Padre', group: 'Representante' },
];

export const getQuestionColumnKey = (id: number) => `question-${id}`;

export const COLUMN_GROUPS: string[] = ['Estudiante', 'Representante'];

// Helpers for representative logic
function getRepProfile(row: MatriculationRow): GuardianProfile | undefined {
  const t = row.tempData;
  if (t.representativeType === 'mother') return t.mother;
  if (t.representativeType === 'father') return t.father;
  return t.representative;
}

function isRepEditable(row: MatriculationRow): boolean {
  // The generic "representative" bucket backs every non-parent vínculo
  // (other, sibling, grandparent, uncle_aunt) — all of them are editable here.
  const t = row.tempData.representativeType;
  return t !== 'mother' && t !== 'father';
}

// Callbacks interface
export interface ColumnCallbacks {
  onUpdateField: (id: number, field: keyof TempData, value: TempData[keyof TempData]) => void;
  /** Batch variant, used by cascading selects that must clear dependent fields atomically. */
  onUpdateFields: (id: number, changes: Partial<TempData>) => void;
  onUpdateGuardianField: (
    rowId: number,
    parentKey: 'mother' | 'father' | 'representative',
    field: keyof GuardianProfile,
    value: GuardianProfile[keyof GuardianProfile]
  ) => void;
  /** Batch variant for guardian profiles. */
  onUpdateGuardianFields: (
    rowId: number,
    parentKey: 'mother' | 'father' | 'representative',
    changes: Partial<GuardianProfile>
  ) => void;
  onUpdateAnswer: (rowId: number, questionId: number, value: string | string[] | undefined) => void;
  /** Vínculo change moves the rep's data between guardian buckets — handled by
   *  the parent, not by a plain field write. */
  onRepresentativeTypeChange: (rowId: number, newType: RepresentativeType) => void;
  onToggleInscription: (id: number, hidden: boolean) => void;
  onContextMenu: (rowId: number, colId: string, rowIndex: number, x: number, y: number) => void;
  onOpenMissingEditor: (rowId: number) => void;
}

interface BuildColumnDefsParams {
  structure: EnrollStructureEntry[];
  questions: EnrollmentQuestionResponse[];
  canManageVisibility: boolean;
  visibleColumnKeys: string[];
  locations: VenezuelaState[];
  callbacks: ColumnCallbacks;
  disablePinned?: boolean;
}

// Text input cell editor params
const textEditorParams = (placeholder?: string) => ({
  cellEditor: 'agTextCellEditor' as const,
  cellEditorParams: { placeholder },
});

// Build a simple text column for a tempData field
function textCol(
  field: keyof TempData,
  headerName: string,
  width: number,
  callbacks: ColumnCallbacks,
  opts?: { placeholder?: string }
): ColDef<MatriculationRow> {
  return {
    field: field as any,
    headerName,
    width,
    editable: true,
    sortable: true,
    resizable: true,
    ...textEditorParams(opts?.placeholder),
    valueGetter: (p) => (p.data?.tempData[field] as string) ?? '',
    valueSetter: (p) => {
      if (p.newValue !== p.oldValue && p.data) {
        callbacks.onUpdateField(p.data.id, field, p.newValue as TempData[keyof TempData]);
        return true;
      }
      return false;
    },
  };
}

// Build a guardian text column (mother/father/representative)
function guardianTextCol(
  parentKey: 'mother' | 'father' | 'representative',
  field: keyof GuardianProfile,
  headerName: string,
  width: number,
  callbacks: ColumnCallbacks,
  opts?: { placeholder?: string; editableFn?: (row: MatriculationRow) => boolean }
): ColDef<MatriculationRow> {
  return {
    colId: `${parentKey}${String(field).charAt(0).toUpperCase()}${String(field).slice(1)}`,
    field: `${parentKey}_${String(field)}` as any,
    headerName,
    width,
    sortable: true,
    resizable: true,
    editable: (p) => {
      if (!p.data) return false;
      if (opts?.editableFn) return opts.editableFn(p.data);
      return true;
    },
    ...textEditorParams(opts?.placeholder),
    valueGetter: (p) => {
      if (!p.data) return '';
      const guardian = p.data.tempData[parentKey];
      return (guardian?.[field] as string) ?? '';
    },
    valueSetter: (p) => {
      if (p.newValue !== p.oldValue && p.data) {
        callbacks.onUpdateGuardianField(p.data.id, parentKey, field, p.newValue as GuardianProfile[keyof GuardianProfile]);
        return true;
      }
      return false;
    },
  };
}

// ---- Cascading location (estado / municipio / parroquia) columns ----

type LocationLevel = 'state' | 'municipality' | 'parish';

/** Normalize a string for comparison: lowercase, strip accents, trim. */
function norm(s: string | undefined | null): string {
  if (!s) return '';
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // strip diacritics
    .trim();
}

/** Given a raw value and a list of canonical names, return the canonical
 *  name that matches case/accent-insensitively, or the raw value if no
 *  match is found.  This ensures the cell displays the catalog's spelling
 *  (e.g. "Guárico") even when the DB stores "GUÁRICO" or "guarico". */
function canonicalize(raw: string | undefined, canonical: string[]): string {
  if (!raw) return '';
  const match = canonical.find(c => norm(c) === norm(raw));
  return match ?? raw;
}

/** Options available for a level, given the currently selected parents.
 *  Comparisons are case- and accent-insensitive so that legacy data stored
 *  as "guarico" still matches the catalog entry "Guárico". */
function locationValues(
  locations: VenezuelaState[],
  level: LocationLevel,
  stateName?: string,
  municipalityName?: string
): string[] {
  if (level === 'state') return locations.map(s => s.estado);
  const state = locations.find(s => norm(s.estado) === norm(stateName));
  if (!state) return [];
  if (level === 'municipality') return state.municipios.map(m => m.municipio);
  return state.municipios.find(m => norm(m.municipio) === norm(municipalityName))?.parroquias ?? [];
}

/** Return the canonical name for a given level value, resolving against
 *  the catalog so that the displayed value matches the dropdown options. */
function canonicalValue(
  locations: VenezuelaState[],
  level: LocationLevel,
  stateName: string,
  municipalityName: string,
  value: string
): string {
  if (level === 'state') return canonicalize(value, locations.map(s => s.estado));
  const state = locations.find(s => norm(s.estado) === norm(stateName));
  if (!state) return value;
  if (level === 'municipality') return canonicalize(value, state.municipios.map(m => m.municipio));
  const mun = state.municipios.find(m => norm(m.municipio) === norm(municipalityName));
  return canonicalize(value, mun?.parroquias ?? []);
}

interface LocationColOptions {
  colId: string;
  headerName: string;
  width: number;
  level: LocationLevel;
  locations: VenezuelaState[];
  /** Reads the current value of any level for a row. */
  read: (row: MatriculationRow, level: LocationLevel) => string;
  /** Mutates the row data in-place so AG-Grid sees the change immediately. */
  mutate: (row: MatriculationRow, changes: Partial<Record<LocationLevel, string>>) => void;
  /** Persists the change to the backend / React state. */
  write: (row: MatriculationRow, changes: Partial<Record<LocationLevel, string>>) => void;
  isEditable?: (row: MatriculationRow) => boolean;
}

function locationCol(opts: LocationColOptions): ColDef<MatriculationRow> {
  const { colId, headerName, width, level, locations, read, mutate, write, isEditable } = opts;
  return {
    colId,
    headerName,
    width,
    sortable: true,
    resizable: true,
    editable: (p) => (p.data ? (isEditable ? isEditable(p.data) : true) : false),
    cellEditor: AutoOpenSelectEditor,
    cellEditorParams: (p: any) => {
      if (!p.data) return { values: [] as string[] };
      const row = p.data as MatriculationRow;
      const values = locationValues(locations, level, read(row, 'state'), read(row, 'municipality'));
      const current = canonicalValue(locations, level, read(row, 'state'), read(row, 'municipality'), read(row, level));
      const withCurrent = current && !values.includes(current) ? [current, ...values] : values;
      return { values: ['', ...withCurrent] };
    },
    valueGetter: (p) => {
      if (!p.data) return '';
      const row = p.data as MatriculationRow;
      return canonicalValue(locations, level, read(row, 'state'), read(row, 'municipality'), read(row, level));
    },
    valueSetter: (p) => {
      if (p.newValue === p.oldValue || !p.data) return false;
      const value = (p.newValue as string) ?? '';
      // Clear dependent levels so the cascade stays consistent.
      const changes: Partial<Record<LocationLevel, string>> =
        level === 'state' ? { state: value, municipality: '', parish: '' }
        : level === 'municipality' ? { municipality: value, parish: '' }
        : { parish: value };
      // Mutate the row data in-place so that when the dependent column's
      // cellEditorParams runs (e.g. municipality after state changes), it
      // reads the updated state value.  Without this, AG-Grid's p.data still
      // holds the old value because the React state update is asynchronous.
      mutate(p.data as MatriculationRow, changes);
      // Persist to backend / React state.
      write(p.data as MatriculationRow, changes);
      return true;
    },
  };
}

/** Location columns backed by tempData fields (student birth/residence). */
function studentLocationCol(
  kind: 'birth' | 'residence',
  level: LocationLevel,
  headerName: string,
  width: number,
  callbacks: ColumnCallbacks,
  locations: VenezuelaState[]
): ColDef<MatriculationRow> {
  const prefix = kind === 'birth' ? 'birth' : 'residence';
  const fieldOf = (lvl: LocationLevel): keyof TempData =>
    (lvl === 'state' ? `${prefix}State`
      : lvl === 'municipality' ? `${prefix}Municipality`
      : `${prefix}Parish`) as keyof TempData;
  return locationCol({
    colId: String(fieldOf(level)),
    headerName,
    width,
    level,
    locations,
    read: (row, lvl) => (row.tempData[fieldOf(lvl)] as string) ?? '',
    mutate: (row, changes) => {
      (Object.keys(changes) as LocationLevel[]).forEach(lvl => {
        (row.tempData as Record<string, unknown>)[String(fieldOf(lvl))] = changes[lvl];
      });
    },
    write: (row, changes) => {
      const payload: Partial<TempData> = {};
      (Object.keys(changes) as LocationLevel[]).forEach(lvl => {
        (payload as Record<string, unknown>)[String(fieldOf(lvl))] = changes[lvl];
      });
      callbacks.onUpdateFields(row.id, payload);
    },
  });
}

const GUARDIAN_LOCATION_FIELD: Record<LocationLevel, keyof GuardianProfile> = {
  state: 'residenceState',
  municipality: 'residenceMunicipality',
  parish: 'residenceParish',
};

/** Location columns backed by a fixed guardian profile (mother/father). */
function guardianLocationCol(
  parentKey: 'mother' | 'father',
  level: LocationLevel,
  headerName: string,
  width: number,
  callbacks: ColumnCallbacks,
  locations: VenezuelaState[]
): ColDef<MatriculationRow> {
  return locationCol({
    colId: `${parentKey}${GUARDIAN_LOCATION_FIELD[level].charAt(0).toUpperCase()}${GUARDIAN_LOCATION_FIELD[level].slice(1)}`,
    headerName,
    width,
    level,
    locations,
    read: (row, lvl) => (row.tempData[parentKey]?.[GUARDIAN_LOCATION_FIELD[lvl]] as string) ?? '',
    mutate: (row, changes) => {
      const guardian = (row.tempData[parentKey] || {}) as GuardianProfile;
      (Object.keys(changes) as LocationLevel[]).forEach(lvl => {
        (guardian as Record<string, unknown>)[GUARDIAN_LOCATION_FIELD[lvl]] = changes[lvl];
      });
      row.tempData[parentKey] = guardian;
    },
    write: (row, changes) => {
      const payload: Partial<GuardianProfile> = {};
      (Object.keys(changes) as LocationLevel[]).forEach(lvl => {
        (payload as Record<string, unknown>)[GUARDIAN_LOCATION_FIELD[lvl]] = changes[lvl];
      });
      callbacks.onUpdateGuardianFields(row.id, parentKey, payload);
    },
  });
}

/** Location columns for the active representative (resolved via representativeType). */
function repLocationCol(
  level: LocationLevel,
  headerName: string,
  width: number,
  callbacks: ColumnCallbacks,
  locations: VenezuelaState[]
): ColDef<MatriculationRow> {
  return locationCol({
    colId: `representative${GUARDIAN_LOCATION_FIELD[level].charAt(0).toUpperCase()}${GUARDIAN_LOCATION_FIELD[level].slice(1)}`,
    headerName,
    width,
    level,
    locations,
    // Always editable — the "Rep." columns edit whichever guardian is the
    // active representative (mother, father or other).
    read: (row, lvl) => (getRepProfile(row)?.[GUARDIAN_LOCATION_FIELD[lvl]] as string) ?? '',
    mutate: (row, changes) => {
      const repType = row.tempData.representativeType;
      const parentKey = repType === 'mother' ? 'mother' : repType === 'father' ? 'father' : 'representative';
      const guardian = (row.tempData[parentKey] || {}) as GuardianProfile;
      (Object.keys(changes) as LocationLevel[]).forEach(lvl => {
        (guardian as Record<string, unknown>)[GUARDIAN_LOCATION_FIELD[lvl]] = changes[lvl];
      });
      row.tempData[parentKey] = guardian;
    },
    write: (row, changes) => {
      const repType = row.tempData.representativeType;
      const parentKey = repType === 'mother' ? 'mother' : repType === 'father' ? 'father' : 'representative';
      const payload: Partial<GuardianProfile> = {};
      (Object.keys(changes) as LocationLevel[]).forEach(lvl => {
        (payload as Record<string, unknown>)[GUARDIAN_LOCATION_FIELD[lvl]] = changes[lvl];
      });
      callbacks.onUpdateGuardianFields(row.id, parentKey, payload);
    },
  });
}

// Representative column that reads from the correct guardian based on representativeType
function repCol(
  field: keyof GuardianProfile,
  headerName: string,
  width: number,
  callbacks: ColumnCallbacks,
  opts?: { placeholder?: string }
): ColDef<MatriculationRow> {
  return {
    colId: `representative${String(field).charAt(0).toUpperCase()}${String(field).slice(1)}`,
    field: `representative_${String(field)}` as any,
    headerName,
    width,
    sortable: true,
    resizable: true,
    editable: (p) => {
      if (!p.data) return false;
      return isRepEditable(p.data);
    },
    ...textEditorParams(opts?.placeholder),
    valueGetter: (p) => {
      if (!p.data) return '';
      const profile = getRepProfile(p.data);
      return (profile?.[field] as string) ?? '';
    },
    valueSetter: (p) => {
      if (p.newValue !== p.oldValue && p.data) {
        // Only write to 'representative' if type is 'other'; otherwise read-only
        if (isRepEditable(p.data)) {
          callbacks.onUpdateGuardianField(p.data.id, 'representative', field, p.newValue as GuardianProfile[keyof GuardianProfile]);
          return true;
        }
      }
      return false;
    },
  };
}

export function buildColumnDefs(params: BuildColumnDefsParams): (ColDef<MatriculationRow> | ColGroupDef<MatriculationRow>)[] {
  const { structure, questions, canManageVisibility, visibleColumnKeys, callbacks, locations, disablePinned = false } = params;
  const isCol = (key: string) => visibleColumnKeys.includes(key);
  const isQ = (id: number) => visibleColumnKeys.includes(getQuestionColumnKey(id));

  const docPrefix: Record<string, string> = {
    Venezolano: 'V-',
    Extranjero: 'E-',
    Pasaporte: 'P-',
    'Cedula Escolar': 'CE-',
  };

  // ---- Status / missing data column (always visible, pinned left) ----
  // Computes missing-field info via valueGetter so AG-Grid always has a value
  // for the cell and reliably invokes the cellRenderer.
  const statusCol: ColDef<MatriculationRow> = {
    colId: '__status__',
    headerName: '',
    width: 45,
    pinned: disablePinned ? undefined : 'left',
    sortable: false,
    resizable: false,
    editable: false,
    suppressSizeToFit: true,
    valueGetter: (p) => {
      if (!p.data) return '';
      const row = p.data as MatriculationRow;
      const missing: string[] = [];
      const t = row.tempData;
      const isBlank = (v: unknown) =>
        v == null || String(v).trim() === '' || /^n\/?a$/i.test(String(v).trim());
      // Conventional placeholders used when data is promised but not yet
      // provided (e.g. enrolling without the representative's data):
      // 'PENDIENTE'/'PLACEHOLDER' for names, '0' or a single digit for
      // documents, '0400-0000000' for phones (the form requires the 04XX/02XX
      // prefix) and 01/01/1900 for birthdates.
      const isPending = (v: unknown) => typeof v === 'string' && /^(pendiente|placeholder)$/i.test(v.trim());
      const isBlankName = (v: unknown) => isBlank(v) || isPending(v);
      const onlyDigits = (v: unknown) => String(v ?? '').replace(/\D/g, '');
      const isBlankDoc = (v: unknown) => {
        const d = onlyDigits(v);
        return isBlank(v) || isPending(v) || /^0+$/.test(d) || /^\d$/.test(d);
      };
      const isBlankPhone = (v: unknown) => {
        const d = onlyDigits(v);
        // Empty, all-zeros ('0000000000'), or a valid-format placeholder like
        // '0400-0000000' / '0414-0000000' (04/02 prefix + all-zero subscriber
        // digits — a real number never ends in seven zeros).
        return !d || /^0+$/.test(d) || /^0[42]0+$/.test(d) || /^0[42]\d{2}0{7}$/.test(d);
      };
      const isPlaceholderDate = (v: unknown) => {
        const d = dayjs(String(v ?? ''));
        return d.isValid() && d.year() <= 1900;
      };

      // Student basic data
      if (isBlankName(t.firstName) || isBlankName(t.lastName)) missing.push('Nombres/apellidos del estudiante');
      if (isBlankDoc(t.document)) missing.push('Cédula del estudiante');
      if (isBlank(t.birthdate) || isPlaceholderDate(t.birthdate)) missing.push('Fecha de nacimiento del estudiante');
      if (isBlank(t.birthState) || isBlank(t.birthMunicipality)) missing.push('Lugar de nacimiento del estudiante');

      // Representative — whoever is marked isRepresentative (mother, father or
      // another person). Mother/father data is not required on its own.
      const rep = getRepProfile(row);
      if (!rep) {
        missing.push('Sin representante asignado');
      } else {
        if (isBlankName(rep.firstName) || isBlankName(rep.lastName)) missing.push('Nombres/apellidos del representante');
        if (isBlankDoc(rep.document)) missing.push('Cédula del representante');
        if (isBlank(rep.birthdate) || isPlaceholderDate(rep.birthdate)) missing.push('Fecha de nacimiento del representante');
        if (![rep.phone, rep.phone2, rep.whatsapp].some(v => !isBlankPhone(v))) missing.push('Teléfono del representante');
      }

      // The mother's data is required on its own when the student has no
      // document (needed to identify him / derive the school ID), even if she
      // is not the legal representative.
      if (isBlankDoc(t.document) && t.representativeType !== 'mother') {
        const mother = t.mother;
        if (!mother) {
          missing.push('Datos de la madre (estudiante sin cédula)');
        } else {
          if (isBlankName(mother.firstName) || isBlankName(mother.lastName)) missing.push('Nombres/apellidos de la madre');
          if (isBlankDoc(mother.document)) missing.push('Cédula de la madre');
        }
      }

      // Enrollment documents (only the ones the school actually requires)
      const docs = row.documents ?? row.matriculation?.documents;
      if (!docs?.receivedPartidaNacimiento) missing.push('Documento: Partida de nacimiento');
      if (!docs?.receivedCopiaCedulaEstudiante) missing.push('Documento: Fotocopia de cédula del estudiante');
      if (!docs?.receivedCopiaCedulaRepresentante) missing.push('Documento: Fotocopia de cédula del representante');
      if (!docs?.receivedCertificadoAprendizaje) missing.push('Documento: Certificado de aprendizaje');
      if (!docs?.receivedCartaBuenaConducta) missing.push('Documento: Carta de buena conducta');
      const gradeOrder = structure.find(s => s.gradeId === row.gradeId)?.grade?.order
        ?? structure.find(s => s.gradeId === row.gradeId)?.order ?? null;
      if (gradeOrder != null && gradeOrder >= 2 && !docs?.receivedNotasCertificadas && row.notasCertificadasPending !== false) {
        missing.push('Documento: Notas certificadas (2do año en adelante)');
      }

      // Student email, only required in the last grade
      const maxGradeOrder = Math.max(0, ...structure.map(s => s.grade?.order ?? s.order ?? 0));
      if (gradeOrder != null && gradeOrder === maxGradeOrder && isBlank(row.student.contact?.email)) {
        missing.push('Correo electrónico del estudiante');
      }

      const isHidden = !!row.hiddenFromControlEstudios;
      if (missing.length === 0 && !isHidden) return '';
      return JSON.stringify({ missing, isHidden });
    },
    cellRenderer: (p: any) => {
      if (!p.value) return <></>;
      let data: { missing: string[]; isHidden: boolean };
      try {
        data = JSON.parse(p.value);
      } catch {
        return <></>;
      }
      const { missing, isHidden } = data;
      // Build a combined content covering both hidden and missing states.
      const lines: string[] = [];
      if (isHidden && canManageVisibility) lines.push('No inscrito');
      if (missing.length > 0) {
        lines.push(`Datos faltantes (${missing.length}):`);
        missing.forEach(m => lines.push(`• ${m}`));
      }
      const content = lines.length > 0
        ? (
          <div style={{ whiteSpace: 'pre-line', maxWidth: 300 }}>
            {lines.join('\n')}
            {missing.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <Button
                  size="small"
                  type="primary"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (p.data) callbacks.onOpenMissingEditor((p.data as MatriculationRow).id);
                  }}
                >
                  Completar datos
                </Button>
              </div>
            )}
          </div>
        )
        : null;
      if (!content) return <></>;
      return (
        // Tooltip for hover (PC), Popover for click/tap (mobile + PC).
        // The Popover is triggered by click so it stays open on mobile
        // until the user taps elsewhere.  Both share the same content.
        <Popover content={content} trigger="click" placement="rightTop" overlayStyle={{ maxWidth: 320 }}>
          <Tooltip title={content} mouseEnterDelay={0} mouseLeaveDelay={0}>
            <span
              style={{ display: 'inline-flex', gap: 4, alignItems: 'center', width: '100%', height: '100%', justifyContent: 'center', cursor: 'pointer' }}
              onClick={(e) => e.stopPropagation()}
            >
              {isHidden && canManageVisibility && (
                <span style={{ color: '#ff4d4f', fontSize: 14 }}>⊘</span>
              )}
              {missing.length > 0 && (
                <span style={{ color: '#ff4d4f', fontSize: 16 }}>⚠</span>
              )}
            </span>
          </Tooltip>
        </Popover>
      );
    },
    cellStyle: { display: 'flex', alignItems: 'center', justifyContent: 'center' },
  };

  // ---- Estudiante columns ----
  const estudianteCols: ColDef<MatriculationRow>[] = [];

  if (isCol('rosterNumber')) {
    estudianteCols.push({
      colId: 'rosterNumber',
      headerName: 'N°',
      width: 42,
      minWidth: 30,
      maxWidth: 60,
      editable: false,
      sortable: true,
      resizable: true,
      pinned: disablePinned ? undefined : 'left',
      valueGetter: (p) => p.data?.rosterNumber ?? '',
    });
  }

  if (isCol('nationality')) {
    estudianteCols.push({
      colId: 'nationality',
      headerName: 'N',
      width: 35,
      minWidth: 35,
      maxWidth: 35,
      editable: false,
      sortable: true,
      resizable: true,
      pinned: disablePinned ? undefined : 'left',
      valueGetter: (p) => {
        if (!p.data) return '';
        const dt = p.data.tempData.documentType;
        return docPrefix[dt] || (dt?.[0]?.toUpperCase() + '-') || '';
      },
    });
  }

  if (isCol('document')) {
    estudianteCols.push({
      colId: 'document',
      headerName: 'Cédula',
      width: 120,
      editable: true,
      sortable: true,
      resizable: true,
      pinned: disablePinned ? undefined : 'left',
      ...textEditorParams(),
      valueGetter: (p) => p.data?.tempData.document ?? '',
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          callbacks.onUpdateField(p.data.id, 'document', p.newValue);
          return true;
        }
        return false;
      },
    });
  }

  if (isCol('lastName')) {
    estudianteCols.push({
      colId: 'lastName',
      headerName: 'Apellidos',
      width: 150,
      editable: true,
      sortable: true,
      resizable: true,
      pinned: disablePinned ? undefined : 'left',
      ...textEditorParams(),
      valueGetter: (p) => p.data?.tempData.lastName ?? '',
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          callbacks.onUpdateField(p.data.id, 'lastName', p.newValue);
          return true;
        }
        return false;
      },
    });
  }

  if (isCol('firstName')) {
    estudianteCols.push({
      colId: 'firstName',
      headerName: 'Nombres',
      width: 150,
      editable: true,
      sortable: true,
      resizable: true,
      pinned: disablePinned ? undefined : 'left',
      ...textEditorParams(),
      valueGetter: (p) => p.data?.tempData.firstName ?? '',
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          callbacks.onUpdateField(p.data.id, 'firstName', p.newValue);
          return true;
        }
        return false;
      },
    });
  }

  if (isCol('gender')) {
    estudianteCols.push({
      colId: 'gender',
      headerName: 'Género',
      width: 110,
      editable: true,
      sortable: true,
      resizable: true,
      cellEditor: AutoOpenSelectEditor,
      cellEditorParams: { values: ['M', 'F'] },
      valueGetter: (p) => p.data?.tempData.gender ?? '',
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          callbacks.onUpdateField(p.data.id, 'gender', p.newValue);
          return true;
        }
        return false;
      },
      cellRenderer: (p: any) => {
        if (!p.value) return null;
        const color = p.value === 'M' ? '#1677ff' : '#eb2f96';
        const label = p.value === 'M' ? 'Masculino' : 'Femenino';
        return <span style={{ color, fontWeight: 600 }}>{label}</span>;
      },
    });
  }

  if (isCol('gradeId')) {
    estudianteCols.push({
      colId: 'gradeId',
      headerName: 'Año',
      width: 160,
      editable: true,
      sortable: true,
      resizable: true,
      cellEditor: AutoOpenSelectEditor,
      cellEditorParams: () => ({
        values: structure.map(s => s.grade?.name ?? 'N/A'),
      }),
      valueGetter: (p) => {
        if (!p.data) return '';
        return structure.find(s => s.gradeId === p.data!.tempData.gradeId)?.grade?.name ?? '';
      },
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          const gradeStruct = structure.find(s => s.grade?.name === p.newValue);
          if (gradeStruct) {
            callbacks.onUpdateField(p.data.id, 'gradeId', gradeStruct.gradeId);
            return true;
          }
        }
        return false;
      },
      comparator: (valueA: string, valueB: string) => {
        const orderA = structure.find(s => s.grade?.name === valueA)?.grade?.order ?? 999;
        const orderB = structure.find(s => s.grade?.name === valueB)?.grade?.order ?? 999;
        return orderA - orderB;
      },
      cellRenderer: (p: any) => {
        if (!p.value) return 'N/A';
        return p.value;
      },
    });
  }

  if (isCol('sectionId')) {
    estudianteCols.push({
      colId: 'sectionId',
      headerName: 'Sección',
      width: 120,
      editable: true,
      sortable: true,
      resizable: true,
      cellEditor: AutoOpenSelectEditor,
      cellEditorParams: (p: any) => {
        if (!p.data) return { values: [] as string[] };
        const gradeStruct = structure.find(s => s.gradeId === p.data.tempData.gradeId);
        const values = (gradeStruct?.sections ?? []).map(s => s.name);
        return { values };
      },
      valueGetter: (p) => {
        if (!p.data) return '';
        const gradeStruct = structure.find(s => s.gradeId === p.data!.tempData.gradeId);
        return gradeStruct?.sections?.find(s => s.id === p.data!.tempData.sectionId)?.name ?? '';
      },
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          const gradeStruct = structure.find(s => s.gradeId === p.data.tempData.gradeId);
          const section = (gradeStruct?.sections ?? []).find(s => s.name === p.newValue);
          // A matriculated student can't be left without a section — that's
          // done explicitly with "Sacar de Matrícula".
          if (!section && p.data.status === 'completed') return false;
          callbacks.onUpdateField(p.data.id, 'sectionId', section ? section.id : null);
          return true;
        }
        return false;
      },
      cellRenderer: (p: any) => {
        if (!p.data) return 'N/A';
        const gradeStruct = structure.find(s => s.gradeId === p.data.tempData.gradeId);
        const sectionName = gradeStruct?.sections?.find(s => s.id === p.data.tempData.sectionId)?.name;
        if (!sectionName) return 'N/A';
        // A pending matriculation only carries the section requested during
        // enrollment; it becomes an actual assignment when the student is
        // matriculated (status 'completed').
        if (p.data.status !== 'completed') {
          return (
            <Tooltip title="Sección solicitada al inscribir; se asigna formalmente al matricular">
              <span style={{ color: '#8c8c8c', fontStyle: 'italic' }}>{sectionName} (sugerida)</span>
            </Tooltip>
          );
        }
        return sectionName;
      },
    });
  }

  if (isCol('subjectIds')) {
    estudianteCols.push({
      colId: 'subjectIds',
      headerName: 'Materias de Grupo',
      width: 200,
      editable: true,
      sortable: true,
      resizable: true,
      cellEditor: AutoOpenSelectEditor,
      cellEditorParams: (p: any) => {
        if (!p.data) return { values: [] as string[] };
        const gradeStruct = structure.find(s => s.gradeId === p.data.tempData.gradeId);
        const groupSubjects = gradeStruct?.subjects?.filter(s => s.subjectGroupId) ?? [];
        const values = groupSubjects.map(s => s.name.toUpperCase());
        return { values };
      },
      valueGetter: (p) => {
        if (!p.data) return '';
        const gradeStruct = structure.find(s => s.gradeId === p.data!.tempData.gradeId);
        const groupSubjects = gradeStruct?.subjects?.filter(s => s.subjectGroupId) ?? [];
        const currentId = p.data.tempData.subjectIds?.[0];
        const name = groupSubjects.find(s => s.id === currentId)?.name ?? '';
        return name ? name.toUpperCase() : '';
      },
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          const gradeStruct = structure.find(s => s.gradeId === p.data.tempData.gradeId);
          const groupSubjects = gradeStruct?.subjects?.filter(s => s.subjectGroupId) ?? [];
          const subject = groupSubjects.find(s => s.name.toUpperCase() === p.newValue);
          const newIds = subject ? [subject.id] : [];
          callbacks.onUpdateField(p.data.id, 'subjectIds', newIds);
          return true;
        }
        return false;
      },
      cellRenderer: (p: any) => {
        if (!p.data) return '';
        const gradeStruct = structure.find(s => s.gradeId === p.data.tempData.gradeId);
        const groupSubjects = gradeStruct?.subjects?.filter(s => s.subjectGroupId) ?? [];
        if (!groupSubjects.length) return '';
        const currentId = p.data.tempData.subjectIds?.[0];
        const name = groupSubjects.find(s => s.id === currentId)?.name ?? '';
        if (!name) return <span style={{ color: '#dc2626', fontSize: 12, fontWeight: 600 }}>Sin grupo</span>;
        return name.toUpperCase();
      },
    });
  }

  if (canManageVisibility && isCol('status')) {
    estudianteCols.push({
      colId: 'status',
      headerName: 'Status',
      width: 120,
      editable: true,
      sortable: true,
      resizable: true,
      cellEditor: AutoOpenSelectEditor,
      cellEditorParams: { values: ['inscrito', 'no_inscrito'] },
      valueGetter: (p) => {
        if (!p.data) return '';
        if (p.data.status === 'withdrawn') return 'retirado';
        return p.data.hiddenFromControlEstudios ? 'no_inscrito' : 'inscrito';
      },
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          if (p.data.status === 'withdrawn') return false; // Can't edit retired students
          callbacks.onToggleInscription(p.data.id, p.newValue === 'no_inscrito');
          return true;
        }
        return false;
      },
      cellRenderer: (p: any) => {
        if (!p.value) return null;
        if (p.value === 'retirado') {
          return <span style={{ color: '#faad14', fontSize: 12, fontWeight: 600 }}>Retirado</span>;
        }
        const inscrito = p.value === 'inscrito';
        return (
          <span style={{ color: inscrito ? '#52c41a' : '#ff4d4f', fontSize: 12 }}>
            {inscrito ? 'Inscrito' : 'No inscrito'}
          </span>
        );
      },
      cellEditorPopup: true,
    });
  }

  if (isCol('birthdate')) {
    estudianteCols.push({
      colId: 'birthdate',
      headerName: 'Fecha Nac.',
      width: 120,
      editable: true,
      sortable: true,
      resizable: true,
      cellEditor: DatePickerEditor,
      cellEditorPopup: true,
      // The cell value is the ISO date so the default text comparator sorts
      // chronologically; valueFormatter renders DD-MM-YYYY for display.
      valueGetter: (p) => {
        if (!p.data?.tempData.birthdate) return '';
        return p.data.tempData.birthdate.format('YYYY-MM-DD');
      },
      valueFormatter: (p) => {
        if (!p.value) return '';
        const d = dayjs(p.value, 'YYYY-MM-DD');
        return d.isValid() ? d.format('DD-MM-YYYY') : String(p.value);
      },
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          const val = p.newValue ? dayjs(p.newValue) : null;
          callbacks.onUpdateField(p.data.id, 'birthdate', val as TempData['birthdate']);
          return true;
        }
        return false;
      },
    });
  }

  if (isCol('age')) {
    estudianteCols.push({
      colId: 'age',
      headerName: 'Edad',
      width: 75,
      editable: false,
      sortable: true,
      resizable: true,
      // Completed years; placeholder dates (year <= 1900) count as missing.
      valueGetter: (p) => {
        const bd = p.data?.tempData.birthdate;
        if (!bd || !bd.isValid() || bd.year() <= 1900) return '';
        return dayjs().diff(bd, 'year');
      },
    });
  }

  if (isCol('pathology')) estudianteCols.push(textCol('pathology', 'Patología', 150, callbacks));
  if (isCol('livingWith')) estudianteCols.push(textCol('livingWith', 'Vive Con', 150, callbacks));
  // Student email lives in `student.contact.email`; tempData only holds it
  // after an edit, so the getter prefers the edited value over the stored one.
  if (isCol('email')) {
    estudianteCols.push({
      colId: 'studentEmail',
      field: 'student_email' as any,
      headerName: 'Correo',
      width: 180,
      editable: true,
      sortable: true,
      resizable: true,
      ...textEditorParams('correo@ejemplo.com'),
      valueGetter: (p) =>
        (p.data?.tempData.email as string) ?? p.data?.student?.contact?.email ?? '',
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          callbacks.onUpdateField(p.data.id, 'email' as keyof TempData, p.newValue as TempData[keyof TempData]);
          return true;
        }
        return false;
      },
    });
  }
  if (isCol('birthState')) estudianteCols.push(studentLocationCol('birth', 'state', 'Estado Nac.', 120, callbacks, locations));
  if (isCol('birthMunicipality')) estudianteCols.push(studentLocationCol('birth', 'municipality', 'Municipio Nac.', 120, callbacks, locations));
  if (isCol('birthParish')) estudianteCols.push(studentLocationCol('birth', 'parish', 'Parroquia Nac.', 120, callbacks, locations));
  if (isCol('residenceState')) estudianteCols.push(studentLocationCol('residence', 'state', 'Estado Res.', 120, callbacks, locations));
  if (isCol('residenceMunicipality')) estudianteCols.push(studentLocationCol('residence', 'municipality', 'Municipio Res.', 120, callbacks, locations));
  if (isCol('residenceParish')) estudianteCols.push(studentLocationCol('residence', 'parish', 'Parroquia Res.', 120, callbacks, locations));
  if (isCol('address')) estudianteCols.push(textCol('address', 'Dirección', 250, callbacks));

  if (isCol('escolaridad')) {
    estudianteCols.push({
      colId: 'escolaridad',
      headerName: 'Escolaridad',
      width: 150,
      editable: true,
      sortable: true,
      resizable: true,
      cellEditor: AutoOpenSelectEditor,
      cellEditorParams: { values: ['regular', 'repitiente', 'materia_pendiente'] },
      valueGetter: (p) => p.data?.tempData.escolaridad ?? 'regular',
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          callbacks.onUpdateField(p.data.id, 'escolaridad', p.newValue as EscolaridadStatus);
          return true;
        }
        return false;
      },
      cellRenderer: (p: any) => {
        const map: Record<string, { label: string; color: string }> = {
          regular: { label: 'Regular', color: '#52c41a' },
          repitiente: { label: 'Repitiente', color: '#fa8c16' },
          materia_pendiente: { label: 'Materia pendiente', color: '#1677ff' },
        };
        const info = map[p.value] ?? { label: p.value, color: '#888' };
        return <span style={{ color: info.color, fontWeight: 600 }}>{info.label}</span>;
      },
    });
  }

  // Custom question columns
  questions.filter(q => isQ(q.id)).forEach(q => {
    const colKey = getQuestionColumnKey(q.id);
    estudianteCols.push({
      field: colKey as any,
      headerName: q.prompt,
      width: 220,
      editable: true,
      sortable: true,
      resizable: true,
      ...(q.type === 'text'
        ? textEditorParams('...')
        : {
            cellEditor: AutoOpenSelectEditor,
            cellEditorParams: { values: q.options ?? [] },
          }),
      valueGetter: (p) => {
        if (!p.data) return '';
        const val = p.data.tempData.enrollmentAnswers?.[q.id];
        return Array.isArray(val) ? val.join(', ') : (val ?? '');
      },
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          callbacks.onUpdateAnswer(p.data.id, q.id, p.newValue);
          return true;
        }
        return false;
      },
    });
  });

  // ---- Representante columns ----
  // Default order: Nombres, Apellidos, Vínculo, Teléfono, then the rest.
  const representanteCols: ColDef<MatriculationRow>[] = [];

  if (isCol('representativeFirstName')) representanteCols.push(repCol('firstName', 'Nombres Rep.', 140, callbacks));
  if (isCol('representativeLastName')) representanteCols.push(repCol('lastName', 'Apellidos Rep.', 140, callbacks));

  if (isCol('representativeType')) {
    representanteCols.push({
      field: 'representativeType' as any,
      headerName: 'Vínculo',
      width: 140,
      editable: true,
      sortable: true,
      resizable: true,
      cellEditor: AutoOpenSelectEditor,
      cellEditorParams: { values: ['mother', 'father', 'sibling', 'grandparent', 'uncle_aunt', 'other'] },
      valueGetter: (p) => p.data?.tempData.representativeType ?? 'other',
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data) {
          callbacks.onRepresentativeTypeChange(p.data.id, p.newValue as RepresentativeType);
          return true;
        }
        return false;
      },
      cellRenderer: (p: any) => {
        const map: Record<string, string> = { mother: 'Madre', father: 'Padre', sibling: 'Hermano/a', grandparent: 'Abuelo/a', uncle_aunt: 'Tío/a', other: 'Otro' };
        return map[p.value] ?? p.value;
      },
    });
  }

  // Single representative phone column: shows the rep's WhatsApp (the primary
  // number captured at enrollment) falling back to `phone` for legacy rows.
  // Editing writes both fields so they never diverge.
  if (isCol('representativePhone')) {
    representanteCols.push({
      colId: 'representativePhone',
      field: 'representative_phone' as any,
      headerName: 'Teléfono / WhatsApp',
      width: 150,
      sortable: true,
      resizable: true,
      editable: (p) => !!p.data && isRepEditable(p.data),
      ...textEditorParams('04XX-XXXXXXX'),
      valueGetter: (p) => {
        const profile = p.data ? getRepProfile(p.data) : undefined;
        return (profile?.whatsapp || profile?.phone || '') as string;
      },
      valueSetter: (p) => {
        if (p.newValue !== p.oldValue && p.data && isRepEditable(p.data)) {
          callbacks.onUpdateGuardianFields(p.data.id, 'representative', { phone: p.newValue, whatsapp: p.newValue });
          return true;
        }
        return false;
      },
    });
  }

  // Remaining representative fields
  if (isCol('representativeDocumentType')) representanteCols.push(repCol('documentType', 'Tipo Doc. Rep.', 100, callbacks));
  if (isCol('representativeDocument')) representanteCols.push(repCol('document', 'Cédula Rep.', 130, callbacks, { placeholder: 'Doc...' }));
  if (isCol('representativeEmail')) representanteCols.push(repCol('email', 'Email Rep.', 150, callbacks));
  if (isCol('representativeOccupation')) representanteCols.push(repCol('occupation', 'Ocupación Rep.', 150, callbacks));
  if (isCol('representativeAddress')) representanteCols.push(repCol('address', 'Dirección Rep.', 200, callbacks));
  if (isCol('representativeResidenceState')) representanteCols.push(repLocationCol('state', 'Estado Rep.', 120, callbacks, locations));
  if (isCol('representativeResidenceMunicipality')) representanteCols.push(repLocationCol('municipality', 'Municipio Rep.', 120, callbacks, locations));
  if (isCol('representativeResidenceParish')) representanteCols.push(repLocationCol('parish', 'Parroquia Rep.', 120, callbacks, locations));

  // Mother columns
  if (isCol('motherDocumentType')) representanteCols.push(guardianTextCol('mother', 'documentType', 'Tipo Doc. Madre', 100, callbacks));
  if (isCol('motherDocument')) representanteCols.push(guardianTextCol('mother', 'document', 'Cédula Madre', 130, callbacks, { placeholder: 'Doc...' }));
  if (isCol('motherFirstName')) representanteCols.push(guardianTextCol('mother', 'firstName', 'Nombres Madre', 140, callbacks));
  if (isCol('motherLastName')) representanteCols.push(guardianTextCol('mother', 'lastName', 'Apellidos Madre', 140, callbacks));
  if (isCol('motherPhone')) representanteCols.push(guardianTextCol('mother', 'phone', 'Teléfono Madre', 130, callbacks));
  if (isCol('motherEmail')) representanteCols.push(guardianTextCol('mother', 'email', 'Email Madre', 150, callbacks));
  if (isCol('motherOccupation')) representanteCols.push(guardianTextCol('mother', 'occupation', 'Ocupación Madre', 150, callbacks));
  if (isCol('motherAddress')) representanteCols.push(guardianTextCol('mother', 'address', 'Dirección Madre', 200, callbacks));
  if (isCol('motherResidenceState')) representanteCols.push(guardianLocationCol('mother', 'state', 'Estado Madre', 120, callbacks, locations));
  if (isCol('motherResidenceMunicipality')) representanteCols.push(guardianLocationCol('mother', 'municipality', 'Municipio Madre', 120, callbacks, locations));
  if (isCol('motherResidenceParish')) representanteCols.push(guardianLocationCol('mother', 'parish', 'Parroquia Madre', 120, callbacks, locations));

  // Father columns
  if (isCol('fatherDocumentType')) representanteCols.push(guardianTextCol('father', 'documentType', 'Tipo Doc. Padre', 100, callbacks));
  if (isCol('fatherDocument')) representanteCols.push(guardianTextCol('father', 'document', 'Cédula Padre', 130, callbacks, { placeholder: 'Doc...' }));
  if (isCol('fatherFirstName')) representanteCols.push(guardianTextCol('father', 'firstName', 'Nombres Padre', 140, callbacks));
  if (isCol('fatherLastName')) representanteCols.push(guardianTextCol('father', 'lastName', 'Apellidos Padre', 140, callbacks));
  if (isCol('fatherPhone')) representanteCols.push(guardianTextCol('father', 'phone', 'Teléfono Padre', 130, callbacks));
  if (isCol('fatherEmail')) representanteCols.push(guardianTextCol('father', 'email', 'Email Padre', 150, callbacks));
  if (isCol('fatherOccupation')) representanteCols.push(guardianTextCol('father', 'occupation', 'Ocupación Padre', 150, callbacks));
  if (isCol('fatherAddress')) representanteCols.push(guardianTextCol('father', 'address', 'Dirección Padre', 200, callbacks));
  if (isCol('fatherResidenceState')) representanteCols.push(guardianLocationCol('father', 'state', 'Estado Padre', 120, callbacks, locations));
  if (isCol('fatherResidenceMunicipality')) representanteCols.push(guardianLocationCol('father', 'municipality', 'Municipio Padre', 120, callbacks, locations));
  if (isCol('fatherResidenceParish')) representanteCols.push(guardianLocationCol('father', 'parish', 'Parroquia Padre', 120, callbacks, locations));

  // Apply headerClass + cellClass to every child column so both the header
  // and body cells get a soft tint matching their group, and a thick border
  // can be drawn between the two groups across the full table height.
  const tintedEstudianteCols = estudianteCols.map(c => ({
    ...c,
    headerClass: 'col-estudiante',
    cellClass: 'cell-estudiante',
  }));
  const tintedRepresentanteCols = representanteCols.map(c => ({
    ...c,
    headerClass: 'col-representante',
    cellClass: 'cell-representante',
  }));

  // Build grouped column defs
  const colDefs: (ColDef<MatriculationRow> | ColGroupDef<MatriculationRow>)[] = [
    statusCol,
    {
      headerName: 'Estudiantes',
      headerClass: 'ag-group-header-estudiante',
      marryChildren: true,
      children: tintedEstudianteCols,
    },
    {
      headerName: 'Representantes',
      headerClass: 'ag-group-header-representante',
      marryChildren: true,
      children: tintedRepresentanteCols,
    },
  ];

  return colDefs;
}

