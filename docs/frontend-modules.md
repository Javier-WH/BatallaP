# 🎨 Módulos del frontend

> Frontend: React 19 + TypeScript + Vite 7 + Ant Design 6 + React Router 7 + Axios.

## Estructura general

```
frontend/src/
├── main.tsx              # Entrypoint
├── App.tsx               # Router y rutas protegidas (RequireAuth)
├── index.css / App.css   # Estilos globales
├── assets/               # Recursos estáticos
├── context/              # AuthContext, SchoolContext
├── hooks/                # Custom hooks
├── data/                 # Datos estáticos (catálogos, etc.)
├── components/           # Componentes reutilizables (ver abajo)
├── pages/                # Páginas por rol (ver abajo)
├── services/             # Clientes HTTP (Axios) por dominio
└── styles/               # Sass globales
```

## 🔀 Routing – `App.tsx`

Rutas agrupadas por rol. Toda ruta interna pasa por `<MainLayout />` y es envuelta por `<RequireAuth allowedRoles={[...]}>`. Ver [`roles-permissions.md`](./roles-permissions.md) para la matriz completa.

## 🌐 Contextos globales – `src/context/`

| Archivo | Qué expone |
|---------|-----------|
| `AuthContext.tsx` | `useAuth()` → `{ user, loading, login, logout, refresh }`. `user` trae `id`, `username`, `roles: string[]`. |
| `SchoolContext.tsx` | `useSchool()` → datos de contexto escolar (ej. período activo, plantel). |

## 📡 Services HTTP – `src/services/`

Todos los servicios consumen la instancia `api` con `withCredentials: true`.

| Archivo | Endpoint base | Propósito |
|---------|---------------|-----------|
| `api.ts` | `VITE_API_URL` o `http://localhost:3000/api` | Instancia axios centralizada. |
| `academic.ts` | `/academic` | Wrappers ligeros para catálogos académicos. |
| `bulkEnrollment.ts` | `/inscriptions/bulk` | Template, preview, process, retry de carga masiva. |
| `guardians.ts` | `/guardians` | Búsqueda y creación de representantes. |
| `enrollmentQuestions.ts` | `/enrollment-questions` | CRUD de preguntas. |
| `enrollmentReportService.ts` | `/enrollment-reports` | Generación y consulta de reportes PDF. |
| `periodClosure.ts` | `/period-closure` | Cierre de período: status, validate, preview, execute. |
| `periodOutcomeService.ts` | `/periods` | Outcomes y pendientes. |
| `finalGradeEditService.ts` | `/evaluation/final-grade` | Edición de nota final con permiso. |
| `gradeEditPermissionService.ts` | `/grade-edit-permissions` | CRUD de permisos + auditoría. |
| `dashboardContentService.ts` | `/dashboard-content` | Contenido editable del dashboard. |

> Algunas páginas llaman directamente a `api.get/post(...)` sin archivo de service. Mantener ese patrón para llamadas ad-hoc; centralizar en un service cuando se reutilicen en varias páginas.

## 🧩 Componentes compartidos – `src/components/`

| Archivo | Uso |
|---------|-----|
| `DashboardContent.tsx` | Render del contenido editable (bloques + imágenes). |
| `EnrollmentQuestionFields.tsx` | Campos dinámicos generados desde preguntas de inscripción. |
| `BulkRetryModal.tsx` | Modal para reintentar filas fallidas de carga masiva. |
| `pdf/` | Componentes orientados a generación/visualización PDF. |
| `shared/PlantelAsyncSelect.tsx` | Combobox con autocomplete de planteles. |
| `shared/PlantelSelectorModal.tsx` | Modal selector de plantel. |
| `shared/SearchGuardianModal.tsx` | Modal para buscar/crear representante y asignarlo. |
| `shared/StudentAcademicRecord.tsx` | Expediente académico completo (reutilizado en varias páginas). |
| `shared/StudentPlantelesModal.tsx` | Gestión de planteles del estudiante. |

