import { useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { ConfigProvider } from 'antd';
import esES from 'antd/locale/es_ES';
import dayjs from 'dayjs';
import 'dayjs/locale/es';
import Login from '@/pages/Login';
import MainLayout from '@/pages/MainLayout';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { SchoolProvider, useSchool } from '@/context/SchoolContext';
import { GradeRoundingProvider } from '@/context/GradeRoundingContext';
import '@/index.css';

// Shared Components
import SearchUsers from '@/pages/shared/SearchUsers';
import EditUser from '@/pages/shared/EditUser';
import Constancias from '@/pages/shared/Constancias';

// Master Module Imports
import MasterLayout from '@/pages/master/MasterLayout';
import MasterDashboard from '@/pages/master/Dashboard';
import RegisterUser from '@/pages/master/RegisterUser';

// Admin Module Imports
import AdminLayout from '@/pages/admin/AdminLayout';
import RegisterStaff from '@/pages/admin/RegisterStaff';
import EnrollStudent from '@/pages/admin/EnrollStudent';


import TeacherProjection from '@/pages/control-estudios/TeacherProjection';
import ScheduleManagement from '@/pages/control-estudios/ScheduleManagement';
import SchoolManagement from '@/pages/admin/SchoolManagement';
import EnrollmentQuestions from '@/pages/admin/EnrollmentQuestions';
import PaymentsConfig from '@/pages/admin/PaymentsConfig';
import PaymentLedger from '@/pages/admin/PaymentLedger';
import TeacherPanel from '@/pages/teacher/TeacherPanel';
import PendingSubjectTeacherPanel from '@/pages/teacher/PendingSubjectTeacherPanel';
import Observations from '@/pages/teacher/Observations';
import TeacherAvailability from '@/pages/teacher/TeacherAvailability';
import AdminDashboard from '@/pages/admin/Dashboard';
import StudentDetail from '@/pages/student/StudentDetail';
import SettingsManagement from '@/pages/master/SettingsManagement';
import BankVerification from '@/pages/master/BankVerification';
import GeneralDashboard from '@/pages/GeneralDashboard';
import type { JSX } from 'react';
import NotFound from '@/pages/NotFound';
import ExchangeCalculatorPage from '@/pages/shared/ExchangeCalculatorPage';

dayjs.locale('es');

// Control de Estudios Module Imports
import ControlEstudiosLayout from '@/pages/control-estudios/ControlEstudiosLayout';
import ControlEstudiosDashboard from '@/pages/control-estudios/Dashboard';
import AcademicSettings from '@/pages/control-estudios/AcademicSettings';
import MatriculationEnrollment from '@/pages/control-estudios/MatriculationEnrollment';
import CourseCouncil from '@/pages/control-estudios/CourseCouncil';
import QualificationEditRequests from '@/pages/control-estudios/QualificationEditRequests';
import HistoricalGradesBySection from '@/pages/control-estudios/HistoricalGradesBySection';
import GradeAuditLog from '@/pages/control-estudios/GradeAuditLog';
import ManageGrades from '@/pages/control-estudios/ManageGrades';
import PerformanceSummary from '@/pages/control-estudios/PerformanceSummary';
import GeneralAverages from '@/pages/control-estudios/GeneralAverages';
import RepairPeriodManagement from '@/pages/control-estudios/RepairPeriodManagement';
import PendingSubjectManagement from '@/pages/control-estudios/PendingSubjectManagement';
import ExternalGrades from '@/pages/control-estudios/ExternalGrades';
import TituloImpresion from '@/pages/control-estudios/TituloImpresion';
import PeriodClosureManagement from '@/pages/control-estudios/PeriodClosureManagement';
import RegisterRepresentative from '@/pages/admin/RegisterRepresentative';

// Director Module Imports
import DirectorLayout from '@/pages/director/DirectorLayout';
import DirectorEncargado from '@/pages/director/DirectorEncargado';
import DirectorSettings from '@/pages/director/DirectorSettings';


import RepresentativeLayout from '@/pages/representative/RepresentativeLayout';
import RepresentativePortal from '@/pages/representative/RepresentativePortal';
import RepresentativePay from '@/pages/representative/RepresentativePay';

// Student Module Imports
import StudentLayout from '@/pages/student/StudentLayout';
import MyDossier from '@/pages/student/MyDossier';

// Attendance Module
import AttendanceModule from '@/pages/asistencias/AttendanceModule';

// Protected Route Component
const RequireAuth = ({ children, allowedRoles }: { children: JSX.Element; allowedRoles?: string[] }) => {
  const { user, loading } = useAuth();

  if (loading) {
    return <div>Loading...</div>; // Or a Spin component
  }

  if (!user) {
    return <Navigate to="/" replace />;
  }

  // Check role permission if defined
  if (allowedRoles) {
    // Check if user has AT LEAST ONE of the allowed roles
    const hasPermission = user.roles.some(role => allowedRoles.includes(role));
    if (!hasPermission) {
      return <Navigate to="/dashboard" replace />; // Redirect to common dashboard or access denied page
    }
  }

  return children;
};

// Public Route (redirects to dashboard if already logged in)
const PublicRoute = ({ children }: { children: JSX.Element }) => {
  const { user, loading } = useAuth();

  if (loading) return <div>Loading...</div>;

  if (user) {
    // Redirect based on primary role? For now generic dashboard
    return <Navigate to="/dashboard" replace />;
  }

  return children;
}

// Full-page navigation away from the SPA — used for the renamed standalone
// entries (the new URL must be fetched as a real document, not a SPA route).
const LegacyStandaloneRedirect = ({ to }: { to: string }) => {
  useEffect(() => {
    window.location.replace(to);
  }, [to]);
  return null;
};

// Theme wrapper that applies Ant Design ConfigProvider with dynamic colors
const ThemeWrapper = ({ children }: { children: React.ReactNode }) => {
  const { settings } = useSchool();

  const primary = settings.themePrimaryColor || '#1e40af';
  const accent = settings.themeAccentColor || primary;
  const contentBg = settings.themeContentBg || '#ffffff';
  const inputBg = settings.themeInputBg || '#ffffff';
  const textMain = settings.themeTextColor || '#0f172a';
  const inactive = settings.themeSecondaryColor || '#e2e8f0';
  const headerText = settings.themeHeaderText || '#ffffff';

  return (
    <ConfigProvider
      locale={esES}
      theme={{
        token: {
          colorPrimary: primary,
          colorInfo: settings.themeBrandSecondary || '#0ea5e9',
          colorTextBase: textMain,
          colorBgLayout: settings.themePageBg || '#f8fafc',
          colorBgContainer: contentBg,
          colorBorder: 'rgba(15, 23, 42, 0.08)',
          colorBorderSecondary: 'rgba(15, 23, 42, 0.06)',
          borderRadius: 12,
          borderRadiusLG: 16,
          fontFamily: 'Inter, system-ui, sans-serif',
        },
        components: {
          Layout: {
            headerBg: contentBg,
            siderBg: settings.themeSidebarColor || '#0f172a',
            bodyBg: settings.themePageBg || '#f8fafc',
          },
          Checkbox: {
            colorPrimary: accent,
            colorPrimaryHover: accent,
          },
          Radio: {
            colorPrimary: accent,
            buttonBg: inactive,
            buttonCheckedBg: accent,
            buttonColor: textMain,
            colorText: textMain,
          },
          Segmented: {
            itemSelectedBg: accent,
            itemSelectedColor: headerText,
            trackBg: inactive,
            itemColor: textMain,
          },
          DatePicker: { colorBgContainer: inputBg },
          Input: { colorBgContainer: inputBg },
          InputNumber: { colorBgContainer: inputBg },
          Select: { colorBgContainer: inputBg },
          Table: {
            colorBgContainer: contentBg,
            headerBg: 'color-mix(in srgb, ' + textMain + ' 4%, ' + contentBg + ')',
            headerColor: textMain,
            rowHoverBg: 'color-mix(in srgb, ' + accent + ' 6%, transparent)',
            borderColor: 'rgba(15, 23, 42, 0.06)',
            headerSplitColor: 'rgba(15, 23, 42, 0.06)',
          },
          Card: {
            colorBgContainer: contentBg,
            colorBorderSecondary: 'rgba(15, 23, 42, 0.08)',
          },
          Modal: {
            contentBg: contentBg,
            headerBg: contentBg,
          },
          Menu: {
            itemBg: 'transparent',
            subMenuItemBg: 'transparent',
          },
          Pagination: {
            colorPrimary: primary,
            colorPrimaryHover: accent,
          },
          Empty: {},
          Tag: {
            defaultBg: 'color-mix(in srgb, ' + textMain + ' 4%, ' + contentBg + ')',
          },
        }
      }}
    >
      {children}
    </ConfigProvider>
  );
};


function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<PublicRoute><Login /></PublicRoute>} />

      {/* Standalone rate calculator — public route, inline login when unauthenticated */}
      <Route path="/calculadora" element={<ExchangeCalculatorPage />} />

      {/* Legacy standalone-entry filenames: when the service worker serves the
          SPA shell for these URLs the network redirect in app.ts never runs,
          so bounce to the renamed entries from inside the app instead. */}
      <Route path="/asistencias.html" element={<LegacyStandaloneRedirect to="/tomar-asistencia.html" />} />
      <Route path="/calculadora.html" element={<LegacyStandaloneRedirect to="/calculadora-tasas.html" />} />

      {/* General Dashboard (To be defined or shared) */}
      <Route path="/" element={<RequireAuth><MainLayout /></RequireAuth>}>
        <Route path="dashboard" element={<GeneralDashboard />} />

        {/* Nested Master Module */}
        <Route path="master" element={<RequireAuth allowedRoles={['Master']}><MasterLayout /></RequireAuth>}>
          <Route index element={<MasterDashboard />} />
          <Route path="register" element={<RegisterUser />} />
          <Route path="directorio" element={<SearchUsers />} />
          <Route path="edit/:id" element={<EditUser />} />
          <Route path="settings" element={<SettingsManagement />} />
          <Route path="verificacion" element={<BankVerification />} />
        </Route>

        {/* Nested Admin Module */}
        <Route path="admin" element={<RequireAuth allowedRoles={['Administrador', 'Master']}><AdminLayout /></RequireAuth>}>
          <Route index element={<AdminDashboard />} />
          <Route path="register-staff" element={<RegisterStaff />} />
          <Route path="inscribir-estudiante" element={<EnrollStudent />} />
          <Route path="matricular-estudiante" element={<MatriculationEnrollment />} />
          <Route path="registrar-representante" element={<RegisterRepresentative />} />
          <Route path="directorio" element={<SearchUsers />} />
          <Route path="projection" element={<TeacherProjection />} />
          <Route path="planteles" element={<SchoolManagement />} />
          <Route path="enrollment-questions" element={<EnrollmentQuestions />} />
          <Route path="pagos" element={<PaymentsConfig />} />
          <Route path="ledger" element={<PaymentLedger />} />
          <Route path="search" element={<SearchUsers />} />
          <Route path="edit/:id" element={<EditUser />} />
        </Route>

        {/* Nested Control de Estudios Module */}
        <Route
          path="control-estudios"
          element={
            <RequireAuth allowedRoles={['Control de Estudios', 'Administrador', 'Master']}>
              <ControlEstudiosLayout />
            </RequireAuth>
          }
        >
          <Route index element={<ControlEstudiosDashboard />} />
          <Route path="matricular-estudiante" element={<MatriculationEnrollment />} />
          <Route path="configuracion" element={<AcademicSettings />} />
          <Route path="consejos-curso" element={<CourseCouncil />} />
          <Route path="proyeccion" element={<TeacherProjection />} />
          <Route path="horarios" element={<ScheduleManagement />} />
          <Route path="solicitudes-edicion" element={<QualificationEditRequests />} />
          <Route path="notas-historicas" element={<HistoricalGradesBySection />} />
          <Route path="auditoria-notas" element={<GradeAuditLog />} />
          <Route path="calificaciones" element={<ManageGrades />} />
          <Route path="notas-externas" element={<ExternalGrades />} />
          <Route path="resumen-rendimiento" element={<PerformanceSummary />} />
          <Route path="promedios-generales" element={<GeneralAverages />} />
          <Route path="reparacion" element={<RepairPeriodManagement />} />
          <Route path="materia-pendiente" element={<PendingSubjectManagement />} />
          <Route path="titulos" element={<TituloImpresion />} />
          <Route path="cierre-anual" element={<PeriodClosureManagement />} />
          <Route path="edit/:id" element={<EditUser />} />
          <Route path="search" element={<SearchUsers />} />
        </Route>

        {/* Nested Director Module — only director-specific pages */}
        <Route
          path="director"
          element={
            <RequireAuth allowedRoles={['Director', 'Master']}>
              <DirectorLayout />
            </RequireAuth>
          }
        >
          <Route index element={<DirectorEncargado />} />
          <Route path="encargado" element={<DirectorEncargado />} />
          <Route path="coordinador" element={<DirectorSettings />} />
        </Route>


        <Route
          path="gestion-usuarios"
          element={
            <RequireAuth allowedRoles={['Master', 'Administrador']}>
              <SearchUsers />
            </RequireAuth>
          }
        />

        <Route
          path="constancias"
          element={
            <RequireAuth allowedRoles={['Control de Estudios', 'Administrador', 'Master']}>
              <Constancias />
            </RequireAuth>
          }
        />

        {/* Attendance Module — all roles access it one way or another */}
        <Route
          path="asistencias"
          element={
            <RequireAuth allowedRoles={['Profesor', 'Control de Estudios', 'Administrador', 'Master', 'Director']}>
              <AttendanceModule />
            </RequireAuth>
          }
        />


        {/* Teacher Module (Spanish) */}
        <Route path="profesor" element={<RequireAuth allowedRoles={['Profesor']}><TeacherPanel /></RequireAuth>}>
          <Route index element={<h1>Panel del Profesor</h1>} />
        </Route>
        <Route path="profesor/materia-pendiente" element={<RequireAuth allowedRoles={['Profesor']}><PendingSubjectTeacherPanel /></RequireAuth>} />
        <Route path="profesor/observaciones" element={<RequireAuth allowedRoles={['Profesor']}><Observations /></RequireAuth>} />
        <Route path="profesor/disponibilidad" element={<RequireAuth allowedRoles={['Profesor']}><TeacherAvailability /></RequireAuth>} />

        {/* Representative Module */}
        <Route path="representante" element={<RequireAuth allowedRoles={['Representante']}><RepresentativeLayout /></RequireAuth>}>
          <Route index element={<RepresentativePortal />} />
          <Route path="pagar" element={<RepresentativePay />} />
        </Route>

        {/* Student Module */}
        <Route path="estudiante" element={<RequireAuth allowedRoles={['Alumno']}><StudentLayout /></RequireAuth>}>
          <Route index element={<MyDossier />} />
        </Route>

        {/* Academic Record Module */}
        <Route
          path="student/:personId"
          element={
            <RequireAuth allowedRoles={['Administrador', 'Master', 'Control de Estudios', 'Representante', 'Alumno']}>
              <StudentDetail />
            </RequireAuth>
          }
        />
      </Route>

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

function App() {
  return (
    <Router>
      <SchoolProvider>
        <ThemeWrapper>
          <AuthProvider>
            <GradeRoundingProvider>
              <AppRoutes />
            </GradeRoundingProvider>
          </AuthProvider>
        </ThemeWrapper>
      </SchoolProvider>
    </Router>
  );
}

export default App;

