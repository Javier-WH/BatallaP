import React, { useState } from 'react';
import {
  Form,
  Input,
  Button,
  DatePicker,
  Select,
  Radio,
  message,
  Card,
  Checkbox,
  Space,
  Tag,
  Row,
  Col
} from 'antd';
import { UserOutlined, AuditOutlined } from '@ant-design/icons';
import api from '@/services/api';
import WorkScheduleGrid from '@/components/shared/WorkScheduleGrid';
import type { WorkDay } from '@/components/shared/WorkScheduleGrid';
import type { AxiosError } from 'axios';
import type { Dayjs } from 'dayjs';

interface StaffFormValues {
  username?: string;
  password?: string;
  firstName: string;
  lastName: string;
  documentType: string;
  document: string;
  gender: string;
  birthdate: Dayjs;
  hireDate?: Dayjs | null;
  address: string;
  phone1: string;
  phone2?: string;
  email?: string;
  staffType?: string;
  position?: string;
}

const { Option } = Select;

const SECTION_STYLE: React.CSSProperties = {
  marginBottom: 24,
  padding: 24,
  background: '#fff',
  border: '1px solid #d9d9d9',
  borderRadius: 8
};

const SECTION_TITLE_STYLE: React.CSSProperties = {
  borderLeft: '4px solid #faad14',
  paddingLeft: 12,
  marginBottom: 24,
  fontSize: 18
};

const SUBTITLE_STYLE: React.CSSProperties = {
  color: '#1890ff',
  marginBottom: 16,
  borderBottom: '1px solid #f0f0f0',
  paddingBottom: 8,
  fontSize: 16
};

const ROLE_OPTIONS = [
  {
    value: 'Profesor',
    label: 'Profesor',
    icon: <UserOutlined />,
    color: 'green',
    description: 'Gestiona calificaciones, evaluaciones y planificación académica.'
  },
  {
    value: 'Control de Estudios',
    label: 'Control de Estudios',
    icon: <AuditOutlined />,
    color: 'purple',
    description: 'Administra inscripciones, documentos y procesos académicos.'
  }
];