## 📄 Páginas por rol – `src/pages/`

### Raíz
| Archivo | Descripción |
|---------|-------------|
| `Login.tsx` | Pantalla de login. |
| `shared/ExchangeCalculatorPage.tsx` | Calculadora de tasas standalone. Ruta pública `/calculadora` (SPA) y entrada MPA `calculadora-tasas.html` instalable como PWA con icono propio (`public/calculadora.webmanifest`). Sin sesión muestra login inline (los endpoints `/api/payments` exigen sesión). |
| `MainLayout.tsx` | Layout global con sidebar y topbar. Filtra menús por roles. Incluye el item «Acerca de» (todos los roles) que abre un modal con los creadores y la versión (de `GET /api/health`). |
| `GeneralDashboard.tsx` | Dashboard genérico post-login (antes de entrar a un módulo). |
| `NotFound.tsx` | Página 404. |

### Shared (reutilizadas entre roles)
| Archivo | Descripción |
|---------|-------------|
| `shared/SearchUsers.tsx` | Búsqueda unificada de usuarios; muestra "Modo Master" si aplica. |
| `shared/EditUser.tsx` | Edición unificada; habilita/deshabilita edición de roles según rol del editor. |
| `shared/DashboardEditor.tsx` | Editor del contenido del dashboard (modo visual/WYSIWYG). |
| `shared/DashboardEditorManual.tsx` | Variante manual del editor (edición por bloques). |
| `shared/Constancias.tsx` | Generación y gestión de constancias. Selector «Período escolar de referencia» (default activo, marca `(cerrado)` en históricos) para documentos de períodos anteriores; alerta cuando el estudiante no tiene datos académicos en el período elegido; muestra el mapa de numeración de materias (`subject.N.*`) bajo la vista previa. |
| `shared/ConstanciaEditor.tsx` | Editor Tiptap de plantillas con inserción de variables `{{...}}`; las claves parametrizadas (`subject.{n}.*`, `term.{m}`) piden el número al insertar. Incluye objetos flotantes (`FloatingLine`, `FloatingTable`, helpers en `floatingObject.ts`): líneas horizontales/verticales y tablas movibles/redimensionables, delante o detrás del texto («Objetos detrás» permite seleccionar las de atrás). Cada objeto tiene modo de anclaje: «Anclada al texto» (por defecto al insertar) guarda `top` como desplazamiento respecto al párrafo bajo el objeto — al moverlo, el ancla se reubica junto al párrafo que toca, así sigue al texto cuando las variables cambian su largo; «Fija en la página» usa coordenadas absolutas. Filas/columnas de tabla: botones «+Fila/-Fila/+Col/-Col» (usan la celda activa) o clic derecho en una celda; el selector de inserción acepta hasta 60×12. Aparecen en vista previa/PDF; la exportación a Word las omite. |

### Master (`/master/*`)
| Archivo | Descripción |
|---------|-------------|
| `master/MasterLayout.tsx` | Layout del módulo. |
| `master/Dashboard.tsx` | Dashboard Master con métricas avanzadas. |
| `master/RegisterUser.tsx` | Registrar cualquier usuario con cualquier rol. |
| `master/AcademicManagement.tsx` | Gestión completa de estructura académica (~77 KB). Es la página más grande: CRUD de períodos, grados, secciones, materias, subject groups, especializaciones y wiring período-grado-sección-materia. |
| `master/SettingsManagement.tsx` | Gestión de settings y contenido del dashboard. |

