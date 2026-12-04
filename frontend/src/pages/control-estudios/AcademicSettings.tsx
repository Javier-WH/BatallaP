import React, { useState, useEffect, useCallback } from 'react';
import { Card, Form, Input, InputNumber, Select, Button, Typography, Space, message, Spin, DatePicker, TimePicker, Switch, Table, Modal, Popconfirm, Tooltip, Alert, Tag, Row, Col, Empty, Tabs, Divider, Collapse } from 'antd';
import {
  SaveOutlined,
  PlusOutlined,
  DeleteOutlined,
  EditOutlined,
  LockOutlined,
  UnlockOutlined,
  DashboardOutlined,
  CalendarOutlined,
  SettingOutlined,
  ControlOutlined,
  MergeOutlined,
  SortAscendingOutlined,
  SortDescendingOutlined,
  ClockCircleOutlined
} from '@ant-design/icons';
import dayjs from 'dayjs';
import api from '@/services/api';
import LetterGradeSlider from '@/components/LetterGradeSlider';
import type { LetterGrade } from '@/components/LetterGradeSlider';
import TermSectionClosurePanel from '@/components/shared/TermSectionClosurePanel';
import AcademicManagement from '@/pages/master/AcademicManagement';
import SchoolManagement from '@/pages/admin/SchoolManagement';

const { Text, Title } = Typography;

interface Term {
  id: number;
  name: string;
  isBlocked: boolean;
  isActive: boolean;
  openDate?: string;
  closeDate?: string;
  schoolPeriodId: number;
  order: number;
  schoolPeriod?: {
    id: number;
    name: string;
  };
}

interface SettingsFormValues {
  max_grade?: number;
  passing_grade?: number;
  grade_lock_mode?: boolean;
  council_points_limit?: number;
  council_points_per_subject_limit?: number;
  pending_subject_max_encounters?: number;
  max_failed_subjects?: number;
  letter_grades?: LetterGrade[];
  remedial_min_grade?: number;
  remedial_max_grade?: number;
  remedial_failure_percentage?: number;
  grade_edit_grace_hours?: number;
  report_card_solvency_month?: string;
}

interface TermFormValues {
  name: string;
  isBlocked: boolean;
  openDate?: dayjs.Dayjs;
  closeDate?: dayjs.Dayjs;
}

interface CatalogItem {
  id: number;
  type: 'tecnica' | 'instrumento' | 'estrategia';
  name: string;
}

