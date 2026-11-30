/**
 * payrollExportController
 *
 * GET /api/users/payroll-export — "Nómina del personal" as an Excel workbook.
 *
 * Includes exactly the people with a staffType set (never students,
 * representatives or role-only system accounts). One sheet grouped by staff
 * type (Administrativo → Docente → Ambientalista/Obrero → Otro), numbering
 * restarting inside each group — the last index of a group IS its headcount —
 * plus a single grand-total row at the end.
 *
 * Weekly hours: teachers (staffType 'docente') come from the generated
 * timetable via teacherWorkloadService (active period); everyone else from
 * their per-day workSchedule. Blank cells wherever a datum is missing.
 */
import { Request, Response } from 'express';
import ExcelJS from 'exceljs';
import { Person, SchoolPeriod } from '@/models';
import { getTeacherWorkload } from '@/services/teacherWorkloadService';
import { shiftOfSchedule } from '@/services/staffScheduleService';

const GROUP_ORDER = ['administrativo', 'docente', 'obrero', 'otro'] as const;
const GROUP_LABELS: Record<string, string> = {
  administrativo: 'ADMINISTRATIVO',
  docente: 'DOCENTE',
  obrero: 'OBRERO / AMBIENTALISTA',
  otro: 'OTRO',
};

/** Cédula display: digits grouped by thousands with the type prefix — 'V-12.345.678'. */
function formatCedula(documentType: string | null | undefined, document: string | null | undefined): string {
  if (!document) return '';
  const prefix = documentType === 'Extranjero' ? 'E' : documentType === 'Pasaporte' ? 'P' : 'V';
  if (documentType === 'Pasaporte') return document;
  const digits = document.replace(/\D/g, '');
  if (!digits) return document;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${prefix}-${grouped}`;
}

function formatHireDate(raw: unknown): string {
  if (!raw) return '';
  const str = String(raw).slice(0, 10); // DATEONLY serializes as 'YYYY-MM-DD'
  const [y, m, d] = str.split('-');
  if (!y || !m || !d) return '';
  return `${d}/${m}/${y}`;
}

export const exportPayroll = async (req: Request, res: Response) => {
  try {
    const sessionRoles: string[] = (req.session as any).user?.roles || [];
    if (!sessionRoles.includes('Master') && !sessionRoles.includes('Administrador')) {
      return res.status(403).json({ message: 'No autorizado para exportar la nómina' });
    }

    const people = await Person.findAll({
      where: { staffType: GROUP_ORDER as unknown as string[] },
      order: [['lastName', 'ASC'], ['firstName', 'ASC']],
    });

    // Times render in the academic time format (12/24h).

    // Teachers' weekly hours come from the generated timetable of the active period.
    const activePeriod = await SchoolPeriod.findOne({ where: { status: 'activo' } });
    const workloadByTeacher = new Map<number, number>();
    if (activePeriod) {
      const workload = await getTeacherWorkload(activePeriod.id);
      for (const entry of workload) workloadByTeacher.set(entry.teacherId, entry.totalHours);
    }

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Nómina');

    sheet.columns = [
      { width: 5 },   // N°
      { width: 32 },  // Apellidos y Nombres
      { width: 16 },  // Cédula
      { width: 20 },  // Cargo
      { width: 36 },  // Horario
      { width: 10 },  // Hrs/sem
      { width: 14 },  // Fecha de ingreso
    ];

    const thinBorder: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: 'FF999999' } };
    const mediumBorder: Partial<ExcelJS.Border> = { style: 'medium', color: { argb: 'FF333333' } };

    // Title
    sheet.mergeCells(1, 1, 1, 7);
    const titleCell = sheet.getCell(1, 1);
    titleCell.value = `NÓMINA DEL PERSONAL${activePeriod ? ` — ${activePeriod.name}` : ''}`;
    titleCell.font = { bold: true, size: 14, name: 'Arial' };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.getRow(1).height = 24;

    sheet.mergeCells(2, 1, 2, 7);
    const dateCell = sheet.getCell(2, 1);
    const today = new Date();
    dateCell.value = `Generada el ${today.toLocaleDateString('es-VE', { day: '2-digit', month: '2-digit', year: 'numeric' })}`;
    dateCell.font = { size: 9, italic: true, color: { argb: 'FF666666' }, name: 'Arial' };
    dateCell.alignment = { horizontal: 'center', vertical: 'middle' };

    let currentRow = 4;
    let totalWorkers = 0;
    const groupHeaderFill: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
    const columnHeaderFill: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E2F3' } };

    for (const groupKey of GROUP_ORDER) {
      const members = people.filter(p => p.staffType === groupKey);
      if (members.length === 0) continue;

      // Group header band
      sheet.mergeCells(currentRow, 1, currentRow, 7);
      const groupCell = sheet.getCell(currentRow, 1);
      groupCell.value = GROUP_LABELS[groupKey];
      groupCell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' }, name: 'Arial' };
      groupCell.fill = groupHeaderFill;
      groupCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
      sheet.getRow(currentRow).height = 20;
      for (let c = 1; c <= 7; c++) {
        sheet.getCell(currentRow, c).fill = groupHeaderFill;
        sheet.getCell(currentRow, c).border = { top: mediumBorder, bottom: mediumBorder, left: c === 1 ? mediumBorder : undefined, right: c === 7 ? mediumBorder : undefined };
      }
      currentRow++;

      // Column headers
      const headers = ['N°', 'Apellidos y Nombres', 'Cédula', 'Cargo', 'Horario', 'Hrs/sem', 'Fecha de ingreso'];
      const headerRow = sheet.getRow(currentRow);
      headers.forEach((h, i) => {
        const cell = headerRow.getCell(i + 1);
        cell.value = h;
        cell.font = { bold: true, size: 9, name: 'Arial' };
        cell.fill = columnHeaderFill;
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder };
      });
      currentRow++;

      // Member rows — numbering restarts per group
      members.forEach((person, index) => {
        const row = sheet.getRow(currentRow);
        const isTeacher = person.staffType === 'docente';
        const schedule = person.workSchedule || null;
        // Weekly hours only for teachers (derived from the generated academic
        // schedule); everyone else's column stays blank per admin's request.
        const hours = isTeacher ? (workloadByTeacher.get(person.id) ?? null) : null;
        // Schedule cell: teachers follow the academic timetable; the rest just
        // show their shift label — the detailed clock times stay in the system.
        const shift = shiftOfSchedule(schedule);
        const scheduleText = isTeacher
          ? 'Según horario'
          : shift === 'manana' ? 'Mañana' : shift === 'tarde' ? 'Tarde' : shift === 'mixto' ? 'Mixto' : '';

        const values = [
          index + 1,
          `${person.lastName}, ${person.firstName}`,
          formatCedula(person.documentType, person.document),
          person.position || '',
          scheduleText,
          hours ?? '',
          formatHireDate(person.hireDate),
        ];
        values.forEach((v, i) => {
          const cell = row.getCell(i + 1);
          cell.value = v;
          cell.font = { size: 9, name: 'Arial' };
          cell.border = { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder };
          cell.alignment = {
            horizontal: i === 0 || i === 5 || i === 6 ? 'center' : 'left',
            vertical: 'middle',
            wrapText: i === 4,
          };
        });
        if (hours != null) row.getCell(6).numFmt = '0.#';
        totalWorkers++;
        currentRow++;
      });

      currentRow++; // blank row between groups
    }

    // Grand total — group numbering already states each group's headcount.
    sheet.mergeCells(currentRow, 1, currentRow, 7);
    const totalCell = sheet.getCell(currentRow, 1);
    totalCell.value = `TOTAL DE TRABAJADORES: ${totalWorkers}`;
    totalCell.font = { bold: true, size: 11, name: 'Arial' };
    totalCell.alignment = { horizontal: 'right', vertical: 'middle' };
    totalCell.border = { top: mediumBorder };
    sheet.getRow(currentRow).height = 20;

    sheet.pageSetup = {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    };

    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="nomina-personal.xlsx"');
    return res.send(buffer);
  } catch (error) {
    console.error('[exportPayroll] Error:', error);
    return res.status(500).json({ message: 'Error al generar la nómina del personal' });
  }
};