### Admin (`/admin/*`)
| Archivo | Descripción |
|---------|-------------|
| `admin/AdminLayout.tsx` | Layout del módulo. |
| `admin/Dashboard.tsx` | Dashboard administrativo. |
| `admin/RegisterStaff.tsx` | Registrar personal (Profesor/Representante). |
| `admin/RegisterRepresentative.tsx` | Registrar solo Representante. |
| `admin/EnrollStudent.tsx` | Página de inscripción con 4 pestañas: "Nuevo Ingreso", "Preinscripción", "Inscripción masiva" (Excel) y "Estudiante Regular". Las dos primeras usan el componente `NewStudentEnrollmentForm` con `mode="inscripcion"` y `mode="preinscripcion"` respectivamente. |
| `admin/components/NewStudentEnrollmentForm.tsx` | Formulario extraído de inscripción/preinscripción de nuevo estudiante. Recibe `mode`, `allPeriods`, `venezuelaLocations` y `onPeriodsChanged`. En modo `preinscripcion` selecciona automáticamente el período con `status: 'preinscripcion'`; si no existe, ofrece crearlo vía `ensurePreinscriptionPeriod()`. |
| `admin/QuickEnrollStudent.tsx` | Inscripción rápida con datos mínimos. |
| `admin/StudentSubjectsModal.tsx` | Modal para gestionar materias (grupos electivos) del estudiante. |
| `admin/SchoolManagement.tsx` | CRUD de planteles. |
| `admin/EnrollmentQuestions.tsx` | Gestión de preguntas del formulario de inscripción. |
| `admin/GradeEditPermissions.tsx` | Panel para otorgar/revocar permisos de edición de notas. |
| `admin/TeacherProjection.tsx` | Proyección de asignaciones de profesores por período. |
| `admin/PaymentsConfig.tsx` (`/admin/pagos`) | Configuración de pagos: tipos de cambio, **costos fijos con vigencia por mes** (botón "Nueva vigencia"), descuentos y becas (catálogo de motivos), **calendario de cobro** por período, ítems vendibles (con **icono de badge** configurable: picker de iconos Lucide de `admin/itemIcons.tsx` o imagen subida, **lista de tallas** opcional y un botón **Inventario** que abre `ItemInventoryModal`: stock por talla, vendidas/entregadas, ingresos/ajustes auditados e historial). En el ledger, al entregar un item con tallas se elige la talla y queda visible en el detalle y planes de inscripción (con vigencia). El botón **Generar / actualizar deudas** abre una vista previa y aplica la generación/sincronización de deudas del período presente. |
| `admin/PaymentLedger.tsx` (`/admin/ledger`) | Ledger de pagos por sección: selector en orden canónico, número de lista, orden por nombre (A→Z, Z→A, canónico), meses según el calendario del período y columna **Otros** (deudas extraordinarias sin mes; las de inscripción se fusionan en la celda del mes de ingreso). Las celdas con monedas mezcladas muestran los totales por moneda (`byCurrency`) y cada pago muestra su reparto por deuda (`→ 40.00 EUR · Inscripción`). Las deudas de **períodos anteriores** no tienen columna propia: se fusionan en la celda del mes de ingreso (la inscripción del año en curso no puede pagarse antes que la deuda vieja — el orden de pagos ya lo impone), marcando esa celda como vencida mientras quede saldo; su detalle se lista dentro del detalle de esa celda bajo "Deuda del período X". El modal "Registrar pago" ofrece el alcance **Automático** (todas las deudas en orden: período anterior → inscripción → items → mensualidades), **Inscripción y mensualidades** (solo deudas académicas) o **Item vendible** (pago directo del item elegido, única excepción al orden); un intento fuera de orden muestra un error con las deudas que van primero. **Clic derecho o botón ⋯** sobre un estudiante: agregar deuda (mensualidad, matrícula, gastos, ítem vendible o extraordinaria), registrar pago, descuentos y becas, cambiar mes de ingreso. El selector también puede incluir grupos **"Sin sección"** (uno por grado) con los retirados que aún deben — solo aparecen si hay deuda pendiente. El botón de la toolbar **"Deuda a retirado…"** busca estudiantes retirados (nombre/cédula, sin importar tildes) y abre el modal de deuda con su última inscripción preseleccionada — permite registrar deudas históricas sin reactivar al estudiante. **Badges de items**: cada deuda de item vendible dibuja un badge con su icono en la celda de su mes (los sin mes van en la celda del mes de ingreso): gris si está pendiente de pago, a color si está pagada, check verde si se entregó todo y contador `x/y` en entregas parciales; el detalle de la celda permite marcar entregas por unidad (auditadas por usuario) y deshacerlas. |
| `admin/components/{BillingCalendarCard,ChargeSyncModal,DiscountsModal,DiscountReasonsCard,CurrencyDiscountsCard}.tsx` | Piezas de las dos páginas anteriores. `CurrencyDiscountsCard` (pestaña "Descuento por divisa" de `/admin/pagos`): descuentos por pagar en una divisa (porcentaje o monto fijo por deuda saldada, vigencia opcional, por período). El modal de pago del ledger avisa cuando aplica uno y lo incluye en el estimado. |