const AcademicSettings: React.FC = () => {
  const [form] = Form.useForm();
  const [termForm] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [terms, setTerms] = useState<Term[]>([]);
  const [activePeriod, setActivePeriod] = useState<{ id: number; name: string; period: string } | null>(null);
  const [showTermModal, setShowTermModal] = useState(false);
  const [editingTerm, setEditingTerm] = useState<Term | null>(null);
  const [termSubmitting, setTermSubmitting] = useState(false);
  const [letterGrades, setLetterGrades] = useState<LetterGrade[]>([]);
  const [catalogs, setCatalogs] = useState<CatalogItem[]>([]);
  const [catalogModal, setCatalogModal] = useState<{ open: boolean; editing?: CatalogItem | null; type: 'tecnica' | 'instrumento' | 'estrategia'; name: string }>({ open: false, type: 'tecnica', name: '' });
  const [catalogSubmitting, setCatalogSubmitting] = useState(false);
  const [selectedTecnicaKeys, setSelectedTecnicaKeys] = useState<React.Key[]>([]);
  const [selectedInstrumentoKeys, setSelectedInstrumentoKeys] = useState<React.Key[]>([]);
  const [selectedEstrategiaKeys, setSelectedEstrategiaKeys] = useState<React.Key[]>([]);
  const [mergeModal, setMergeModal] = useState<{ open: boolean; type: 'tecnica' | 'instrumento' | 'estrategia'; ids: number[]; names: string[]; newName: string }>({ open: false, type: 'tecnica', ids: [], names: [], newName: '' });
  const [mergeSubmitting, setMergeSubmitting] = useState(false);
  const [sortTecnica, setSortTecnica] = useState<'asc' | 'desc'>('asc');
  const [sortInstrumento, setSortInstrumento] = useState<'asc' | 'desc'>('asc');
  const [sortEstrategia, setSortEstrategia] = useState<'asc' | 'desc'>('asc');
  const [structure, setStructure] = useState<any[]>([]);
  const [closurePanelTerm, setClosurePanelTerm] = useState<Term | null>(null);
  const [autoTransition, setAutoTransition] = useState(false);
  const [scheduleForm] = Form.useForm();
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [timeFormat, setTimeFormat] = useState<'12' | '24'>('24');

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/settings');
      form.setFieldsValue({
        max_grade: res.data.max_grade !== undefined ? Number(res.data.max_grade) : 20,
        passing_grade: res.data.passing_grade !== undefined ? Number(res.data.passing_grade) : 10,
        grade_lock_mode: res.data.grade_lock_mode === 'true',
        council_points_limit: res.data.council_points_limit !== undefined ? Number(res.data.council_points_limit) : 2,
        council_points_per_subject_limit: res.data.council_points_per_subject_limit !== undefined ? Number(res.data.council_points_per_subject_limit) : 2,
        pending_subject_max_encounters: res.data.pending_subject_max_encounters !== undefined ? Number(res.data.pending_subject_max_encounters) : 4,
        max_failed_subjects: res.data.max_failed_subjects !== undefined ? Number(res.data.max_failed_subjects) : 3,
        remedial_min_grade: res.data.remedial_min_grade !== undefined ? Number(res.data.remedial_min_grade) : 1,
        remedial_max_grade: res.data.remedial_max_grade !== undefined ? Number(res.data.remedial_max_grade) : 9,
        remedial_failure_percentage: res.data.remedial_failure_percentage !== undefined ? Number(res.data.remedial_failure_percentage) : 50,
        grade_edit_grace_hours: res.data.grade_edit_grace_hours !== undefined ? Number(res.data.grade_edit_grace_hours) : 24,
        report_card_solvency_month: res.data.report_card_solvency_month ?? '',
      });
      
      // Load letter grades configuration
      if (res.data.letter_grades) {
        try {
          const parsed = typeof res.data.letter_grades === 'string' 
            ? JSON.parse(res.data.letter_grades) 
            : res.data.letter_grades;
          setLetterGrades(parsed.scale || []);
        } catch (e) {
          console.error('Error parsing letter_grades', e);
          setLetterGrades([]);
        }
      } else {
        setLetterGrades([
          { letter: 'A', max: 20 },
          { letter: 'B', max: 15 },
          { letter: 'C', max: 10 },
          { letter: 'D', max: 5 },
          { letter: 'E', max: 0 }
        ]);
      }
    } catch (error) {
      console.error('Error fetching settings', error);
      message.error('Error al cargar configuraciones');
    } finally {
      setLoading(false);
    }
  }, [form]);

  const fetchTerms = useCallback(async () => {
    try {
      const periodRes = await api.get('/academic/active');
      const period = periodRes.data;
      setActivePeriod(period);

      if (period) {
        const [termsRes, structureRes] = await Promise.all([
          api.get(`/terms?schoolPeriodId=${period.id}`),
          api.get(`/academic/structure/${period.id}`),
        ]);
        setTerms(termsRes.data.sort((a: any, b: any) => a.order - b.order));
        setStructure(structureRes.data || []);
      }
      const settingsRes = await api.get('/settings');
      setAutoTransition(settingsRes.data.auto_term_transition === 'true');
      const tf = settingsRes.data.time_format === '12' ? '12' : '24';
      setTimeFormat(tf);
      scheduleForm.setFieldsValue({
        academic_hour_minutes: settingsRes.data.academic_hour_minutes !== undefined ? Number(settingsRes.data.academic_hour_minutes) : 45,
        min_academic_hours_per_block: settingsRes.data.min_academic_hours_per_block !== undefined ? Number(settingsRes.data.min_academic_hours_per_block) : 1,
        avoid_last_morning_first_afternoon: settingsRes.data.avoid_last_morning_first_afternoon === 'true',
        morning_start_time: settingsRes.data.morning_start_time ? dayjs(settingsRes.data.morning_start_time, 'HH:mm') : dayjs('07:00', 'HH:mm'),
        afternoon_start_time: settingsRes.data.afternoon_start_time ? dayjs(settingsRes.data.afternoon_start_time, 'HH:mm') : dayjs('13:00', 'HH:mm'),
        morning_blocks_before_recess: settingsRes.data.morning_blocks_before_recess !== undefined ? Number(settingsRes.data.morning_blocks_before_recess) : 3,
        morning_block_minutes_before: settingsRes.data.morning_block_minutes_before !== undefined ? Number(settingsRes.data.morning_block_minutes_before) : 45,
        morning_recess_minutes: settingsRes.data.morning_recess_minutes !== undefined ? Number(settingsRes.data.morning_recess_minutes) : 15,
        morning_blocks_after_recess: settingsRes.data.morning_blocks_after_recess !== undefined ? Number(settingsRes.data.morning_blocks_after_recess) : 2,
        morning_block_minutes_after: settingsRes.data.morning_block_minutes_after !== undefined ? Number(settingsRes.data.morning_block_minutes_after) : 40,
        afternoon_blocks_before_recess: settingsRes.data.afternoon_blocks_before_recess !== undefined ? Number(settingsRes.data.afternoon_blocks_before_recess) : 2,
        afternoon_block_minutes_before: settingsRes.data.afternoon_block_minutes_before !== undefined ? Number(settingsRes.data.afternoon_block_minutes_before) : 45,
        afternoon_recess_minutes: settingsRes.data.afternoon_recess_minutes !== undefined ? Number(settingsRes.data.afternoon_recess_minutes) : 15,
        afternoon_blocks_after_recess: settingsRes.data.afternoon_blocks_after_recess !== undefined ? Number(settingsRes.data.afternoon_blocks_after_recess) : 2,
        afternoon_block_minutes_after: settingsRes.data.afternoon_block_minutes_after !== undefined ? Number(settingsRes.data.afternoon_block_minutes_after) : 40,
        default_weekly_blocks_per_subject: settingsRes.data.default_weekly_blocks_per_subject !== undefined ? Number(settingsRes.data.default_weekly_blocks_per_subject) : 2,
        available_classrooms: settingsRes.data.available_classrooms !== undefined ? Number(settingsRes.data.available_classrooms) : null,
        day_compactness_weight: settingsRes.data.day_compactness_weight !== undefined ? Number(settingsRes.data.day_compactness_weight) : 200,
        thin_day_weight: settingsRes.data.thin_day_weight !== undefined ? Number(settingsRes.data.thin_day_weight) : 150,
        heavy_back_to_back_weight: settingsRes.data.heavy_back_to_back_weight !== undefined ? Number(settingsRes.data.heavy_back_to_back_weight) : 80,
        heavy_late_block_weight: settingsRes.data.heavy_late_block_weight !== undefined ? Number(settingsRes.data.heavy_late_block_weight) : 40,
        heavy_avoid_last_n_morning: settingsRes.data.heavy_avoid_last_n_morning !== undefined ? Number(settingsRes.data.heavy_avoid_last_n_morning) : 1,
        heavy_avoid_last_n_afternoon: settingsRes.data.heavy_avoid_last_n_afternoon !== undefined ? Number(settingsRes.data.heavy_avoid_last_n_afternoon) : 1,
        heavy_position_weight: settingsRes.data.heavy_position_weight !== undefined ? Number(settingsRes.data.heavy_position_weight) : 20,
        light_position_bonus: settingsRes.data.light_position_bonus !== undefined ? Number(settingsRes.data.light_position_bonus) : 10,
        same_day_subject_weight: settingsRes.data.same_day_subject_weight !== undefined ? Number(settingsRes.data.same_day_subject_weight) : 800,
        short_visit_weight: settingsRes.data.short_visit_weight !== undefined ? Number(settingsRes.data.short_visit_weight) : 300,
        forced_slot_default_weight: settingsRes.data.forced_slot_default_weight !== undefined ? Number(settingsRes.data.forced_slot_default_weight) : 5000,
        end_of_run_weight: settingsRes.data.end_of_run_weight !== undefined ? Number(settingsRes.data.end_of_run_weight) : 200,
      });
    } catch (error) {
      console.error('Error fetching terms', error);
      message.error('Error al cargar los lapsos');
    }
  }, []);

  const fetchCatalogs = useCallback(async () => {
    try {
      const res = await api.get('/evaluation/catalogs');
      setCatalogs(res.data);
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    fetchSettings();
    fetchTerms();
    fetchCatalogs();
  }, [fetchSettings, fetchTerms, fetchCatalogs]);

  const handleAddCatalog = (type: 'tecnica' | 'instrumento' | 'estrategia') => {
    setCatalogModal({ open: true, editing: null, type, name: '' });
  };

  const handleEditCatalog = (item: CatalogItem) => {
    setCatalogModal({ open: true, editing: item, type: item.type, name: item.name });
  };

  const handleDeleteCatalog = async (id: number) => {
    try {
      await api.delete(`/evaluation/catalogs/${id}`);
      message.success('Elemento eliminado');
      fetchCatalogs();
    } catch {
      message.error('Error al eliminar');
    }
  };

  const handleSaveCatalog = async () => {
    if (!catalogModal.name.trim()) {
      message.warning('El nombre es requerido');
      return;
    }
    setCatalogSubmitting(true);
    try {
      if (catalogModal.editing) {
        await api.put(`/evaluation/catalogs/${catalogModal.editing.id}`, { name: catalogModal.name.trim() });
        message.success('Actualizado correctamente');
      } else {
        await api.post('/evaluation/catalogs', { type: catalogModal.type, name: catalogModal.name.trim() });
        message.success('Creado correctamente');
      }
      setCatalogModal(prev => ({ ...prev, open: false }));
      fetchCatalogs();
    } catch (error: any) {
      message.error(error.response?.data?.message || 'Error al guardar');
    } finally {
      setCatalogSubmitting(false);
    }
  };

  const handleOpenMerge = (type: 'tecnica' | 'instrumento' | 'estrategia', keys: React.Key[]) => {
    const selected = catalogs.filter(c => c.type === type && keys.includes(c.id));
    setMergeModal({
      open: true,
      type,
      ids: selected.map(s => s.id),
      names: selected.map(s => s.name),
      newName: selected[0]?.name || '',
    });
  };

  const handleMergeConfirm = async () => {
    if (!mergeModal.newName.trim()) {
      message.warning('El nombre es requerido');
      return;
    }
    setMergeSubmitting(true);
    try {
      await api.post('/evaluation/catalogs/merge', {
        type: mergeModal.type,
        name: mergeModal.newName.trim(),
        ids: mergeModal.ids,
      });
      message.success('Fusión completada correctamente');
      setMergeModal(prev => ({ ...prev, open: false }));
      setSelectedTecnicaKeys([]);
      setSelectedInstrumentoKeys([]);
      setSelectedEstrategiaKeys([]);
      fetchCatalogs();
    } catch (error: any) {
      message.error(error.response?.data?.message || 'Error al fusionar');
    } finally {
      setMergeSubmitting(false);
    }
  };

  const onFinish = async (values: SettingsFormValues) => {
    setSaving(true);
    try {
      const payload = {
        ...values,
        grade_lock_mode: String(values.grade_lock_mode),
        letter_grades: JSON.stringify({ scale: letterGrades })
      };
      await api.post('/settings', { settings: payload });
      message.success('Configuraciones guardadas correctamente');
    } catch (error) {
      console.error('Error saving settings', error);
      message.error('Error al guardar configuraciones');
    } finally {
      setSaving(false);
    }
  };

  const handleAddTerm = () => {
    setEditingTerm(null);
    termForm.resetFields();
    termForm.setFieldsValue({ isBlocked: false });
    setShowTermModal(true);
  };

  const handleEditTerm = (term: Term) => {
    setEditingTerm(term);
    termForm.setFieldsValue({
      name: term.name,
      isBlocked: term.isBlocked,
      openDate: term.openDate ? dayjs(term.openDate) : undefined,
      closeDate: term.closeDate ? dayjs(term.closeDate) : undefined,
    });
    setShowTermModal(true);
  };

  const handleDeleteTerm = async (termId: number) => {
    try {
      await api.delete(`/terms/${termId}`);
      message.success('Lapso eliminado correctamente');
      fetchTerms();
    } catch (error) {
      console.error('Error deleting term', error);
      message.error('Error al eliminar el lapso');
    }
  };

  const handleSaveTerm = async (values: TermFormValues) => {
    if (!activePeriod) {
      message.error('No hay un período escolar activo');
      return;
    }

    setTermSubmitting(true);
    try {
      const payload = {
        name: values.name,
        isBlocked: values.isBlocked,
        openDate: values.openDate ? values.openDate.toISOString() : null,
        closeDate: values.closeDate ? values.closeDate.toISOString() : null,
        schoolPeriodId: activePeriod.id
      };

      if (editingTerm) {
        await api.put(`/terms/${editingTerm.id}`, payload);
        message.success('Lapso actualizado correctamente');
      } else {
        await api.post('/terms', payload);
        message.success('Lapso creado correctamente');
      }

      setShowTermModal(false);
      fetchTerms();
    } catch (error: any) {
      console.error('Error saving term', error);
      message.error(error.response?.data?.message || 'Error al guardar el lapso');
    } finally {
      setTermSubmitting(false);
    }
  };

  const toggleTermBlock = async (term: Term) => {
    try {
      await api.put(`/terms/${term.id}`, {
        isBlocked: !term.isBlocked
      });
      message.success(`Lapso ${!term.isBlocked ? 'bloqueado' : 'desbloqueado'} correctamente`);
      fetchTerms();
    } catch (error) {
      console.error('Error toggling term block', error);
      message.error('Error al cambiar el estado del lapso');
    }
  };

  const toggleTermActive = async (term: Term) => {
    try {
      await api.put(`/terms/${term.id}`, { isActive: !term.isActive });
      message.success(`Lapso ${!term.isActive ? 'activado' : 'desactivado'} correctamente`);
      fetchTerms();
    } catch (error) {
      console.error('Error toggling term active', error);
      message.error('Error al cambiar el lapso activo');
    }
  };

  const handleToggleAutoTransition = async (checked: boolean) => {
    try {
      await api.post('/settings', { settings: { auto_term_transition: String(checked) } });
      setAutoTransition(checked);
      message.success(`Transición automática ${checked ? 'activada' : 'desactivada'}`);
    } catch (error) {
      console.error('Error updating auto transition setting', error);
      message.error('Error al actualizar la configuración');
    }
  };

  const onSaveSchedule = async (values: any) => {
    setSavingSchedule(true);
    try {
      await api.post('/settings', {
        settings: {
          academic_hour_minutes: String(values.academic_hour_minutes),
          min_academic_hours_per_block: String(values.min_academic_hours_per_block),
          avoid_last_morning_first_afternoon: String(values.avoid_last_morning_first_afternoon ?? false),
          morning_start_time: values.morning_start_time ? values.morning_start_time.format('HH:mm') : '07:00',
          afternoon_start_time: values.afternoon_start_time ? values.afternoon_start_time.format('HH:mm') : '13:00',
          morning_blocks_before_recess: String(values.morning_blocks_before_recess),
          morning_block_minutes_before: String(values.morning_block_minutes_before),
          morning_recess_minutes: String(values.morning_recess_minutes),
          morning_blocks_after_recess: String(values.morning_blocks_after_recess),
          morning_block_minutes_after: String(values.morning_block_minutes_after),
          afternoon_blocks_before_recess: String(values.afternoon_blocks_before_recess),
          afternoon_block_minutes_before: String(values.afternoon_block_minutes_before),
          afternoon_recess_minutes: String(values.afternoon_recess_minutes),
          afternoon_blocks_after_recess: String(values.afternoon_blocks_after_recess),
          afternoon_block_minutes_after: String(values.afternoon_block_minutes_after),
          default_weekly_blocks_per_subject: String(values.default_weekly_blocks_per_subject),
          available_classrooms: values.available_classrooms != null ? String(values.available_classrooms) : '',
          day_compactness_weight: String(values.day_compactness_weight ?? 200),
          thin_day_weight: String(values.thin_day_weight ?? 150),
          heavy_back_to_back_weight: String(values.heavy_back_to_back_weight ?? 80),
          heavy_late_block_weight: String(values.heavy_late_block_weight ?? 40),
          heavy_avoid_last_n_morning: String(values.heavy_avoid_last_n_morning ?? 1),
          heavy_avoid_last_n_afternoon: String(values.heavy_avoid_last_n_afternoon ?? 1),
          heavy_position_weight: String(values.heavy_position_weight ?? 20),
          light_position_bonus: String(values.light_position_bonus ?? 10),
          same_day_subject_weight: String(values.same_day_subject_weight ?? 800),
          short_visit_weight: String(values.short_visit_weight ?? 300),
          forced_slot_default_weight: String(values.forced_slot_default_weight ?? 5000),
          end_of_run_weight: String(values.end_of_run_weight ?? 200),
        },
      });
      message.success('Configuración de horarios guardada');
    } catch (error) {
      console.error('Error saving schedule settings', error);
      message.error('Error al guardar la configuración de horarios');
    } finally {
      setSavingSchedule(false);
    }
  };

  const termColumns = [
    {
      title: 'Orden',
      dataIndex: 'order',
      key: 'order',
      width: 100,
      align: 'center' as const,
      render: (val: number) => (
        <div style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 32,
          height: 32,
          borderRadius: 8,
          background: '#f0f2f5',
          color: '#595959',
          fontWeight: 800,
          fontSize: 14
        }}>
          {val}º
        </div>
      )
    },
    {
      title: 'Identificación Lapso',
      dataIndex: 'name',
      key: 'name',
      render: (text: string) => <Text style={{ fontWeight: 700, color: '#262626', fontSize: 15 }}>{text}</Text>
    },
    {
      title: 'Lapso Activo',
      dataIndex: 'isActive',
      key: 'isActive',
      align: 'center' as const,
      width: 110,
      render: (val: boolean, record: Term) => (
        <Tooltip title={val ? 'Lapso activo actual' : 'Marcar como lapso activo'}>
          <Switch checked={val} onChange={() => toggleTermActive(record)} size="small" />
        </Tooltip>
      )
    },
    {
      title: 'Estado de Acceso',
      key: 'status',
      render: (_: any, record: Term) => (
        <Tag
          icon={record.isBlocked ? <LockOutlined /> : <UnlockOutlined />}
          color={record.isBlocked ? "error" : "success"}
          style={{
            borderRadius: 20,
            padding: '2px 12px',
            fontWeight: 700,
            textTransform: 'uppercase',
            fontSize: 10,
            border: 'none',
            boxShadow: '0 2px 4px rgba(0,0,0,0.05)'
          }}
        >
          {record.isBlocked ? 'Bloqueado' : 'Abierto'}
        </Tag>
      )
    },
    {
      title: 'Cronograma',
      key: 'dates',
      render: (_: any, record: Term) => (
        <Space direction="vertical" size={0}>
          <Text style={{ fontSize: 11, color: '#8c8c8c', textTransform: 'uppercase', fontWeight: 600 }}>Rango de Fechas</Text>
          <Text style={{ fontSize: 13, fontWeight: 500 }}>
            {record.openDate ? dayjs(record.openDate).format('DD MMM YYYY') : 'N/A'} - {record.closeDate ? dayjs(record.closeDate).format('DD MMM YYYY') : 'N/A'}
          </Text>
        </Space>
      )
    },
    {
      title: 'Acciones',
      key: 'actions',
      align: 'right' as const,
      render: (_: any, record: Term) => (
        <Space size="middle">
          <Tooltip title="Configurar detalles">
            <Button
              type="text"
              icon={<EditOutlined style={{ color: '#1890ff' }} />}
              onClick={() => handleEditTerm(record)}
              className="action-btn-hover"
            />
          </Tooltip>
          <Tooltip title={record.isBlocked ? 'Permitir entrada de notas' : 'Restringir entrada de notas'}>
            <Button
              type="text"
              icon={record.isBlocked ? <LockOutlined style={{ color: '#faad14' }} /> : <UnlockOutlined style={{ color: '#52c41a' }} />}
              onClick={() => toggleTermBlock(record)}
              className="action-btn-hover"
            />
          </Tooltip>
          <Tooltip title="Cerrar por sección">
            <Button
              type="text"
              icon={<ControlOutlined style={{ color: '#722ed1' }} />}
              onClick={() => setClosurePanelTerm(record)}
              className="action-btn-hover"
            />
          </Tooltip>
          <Popconfirm
            title="¿Eliminar este lapso?"
            description="Esta acción desvinculará las notas cargadas en este término."
            onConfirm={() => handleDeleteTerm(record.id)}
            okText="Eliminar"
            cancelText="Cancelar"
            okButtonProps={{ danger: true }}
          >
            <Button
              type="text"
              danger
              icon={<DeleteOutlined />}
              className="action-btn-hover-danger"
            />
          </Popconfirm>
        </Space>
      )
    }
  ];

  if (loading) return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '60vh', gap: 16 }}>
      <Spin size="large" />
      <Text type="secondary" style={{ letterSpacing: 1, textTransform: 'uppercase', fontSize: 12, fontWeight: 700 }}>Sincronizando Parámetros...</Text>
    </div>
  );

  return (
    <div className="ce-page ce-settings-page" style={{ paddingBottom: 40 }}>
      <style>{`
        @keyframes fadeInScale {
          from { opacity: 0; transform: scale(0.98) translateY(10px); }
          to { opacity: 1; transform: scale(1) translateY(0); }
        }
        .animate-card {
          animation: fadeInScale 0.6s cubic-bezier(0.23, 1, 0.32, 1) both;
        }
        .delay-1 { animation-delay: 0.1s; }
        .delay-2 { animation-delay: 0.2s; }
        
        .premium-card {
          border-radius: 20px !important;
          border: 1px solid rgba(0,0,0,0.06) !important;
          box-shadow: 0 10px 30px rgba(0,0,0,0.04) !important;
          overflow: hidden;
          transition: all 0.3s ease;
        }
        .settings-header {
          background: linear-gradient(135deg, #001529 0%, #003a8c 100%);
          padding: 16px 24px;
          display: flex;
          align-items: center;
          gap: 12px;
        }
        .action-btn-hover:hover {
          background: #e6f7ff !important;
          transform: scale(1.1);
        }
        .action-btn-hover-danger:hover {
          background: #fff1f0 !important;
          transform: scale(1.1);
        }
        .ant-input-number, .ant-input, .ant-picker {
          border-radius: 12px !important;
        }
        .premium-table .ant-table-thead > tr > th {
          background: #fafafa !important;
          font-weight: 800 !important;
          text-transform: uppercase !important;
          font-size: 11px !important;
          letter-spacing: 0.5px !important;
          color: #8c8c8c !important;
          border-bottom: 2px solid #f0f0f0 !important;
        }
      `}</style>

      {/* Hero Section */}
      <div style={{ marginBottom: 40, marginTop: 12 }} className="ce-page-header animate-card">
        <Row justify="space-between" align="middle">
          <Col>
            <Space size="middle" align="center">
              <div style={{
                width: 56,
                height: 56,
                borderRadius: 16,
                background: 'linear-gradient(135deg, #1890ff 0%, #096dd9 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 8px 16px rgba(24,144,255,0.3)'
              }}>
                <ControlOutlined style={{ fontSize: 28, color: '#fff' }} />
              </div>
              <div>
                <Title level={2} style={{ margin: 0, fontWeight: 900, letterSpacing: '-0.03em' }}>
                  Parámetros Académicos
                </Title>
                <Text type="secondary" style={{ fontSize: 14, fontWeight: 500 }}>
                  Configuración global del sistema de evaluación y gestión de términos.
                </Text>
              </div>
            </Space>
          </Col>
        </Row>
      </div>

      <Tabs
        defaultActiveKey="configuracion"
        items={[
          {
            key: 'configuracion',
            label: 'Evaluación',
            children: (
              <Row gutter={[32, 32]}>
                {/* Rules Column */}
                <Col xs={24} lg={9}>
          <Card
            className="premium-card animate-card delay-1"
            styles={{ body: { padding: 0 } }}
          >
            <div className="settings-header">
              <SettingOutlined style={{ color: '#bae7ff', fontSize: 18 }} />
              <Title level={5} style={{ color: '#fff', margin: 0, fontWeight: 700 }}>Reglas de Evaluación</Title>
            </div>

            <Form
              form={form}
              layout="vertical"
              onFinish={onFinish}
              style={{ padding: '28px' }}
              requiredMark={false}
            >
              <Row gutter={16}>
                <Col span={12}>
                  <Form.Item
                    name="max_grade"
                    label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Escala Máxima</Text>}
                    tooltip="La nota más alta posible (Ej: 20 pts)"
                    rules={[{ required: true }]}
                  >
                    <InputNumber min={1} max={100} style={{ width: '100%', height: 44, display: 'flex', alignItems: 'center' }} />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item
                    name="passing_grade"
                    label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Nota Mínima</Text>}
                    tooltip="Nota requerida para aprobar la materia"
                    rules={[{ required: true }]}
                  >
                    <InputNumber min={0} max={100} style={{ width: '100%', height: 44, display: 'flex', alignItems: 'center' }} />
                  </Form.Item>
                </Col>
              </Row>

              <Row gutter={24}>
                <Col span={12}>
                  <Form.Item
                    name="council_points_limit"
                    label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Créditos de Consejo (Total)</Text>}
                    tooltip="Límite total de puntos que el consejo puede otorgar por lapso a cada estudiante"
                    rules={[{ required: true }]}
                  >
                    <InputNumber min={0} max={20} style={{ width: '100%', height: 44, display: 'flex', alignItems: 'center' }} />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item
                    name="council_points_per_subject_limit"
                    label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Créditos de Consejo (Por Materia)</Text>}
                    tooltip="Límite máximo de puntos que el consejo puede otorgar a una sola materia"
                    rules={[
                      { required: true },
                      ({ getFieldValue }) => ({
                        validator(_, value) {
                          if (value !== undefined && value > getFieldValue('council_points_limit')) {
                            return Promise.reject(new Error('El límite por materia no puede ser mayor al límite total'));
                          }
                          return Promise.resolve();
                        },
                      }),
                    ]}
                  >
                    <InputNumber min={0} max={20} style={{ width: '100%', height: 44, display: 'flex', alignItems: 'center' }} />
                  </Form.Item>
                </Col>
              </Row>

              <Row gutter={24}>
                <Col span={12}>
                  <Form.Item
                    name="pending_subject_max_encounters"
                    label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Encuentros de Materia Pendiente</Text>}
                    tooltip="Cantidad máxima de encuentros de Materia Pendiente en el año escolar (por defecto 4)"
                    rules={[{ required: true }]}
                  >
                    <InputNumber min={1} max={12} style={{ width: '100%', height: 44, display: 'flex', alignItems: 'center' }} />
                  </Form.Item>
                  <Form.Item
                    name="grade_edit_grace_hours"
                    label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Tiempo de holgura para edición de notas (horas)</Text>}
                    tooltip="Horas que tiene el profesor para modificar libremente una nota después de colocarla. Al expirar, el profesor debe solicitar permiso a Control de Estudios. Ej: 24 = 24 horas, 0.5 = 30 minutos, 0.016 ≈ 1 minuto."
                    rules={[{ required: true, message: 'Requerido' }]}
                  >
                    <InputNumber min={0} max={720} step={0.001} precision={3} style={{ width: '100%', height: 44, display: 'flex', alignItems: 'center' }} addonAfter="hrs" />
                  </Form.Item>
                  <Form.Item
                    name="report_card_solvency_month"
                    label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Solvencia para ver boletines (representantes)</Text>}
                    tooltip="Mes hasta el cual el estudiante debe estar solvente (matrícula, gastos administrativos y mensualidades) para que su representante pueda ver el boletín en el portal. Sin restricción: siempre pueden verlo."
                  >
                    <Select
                      style={{ width: '100%' }}
                      size="large"
                      options={[
                        { value: '', label: 'Sin restricción' },
                        ...[['Sep', 'Septiembre'], ['Oct', 'Octubre'], ['Nov', 'Noviembre'], ['Dec', 'Diciembre'], ['Jan', 'Enero'], ['Feb', 'Febrero'],
                          ['Mar', 'Marzo'], ['Apr', 'Abril'], ['May', 'Mayo'], ['Jun', 'Junio'], ['Jul', 'Julio'], ['Aug', 'Agosto']]
                          .map(([value, label]) => ({ value, label: `Solvente hasta ${label}` })),
                      ]}
                    />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item
                    name="max_failed_subjects"
                    label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Máximo de Materias Reprobadas</Text>}
                    tooltip="Cantidad máxima de materias que un estudiante puede reprobar y aún pasar de año con materias pendientes. Si reprueba más, repite el grado."
                    rules={[{ required: true }]}
                  >
                    <InputNumber min={1} max={20} style={{ width: '100%', height: 44, display: 'flex', alignItems: 'center' }} />
                  </Form.Item>
                </Col>
              </Row>

              {/*
                "Bloqueo Inteligente" (grade_lock_mode) — UI hidden on purpose.
                The field stays registered so the stored setting round-trips
                unchanged on save. The backend feature it was meant to drive
                (auto-lock grade entry outside Term.openDate/closeDate) is not
                implemented; see comments in Term.ts / evaluationController.ts.
              */}
              <Form.Item name="grade_lock_mode" valuePropName="checked" hidden>
                <Switch />
              </Form.Item>

              <div style={{
                background: '#fff7e6',
                padding: '20px',
                borderRadius: 16,
                marginTop: 8,
                marginBottom: 24,
                border: '1px dashed #ffe7ba'
              }}>
                <LetterGradeSlider
                  value={letterGrades}
                  onChange={setLetterGrades}
                  maxGrade={form.getFieldValue('max_grade') || 20}
                />
              </div>

              <div style={{
                background: '#f0f5ff',
                padding: '20px',
                borderRadius: 16,
                marginTop: 8,
                marginBottom: 24,
                border: '1px dashed #adc6ff'
              }}>
                <Text style={{ display: 'block', fontWeight: 700, fontSize: 14, marginBottom: 16, color: '#1d39c4' }}>
                  Configuración de Remedial
                </Text>
                <Row gutter={16}>
                  <Col span={12}>
                    <Form.Item
                      name="remedial_min_grade"
                      label={<Text style={{ fontWeight: 600, fontSize: 12 }}>Nota Mínima para Remedial</Text>}
                      tooltip="Nota desde la cual un estudiante es candidato a remedial"
                    >
                      <InputNumber min={0} max={20} style={{ width: '100%', height: 40 }} />
                    </Form.Item>
                  </Col>
                  <Col span={12}>
                    <Form.Item
                      name="remedial_max_grade"
                      label={<Text style={{ fontWeight: 600, fontSize: 12 }}>Nota Máxima para Remedial</Text>}
                      tooltip="Nota hasta la cual un estudiante es candidato a remedial"
                    >
                      <InputNumber min={0} max={20} style={{ width: '100%', height: 40 }} />
                    </Form.Item>
                  </Col>
                </Row>
                <Form.Item
                  name="remedial_failure_percentage"
                  label={<Text style={{ fontWeight: 600, fontSize: 12 }}>% de Reprobados en la Sección para Remedial</Text>}
                  tooltip="Porcentaje mínimo de estudiantes reprobados en la sección para activar remedial"
                  rules={[{ required: true, message: 'Requerido' }]}
                >
                  <InputNumber min={0} max={100} style={{ width: '100%', height: 40 }} addonAfter="%" />
                </Form.Item>
              </div>

              <Button
                type="primary"
                htmlType="submit"
                loading={saving}
                icon={<SaveOutlined />}
                block
                size="large"
                style={{
                  height: 52,
                  borderRadius: 14,
                  fontWeight: 800,
                  fontSize: 16,
                  background: '#001529',
                  border: 'none',
                  boxShadow: '0 8px 20px rgba(0,21,41,0.2)'
                }}
              >
                Aplicar Cambios Globales
              </Button>
            </Form>
          </Card>
        </Col>

        {/* Terms Column */}
        <Col xs={24} lg={15}>
          <Card
            className="premium-card animate-card delay-2"
            styles={{ body: { padding: 0 } }}
            title={
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 12px' }}>
                <Space direction="vertical" size={2}>
                  <Text style={{ fontSize: 11, color: '#8c8c8c', textTransform: 'uppercase', fontWeight: 800, letterSpacing: 1 }}>Cronograma Académico</Text>
                  <Title level={4} style={{ margin: 0, fontWeight: 800 }}>Gestión de Lapsos</Title>
                </Space>
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={handleAddTerm}
                  disabled={!activePeriod}
                  style={{
                    borderRadius: 12,
                    fontWeight: 700,
                    height: 44,
                    padding: '0 24px',
                    background: 'linear-gradient(135deg, #1890ff 0%, #096dd9 100%)',
                    border: 'none'
                  }}
                >
                  Nuevo Lapso
                </Button>
              </div>
            }
          >
            {!activePeriod ? (
              <div style={{ padding: '60px 40px', textAlign: 'center' }}>
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    <Space direction="vertical">
                      <Text strong style={{ fontSize: 16 }}>No hay Periodo Escolar Activo</Text>
                      <Text type="secondary">Debe activar un periodo para poder gestionar sus términos académicos.</Text>
                    </Space>
                  }
                />
              </div>
            ) : (
              <>
                <Table
                  columns={termColumns}
                  dataSource={terms}
                  rowKey="id"
                  pagination={false}
                  className="premium-table"
                  style={{ padding: '4px' }}
                />
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 12, padding: '12px 16px', borderTop: '1px solid #f0f0f0' }}>
                  <Tooltip title="Al marcar todos los consejos de curso del lapso activo como completados, el lapso activo pasará automáticamente al siguiente.">
                    <Text style={{ fontSize: 13, color: '#595959' }}>Transición automática al completar consejos</Text>
                  </Tooltip>
                  <Switch checked={autoTransition} onChange={handleToggleAutoTransition} size="small" />
                </div>
              </>
            )}
          </Card>

          {activePeriod && (
            <Alert
              message={<Text style={{ fontWeight: 700 }}>Periodo en Curso: {activePeriod.name}</Text>}
              description={<Text style={{ fontSize: 12 }}>Las configuraciones realizadas impactarán únicamente a las evaluaciones registradas dentro de este periodo escolar.</Text>}
              type="info"
              showIcon
              style={{ marginTop: 24, borderRadius: 16, border: 'none', background: '#e6f7ff' }}
              icon={<DashboardOutlined />}
            />
          )}
        </Col>
      </Row>
            ),
          },
          {
            key: 'evaluacion',
            label: 'Listas',
            children: (
              <>
              <Row gutter={[32, 32]} style={{ marginTop: 32 }}>
        <Col xs={24} lg={12}>
          <Card
            className="premium-card animate-card"
            styles={{ body: { padding: 0 } }}
            title={
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 12px' }}>
                <Space>
                  <Text style={{ fontWeight: 800, fontSize: 16 }}>Estrategias de Evaluación</Text>
                  <Tooltip title={sortEstrategia === 'asc' ? 'Orden ascendente' : 'Orden descendente'}>
                    <Button
                      type="text"
                      icon={sortEstrategia === 'asc' ? <SortAscendingOutlined /> : <SortDescendingOutlined />}
                      onClick={() => setSortEstrategia(prev => prev === 'asc' ? 'desc' : 'asc')}
                      style={{ padding: '4px 8px' }}
                    />
                  </Tooltip>
                </Space>
                <Space>
                  {selectedEstrategiaKeys.length >= 2 && (
                    <Button icon={<MergeOutlined />} onClick={() => handleOpenMerge('estrategia', selectedEstrategiaKeys)} style={{ borderRadius: 12, fontWeight: 700, height: 40 }}>
                      Fusionar ({selectedEstrategiaKeys.length})
                    </Button>
                  )}
                  <Button type="primary" icon={<PlusOutlined />} onClick={() => handleAddCatalog('estrategia')} style={{ borderRadius: 12, fontWeight: 700, height: 40 }}>
                    Nueva Estrategia
                  </Button>
                </Space>
              </div>
            }
          >
            <Table
              dataSource={[...catalogs.filter(c => c.type === 'estrategia')].sort((a, b) => sortEstrategia === 'asc' ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name))}
              rowKey="id"
              pagination={false}
              className="premium-table"
              style={{ padding: '4px' }}
              rowSelection={{
                selectedRowKeys: selectedEstrategiaKeys,
                onChange: setSelectedEstrategiaKeys,
              }}
              columns={[
                { title: 'Nombre', dataIndex: 'name', key: 'name', render: (t: string) => <Text style={{ fontWeight: 600 }}>{t}</Text> },
                { title: 'Acciones', key: 'actions', align: 'right' as const, width: 120, render: (_: any, r: CatalogItem) => (
                  <Space>
                    <Tooltip title="Editar"><Button type="text" icon={<EditOutlined style={{ color: '#1890ff' }} />} onClick={() => handleEditCatalog(r)} /></Tooltip>
                    <Popconfirm title="¿Eliminar?" onConfirm={() => handleDeleteCatalog(r.id)} okText="Sí" cancelText="No" okButtonProps={{ danger: true }}>
                      <Button type="text" danger icon={<DeleteOutlined />} />
                    </Popconfirm>
                  </Space>
                )},
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card
            className="premium-card animate-card"
            styles={{ body: { padding: 0 } }}
            title={
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 12px' }}>
                <Space>
                  <Text style={{ fontWeight: 800, fontSize: 16 }}>Técnicas de Evaluación</Text>
                  <Tooltip title={sortTecnica === 'asc' ? 'Orden ascendente' : 'Orden descendente'}>
                    <Button
                      type="text"
                      icon={sortTecnica === 'asc' ? <SortAscendingOutlined /> : <SortDescendingOutlined />}
                      onClick={() => setSortTecnica(prev => prev === 'asc' ? 'desc' : 'asc')}
                      style={{ padding: '4px 8px' }}
                    />
                  </Tooltip>
                </Space>
                <Space>
                  {selectedTecnicaKeys.length >= 2 && (
                    <Button icon={<MergeOutlined />} onClick={() => handleOpenMerge('tecnica', selectedTecnicaKeys)} style={{ borderRadius: 12, fontWeight: 700, height: 40 }}>
                      Fusionar ({selectedTecnicaKeys.length})
                    </Button>
                  )}
                  <Button type="primary" icon={<PlusOutlined />} onClick={() => handleAddCatalog('tecnica')} style={{ borderRadius: 12, fontWeight: 700, height: 40 }}>
                    Nueva Técnica
                  </Button>
                </Space>
              </div>
            }
          >
            <Table
              dataSource={[...catalogs.filter(c => c.type === 'tecnica')].sort((a, b) => sortTecnica === 'asc' ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name))}
              rowKey="id"
              pagination={false}
              className="premium-table"
              style={{ padding: '4px' }}
              rowSelection={{
                selectedRowKeys: selectedTecnicaKeys,
                onChange: setSelectedTecnicaKeys,
              }}
              columns={[
                { title: 'Nombre', dataIndex: 'name', key: 'name', render: (t: string) => <Text style={{ fontWeight: 600 }}>{t}</Text> },
                { title: 'Acciones', key: 'actions', align: 'right' as const, width: 120, render: (_: any, r: CatalogItem) => (
                  <Space>
                    <Tooltip title="Editar"><Button type="text" icon={<EditOutlined style={{ color: '#1890ff' }} />} onClick={() => handleEditCatalog(r)} /></Tooltip>
                    <Popconfirm title="¿Eliminar?" onConfirm={() => handleDeleteCatalog(r.id)} okText="Sí" cancelText="No" okButtonProps={{ danger: true }}>
                      <Button type="text" danger icon={<DeleteOutlined />} />
                    </Popconfirm>
                  </Space>
                )},
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card
            className="premium-card animate-card"
            styles={{ body: { padding: 0 } }}
            title={
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 12px' }}>
                <Space>
                  <Text style={{ fontWeight: 800, fontSize: 16 }}>Instrumentos de Evaluación</Text>
                  <Tooltip title={sortInstrumento === 'asc' ? 'Orden ascendente' : 'Orden descendente'}>
                    <Button
                      type="text"
                      icon={sortInstrumento === 'asc' ? <SortAscendingOutlined /> : <SortDescendingOutlined />}
                      onClick={() => setSortInstrumento(prev => prev === 'asc' ? 'desc' : 'asc')}
                      style={{ padding: '4px 8px' }}
                    />
                  </Tooltip>
                </Space>
                <Space>
                  {selectedInstrumentoKeys.length >= 2 && (
                    <Button icon={<MergeOutlined />} onClick={() => handleOpenMerge('instrumento', selectedInstrumentoKeys)} style={{ borderRadius: 12, fontWeight: 700, height: 40 }}>
                      Fusionar ({selectedInstrumentoKeys.length})
                    </Button>
                  )}
                  <Button type="primary" icon={<PlusOutlined />} onClick={() => handleAddCatalog('instrumento')} style={{ borderRadius: 12, fontWeight: 700, height: 40 }}>
                    Nuevo Instrumento
                  </Button>
                </Space>
              </div>
            }
          >
            <Table
              dataSource={[...catalogs.filter(c => c.type === 'instrumento')].sort((a, b) => sortInstrumento === 'asc' ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name))}
              rowKey="id"
              pagination={false}
              className="premium-table"
              style={{ padding: '4px' }}
              rowSelection={{
                selectedRowKeys: selectedInstrumentoKeys,
                onChange: setSelectedInstrumentoKeys,
              }}
              columns={[
                { title: 'Nombre', dataIndex: 'name', key: 'name', render: (t: string) => <Text style={{ fontWeight: 600 }}>{t}</Text> },
                { title: 'Acciones', key: 'actions', align: 'right' as const, width: 120, render: (_: any, r: CatalogItem) => (
                  <Space>
                    <Tooltip title="Editar"><Button type="text" icon={<EditOutlined style={{ color: '#1890ff' }} />} onClick={() => handleEditCatalog(r)} /></Tooltip>
                    <Popconfirm title="¿Eliminar?" onConfirm={() => handleDeleteCatalog(r.id)} okText="Sí" cancelText="No" okButtonProps={{ danger: true }}>
                      <Button type="text" danger icon={<DeleteOutlined />} />
                    </Popconfirm>
                  </Space>
                )},
              ]}
            />
          </Card>
        </Col>
      </Row>
      <div style={{ marginTop: 32 }}>
        <SchoolManagement />
      </div>
              </>
            ),
          },
          {
            key: 'academico',
            label: 'Académico',
            children: <AcademicManagement />,
          },
          {
            key: 'horarios',
            label: 'Horarios',
            children: (
              <Row gutter={[32, 32]} style={{ marginTop: 32 }}>
                <Col xs={24} lg={12}>
                  <Card
                    className="premium-card animate-card"
                    styles={{ body: { padding: 0 } }}
                  >
                    <div className="settings-header">
                      <ClockCircleOutlined style={{ color: '#bae7ff', fontSize: 18 }} />
                      <Title level={5} style={{ color: '#fff', margin: 0, fontWeight: 700 }}>Configuración de Horarios</Title>
                    </div>
                    <Form
                      form={scheduleForm}
                      layout="vertical"
                      onFinish={onSaveSchedule}
                      style={{ padding: '28px' }}
                      requiredMark={false}
                    >
                      <Alert
                        message="Hora académica"
                        description="Define la duración en minutos de una hora académica (hora-clase). Se usa para calcular bloques y cargas horarias."
                        type="info"
                        showIcon
                        style={{ marginBottom: 20, borderRadius: 12, border: 'none', background: '#e6f7ff' }}
                      />
                      <Form.Item
                        name="academic_hour_minutes"
                        label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Duración de la hora académica (minutos)</Text>}
                        rules={[{ required: true, message: 'Ingrese la duración' }]}
                      >
                        <InputNumber min={1} max={120} style={{ width: '100%', height: 44, display: 'flex', alignItems: 'center' }} />
                      </Form.Item>

                      <Form.Item
                        name="min_academic_hours_per_block"
                        label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Mínimo de horas académicas por bloque</Text>}
                        tooltip="Cantidad mínima de horas académicas que debe tener un bloque de clase"
                        rules={[{ required: true, message: 'Ingrese el mínimo' }]}
                      >
                        <InputNumber min={1} max={10} style={{ width: '100%', height: 44, display: 'flex', alignItems: 'center' }} />
                      </Form.Item>

                      <Form.Item
                        name="avoid_last_morning_first_afternoon"
                        valuePropName="checked"
                        label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Evitar último bloque de la mañana + primero de la tarde</Text>}
                        tooltip="Si una sección tiene clase en el último bloque de la mañana, el primer bloque de la tarde se deja vacío para que los estudiantes tengan tiempo de ir a comer a casa."
                      >
                        <Switch checkedChildren="Sí" unCheckedChildren="No" />
                      </Form.Item>

                      <Form.Item
                        name="default_weekly_blocks_per_subject"
                        label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Bloques semanales por materia (por defecto)</Text>}
                        tooltip="Cantidad por defecto de bloques semanales que una materia tiene en un grado. Las horas semanales = bloques × horas académicas por bloque."
                        rules={[{ required: true, message: 'Ingrese el valor' }]}
                      >
                        <InputNumber min={1} max={20} style={{ width: '100%', height: 44, display: 'flex', alignItems: 'center' }} />
                      </Form.Item>

                      <Form.Item
                        name="available_classrooms"
                        label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Aulas disponibles</Text>}
                        tooltip="Cantidad total de aulas de la institución. Se usa para distribuir las secciones entre aulas al generar horarios."
                      >
                        <InputNumber min={1} max={200} placeholder="Ej: 12" style={{ width: '100%', height: 44, display: 'flex', alignItems: 'center' }} />
                      </Form.Item>

                      <Divider style={{ margin: '24px 0' }} />

                      <Alert
                        message="Turnos"
                        description="Indica la hora de inicio de cada turno. Se usa para generar y validar horarios."
                        type="info"
                        showIcon
                        style={{ marginBottom: 20, borderRadius: 12, border: 'none', background: '#f6ffed' }}
                      />
                      <Row gutter={16}>
                        <Col span={12}>
                          <Form.Item
                            name="morning_start_time"
                            label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Inicio turno Mañana</Text>}
                            rules={[{ required: true, message: 'Ingrese la hora' }]}
                          >
                            <TimePicker format={timeFormat === '12' ? 'h:mm A' : 'HH:mm'} style={{ width: '100%', height: 44 }} minuteStep={5} />
                          </Form.Item>
                        </Col>
                        <Col span={12}>
                          <Form.Item
                            name="afternoon_start_time"
                            label={<Text style={{ fontWeight: 700, fontSize: 13 }}>Inicio turno Tarde</Text>}
                            rules={[{ required: true, message: 'Ingrese la hora' }]}
                          >
                            <TimePicker format={timeFormat === '12' ? 'h:mm A' : 'HH:mm'} style={{ width: '100%', height: 44 }} minuteStep={5} />
                          </Form.Item>
                        </Col>
                      </Row>

                      <Divider style={{ margin: '16px 0' }} />

                      <Alert
                        message="Bloques y recesos por turno"
                        description="Define cuántos bloques hay antes y después del receso, y la duración de cada uno. Si no hay receso, pon 0 en los minutos del receso."
                        type="info"
                        showIcon
                        style={{ marginBottom: 20, borderRadius: 12, border: 'none', background: '#f6ffed' }}
                      />

                      {/* Morning blocks */}
                      <div style={{ background: '#f0f9ff', borderRadius: 16, padding: 20, marginBottom: 16, border: '1px solid #bae7ff' }}>
                        <Text style={{ fontWeight: 800, fontSize: 14, color: '#0050b3', display: 'block', marginBottom: 12 }}>Turno Mañana</Text>
                        <Row gutter={12}>
                          <Col span={12}>
                            <Form.Item
                              name="morning_blocks_before_recess"
                              label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Bloques antes del receso</Text>}
                              rules={[{ required: true }]}
                            >
                              <InputNumber min={0} max={10} style={{ width: '100%', height: 40 }} />
                            </Form.Item>
                          </Col>
                          <Col span={12}>
                            <Form.Item
                              name="morning_block_minutes_before"
                              label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Minutos por bloque</Text>}
                              rules={[{ required: true }]}
                            >
                              <InputNumber min={1} max={120} style={{ width: '100%', height: 40 }} />
                            </Form.Item>
                          </Col>
                        </Row>
                        <Row gutter={12}>
                          <Col span={12}>
                            <Form.Item
                              name="morning_recess_minutes"
                              label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Receso (min) — 0 si no hay</Text>}
                            >
                              <InputNumber min={0} max={60} style={{ width: '100%', height: 40 }} />
                            </Form.Item>
                          </Col>
                        </Row>
                        <Row gutter={12}>
                          <Col span={12}>
                            <Form.Item
                              name="morning_blocks_after_recess"
                              label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Bloques después del receso</Text>}
                            >
                              <InputNumber min={0} max={10} style={{ width: '100%', height: 40 }} />
                            </Form.Item>
                          </Col>
                          <Col span={12}>
                            <Form.Item
                              name="morning_block_minutes_after"
                              label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Minutos por bloque</Text>}
                            >
                              <InputNumber min={1} max={120} style={{ width: '100%', height: 40 }} />
                            </Form.Item>
                          </Col>
                        </Row>
                      </div>

                      {/* Afternoon blocks */}
                      <div style={{ background: '#fff7e6', borderRadius: 16, padding: 20, marginBottom: 16, border: '1px solid #ffd591' }}>
                        <Text style={{ fontWeight: 800, fontSize: 14, color: '#ad6800', display: 'block', marginBottom: 12 }}>Turno Tarde</Text>
                        <Row gutter={12}>
                          <Col span={12}>
                            <Form.Item
                              name="afternoon_blocks_before_recess"
                              label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Bloques antes del receso</Text>}
                              rules={[{ required: true }]}
                            >
                              <InputNumber min={0} max={10} style={{ width: '100%', height: 40 }} />
                            </Form.Item>
                          </Col>
                          <Col span={12}>
                            <Form.Item
                              name="afternoon_block_minutes_before"
                              label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Minutos por bloque</Text>}
                              rules={[{ required: true }]}
                            >
                              <InputNumber min={1} max={120} style={{ width: '100%', height: 40 }} />
                            </Form.Item>
                          </Col>
                        </Row>
                        <Row gutter={12}>
                          <Col span={12}>
                            <Form.Item
                              name="afternoon_recess_minutes"
                              label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Receso (min) — 0 si no hay</Text>}
                            >
                              <InputNumber min={0} max={60} style={{ width: '100%', height: 40 }} />
                            </Form.Item>
                          </Col>
                        </Row>
                        <Row gutter={12}>
                          <Col span={12}>
                            <Form.Item
                              name="afternoon_blocks_after_recess"
                              label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Bloques después del receso</Text>}
                            >
                              <InputNumber min={0} max={10} style={{ width: '100%', height: 40 }} />
                            </Form.Item>
                          </Col>
                          <Col span={12}>
                            <Form.Item
                              name="afternoon_block_minutes_after"
                              label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Minutos por bloque</Text>}
                            >
                              <InputNumber min={1} max={120} style={{ width: '100%', height: 40 }} />
                            </Form.Item>
                          </Col>
                        </Row>
                      </div>

                      <Form.Item shouldUpdate noStyle>
                        {() => {
                          const fmt = timeFormat === '12' ? 'h:mm A' : 'HH:mm';
                          const calcEndTime = (
                            startVal: any,
                            blocksBefore: number,
                            minBefore: number,
                            recess: number,
                            blocksAfter: number,
                            minAfter: number,
                          ): string => {
                            if (!startVal) return '—';
                            let base = dayjs(startVal);
                            if (blocksBefore > 0) base = base.add(blocksBefore * minBefore, 'minute');
                            if (recess > 0) base = base.add(recess, 'minute');
                            if (blocksAfter > 0) base = base.add(blocksAfter * minAfter, 'minute');
                            return base.format(fmt);
                          };

                          const mStart = scheduleForm.getFieldValue('morning_start_time');
                          const aStart = scheduleForm.getFieldValue('afternoon_start_time');

                          const mEnd = calcEndTime(
                            mStart,
                            scheduleForm.getFieldValue('morning_blocks_before_recess') || 0,
                            scheduleForm.getFieldValue('morning_block_minutes_before') || 0,
                            scheduleForm.getFieldValue('morning_recess_minutes') || 0,
                            scheduleForm.getFieldValue('morning_blocks_after_recess') || 0,
                            scheduleForm.getFieldValue('morning_block_minutes_after') || 0,
                          );

                          const aEnd = calcEndTime(
                            aStart,
                            scheduleForm.getFieldValue('afternoon_blocks_before_recess') || 0,
                            scheduleForm.getFieldValue('afternoon_block_minutes_before') || 0,
                            scheduleForm.getFieldValue('afternoon_recess_minutes') || 0,
                            scheduleForm.getFieldValue('afternoon_blocks_after_recess') || 0,
                            scheduleForm.getFieldValue('afternoon_block_minutes_after') || 0,
                          );

                          return (
                            <Row gutter={16} style={{ marginBottom: 8 }}>
                              <Col span={12}>
                                <div style={{ background: '#e6f7ff', padding: '12px 16px', borderRadius: 12, border: '1px solid #91d5ff' }}>
                                  <Text style={{ fontSize: 12, color: '#0050b3', display: 'block' }}>Salida Mañana (calculada)</Text>
                                  <Text style={{ fontSize: 18, fontWeight: 800, color: '#0050b3' }}>{mEnd}</Text>
                                </div>
                              </Col>
                              <Col span={12}>
                                <div style={{ background: '#fffbe6', padding: '12px 16px', borderRadius: 12, border: '1px solid #ffe58f' }}>
                                  <Text style={{ fontSize: 12, color: '#ad6800', display: 'block' }}>Salida Tarde (calculada)</Text>
                                  <Text style={{ fontSize: 18, fontWeight: 800, color: '#ad6800' }}>{aEnd}</Text>
                                </div>
                              </Col>
                            </Row>
                          );
                        }}
                      </Form.Item>

                      <Divider style={{ margin: '16px 0' }} />

                      <Collapse
                        ghost
                        items={[
                          {
                            key: 'solver-advanced',
                            label: <Text style={{ fontWeight: 700, fontSize: 13, color: '#595959' }}>Ajustes avanzados del generador de horarios</Text>,
                            children: (
                              <>
                                <Alert
                                  message="Pesos del generador"
                                  description="Valores más altos hacen que el generador priorice más esa preferencia. Los valores por defecto están calibrados; ajústelos solo si el resultado no es el esperado."
                                  type="warning"
                                  showIcon
                                  style={{ marginBottom: 16, borderRadius: 12, border: 'none', background: '#fffbe6' }}
                                />
                                <Row gutter={12}>
                                  <Col span={12}>
                                    <Form.Item
                                      name="day_compactness_weight"
                                      label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Peso: días compactos</Text>}
                                      tooltip="Penalización por cada tramo separado dentro del día de una sección (evita venir solo a la mañana y volver a la tarde)"
                                    >
                                      <InputNumber min={0} max={10000} style={{ width: '100%', height: 40 }} />
                                    </Form.Item>
                                  </Col>
                                  <Col span={12}>
                                    <Form.Item
                                      name="thin_day_weight"
                                      label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Peso: días casi vacíos</Text>}
                                      tooltip="Penalización por bloque faltante al mínimo de bloques por día configurado en el modal de excepciones"
                                    >
                                      <InputNumber min={0} max={10000} style={{ width: '100%', height: 40 }} />
                                    </Form.Item>
                                  </Col>
                                </Row>
                                <Row gutter={12}>
                                  <Col span={12}>
                                    <Form.Item
                                      name="heavy_back_to_back_weight"
                                      label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Peso: pesadas seguidas</Text>}
                                      tooltip="Penalización cuando dos materias marcadas como pesadas quedan en bloques adyacentes del mismo turno"
                                    >
                                      <InputNumber min={0} max={10000} style={{ width: '100%', height: 40 }} />
                                    </Form.Item>
                                  </Col>
                                  <Col span={12}>
                                    <Form.Item
                                      name="heavy_late_block_weight"
                                      label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Peso: pesada en bloque tardío</Text>}
                                      tooltip="Penalización cuando una materia pesada cae en los últimos bloques del turno"
                                    >
                                      <InputNumber min={0} max={10000} style={{ width: '100%', height: 40 }} />
                                    </Form.Item>
                                  </Col>
                                </Row>
                                <Row gutter={12}>
                                  <Col span={12}>
                                    <Form.Item
                                      name="heavy_avoid_last_n_morning"
                                      label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Últimos N bloques (mañana)</Text>}
                                      tooltip="Cuántos bloques finales de la mañana se consideran tardíos para materias pesadas"
                                    >
                                      <InputNumber min={0} max={10} style={{ width: '100%', height: 40 }} />
                                    </Form.Item>
                                  </Col>
                                  <Col span={12}>
                                    <Form.Item
                                      name="heavy_avoid_last_n_afternoon"
                                      label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Últimos N bloques (tarde)</Text>}
                                      tooltip="Cuántos bloques finales de la tarde se consideran tardíos para materias pesadas"
                                    >
                                      <InputNumber min={0} max={10} style={{ width: '100%', height: 40 }} />
                                    </Form.Item>
                                  </Col>
                                </Row>
                                <Row gutter={12}>
                                  <Col span={12}>
                                    <Form.Item
                                      name="heavy_position_weight"
                                      label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Gradiente: pesada temprano</Text>}
                                      tooltip="Penalización por cada posición hacia el final del turno para materias pesadas — mientras más pesada, más temprano en el turno"
                                    >
                                      <InputNumber min={0} max={10000} style={{ width: '100%', height: 40 }} />
                                    </Form.Item>
                                  </Col>
                                  <Col span={12}>
                                    <Form.Item
                                      name="light_position_bonus"
                                      label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Gradiente: bono ligera al final</Text>}
                                      tooltip="Bonificación por cada posición hacia el final del turno para materias ligeras — empuja a las pesadas hacia bloques tempranos por competencia"
                                    >
                                      <InputNumber min={0} max={10000} style={{ width: '100%', height: 40 }} />
                                    </Form.Item>
                                  </Col>
                                </Row>
                                <Row gutter={12}>
                                  <Col span={12}>
                                    <Form.Item
                                      name="same_day_subject_weight"
                                      label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Peso: misma materia 2 veces al día</Text>}
                                      tooltip="Penalización por ver la misma materia dos veces en un día (salvo corridas consecutivas, que cuentan como una sola sesión). Mantener por debajo de 1000 para que duplicar siga siendo mejor que dejar horas sin colocar."
                                    >
                                      <InputNumber min={0} max={10000} style={{ width: '100%', height: 40 }} />
                                    </Form.Item>
                                  </Col>
                                  <Col span={12}>
                                    <Form.Item
                                      name="short_visit_weight"
                                      label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Peso: visita de 1 solo bloque</Text>}
                                      tooltip="Penalización por cada tramo del día con menos bloques que el mínimo consolidado — evita que el salón venga a 1 solo bloque en la mañana y regrese en la tarde"
                                    >
                                      <InputNumber min={0} max={10000} style={{ width: '100%', height: 40 }} />
                                    </Form.Item>
                                  </Col>
                                  <Col span={12}>
                                    <Form.Item
                                      name="forced_slot_default_weight"
                                      label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Peso: bloque forzado</Text>}
                                      tooltip="Prioridad de las materias marcadas como 'Forzar bloque' en las excepciones (inicio de mañana / fin de tarde). Un valor alto las hace casi obligatorias."
                                    >
                                      <InputNumber min={0} max={100000} style={{ width: '100%', height: 40 }} />
                                    </Form.Item>
                                  </Col>
                                  <Col span={12}>
                                    <Form.Item
                                      name="end_of_run_weight"
                                      label={<Text style={{ fontSize: 12, fontWeight: 600 }}>Peso: última del turno</Text>}
                                      tooltip="Penalización por cada bloque ocupado después de una materia marcada como 'Última del turno: Preferida' en las excepciones. No aplica al modo Obligatoria (que es prohibición absoluta)."
                                    >
                                      <InputNumber min={0} max={10000} style={{ width: '100%', height: 40 }} />
                                    </Form.Item>
                                  </Col>
                                </Row>
                              </>
                            ),
                          },
                        ]}
                      />

                      <Button
                        type="primary"
                        htmlType="submit"
                        icon={<SaveOutlined />}
                        loading={savingSchedule}
                        size="large"
                        style={{ width: '100%', borderRadius: 12, marginTop: 8 }}
                      >
                        Guardar configuración de horarios
                      </Button>
                    </Form>
                  </Card>
                </Col>
              </Row>
            ),
          },
        ]}
      />

      {/* Catalog Modal */}
      <Modal
        rootClassName="ce-responsive-modal"
        title={catalogModal.editing ? 'Editar' : 'Agregar'}
        open={catalogModal.open}
        onCancel={() => setCatalogModal(prev => ({ ...prev, open: false }))}
        onOk={handleSaveCatalog}
        confirmLoading={catalogSubmitting}
        okText="Guardar"
        cancelText="Cancelar"
        centered
        width={400}
      >
        <Form layout="vertical" style={{ marginTop: 16 }}>
          <Form.Item label={catalogModal.type === 'tecnica' ? 'Técnica' : catalogModal.type === 'instrumento' ? 'Instrumento' : 'Estrategia'} required>
            <Input
              value={catalogModal.name}
              onChange={e => setCatalogModal(prev => ({ ...prev, name: e.target.value }))}
              placeholder="Ingrese el nombre..."
              maxLength={100}
              autoFocus
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* Merge Modal */}
      <Modal
        rootClassName="ce-responsive-modal"
        title="Fusionar registros"
        open={mergeModal.open}
        onCancel={() => setMergeModal(prev => ({ ...prev, open: false }))}
        onOk={handleMergeConfirm}
        confirmLoading={mergeSubmitting}
        okText="Fusionar"
        cancelText="Cancelar"
        centered
        width={450}
      >
        <div style={{ marginTop: 16 }}>
          <Text type="secondary" style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>
            Se creará un nuevo registro con el nombre indicado y todos los planes de evaluación que referencian los registros seleccionados apuntarán al nuevo. Los registros antiguos se eliminarán.
          </Text>
          <Text style={{ fontWeight: 700, display: 'block', marginBottom: 8 }}>Registros a fusionar:</Text>
          <div style={{ marginBottom: 16 }}>
            {mergeModal.names.map((n, i) => (
              <Tag key={i} style={{ marginBottom: 4 }}>{n}</Tag>
            ))}
          </div>
          <Form layout="vertical">
            <Form.Item label="Nuevo nombre" required>
              <Input
                value={mergeModal.newName}
                onChange={e => setMergeModal(prev => ({ ...prev, newName: e.target.value }))}
                placeholder="Ingrese el nombre unificado..."
                maxLength={100}
                autoFocus
              />
            </Form.Item>
          </Form>
        </div>
      </Modal>

      {/* Modal Rediseño */}
      <Modal
        rootClassName="ce-responsive-modal"
        title={null}
        open={showTermModal}
        onCancel={() => setShowTermModal(false)}
        footer={null}
        destroyOnClose
        centered
        width={500}
        styles={{ body: { padding: 0, borderRadius: 24, overflow: 'hidden' } }}
      >
        <div style={{ borderRadius: 24, overflow: 'hidden' }}>
          <div style={{
            padding: '24px 32px',
            background: 'linear-gradient(135deg, #001529 0%, #003a8c 100%)',
            color: '#fff'
          }}>
            <Space size="middle">
              <div style={{ width: 44, height: 44, borderRadius: 12, background: 'rgba(255,255,255,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <CalendarOutlined style={{ fontSize: 22 }} />
              </div>
              <div>
                <Title level={4} style={{ color: '#fff', margin: 0, fontWeight: 800 }}>{editingTerm ? 'Ajustar Lapso' : 'Registrar Nuevo Lapso'}</Title>
                <Text style={{ color: 'rgba(255,255,255,0.6)', fontSize: 12, textTransform: 'uppercase', letterSpacing: 1, fontWeight: 600 }}>Término Académico</Text>
              </div>
            </Space>
          </div>

          <Form
            form={termForm}
            layout="vertical"
            onFinish={handleSaveTerm}
            requiredMark={false}
            style={{ padding: '32px' }}
          >
            <Form.Item
              name="name"
              label={<Text style={{ fontWeight: 700 }}>Nombre / Identificación</Text>}
              rules={[{ required: true, message: 'Ingrese un nombre identificador' }]}
            >
              <Input placeholder="Ej: Primer Lapso o Primer Momento" size="large" />
            </Form.Item>

            <div style={{
              background: '#fff7e6',
              padding: '16px 20px',
              borderRadius: 16,
              marginBottom: 24,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              border: '1px solid #ffe7ba'
            }}>
              <Space>
                <LockOutlined style={{ color: '#faad14' }} />
                <div>
                  <Text style={{ display: 'block', fontWeight: 700, color: '#874d00' }}>Bloquear Lapso</Text>
                  <Text style={{ fontSize: 11, color: '#d46b08' }}>Impide la modificación de calificaciones</Text>
                </div>
              </Space>
              <Form.Item name="isBlocked" valuePropName="checked" noStyle>
                <Switch className="custom-switch-warning" />
              </Form.Item>
            </div>

            <Row gutter={16}>
              <Col span={12}>
                <Form.Item name="openDate" label={<Text style={{ fontWeight: 700, fontSize: 12 }}>Fecha de Apertura</Text>}>
                  <DatePicker format="DD/MM/YYYY" style={{ width: '100%' }} size="large" placeholder="Desde" />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="closeDate" label={<Text style={{ fontWeight: 700, fontSize: 12 }}>Fecha de Cierre</Text>}>
                  <DatePicker format="DD/MM/YYYY" style={{ width: '100%' }} size="large" placeholder="Hasta" />
                </Form.Item>
              </Col>
            </Row>

            <div style={{ marginTop: 32, display: 'flex', justifyContent: 'flex-end', gap: 12 }}>
              <Button onClick={() => setShowTermModal(false)} size="large" style={{ borderRadius: 12, fontWeight: 700 }}>
                Cancelar
              </Button>
              <Button
                type="primary"
                htmlType="submit"
                loading={termSubmitting}
                size="large"
                style={{
                  borderRadius: 12,
                  fontWeight: 800,
                  padding: '0 32px',
                  background: '#001529',
                  border: 'none'
                }}
              >
                {editingTerm ? 'Guardar Cambios' : 'Crear Lapso'}
              </Button>
            </div>
          </Form>
        </div>
      </Modal>

      <TermSectionClosurePanel
        open={!!closurePanelTerm}
        onClose={() => setClosurePanelTerm(null)}
        term={closurePanelTerm}
        structure={structure}
      />
    </div>
  );
};

export default AcademicSettings;