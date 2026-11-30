# AGENTS.md – `backend/src/controllers`

> Lógica HTTP del backend. Un archivo por dominio. Referencia completa de endpoints: [`docs/backend-api.md`](../../../docs/backend-api.md).

## Convenciones

- Cada controller exporta funciones async `(req, res) => ...` que devuelven JSON.
- Operaciones multi-tabla → envueltas en `sequelize.transaction()`.
- Validaciones de rol se hacen leyendo `req.session.user.roles`. No hay middleware global aún.
- Errores: `console.error('[nombreFunction] ...')` + `res.status(x).json({ message: '...' })` en español.
- Imports de modelos van desde `@/models` (que re-exporta desde `index.ts` con asociaciones cargadas).

## Mapa rápido

| Controller | Dominio | Notas |
|------------|---------|-------|
| `authController` | Login/logout/me/register | Crea `req.session.user`. |
| `userController` | CRUD de usuarios/personas | Validación de permisos según rol editor. Transacción para cambio de representante. Acepta datos laborales (`staffType`/`position`/`workSchedule`). |
| `payrollExportController` | Nómina del personal en Excel | `GET /api/users/payroll-export` (antes de `/:id`). Solo Master/Admin. Agrupa por `staffType` (quien no lo tenga no aparece); horas docentes vía `teacherWorkloadService`, el resto vía `workSchedule` condensado. |
| `academicController` | Estructura académica | CRUD de períodos, grados, secciones, materias, groups, specializations + wiring via `structure/*`. Archivo grande. |
| `inscriptionController` | Inscripciones + matrículas | Contiene: createInscription, getInscriptions, register, quickRegister, getMatriculations, enrollMatriculatedStudent. ~47 KB. |
| `bulkEnrollmentController` | Carga masiva Excel | Delega en `bulkEnrollmentService`. |
| `teacherController` | Asignaciones docentes | Filtra por rol `Profesor` (NO `Teacher`). |
| `evaluationController` | Notas y planes | `my-assignments` filtra por `req.session.user.personId`. `updateFinalGrade` verifica permisos si el período está cerrado. |
| `guardianController` | Representantes | `searchGuardian` siempre retorna un `GuardianProfile.id` válido (no confundir con `Person.id`). |
| `gradeEditPermissionController` | Permisos de edición de notas | Valida roles Master/Admin para otorgar; escribe auditoría al editar. |
| `periodClosureController` | Cierre de período | status/validate/preview/execute. Ver `docs/flows/period-closure.md`. |
| `periodOutcomeController` | Resultados por período | outcomes + pending subjects. |
| `councilController` | Consejos de curso | `bulkSaveCouncilPoints` para guardado masivo. |
| `termController` | Lapsos | CRUD + reorder. |
| `plantelController` | Centros educativos | CRUD + search + by-code. |
| `externalGradeController` | Notas externas (transferencia/equivalencia) | Registro individual + bulk Excel. Delega en `externalGradeService`. Roles: Master/Admin/Control de Estudios. |
| `enrollmentQuestionController` | Preguntas inscripción | CRUD + reorder + status. |
| `enrollmentAnswerController` | Respuestas inscripción | Upsert por personId. |
| `enrollmentReportController` | PDFs matrícula | Puppeteer, ruta pública por UUID. |
| `residenceController` | Dirección | Upsert por personId. |
| `locationController` | Catálogo Venezuela | Lee `src/assets/venezuela.json`. |
| `studentPreviousSchoolController` | Escuelas previas | CRUD + bulk-replace. |
| `dashboardController` | Métricas | `/control` y `/master`. |
| `dashboardContentController` | Contenido editable | Imágenes en `public/uploads/`. |
| `settingController` / `settingsController` | Key/value | Revisar cuál se usa (hay dos). |
| `uploadController` | Archivos | Logo + documentos genéricos. |
| `attendanceController` | Asistencias en aula | Sesiones desde `ScheduleEntry` + fecha (on-demand + backfill). Bloqueo cruzado auditado. Roles: Profesor (propias), CE/Admin/Master (todas). |
| `teacherAdminHourController` | Horas administrativas | Pintadas sobre el horario del profesor post-generación (no son materias). GET map + POST bulk-replace (solo CE/Admin/Master) + summary para cuantificación. Se limpian al regenerar. |
| `teacherWorkloadController` | Carga horaria docente | GET `?schoolPeriodId=` → horas semanales derivadas por profesor (cátedra + admin). Staff ve todos; `Profesor` solo su fila. Delega en `teacherWorkloadService`. |
| `healthController` | Liveness | Probe simple. |
| `bankController` | Catálogo de bancos | GET abierto a sesión; POST/PUT (multipart `icon`) exigen Master/Admin. Código Sudeban de 4 dígitos único. |
| `paymentsController` | Config de pagos | Tasas, fees versionados, planes de inscripción, items vendibles (con icono de badge: `icon` Lucide + `iconImage` subida por `/sellable-items/:id/icon`), motivos de descuento, preview/apply de generación de deudas. Guard `requirePaymentsAccess` (Master/Admin). |
| `ledgerController` | Deudas y pagos | `getLedgerBySection` agrupa por **período de la deuda** (`priorPeriods` para deudas de otros años); `createPayment` reparte el pago entre las deudas pendientes en orden cronológico, cada parte en la moneda de su deuda (`paymentAllocationService` → `PaymentAllocation`; el excedente queda en la última deuda); `createCharge`/`bulk` aceptan `schoolPeriodId` distinto al de la inscripción y solo redistribuyen el dinero ya asignado con `redistribute: true` (opt-in — sin el flag la deuda nace pendiente); `getInscriptionDebt`/`releasePapers` (resumen de deuda + liberación de `papersHold`, accesibles a Control de Estudios). `loadWithdrawnInscriptions` (última inscripción **retirada** de cada persona) alimenta: los grupos `sectionId: null` "Sin sección" de `getSectionsForPeriod` — solo si el grado tiene retirados **con deuda**; el ledger `…/:sectionId=null` — retirados del grado de cualquier período; y `GET /withdrawn-students?q=` — búsqueda por nombre/cédula sin tildes para crear deudas manuales a retirados. `createSharedPayment`/`previewSharedPayment`/`getSharedStudents`: un pago físico repartido por prioridad entre estudiantes del mismo representante (una fila `Payment` por estudiante con `paymentGroupId`); `deletePayment`/`movePayment` piden `applyTo` (`single`\|`group`) en pagos compartidos. `deliverItemUnits`/`undoItemDelivery` registran por unidad la entrega física de items comprados (`ChargeDelivery`, con quién entregó) que alimenta los badges de las celdas. |
| `collaborationController` | Colaboraciones (cobros eventuales) | Listar/crear-o-reutilizar en una sección/cambiar fechas/quitar/eliminar. Rutas bajo `/api/ledger/collaborations` (guard `requirePaymentsAccess`). Se crean una vez por período y se agregan a más secciones sin reescribirlas; no son deuda ni se heredan al siguiente período. |

## Al añadir un controller nuevo

1. Crear archivo siguiendo el patrón existente.
2. Crear/actualizar la ruta en `backend/src/routes/<nombre>Routes.ts`.
3. Registrar en `backend/src/app.ts` (`app.use('/api/xxx', router)`).
4. Añadir al mapa de arriba y a `docs/backend-api.md`.
5. Si expone endpoints por rol, documentar en `docs/roles-permissions.md`.

## Patrones a seguir

```typescript
import { Request, Response } from 'express';
import sequelize from '@/config/database';
import { ModelX } from '@/models';

export const listX = async (req: Request, res: Response) => {
  try {
    const items = await ModelX.findAll();
    return res.json(items);
  } catch (error) {
    console.error('[listX] Error:', error);
    return res.status(500).json({ message: 'Error al listar' });
  }
};

export const createX = async (req: Request, res: Response) => {
  const t = await sequelize.transaction();
  try {
    const item = await ModelX.create(req.body, { transaction: t });
    await t.commit();
    return res.status(201).json(item);
  } catch (error) {
    await t.rollback();
    console.error('[createX] Error:', error);
    return res.status(500).json({ message: 'Error al crear' });
  }
};
```