### Control de Estudios (`/control-estudios/*`)
| Archivo | Descripción |
|---------|-------------|
| `control-estudios/ControlEstudiosLayout.tsx` | Layout del módulo. |
| `control-estudios/Dashboard.tsx` | Panel con métricas. |
| `control-estudios/AcademicSettings.tsx` | Configuración académica (terms, reglas, políticas). |
| `control-estudios/MatriculationEnrollment.tsx` | Flujo de matrícula masiva / avanzada (~134 KB, el archivo más grande). Incluye wizard multi-paso, subida de documentos, carga masiva por Excel, validación de datos. |
| `control-estudios/CourseCouncil.tsx` | Consejo de curso: revisar/ajustar notas propuestas por lapso. |
| `control-estudios/FinalGradesEdit.tsx` | Edición de notas finales de períodos anteriores (requiere permiso + audita). |
| `control-estudios/ExternalGrades.tsx` | Registro de notas externas (transferencia/equivalencia) con plantel emisor. Tabs: individual, listado, carga masiva Excel. |
| `control-estudios/RegisterRepresentative.tsx` | Re-export o wrapper del módulo admin. |

### Profesor (`/profesor`)
| Archivo | Descripción |
|---------|-------------|
| `teacher/TeacherPanel.tsx` | Panel único del profesor (~30 KB). Tabs: mis asignaciones, plan de evaluación, registro de notas por estudiante. |

### Asistencias (`/asistencias`)
> Módulo compartido con tabs horizontales según rol. Accesible desde el sidebar
> para `Profesor`, `Control de Estudios`, `Administrador`, `Master` y `Director`.

