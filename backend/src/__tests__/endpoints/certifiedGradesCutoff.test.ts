import request from 'supertest';
import ExcelJS from 'exceljs';
import app from '@/app';
import {
  Person, Grade, Section, Subject, PeriodGrade, PeriodGradeSubject,
  Inscription, InscriptionSubject, SubjectFinalGrade, HistoricalGrade,
  SubjectGroup, InscriptionGroupTermChoice, SubjectTermGrade, Term,
} from '@/models/index';
import {
  createTestUser, createTestPeriod, createTestGrade, createTestSection, createTestSubject, createTestInscription, createTestTerm,
} from '../helpers/testData';

/**
 * Chronological cutoff of the certified-grades export: when the user picks a
 * past period, grades of later periods (e.g. the current year's in-progress,
 * non-final grades) must not leak into the Excel — they corrupt the average
 * with partial data.
 *
 * Scenario: one student with a finalized 4th-year grade (15 → 'QUINCE') in the
 * older period and an in-progress 5th-year grade (18 → 'DIECIOCHO') in the
 * current period. Exporting with the older period as cutoff must keep QUINCE
 * and drop DIECIOCHO; exporting without the cutoff keeps both.
 */
describe('Certified grades chronological cutoff', () => {
  const extractTexts = async (body: any): Promise<string> => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(body);
    const texts: string[] = [];
    workbook.eachSheet(sheet => sheet.eachRow(row =>
      row.eachCell({ includeEmpty: false }, cell => { if (cell.value != null) texts.push(String(cell.value)); })
    ));
    return texts.join('\n');
  };

  const download = (params: Record<string, any>) =>
    request(app).get('/api/certified-grades/export')
      .query(params)
      .buffer(true)
      .parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });

  const buildScenario = async () => {
    // Older period 2030-2031 (closed) and current period 2031-2032 (active).
    const olderPeriod = await createTestPeriod({ status: 'historico', startYear: 2030, endYear: 2031, period: `2030-2031-${Date.now()}` });
    const currentPeriod = await createTestPeriod({ status: 'activo', startYear: 2031, endYear: 2032, period: `2031-2032-${Date.now()}` });

    // Grade entities by year order (the template maps year 4/5 by grade.order)
    // The template maps years by Grade.order — createTestGrade leaves it null
    const grade4 = await createTestGrade({ name: '4to Año' });
    await grade4.update({ order: 4 });
    const grade5 = await createTestGrade({ name: '5to Año' });
    await grade5.update({ order: 5 });
    const section = await createTestSection();
    const subject4 = await createTestSubject({ name: `Física ${Date.now()}` });
    const subject5 = await createTestSubject({ name: `Química ${Date.now()}` });

    // Subject catalogs: grade4 lives in the older period, grade5 in the current one
    const pg4 = await PeriodGrade.create({ schoolPeriodId: olderPeriod.id, gradeId: grade4.id });
    await PeriodGradeSubject.create({ periodGradeId: pg4.id, subjectId: subject4.id });
    const pg5 = await PeriodGrade.create({ schoolPeriodId: currentPeriod.id, gradeId: grade5.id });
    await PeriodGradeSubject.create({ periodGradeId: pg5.id, subjectId: subject5.id });

    const { person } = await createTestUser({ firstName: 'Corte', lastName: 'Cronologico' });

    // 4th year in the older period — finalized grade 15 ('QUINCE')
    const ins4 = await createTestInscription(person.id, olderPeriod.id, grade4.id, section.id);
    const is4 = await InscriptionSubject.create({
      inscriptionId: ins4.id, subjectId: subject4.id,
      schoolPeriodId: olderPeriod.id, gradeId: grade4.id, sectionId: section.id,
    } as any);
    await SubjectFinalGrade.create({
      inscriptionSubjectId: is4.id, finalScore: 15, status: 'aprobada', gradeType: 'regular',
    } as any);

    // 5th year in the current period — in-progress grade 18 ('DIECIOCHO')
    const ins5 = await createTestInscription(person.id, currentPeriod.id, grade5.id, section.id);
    const is5 = await InscriptionSubject.create({
      inscriptionId: ins5.id, subjectId: subject5.id,
      schoolPeriodId: currentPeriod.id, gradeId: grade5.id, sectionId: section.id,
    } as any);
    await SubjectFinalGrade.create({
      inscriptionSubjectId: is5.id, finalScore: 18, status: 'aprobada', gradeType: 'regular',
    } as any);

    return { person, olderPeriod, currentPeriod, grade4, grade5, section };
  };

  it('excludes later-period grades when a cutoff period is given', async () => {
    const { person, olderPeriod } = await buildScenario();

    // Control: without cutoff the export includes both years
    const full = await download({ personId: person.id, template: 'NotasCert_Template.xlsx' }).expect(200);
    const fullText = await extractTexts(full.body);
    expect(fullText).toContain('QUINCE');
    expect(fullText).toContain('DIECIOCHO');

    // With the older period as cutoff: 4th year stays, in-progress 5th goes away
    const cut = await download({
      personId: person.id, template: 'NotasCert_Template.xlsx', schoolPeriodId: olderPeriod.id,
    }).expect(200);
    const cutText = await extractTexts(cut.body);
    expect(cutText).toContain('QUINCE');
    expect(cutText).not.toContain('DIECIOCHO');
  });

  it('applies the cutoff in the section export using the selected period', async () => {
    const { person, olderPeriod, grade4, section } = await buildScenario();

    const res = await request(app).get('/api/certified-grades/export-section')
      .query({
        schoolPeriodId: olderPeriod.id,
        gradeId: grade4.id,
        sectionId: section.id,
        template: 'NotasCert_Template.xlsx',
      })
      .buffer(true)
      .parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);

    const text = await extractTexts(res.body);
    expect(text).toContain('QUINCE');
    expect(text).not.toContain('DIECIOCHO');
    // sanity: the export really is about this student
    expect(text.toUpperCase()).toContain((person.lastName || '').toUpperCase());
  });

  it('keeps historical grades of transfer students and filters them by their own period', async () => {
    // Three periods: the cutoff target (2029-2030), one in between (2030-2031)
    // and the current one (2031-2032). The student never studied here in the
    // cutoff period — their record of those years comes from Notas Históricas.
    const cutoffPeriod = await createTestPeriod({ status: 'historico', startYear: 2029, endYear: 2030, period: `2029-2030-${Date.now()}` });
    const middlePeriod = await createTestPeriod({ status: 'historico', startYear: 2030, endYear: 2031, period: `2030-2031-${Date.now()}` });
    const currentPeriod = await createTestPeriod({ status: 'activo', startYear: 2031, endYear: 2032, period: `2031-2032-${Date.now()}` });

    const grade4 = await createTestGrade({ name: '4to Año' });
    await grade4.update({ order: 4 });
    const grade5 = await createTestGrade({ name: '5to Año' });
    await grade5.update({ order: 5 });
    const section = await createTestSection();
    const subject4 = await createTestSubject({ name: `Historia ${Date.now()}` });
    const subject4late = await createTestSubject({ name: `Geografía ${Date.now()}` });
    const subject5 = await createTestSubject({ name: `Biología ${Date.now()}` });

    // Catalogs so the template rows exist
    const pg4 = await PeriodGrade.create({ schoolPeriodId: cutoffPeriod.id, gradeId: grade4.id });
    await PeriodGradeSubject.create({ periodGradeId: pg4.id, subjectId: subject4.id });
    await PeriodGradeSubject.create({ periodGradeId: pg4.id, subjectId: subject4late.id });
    const pg5 = await PeriodGrade.create({ schoolPeriodId: currentPeriod.id, gradeId: grade5.id });
    await PeriodGradeSubject.create({ periodGradeId: pg5.id, subjectId: subject5.id });

    const { person } = await createTestUser({ firstName: 'Transferido', lastName: 'Externo' });

    // No inscription in the cutoff period: the 4th-year grades are historical.
    // One belongs to the cutoff period (15 → QUINCE, must survive), the other
    // to the in-between period (16 → DIECISÉIS, after the cutoff — must drop).
    await HistoricalGrade.create({
      personId: person.id, gradeId: grade4.id, subjectId: subject4.id,
      schoolPeriodId: cutoffPeriod.id, finalScore: 15, status: 'aprobada', gradeType: 'regular',
    } as any);
    await HistoricalGrade.create({
      personId: person.id, gradeId: grade4.id, subjectId: subject4late.id,
      schoolPeriodId: middlePeriod.id, finalScore: 16, status: 'aprobada', gradeType: 'regular',
    } as any);

    // In-progress 5th year in the current period (18 → DIECIOCHO, must drop)
    const ins5 = await createTestInscription(person.id, currentPeriod.id, grade5.id, section.id);
    const is5 = await InscriptionSubject.create({
      inscriptionId: ins5.id, subjectId: subject5.id,
      schoolPeriodId: currentPeriod.id, gradeId: grade5.id, sectionId: section.id,
    } as any);
    await SubjectFinalGrade.create({
      inscriptionSubjectId: is5.id, finalScore: 18, status: 'aprobada', gradeType: 'regular',
    } as any);

    const res = await download({
      personId: person.id, template: 'NotasCert_Template.xlsx', schoolPeriodId: cutoffPeriod.id,
    }).expect(200);
    const text = await extractTexts(res.body);

    // Historical grade of the cutoff period survives even with no inscription there
    expect(text).toContain('QUINCE');
    // Historical grade of a later period is dropped
    expect(text).not.toContain('DIECISÉIS');
    // In-progress current-period grade is dropped
    expect(text).not.toContain('DIECIOCHO');
  });

  it('shows the group subject name even without grades yet (in-progress year)', async () => {
    const period = await createTestPeriod({ status: 'activo', startYear: 2031, endYear: 2032, period: `2031-2032-g${Date.now()}` });
    const grade5 = await createTestGrade({ name: '5to Año' });
    await grade5.update({ order: 5 });
    const section = await createTestSection();
    const group = await SubjectGroup.create({ name: `Artes ${Date.now()}` } as any);
    const member = await createTestSubject({ name: `Zancudoterapia ${Date.now()}` });
    await member.update({ subjectGroupId: group.id });

    const pg5 = await PeriodGrade.create({ schoolPeriodId: period.id, gradeId: grade5.id });
    await PeriodGradeSubject.create({ periodGradeId: pg5.id, subjectId: member.id });

    const { person } = await createTestUser({ firstName: 'Sinnota', lastName: 'Aun' });
    const ins = await createTestInscription(person.id, period.id, grade5.id, section.id);
    await InscriptionSubject.create({
      inscriptionId: ins.id, subjectId: member.id,
      schoolPeriodId: period.id, gradeId: grade5.id, sectionId: section.id,
    } as any);

    const res = await download({ personId: person.id, template: 'NotasCert_Template.xlsx', schoolPeriodId: period.id }).expect(200);
    const text = await extractTexts(res.body);
    // The member name prints even though there are no grades at all yet
    expect(text.toLowerCase()).toContain('zancudoterapia');
  });

  it('shows only the currently registered group member after a mid-year switch', async () => {
    const period = await createTestPeriod({ status: 'activo', startYear: 2031, endYear: 2032, period: `2031-2032-sw${Date.now()}` });
    const grade5 = await createTestGrade({ name: '5to Año' });
    await grade5.update({ order: 5 });
    const section = await createTestSection();
    const group = await SubjectGroup.create({ name: `GrupoEscenico ${Date.now()}` } as any);
    const oldMember = await createTestSubject({ name: `Desfilologia ${Date.now()}` });
    await oldMember.update({ subjectGroupId: group.id });
    const newMember = await createTestSubject({ name: `Graficologia ${Date.now()}` });
    await newMember.update({ subjectGroupId: group.id });

    const pg5 = await PeriodGrade.create({ schoolPeriodId: period.id, gradeId: grade5.id });
    await PeriodGradeSubject.create({ periodGradeId: pg5.id, subjectId: oldMember.id });
    await PeriodGradeSubject.create({ periodGradeId: pg5.id, subjectId: newMember.id });

    const term1 = await createTestTerm(period.id, { name: 'Lapso 1', order: 1 });
    const term2 = await createTestTerm(period.id, { name: 'Lapso 2', order: 2 });

    const { person } = await createTestUser({ firstName: 'Cambio', lastName: 'Mitad' });
    const ins = await createTestInscription(person.id, period.id, grade5.id, section.id);
    // She started in the old member and earned a term grade there…
    const isOld = await InscriptionSubject.create({
      inscriptionId: ins.id, subjectId: oldMember.id,
      schoolPeriodId: period.id, gradeId: grade5.id, sectionId: section.id,
    } as any);
    await SubjectTermGrade.create({ inscriptionSubjectId: isOld.id, termId: term1.id, score: 17 } as any);
    // …then switched to the new member (both enrollment rows remain)
    const isNew = await InscriptionSubject.create({
      inscriptionId: ins.id, subjectId: newMember.id,
      schoolPeriodId: period.id, gradeId: grade5.id, sectionId: section.id,
    } as any);
    // The latest term choice registers the NEW member
    await InscriptionGroupTermChoice.create({
      inscriptionId: ins.id, subjectGroupId: group.id, termId: term1.id, subjectId: oldMember.id,
    } as any);
    await InscriptionGroupTermChoice.create({
      inscriptionId: ins.id, subjectGroupId: group.id, termId: term2.id, subjectId: newMember.id,
    } as any);
    void isNew;

    const res = await download({ personId: person.id, template: 'NotasCert_Template.xlsx', schoolPeriodId: period.id }).expect(200);
    const text = (await extractTexts(res.body)).toLowerCase();
    // Only the registered member appears — the pre-switch one never does
    expect(text).toContain('graficologia');
    expect(text).not.toContain('desfilologia');
  });
});
