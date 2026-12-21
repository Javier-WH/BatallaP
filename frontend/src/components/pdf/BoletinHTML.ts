import { sortBoletinStudents } from '@/utils/studentSort';

export interface BoletinHTMLTerm { id: number; name: string; order: number | null; }
export interface BoletinHTMLLetterGrade { letter: string; max: number; }
export interface BoletinHTMLSubject {
  id: number;
  name: string;
  teacherName?: string;
  usesLiteralGrades?: boolean;
  includeInAverage?: boolean;
  /** Enrolled but not taken (repeater who already passed it): printed as N, outside the average. */
  notTaken?: boolean;
  lapsos: { termId: number; termName: string; score: number }[];
  finalScore: number | null;
  status: string;
}
export interface BoletinHTMLStudent {
  inscriptionId: number;
  firstName: string;
  lastName: string;
  document: string;
  documentType?: string;
  sectionName: string;
  sectionId?: number;
  guideTeacher?: string;
  subjects: BoletinHTMLSubject[];
  /** Repeater: how many subjects he does not take / takes (the average only counts the latter). */
  notTakenCount?: number;
  takenCount?: number;
  rankTrend?: 'up' | 'down' | 'same' | null;
  observation?: string;
  listNumber?: number;
  rosterNumber?: number | null;
  rankPosition?: number;
  rankTotal?: number;
  hasBackendRank?: boolean;
}
export interface BoletinHTMLData {
  institution: {
    name: string;
    period: string;
    code: string;
    principal: string;
    address?: string;
    phone?: string;
    municipality?: string;
    state?: string;
  };
  passingGrade?: number;
  maxGrade?: number;
  grade: { id: number; name: string };
  terms: BoletinHTMLTerm[];
  students: BoletinHTMLStudent[];
  letterGrades?: BoletinHTMLLetterGrade[];
  logoBase64?: string | null;
}

