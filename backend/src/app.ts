import express, { Application } from 'express';
import cors from 'cors';
import session from 'express-session';
import path from 'path';
import fs from 'fs';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import morgan from 'morgan';
import sequelize from '@/config/database';
import connectSessionSequelize from 'connect-session-sequelize';
import { stream as loggerStream } from '@/config/logger';
import { errorHandler, notFoundHandler } from '@/middlewares/errorHandlerMiddleware';

dotenv.config({ path: process.env.ENV_FILE || '.env' });

const SequelizeStore = connectSessionSequelize(session.Store);

const sessionStore = new SequelizeStore({
  db: sequelize,
  tableName: 'sessions',
  checkExpirationInterval: 15 * 60 * 1000, // Clean expired sessions every 15 min
  expiration: 1000 * 60 * 60 * 24 // 1 day
});

const app: Application = express();

// Disable ETag generation to prevent browsers (especially Opera) from caching
// API responses — the ETag header was causing stale 401 responses to be served
// from cache without hitting the backend.
app.set('etag', false);

// Aumentar el límite de tamaño para permitir cargar imágenes más grandes
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(cookieParser());

app.use(cors({
  origin: process.env.CORS_ORIGIN || true,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(session({
  secret: process.env.SESSION_SECRET || 'secret',
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  rolling: true, // Renew cookie expiration on every request — active users stay logged in
  cookie: {
    secure: false, // Set to true for https
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 24 * 30 // 30 days
  }
}));

// HTTP request logging via morgan → winston
app.use(morgan(':method :url :status :response-time ms - :res[content-length]', { stream: loggerStream }));

// Import routes
import authRoutes from '@/routes/authRoutes';
import userRoutes from '@/routes/userRoutes';
import academicRoutes from '@/routes/academicRoutes';
import inscriptionRoutes from '@/routes/inscriptionRoutes';
import teacherRoutes from '@/routes/teacherRoutes';
import evaluationRoutes from '@/routes/evaluationRoutes';
import thematicComponentRoutes from '@/routes/thematicComponentRoutes';
import settingRoutes from '@/routes/settingRoutes';
import bankVerificationRoutes from '@/routes/bankVerificationRoutes';
import representativeRoutes from '@/routes/representativeRoutes';
import uploadRoutes from '@/routes/uploadRoutes';
import termRoutes from '@/routes/termRoutes';
import termSectionClosureRoutes from '@/routes/termSectionClosureRoutes';
import periodClosureRoutes from '@/routes/periodClosureRoutes';
import dashboardRoutes from '@/routes/dashboardRoutes';
import periodOutcomeRoutes from '@/routes/periodOutcomeRoutes';
import residenceRoutes from '@/routes/residenceRoutes';
import locationRoutes from '@/routes/locationRoutes';
import matriculationRoutes from '@/routes/matriculationRoutes';
import studentPreviousSchoolRoutes from '@/routes/studentPreviousSchoolRoutes';
import plantelRoutes from '@/routes/plantelRoutes';
import enrollmentQuestionRoutes from '@/routes/enrollmentQuestionRoutes';
import enrollmentAnswerRoutes from '@/routes/enrollmentAnswerRoutes';
import bulkEnrollmentRoutes from '@/routes/bulkEnrollmentRoutes';
import guardianRoutes from '@/routes/guardianRoutes';
import councilRoutes from '@/routes/councilRoutes';
import performanceSummaryRoutes from '@/routes/performanceSummaryRoutes';
import certifiedGradesRoutes from '@/routes/certifiedGradesRoutes';
import templateRoutes from '@/routes/templateRoutes';
import gradeEditPermissionRoutes from '@/routes/gradeEditPermissionRoutes';
import enrollmentReportRoutes from '@/routes/enrollmentReportRoutes';
import dashboardContentRoutes from '@/routes/dashboardContentRoutes';
import healthRoutes from '@/routes/healthRoutes';
import revisionPeriodRoutes from '@/routes/revisionPeriodRoutes';
import revisionGradeRoutes from '@/routes/revisionGradeRoutes';
import externalGradeRoutes from '@/routes/externalGradeRoutes';
import evaluationCatalogRoutes from '@/routes/evaluationCatalogRoutes';
import sectionGuideRoutes from '@/routes/sectionGuideRoutes';
import historicalGradesRoutes from '@/routes/historicalGradesRoutes';
import observationRoutes from '@/routes/observationRoutes';
import subjectPresetRoutes from '@/routes/subjectPresetRoutes';
import structurePresetRoutes from '@/routes/structurePresetRoutes';
import pendingSubjectRoutes from '@/routes/pendingSubjectRoutes';
import paymentsRoutes from '@/routes/paymentsRoutes';
import ledgerRoutes from '@/routes/ledgerRoutes';
import bankRoutes from '@/routes/bankRoutes';
import constanciaRoutes from '@/routes/constanciaRoutes';
import teacherAvailabilityRoutes from '@/routes/teacherAvailabilityRoutes';
import teacherAdminHourRoutes from '@/routes/teacherAdminHourRoutes';
import teacherWorkloadRoutes from '@/routes/teacherWorkloadRoutes';
import scheduleRoutes from '@/routes/scheduleRoutes';
import scheduleExceptionRoutes from '@/routes/scheduleExceptionRoutes';
import scheduleLinkRoutes from '@/routes/scheduleLinkRoutes';
import classroomAssignmentRoutes from '@/routes/classroomAssignmentRoutes';
import roomBookingRoutes from '@/routes/roomBookingRoutes';
import diarioRoutes from '@/routes/diarioRoutes';
import attendanceRoutes from '@/routes/attendanceRoutes';
import gateRoutes from '@/routes/gateRoutes';

app.get('/health', (req, res) => {
  res.send('API is running...');
});

// Register routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/users/:personId/student-previous-schools', studentPreviousSchoolRoutes);
app.use('/api/academic', academicRoutes);
app.use('/api/inscriptions', inscriptionRoutes);
app.use('/api/teachers', teacherRoutes);
app.use('/api/evaluation', evaluationRoutes);
app.use('/api/thematic-components', thematicComponentRoutes);
app.use('/api/settings', settingRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/terms', termRoutes);
app.use('/api/terms', termSectionClosureRoutes);
app.use('/api/residences', residenceRoutes);
app.use('/api/locations', locationRoutes);
app.use('/api/matriculations', matriculationRoutes);
app.use('/api/planteles', plantelRoutes);
app.use('/api/enrollment-questions', enrollmentQuestionRoutes);
app.use('/api/enrollment-answers', enrollmentAnswerRoutes);
app.use('/api/inscriptions/bulk', bulkEnrollmentRoutes);
app.use('/api/guardians', guardianRoutes);
app.use('/api/council', councilRoutes);
app.use('/api/performance-summary', performanceSummaryRoutes);
app.use('/api/certified-grades', certifiedGradesRoutes);
app.use('/api/templates', templateRoutes);
app.use('/api/grade-edit-permissions', gradeEditPermissionRoutes);
app.use('/api/period-closure', periodClosureRoutes);
app.use('/api/periods', periodOutcomeRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/enrollment-reports', enrollmentReportRoutes);
app.use('/api/dashboard-content', dashboardContentRoutes);
app.use('/api/health', healthRoutes);
app.use('/api/revision-periods', revisionPeriodRoutes);
app.use('/api/revision-grades', revisionGradeRoutes);
app.use('/api/external-grades', externalGradeRoutes);
app.use('/api/evaluation/catalogs', evaluationCatalogRoutes);
app.use('/api/section-guides', sectionGuideRoutes);
app.use('/api/historical-grades', historicalGradesRoutes);
app.use('/api/observations', observationRoutes);
app.use('/api/subject-presets', subjectPresetRoutes);
app.use('/api/structure-presets', structurePresetRoutes);
app.use('/api/pending-subjects', pendingSubjectRoutes);
app.use('/api/payments', paymentsRoutes);
app.use('/api/ledger', ledgerRoutes);
app.use('/api/banks', bankRoutes);
app.use('/api/constancias', constanciaRoutes);
app.use('/api/teacher-availability', teacherAvailabilityRoutes);
app.use('/api/teacher-admin-hours', teacherAdminHourRoutes);
app.use('/api/teacher-workload', teacherWorkloadRoutes);
app.use('/api/schedules', scheduleRoutes);
app.use('/api/schedule-exceptions', scheduleExceptionRoutes);
app.use('/api/schedule-links', scheduleLinkRoutes);
app.use('/api/classroom-assignments', classroomAssignmentRoutes);
app.use('/api/room-bookings', roomBookingRoutes);
app.use('/api/bank-verification', bankVerificationRoutes);
app.use('/api/representative', representativeRoutes);
app.use('/api/diarios', diarioRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/gate', gateRoutes);

// Serve uploaded files (logo, documents, dashboard images)
const findUploadsDir = (): string => {
  const candidates = [
    path.join(__dirname, '..', 'public', 'uploads'),
    path.join(process.cwd(), 'public', 'uploads'),
    path.join(__dirname, '..', '..', 'backend', 'public', 'uploads')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
};

app.use('/uploads', express.static(findUploadsDir()));

// Serve frontend static files (production build)
const findFrontendDist = (): string => {
  const candidates = [
    path.join(__dirname, '..', 'public'), // Production build folder layout (build/public)
    path.join(process.cwd(), 'public'),
    path.join(__dirname, '..', '..', 'frontend', 'dist'), // Dev workspace layout
    path.join(process.cwd(), 'frontend', 'dist')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  return candidates[0];
};

const frontendDist = findFrontendDist();

// Legacy standalone-entry URLs: the files were renamed to tomar-asistencia.html
// and calculadora-tasas.html so extension-less content negotiation (Apache
// MultiViews, clean-URL static hosts) can never steal the SPA routes
// /asistencias and /calculadora. Redirect so PWAs installed with the old
// start_url still land on the standalone entries.
app.get('/asistencias.html', (_req, res) => res.redirect(301, '/tomar-asistencia.html'));
app.get('/calculadora.html', (_req, res) => res.redirect(301, '/calculadora-tasas.html'));

app.use(express.static(frontendDist));

// SPA fallback: serve index.html for any non-API route (React Router)
app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api/') && !req.path.startsWith('/uploads/')) {
    const indexPath = path.join(frontendDist, 'index.html');
    if (fs.existsSync(indexPath)) {
      return res.sendFile(indexPath);
    }
  }
  next();
});

// 404 handler for unmatched API routes
app.use('/api', notFoundHandler);

// Global error handler — must be last middleware (4-arity)
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  errorHandler(err, req, res, next);
});

export { sessionStore };
export default app;