const RegisterStaff: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
  const [workSchedule, setWorkSchedule] = useState<WorkDay[] | null>(null);
  const [form] = Form.useForm();

  const onFinish = async (values: StaffFormValues) => {
    // A system account is optional: payroll-only staff (workers, janitors…)
    // never logs in. With credentials, at least one role is required — an
    // account without roles cannot do anything.
    const wantsAccount = !!(values.username || values.password);
    if (wantsAccount) {
      if (!values.username || !values.password) {
        message.warning('Para crear la cuenta de acceso indique usuario y contraseña, o deje ambos vacíos');
        return;
      }
      if (selectedRoles.length === 0) {
        message.warning('Debe seleccionar al menos un rol para la cuenta de acceso');
        return;
      }
    }

    setLoading(true);
    try {
      const payload = {
        ...values,
        whatsapp: values.phone1,
        birthdate: values.birthdate.format('YYYY-MM-DD'),
        hireDate: values.hireDate ? values.hireDate.format('YYYY-MM-DD') : undefined,
        workSchedule: workSchedule || undefined,
        roles: wantsAccount ? selectedRoles : []
      };

      await api.post('/auth/register', payload);

      if (wantsAccount) {
        message.success(`${selectedRoles.join(' y ')} inscrito exitosamente`);
      } else {
        message.success('Personal inscrito exitosamente (sin cuenta de acceso)');
      }
      form.resetFields();
      setSelectedRoles([]);
      setWorkSchedule(null);
    } catch (error: unknown) {
      console.error(error);
      const axiosError = error as AxiosError<{ message?: string }>;
      message.error(axiosError.response?.data?.message || 'Error al inscribir usuario');
    } finally {
      setLoading(false);
    }
  };

  const handleRoleChange = (role: string, checked: boolean) => {
    if (checked) {
      setSelectedRoles([...selectedRoles, role]);
    } else {
      setSelectedRoles(selectedRoles.filter(r => r !== role));
    }
  };

  const getRoleLabel = () => {
    if (selectedRoles.length === 0) return 'Personal';
    return selectedRoles.join(' y ');
  };

  return (
    <div style={{ maxWidth: 900, margin: '0 auto', paddingBottom: 40 }}>
      <Card title="Inscripción de Personal">
        <Form
          form={form}
          layout="vertical"
          onFinish={onFinish}
          initialValues={{
            documentType: 'Venezolano',
            gender: 'M'
          }}
        >
          <div style={SECTION_STYLE}>
            <h3 style={SECTION_TITLE_STYLE}>Roles y Accesos</h3>
            <p style={{ color: '#595959', marginBottom: 24 }}>
              Seleccione los roles que tendrá el nuevo usuario. Puede asignar múltiples funciones si el personal
              necesita operar en distintos módulos.
            </p>
            <Row gutter={[16, 16]}>
              {ROLE_OPTIONS.map((role) => {
                const isSelected = selectedRoles.includes(role.value);
                return (
                  <Col span={12} key={role.value}>
                    <div
                      style={{
                        border: `1px solid ${isSelected ? '#1890ff' : '#f0f0f0'}`,
                        borderRadius: 8,
                        padding: 16,
                        height: '100%',
                        background: isSelected ? 'rgba(24, 144, 255, 0.04)' : '#fafafa'
                      }}
                    >
                      <Checkbox
                        checked={isSelected}
                        onChange={(e) => handleRoleChange(role.value, e.target.checked)}
                      >
                        <Space align="start">
                          {React.cloneElement(role.icon, {
                            style: { color: isSelected ? role.color : '#bfbfbf', fontSize: 20 }
                          })}
                          <div>
                            <div style={{ fontWeight: 600 }}>{role.label}</div>
                            <div style={{ color: '#8c8c8c', fontSize: 12 }}>{role.description}</div>
                          </div>
                        </Space>
                      </Checkbox>
                    </div>
                  </Col>
                );
              })}
            </Row>
            {selectedRoles.length === 0 && (
              <div style={{ marginTop: 12, color: '#8c8c8c', fontSize: 12 }}>
                Sin roles: la persona queda registrada solo como personal de nómina, sin acceso al sistema.
              </div>
            )}
          </div>

          <div style={SECTION_STYLE}>
            <h3 style={SECTION_TITLE_STYLE}>Datos del Personal</h3>

            <div style={{ marginBottom: 24 }}>
              <h4 style={SUBTITLE_STYLE}>Credenciales de Acceso</h4>
              <Row gutter={16}>
                <Col span={12}>
                  <Form.Item name="username" label="Usuario (opcional)">
                    <Input placeholder="Ej. jperez" />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item name="password" label="Contraseña (opcional)">
                    <Input.Password />
                  </Form.Item>
                </Col>
              </Row>
              <Row>
                <Col span={24}>
                  <div style={{ color: '#8c8c8c', fontSize: 12, marginTop: -12, marginBottom: 8 }}>
                    Deje ambos vacíos si la persona no necesita entrar al sistema (obreros, vigilancia, cocina…). Podrá crearle la cuenta después desde Editar Usuario.
                  </div>
                </Col>
              </Row>
            </div>

            <div style={{ marginBottom: 24 }}>
              <h4 style={SUBTITLE_STYLE}>Identidad</h4>
              <Row gutter={16}>
                <Col span={12}>
                  <Form.Item name="firstName" label="Nombre" rules={[{ required: true }]}>
                    <Input />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item name="lastName" label="Apellido" rules={[{ required: true }]}>
                    <Input />
                  </Form.Item>
                </Col>
              </Row>
              <Row gutter={16}>
                <Col span={8}>
                  <Form.Item name="documentType" label="Tipo de Documento" rules={[{ required: true }]}>
                    <Select>
                      <Option value="Venezolano">Venezolano</Option>
                      <Option value="Extranjero">Extranjero</Option>
                      <Option value="Pasaporte">Pasaporte</Option>
                    </Select>
                  </Form.Item>
                </Col>
                <Col span={8}>
                  <Form.Item name="document" label="Número de Documento" rules={[{ required: true }]}>
                    <Input />
                  </Form.Item>
                </Col>
                <Col span={8}>
                  <Form.Item name="gender" label="Género" rules={[{ required: true }]}>
                    <Radio.Group style={{ width: '100%' }}>
                      <Space align="center" style={{ width: '100%', justifyContent: 'space-between' }}>
                        <Radio value="M">Masculino</Radio>
                        <Radio value="F">Femenino</Radio>
                      </Space>
                    </Radio.Group>
                  </Form.Item>
                </Col>
              </Row>
              <Row gutter={16}>
                <Col span={12}>
                  <Form.Item name="birthdate" label="Fecha de Nacimiento" rules={[{ required: true }]}>
                    <DatePicker style={{ width: '100%' }} format="YYYY-MM-DD" />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item name="address" label="Dirección" rules={[{ required: true }]}>
                    <Input.TextArea rows={2} />
                  </Form.Item>
                </Col>
              </Row>
            </div>

            <div>
              <h4 style={SUBTITLE_STYLE}>Datos de Contacto</h4>
              <Row gutter={16}>
                <Col span={12}>
                  <Form.Item name="phone1" label="Teléfono Principal / WhatsApp" rules={[{ required: true }]}>
                    <Input />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item name="phone2" label="Teléfono Secundario">
                    <Input />
                  </Form.Item>
                </Col>
              </Row>
              <Row gutter={16}>
                <Col span={12}>
                  <Form.Item name="email" label="Email" rules={[{ type: 'email' }]}>
                    <Input />
                  </Form.Item>
                </Col>
              </Row>
            </div>
          </div>

          <div style={SECTION_STYLE}>
            <h3 style={SECTION_TITLE_STYLE}>Datos Laborales (Nómina)</h3>
            <p style={{ color: '#595959', marginBottom: 16, fontSize: 13 }}>
              Opcionales, pero necesarios para la nómina del personal: lo que falte quedará en blanco en el Excel.
              Quien no tenga tipo de personal no aparece en la nómina.
            </p>
            <Row gutter={16}>
              <Col span={8}>
                <Form.Item name="staffType" label="Tipo de personal">
                  <Select allowClear placeholder="Seleccione">
                    <Option value="administrativo">Administrativo</Option>
                    <Option value="docente">Docente</Option>
                    <Option value="obrero">Obrero / Ambientalista</Option>
                    <Option value="otro">Otro</Option>
                  </Select>
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="position" label="Cargo">
                  <Input placeholder="Ej. Vigilante, Secretaria" />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="hireDate" label="Fecha de ingreso">
                  <DatePicker style={{ width: '100%' }} format="YYYY-MM-DD" />
                </Form.Item>
              </Col>
            </Row>
            <Form.Item label="Horario semanal" style={{ marginBottom: 0 }}>
              <WorkScheduleGrid value={workSchedule} onChange={setWorkSchedule} />
            </Form.Item>
          </div>

          <div
            style={{
              marginBottom: 24,
              padding: 16,
              borderRadius: 8,
              border: '1px dashed #91d5ff',
              background: '#e6f7ff'
            }}
          >
            <div style={{ color: '#0050b3', fontWeight: 500, marginBottom: 8 }}>Resumen de roles</div>
            <div>
              {selectedRoles.length > 0 ? (
                selectedRoles.map((role) => (
                  <Tag
                    key={role}
                    color={role === 'Profesor' ? 'green' : 'purple'}
                    style={{ marginBottom: 8 }}
                  >
                    {role}
                  </Tag>
                ))
              ) : (
                <Tag color="error">Ninguno</Tag>
              )}
            </div>
          </div>

          <Form.Item style={{ marginTop: 8 }}>
            <Button
              type="primary"
              htmlType="submit"
              loading={loading}
              block
            >
              Registrar {getRoleLabel()}
            </Button>
          </Form.Item>
        </Form>
      </Card>
    </div>
  );
};

export default RegisterStaff;