const escapeHtml = (s: string): string =>
  (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const formatScore = (score: number | null, maxGrade: number = 20): string => {
  if (score === null || score === undefined) return '—';
  const n = Number(score);
  if (isNaN(n) || n === 0) return '—';
  const digits = Math.max(2, String(maxGrade).length);
  return String(Math.round(n)).padStart(digits, '0');
};

const numericToLetter = (numericGrade: number, letterGrades: BoletinHTMLLetterGrade[]): string => {
  if (!letterGrades || letterGrades.length === 0) return String(numericGrade);
  const sorted = [...letterGrades].sort((a, b) => b.max - a.max);
  for (let i = 0; i < sorted.length; i++) {
    const current = sorted[i];
    const next = sorted[i + 1];
    if (!next) return numericGrade <= current.max ? current.letter : String(numericGrade);
    if (numericGrade > next.max && numericGrade <= current.max) return current.letter;
  }
  return String(numericGrade);
};

const formatScoreForSubject = (
  score: number | null,
  usesLiteral: boolean,
  letterGrades: BoletinHTMLLetterGrade[],
  maxGrade: number = 20,
): string => {
  if (score === null || score === undefined) return '—';
  if (usesLiteral) return numericToLetter(score, letterGrades);
  return formatScore(score, maxGrade);
};

const formatDate = (): string => {
  const d = new Date();
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
};

// Capitalize first letter of each word, rest lowercase (supports ñ and accents)
const toTitleCase = (s: string): string =>
  (s || '').toLowerCase().replace(/(^|[^a-záéíóúñ])([a-záéíóúñ])/gi, (_m, p1, p2) => p1 + p2.toUpperCase());

const buildStudentSheet = (
  student: BoletinHTMLStudent,
  data: BoletinHTMLData,
): string => {
  const { institution, grade, terms, letterGrades = [], passingGrade = 10, maxGrade = 20 } = data;
  const fullName = escapeHtml(`${student.lastName} ${student.firstName}`.trim());
  const doc = escapeHtml(student.document || '—');
  const sectionName = escapeHtml(toTitleCase(student.sectionName || '—'));
  const guideTeacher = escapeHtml(student.guideTeacher || '—');

  // List number badge (inline before name)
  const listNum = student.listNumber;
  const listBadge = listNum
    ? `<span class="list-num">N° ${String(listNum).padStart(2, '0')}</span> `
    : '';

  // Rank position badge (inline after section) with trend arrow
  const rankPos = student.rankPosition;
  const rankTotal = student.rankTotal;
  const trend = student.rankTrend;
  const trendIcon = trend === 'up' ? ' ▲' : trend === 'down' ? ' ▼' : trend === 'same' ? ' = ' : '';
  const trendColor = trend === 'up' ? 'color:#389e0d;' : trend === 'down' ? 'color:#cf1322;' : 'color:#8c8c8c;';
  const trendHtml = trend ? `<span class="rank-trend" style="${trendColor}">${trendIcon}</span>` : '';
  const rankBadge = (rankPos && rankTotal)
    ? ` <span class="rank-badge">Pos. ${rankPos}/${rankTotal}</span>${trendHtml}`
    : '';

  // Logo HTML
  const logoHtml = data.logoBase64
    ? `<img src="${data.logoBase64}" class="logo" alt="logo" />`
    : '';

  // Build grade rows
  const rows = student.subjects.map((subj, idx) => {
    const isEven = idx % 2 === 1;
    const subjName = escapeHtml((subj.name || '').toLocaleUpperCase('es'));
    const teacher = escapeHtml(subj.teacherName || '');
    const usesLiteral = subj.usesLiteralGrades || false;

    if (subj.notTaken) {
      return `<tr${isEven ? ' class="alt"' : ''}>
      <td class="subject">${subjName}</td>
      ${terms.map(() => '<td class="dash">N</td>').join('')}
      <td class="dash">N</td>
      <td class="teacher-cell">${teacher ? escapeHtml(subj.teacherName || '') : '—'}</td>
    </tr>`;
    }

    const lapseCells = terms.map((t) => {
      const lapse = subj.lapsos.find((l) => l.termId === t.id);
      const val = formatScoreForSubject(lapse ? lapse.score : null, usesLiteral, letterGrades, maxGrade);
      const isDash = val === '—';
      const isLetter = usesLiteral && val !== '—';
      const cls = isDash ? 'dash' : isLetter ? 'letter' : '';
      return `<td class="${cls}">${val}</td>`;
    }).join('');

    const finalVal = formatScoreForSubject(subj.finalScore, usesLiteral, letterGrades, maxGrade);
    const finalIsHigh = subj.finalScore !== null && subj.finalScore >= passingGrade && !usesLiteral;
    const finalCls = finalIsHigh ? 'acum high' : finalVal === '—' ? 'dash' : 'acum';
    const finalCell = `<td class="${finalCls}">${finalVal}</td>`;

    const teacherHtml = teacher ? escapeHtml(subj.teacherName || '') : '—';

    return `<tr${isEven ? ' class="alt"' : ''}>
      <td class="subject">${subjName}</td>
      ${lapseCells}
      ${finalCell}
      <td class="teacher-cell">${teacherHtml}</td>
    </tr>`;
  }).join('');

  // Term headers
  const termShortHeaders = terms.map((_t, i) => {
    return `<th>Lapso ${i + 1}</th>`;
  }).join('');

  // Summary stats: average per term (only subjects with includeInAverage=true)
  // Only consider lapsos with a non-null score (council closed for that term)
  // Minimum final grade is 01 — scores of 0 are treated as 1
  const termAverages = terms.map((t) => {
    const eligibleSubjects = student.subjects.filter((s) => s.includeInAverage !== false);
    const scoredSubjects = eligibleSubjects
      .map((s) => {
        const lapse = s.lapsos.find((l) => l.termId === t.id);
        return lapse && lapse.score !== null ? Math.max(1, Number(lapse.score)) : null;
      })
      .filter((v): v is number => v !== null);
    if (scoredSubjects.length === 0) return '—';
    const avg = scoredSubjects.reduce((a, b) => a + b, 0) / scoredSubjects.length;
    return avg.toFixed(2);
  });

  // Definitiva average: average of the rounded finalScore per eligible subject.
  // This matches the official actas/planillas, where each subject's Def. is
  // already rounded to an integer. We average those integers with 2 decimals.
  const eligibleForDef = student.subjects.filter((s) => s.includeInAverage !== false);
  const subjectFinals = eligibleForDef
    .map((s) => (s.finalScore !== null && s.finalScore !== undefined ? Math.max(1, Number(s.finalScore)) : null))
    .filter((v): v is number => v !== null);
  const finalAvg = subjectFinals.length > 0
    ? (subjectFinals.reduce((a, b) => a + b, 0) / subjectFinals.length).toFixed(2)
    : '—';

  const summaryStats = [
    ...termAverages.map((avg, i) => {
      const label = `Lapso ${i + 1}`;
      return `<div class="stat"><div class="n">${avg}</div><div class="l">${escapeHtml(label)}</div></div>`;
    }),
    `<div class="stat"><div class="n">${finalAvg}</div><div class="l">Def.</div></div>`,
  ].join('');

  return `
  <div class="sheet"><div class="sheet-inner">
    <div class="masthead">
      <div class="masthead-left">
        ${logoHtml}
        <div class="masthead-text">
          <p class="eyebrow">${escapeHtml(institution.name || '')}</p>
          <h1>Boletín de calificaciones</h1>
        </div>
      </div>
      <div class="period">
        Período escolar
        <strong>${escapeHtml(institution.period || '')}</strong>
        <span class="emit-date">Emitido: ${formatDate()}</span>
      </div>
    </div>

    <div class="student">
      <div class="field">
        <div class="label">Alumno</div>
        <div class="value big">${listBadge}${fullName}</div>
      </div>
      <div class="field">
        <div class="label">Cédula</div>
        <div class="value">${doc}</div>
      </div>
      <div class="field">
        <div class="label">Sección</div>
        <div class="value">${escapeHtml(toTitleCase(grade.name))} ${sectionName}${rankBadge}</div>
      </div>
      <div class="field">
        <div class="label">Docente guía</div>
        <div class="value">${guideTeacher}</div>
      </div>
    </div>

    <div class="grades">
      <table>
        <thead>
          <tr class="group">
            <th class="subject-group">Asignatura</th>
            <th colspan="${terms.length}">Calificaciones por lapso</th>
            <th>Def.</th>
            <th>Docente</th>
          </tr>
          <tr class="cols">
            <th class="subject">&nbsp;</th>
            ${termShortHeaders}
            <th>Def.</th>
            <th>Nombre</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
    </div>

    <div class="summary">
      ${summaryStats}
    </div>
    ${(student.notTakenCount ?? 0) > 0
      ? `<p class="repeater-note">Estudiante repitiente: el promedio se calcula solo con las ${student.takenCount ?? student.subjects.filter((s) => !s.notTaken).length} materias que cursa; las marcadas con N ya fueron aprobadas.</p>`
      : ''}

    <div class="footer-row">
      <div class="observations">
        <div class="label">Observaciones</div>
        <div>${escapeHtml(student.observation || '')}</div>
      </div>
      <div class="sig">
        <div class="line"></div>
        <div class="role">Docente guía</div>
        <div class="who">${guideTeacher}</div>
      </div>
    </div>
  </div></div>`;
};

export const generateBoletinHTML = (data: BoletinHTMLData): string => {
  // Sort students canonically: section → document type → document number → lastName → firstName
  const sortedStudents = [...data.students];
  sortBoletinStudents(sortedStudents);

  // Official section list number (persisted on the inscription); fall back to
  // the position within this rendered set when it isn't available.
  let currentSection = '';
  let sectionCounter = 0;
  const studentsWithList = sortedStudents.map((s) => {
    if ((s.sectionName || '') !== currentSection) {
      currentSection = s.sectionName || '';
      sectionCounter = 0;
    }
    sectionCounter++;
    return { ...s, listNumber: s.rosterNumber ?? sectionCounter };
  });

  // Compute rank position by general average (definitiva) within the whole set
  // If the backend already provided rankPosition/rankTotal (e.g. single-student query), use those
  const hasBackendRank = studentsWithList.some((s) => s.rankPosition != null && s.rankPosition > 0);

  let studentsWithRank;
  if (hasBackendRank) {
    // Use backend-provided ranks (computed within each section)
    studentsWithRank = studentsWithList.map((s) => ({
      ...s,
      rankPosition: s.rankPosition,
      rankTotal: s.rankTotal,
    }));
  } else {
    // Compute rank locally from the students we have.
    // Use the same method as the Def. stat: average of rounded finalScore
    // per eligible subject (only subjects with includeInAverage).
    const avgMap = studentsWithList.map((s) => {
      const eligible = s.subjects.filter((sub) => sub.includeInAverage !== false);
      const finals = eligible
        .map((sub) => (sub.finalScore !== null && sub.finalScore !== undefined ? Math.max(1, Number(sub.finalScore)) : null))
        .filter((v): v is number => v !== null);
      const avg = finals.length > 0
        ? finals.reduce((a, b) => a + b, 0) / finals.length
        : 0;
      return { inscriptionId: s.inscriptionId, avg };
    });
    const sortedByAvg = [...avgMap].sort((a, b) => b.avg - a.avg);
    const rankMap = new Map<number, { position: number; total: number }>();
    let currentRank = 0;
    let prevAvg: number | null = null;
    sortedByAvg.forEach((entry, idx) => {
      if (prevAvg === null || entry.avg !== prevAvg) {
        currentRank = idx + 1;
        prevAvg = entry.avg;
      }
      rankMap.set(entry.inscriptionId, { position: currentRank, total: sortedByAvg.length });
    });
    studentsWithRank = studentsWithList.map((s) => {
      const rank = rankMap.get(s.inscriptionId);
      return { ...s, rankPosition: rank?.position, rankTotal: rank?.total };
    });
  }

  // Compute per-term ranking to determine the trend (up/down/same) for each
  // student, comparing their rank in the last completed term vs the previous one.
  const completedTermIds = data.terms
    .map((t) => t.id)
    .filter((tid) => studentsWithRank.some((s) => {
      const eligible = s.subjects.filter((sub) => sub.includeInAverage !== false);
      return eligible.some((sub) => {
        const lapse = sub.lapsos.find((l) => l.termId === tid);
        return lapse && lapse.score !== null;
      });
    }));

  let rankTrendMap = new Map<number, 'up' | 'down' | 'same' | null>();
  if (completedTermIds.length >= 2) {
    const lastTermId = completedTermIds[completedTermIds.length - 1];
    const prevTermId = completedTermIds[completedTermIds.length - 2];

    const computeRankForTerm = (termId: number): Map<number, number> => {
      const scores = studentsWithRank.map((s) => {
        const eligible = s.subjects.filter((sub) => sub.includeInAverage !== false);
        const scored = eligible
          .map((sub) => {
            const lapse = sub.lapsos.find((l) => l.termId === termId);
            return lapse && lapse.score !== null ? Math.max(1, Number(lapse.score)) : null;
          })
          .filter((v): v is number => v !== null);
        const avg = scored.length > 0 ? scored.reduce((a, b) => a + b, 0) / scored.length : null;
        return { inscriptionId: s.inscriptionId, avg };
      }).filter((e) => e.avg !== null) as { inscriptionId: number; avg: number }[];
      const sorted = [...scores].sort((a, b) => b.avg - a.avg);
      const rankMap = new Map<number, number>();
      let currentRank = 0;
      let prevAvg: number | null = null;
      sorted.forEach((entry, idx) => {
        if (prevAvg === null || entry.avg !== prevAvg) {
          currentRank = idx + 1;
          prevAvg = entry.avg;
        }
        rankMap.set(entry.inscriptionId, currentRank);
      });
      return rankMap;
    };

    const lastRankMap = computeRankForTerm(lastTermId);
    const prevRankMap = computeRankForTerm(prevTermId);
    studentsWithRank.forEach((s) => {
      const lastPos = lastRankMap.get(s.inscriptionId);
      const prevPos = prevRankMap.get(s.inscriptionId);
      if (lastPos != null && prevPos != null) {
        rankTrendMap.set(s.inscriptionId,
          lastPos < prevPos ? 'up' : lastPos > prevPos ? 'down' : 'same');
      } else {
        rankTrendMap.set(s.inscriptionId, null);
      }
    });
  }

  const studentsWithTrend = studentsWithRank.map((s) => ({
    ...s,
    rankTrend: rankTrendMap.get(s.inscriptionId) ?? null,
  }));

  const enrichedData = { ...data, students: studentsWithTrend };
  const sheetHtmls = studentsWithTrend.map((student) => buildStudentSheet(student, enrichedData));

  // Two boletines per physical page (letter portrait).
  const pages: string[] = [];
  for (let i = 0; i < sheetHtmls.length; i += 2) {
    const pair = sheetHtmls.slice(i, i + 2).join('\n');
    pages.push(`<div class="page">${pair}</div>`);
  }
  const sheets = pages.join('\n');

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>Boletín de Calificaciones</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Inter:wght@400;500;600;700&family=IBM+Plex+Mono:wght@500;600&display=swap');

  :root{
    --navy:#1B2A4A;
    --navy-deep:#101c33;
    --gold:#B08D2B;
    --gold-light:#F3E9CE;
    --paper:#FBF9F4;
    --card:#FFFFFF;
    --ink:#26241F;
    --ink-soft:#5C594F;
    --line:#E4DFD2;
    --sage:#3E6E52;
    --sage-bg:#E9F1EA;
  }

  *{ box-sizing:border-box; margin:0; padding:0; }

  html, body{
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  body{
    background:#DCD6C6;
    font-family:'Inter', sans-serif;
    color:var(--ink);
    padding:16px 0;
  }

  .page{
    display:flex;
    flex-direction:column;
    gap:14px;
    max-width:8in;
    margin:0 auto;
  }

  .sheet{
    background:var(--paper);
    box-shadow:0 6px 20px rgba(16,28,51,0.12);
    display:flex;
    flex-direction:column;
    /* Same slot height for every boletín. Chosen so that two sheets plus
       the .page gap fit on a letter page in both @page-margin and
       marginless print scenarios. Content that exceeds it is NOT clipped —
       the paddings are tuned so the natural height stays under the slot. */
    min-height:132mm;
  }

  .sheet-inner{
    display:flex;
    flex-direction:column;
    flex:1 1 auto;
  }

  /* Masthead */
  .masthead{
    background:var(--navy);
    background-image:linear-gradient(135deg, var(--navy) 0%, var(--navy-deep) 100%);
    color:#fff;
    padding:13px 22px;
    display:flex;
    align-items:center;
    justify-content:space-between;
    border-bottom:3px solid var(--gold);
  }
  .masthead-left{
    display:flex;
    align-items:center;
    gap:12px;
  }
  .masthead .logo{
    width:63px;
    height:63px;
    object-fit:contain;
    flex-shrink:0;
  }
  .masthead-text{
    display:flex;
    flex-direction:column;
  }
  .masthead .eyebrow{
    font-size:11px;
    letter-spacing:.18em;
    text-transform:uppercase;
    color:var(--gold-light);
    font-weight:300;
    margin:0 0 2px;
  }
  .masthead h1{
    font-family:'Fraunces', serif;
    font-weight:600;
    font-size:19px;
    margin:0;
  }
  .masthead .period{
    text-align:right;
    font-size:10px;
    line-height:1.4;
    color:#E9E4D6;
  }
  .masthead .period strong{
    display:block;
    color:#fff;
    font-size:12px;
    font-family:'Fraunces', serif;
    font-weight:600;
  }
  .masthead .period .emit-date{
    display:block;
    font-size:9px;
    color:var(--gold-light);
    margin-top:1px;
  }

  /* Student card */
  .student{
    margin:12px 22px 6px;
    padding:12px 16px;
    background:var(--card);
    border:1px solid var(--line);
    border-left:4px solid var(--gold);
    display:grid;
    grid-template-columns:1fr 1fr;
    gap:6px 24px;
  }
  .student .field{ font-size:11px; }
  .student .label{
    text-transform:uppercase;
    letter-spacing:.07em;
    font-size:8px;
    color:var(--ink-soft);
    font-weight:600;
    margin-bottom:1px;
  }
  .student .value{
    font-size:12px;
    font-weight:600;
    color:var(--navy);
  }
  .student .value.big{
    font-family:'Fraunces', serif;
    font-size:14px;
  }
  .student .list-num{
    display:inline-block;
    background:var(--navy);
    color:#fff;
    font-family:'IBM Plex Mono', monospace;
    font-size:9px;
    font-weight:600;
    padding:1px 6px;
    border-radius:4px;
    margin-right:4px;
    vertical-align:middle;
    letter-spacing:0.04em;
  }
  .student .rank-badge{
    display:inline-block;
    background:var(--gold);
    color:#fff;
    font-family:'IBM Plex Mono', monospace;
    font-size:9px;
    font-weight:600;
    padding:1px 6px;
    border-radius:4px;
    margin-left:4px;
    vertical-align:middle;
    letter-spacing:0.04em;
  }
  .student .rank-trend{
    font-size:10px;
    font-weight:700;
    margin-left:2px;
    vertical-align:middle;
  }

  /* Grades table */
  .grades{
    margin:12px 22px 0;
    flex:1 1 auto;
  }
  .grades table{
    width:100%;
    height:100%;
    border-collapse:collapse;
    background:var(--card);
    font-size:11px;
  }
  .grades thead tr.group th{
    background:var(--navy);
    color:#fff;
    font-size:8px;
    letter-spacing:.07em;
    text-transform:uppercase;
    font-weight:600;
    padding:4px 6px;
    text-align:center;
    border-right:1px solid rgba(255,255,255,0.14);
  }
  .grades thead tr.group th.subject-group{
    text-align:left;
    padding-left:10px;
  }
  .grades thead tr.cols th{
    background:#EDEAE0;
    color:var(--navy);
    font-size:9px;
    font-weight:700;
    padding:4px 6px;
    text-align:center;
    border-bottom:2px solid var(--gold);
    border-right:1px solid var(--line);
  }
  .grades thead tr.cols th.subject{ text-align:left; padding-left:10px; }
  .grades tbody td{
    padding:4px 6px;
    text-align:center;
    border-bottom:1px solid var(--line);
    border-right:1px solid var(--line);
    font-family:'IBM Plex Mono', monospace;
    font-size:11px;
    color:var(--ink);
  }
  .grades tbody td.subject{
    text-align:left;
    padding-left:10px;
    font-family:'Inter', sans-serif;
    font-weight:600;
    color:var(--ink);
    font-size:11px;
  }
  .grades tbody td.teacher-cell{
    text-align:left;
    padding-left:7px;
    font-family:'Inter', sans-serif;
    font-size:8px;
    color:var(--ink-soft);
    font-weight:400;
  }
  .grades tbody tr.alt td{ background:#F7F4EC; }
  .grades tbody td.acum{
    font-weight:700;
    color:var(--navy);
  }
  .grades tbody td.acum.high{ color:var(--sage); background:var(--sage-bg) !important; }
  .grades tbody td.dash{ color:#B7B2A2; }
  .grades tbody td.letter{
    font-weight:700;
    color:var(--gold);
  }

  /* Summary */
  .repeater-note{ margin:6px 0 0; font-size:10px; font-style:italic; color:#5B5A52; }
  .summary{
    margin:12px 22px 0;
    display:grid;
    grid-template-columns:repeat(auto-fit, minmax(80px, 1fr));
    gap:6px;
  }
  .summary .stat{
    background:var(--navy);
    color:#fff;
    padding:7px 7px;
    text-align:center;
  }
  .summary .stat .n{
    font-family:'Fraunces', serif;
    font-weight:600;
    font-size:16px;
    color:var(--gold-light);
  }
  .summary .stat .l{
    font-size:7px;
    text-transform:uppercase;
    letter-spacing:.05em;
    color:#C7CEDC;
    margin-top:1px;
  }

  /* Footer: observations (left) + docente guía signature (right) */
  .footer-row{
    margin:12px 22px 16px;
    display:flex;
    align-items:flex-end;
    gap:16px;
  }
  .observations{
    flex:1;
    padding:10px 12px;
    background:var(--card);
    border:1px solid var(--line);
    min-height:48px;
    max-height:68px;
    overflow:hidden;
    font-size:9px;
    line-height:1.3;
  }
  .observations .label{
    text-transform:uppercase;
    letter-spacing:.07em;
    font-size:8px;
    color:var(--ink-soft);
    font-weight:600;
    margin-bottom:2px;
  }

  /* Signature (single: docente guía) */
  .footer-row .sig{
    width:200px;
    flex-shrink:0;
    text-align:center;
  }
  .footer-row .sig .line{
    border-top:1px solid var(--ink);
    margin:0 7px 3px;
  }
  .footer-row .sig .role{
    font-size:8px;
    text-transform:uppercase;
    letter-spacing:.05em;
    color:var(--ink-soft);
    font-weight:600;
  }
  .footer-row .sig .who{
    font-size:11px;
    font-weight:600;
    color:var(--navy);
    margin-top:1px;
  }

  @media print{
    /* Real, intentional page margins — this is what actually controls
       whitespace now. Do NOT rely on the browser's "Pages per sheet"
       option; print with that set to 1 (off) and Margins: Default so
       this @page rule is respected. */
    @page{ size:letter portrait; margin:5mm 6mm; }

    body{ background:#fff; padding:0; }

    .page{
      max-width:none;
      margin:0;
      gap:2mm;
      page-break-after:always;
      break-after:page;
    }
    .page:last-child{ page-break-after:auto; break-after:auto; }

    .sheet{
      box-shadow:none;
      max-width:none;
      width:100%;
      margin:0;
      /* Fixed mask height. Must match SLOT_MM in the <script> below —
         the script scales .sheet-inner down to this slot when the
         content is taller. No content is ever clipped: the inner is
         visually scaled so its rendered output fits inside the mask. */
      height:133mm;
      overflow:hidden;
      page-break-inside:avoid;
      break-inside:avoid;
    }
  }
</style>
</head>
<body>
${sheets}
<script>
(function () {
  // Each .sheet is a fixed-size print slot (see @media print .sheet height).
  // .sheet-inner holds the real content at its natural size. Before printing,
  // content taller than the slot is visually shrunk with transform:scale so
  // the sheet's overflow:hidden never clips anything.
  //
  // IMPORTANT: beforeprint runs BEFORE print styles apply, so the sheet's
  // clientHeight still reflects screen layout. The slot height is therefore
  // hardcoded here (SLOT_MM) and must match @media print .sheet { height }.
  var SLOT_MM = 133;
  var SLOT_PX = SLOT_MM * 96 / 25.4;

  function fitSheets(isPrint) {
    document.querySelectorAll('.sheet').forEach(function (sheet) {
      var inner = sheet.querySelector('.sheet-inner');
      if (!inner) return;

      // Reset first so we always measure the untransformed natural size.
      inner.style.transform = '';
      inner.style.width = '';
      if (!isPrint) return;

      var naturalHeight = inner.scrollHeight;
      if (naturalHeight > SLOT_PX) {
        var scale = SLOT_PX / naturalHeight;
        inner.style.transformOrigin = 'top left';
        inner.style.transform = 'scale(' + scale + ')';
        inner.style.width = (100 / scale) + '%';
      }
    });
  }

  window.addEventListener('beforeprint', function () { fitSheets(true); });
  window.addEventListener('afterprint', function () { fitSheets(false); });

  if (window.matchMedia) {
    var mq = window.matchMedia('print');
    var handler = function (e) { fitSheets(e.matches); };
    if (mq.addEventListener) mq.addEventListener('change', handler);
    else if (mq.addListener) mq.addListener(handler);
  }
})();
</script>
</body>
</html>`;
};