| Archivo | Descripción |
|---------|-------------|
| `asistencias/AttendanceModule.tsx` | Módulo principal con tabs por rol (Tomar Asistencia / Sesiones / Administración). |
| `asistencias/TeacherAttendanceTab.tsx` | Vista móvil del profesor (PWA): timeline de sesiones del día con estados (registrada / en curso / sin registrar / próxima), selector de semana y día, roster con botones rápidos (Presente/Ausente/Expulsado), chips de motivo, tarjetas de bloqueo con desbloqueo inline auditado. Basada en el prototipo aprobado (Fraunces/Inter, slate + emerald/ámbar). |
| `asistencias/StaffSessionsTab.tsx` | Vista de Control de Estudios/Admin: sesiones por rango de fechas con conteos; abre cualquier sesión para ver/editar. |
| `asistencias/AdminAttendanceTab.tsx` | Vista de administración: resumen de asistencia por estudiante + catálogo de motivos de desbloqueo. |
| `asistencias/SessionRosterModal.tsx` | Editor de nómina de una sesión: estados (presente/ausente/tarde/expulsado), motivo obligatorio para ausentes/expulsados, desbloqueo auditado de bloqueados. |
| `admin/components/ParSettlementCard.tsx` | Pestaña "Dólares a la par" de `/admin/pagos`: interruptor por período escolar para que USD/USDT salden deudas en EUR 1:1 (el modal de pago muestra el aviso "A la par" y la fila del pago la etiqueta). |
| `admin/components/PaymentCorrectionModal.tsx` | Modal del ledger para corregir un pago: **eliminarlo** o **cambiarlo de estudiante** (búsqueda por nombre/cédula en cualquier sección del período). Pide motivo obligatorio; ambas acciones quedan en la auditoría. Se abre desde los iconos de cada fila de pago. En pagos **compartidos** entre estudiantes pregunta cada vez si la corrección es solo para esa parte o para todo el pago (`applyTo`). |
| `admin/PaymentLedger.tsx` — pago compartido | En "Registrar nuevo pago", los demás estudiantes del mismo representante con deuda aparecen **marcados**; al desmarcar a alguien el pago es solo para el resto. Con otros marcados se muestra el reparto por prioridad (inscripción de cada uno primero), editable y con suma validada, y el botón pasa a "Registrar pago compartido". Las filas de pago muestran "Compartido con …". |
| `asistencias/SummaryReportTab.tsx` | Pestaña **Resumen** (staff): lista estadística de estudiantes (cédula, apellidos, nombres, sexo, grado, sección) con asistencia/inasistencias en horas y días y su porcentaje. Filtros: lapso o todo el año, grado, sección, sexo, búsqueda, incluir retirados; columnas opcionales (justificadas, retardos, retirado de clase, total registrado); orden por cualquier columna; fila y tarjetas de totales generales; impresión limpia (landscape). Cada cifra de inasistencia abre `AbsenceDetailModal`. |
| `asistencias/AbsenceDetailModal.tsx` | Modal con el detalle exacto (fecha, hora, materia, profesor, tipo, motivo) de las inasistencias/justificadas/retardos de un estudiante, con totales y %; botón para abrir "Por Estudiante" precargado (mismo rango). |
| `asistencias/types.ts` | Tipos compartidos del módulo (espejo de los interfaces del backend). |

### Representante (`/representante`)
| Archivo | Descripción |
|---------|-------------|
| `representative/RepresentativeLayout.tsx` | Layout. |
| `representative/RepresentativePortal.tsx` | Vista única "Representante" (índice): saldo, botón Pagar saldo e Historial, filtro por estudiante, tarjetas con "Ver boletín" (bloqueado por solvencia) y "Ver datos". Servicio `representativeService.ts`. |
| `representative/RepresentativePay.tsx` | `/representante/pagar`: pestañas de método, datos del colegio con copiar y formulario de verificación del pago. |
| `representative/MyStudents.tsx` | Lista previa de estudiantes (ya no enrutada). |

### Alumno (`/estudiante`)
| Archivo | Descripción |
|---------|-------------|
| `student/StudentLayout.tsx` | Layout. |
| `student/MyDossier.tsx` | Wrapper del expediente del propio estudiante. |
| `student/StudentDetail.tsx` | Expediente académico (reutilizado por todos los roles con acceso). |

## 🪝 Patrones comunes

- **Protección de rutas**: `<RequireAuth allowedRoles={['Rol1','Rol2']}>`.
- **Menús dinámicos**: `MainLayout` filtra el sidebar usando `user.roles`.
- **Navegación al expediente**: siempre `navigate('/student/:personId')`; pasar estado opcional con `state` para preservar historial.
- **Botón editar desde expediente**: visible sólo para `Master`, `Administrador`, `Control de Estudios`. Al navegar a `edit/:id` se preserva historia y `navigate(-1)` vuelve al punto anterior.
- **Roles en español**: nunca comparar con `'Admin'`, `'Teacher'`, `'Student'`. Usar siempre los nombres canónicos.

## Ver también

- [`roles-permissions.md`](./roles-permissions.md)
- [`backend-api.md`](./backend-api.md)
- [`conventions.md`](./conventions.md)
- [`frontend/src/pages/AGENTS.md`](../frontend/src/pages/AGENTS.md)
- [`frontend/src/services/AGENTS.md`](../frontend/src/services/AGENTS.md)
- [`frontend/src/components/AGENTS.md`](../frontend/src/components/AGENTS.md)
