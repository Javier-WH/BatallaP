import request from 'supertest';
import ExcelJS from 'exceljs';
import app from '@/app';
import { Person, PersonRole } from '@/models/index';
import { createTestRole, createTestUser } from '../helpers/testData';

/** Payroll export ("nómina del personal") + staff registration without a system account. */
describe('Payroll export and staff employment data', () => {
  let agent: any;

  const loginAsAdmin = async () => {
    const username = `pay_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const { person } = await createTestUser({ username });
    await PersonRole.create({ personId: person.id, roleId: (await createTestRole('Administrador' as any)).id });
    const a = request.agent(app);
    await a.post('/api/auth/login').send({ username, password: 'password123' });
    return a;
  };

  beforeEach(async () => {
    agent = await loginAsAdmin();
  });

  const baseStaff = {
    firstName: 'Luis', lastName: 'Ramírez', documentType: 'Venezolano',
    document: '99887766', gender: 'M', birthdate: '1990-05-10',
    phone1: '0414-555', address: 'Calle 1',
  };

  it('registers staff without a system account and with employment data', async () => {
    const res = await agent.post('/api/auth/register').send({
      ...baseStaff,
      staffType: 'obrero',
      position: 'vigilante',
      hireDate: '2024-02-01',
      workSchedule: [
        { day: 'lunes', morningStart: '07:00', morningEnd: '12:30' },
        { day: 'martes', morningStart: '07:00', morningEnd: '12:30' },
        { day: 'miercoles', afternoonStart: '12:30', afternoonEnd: '17:00' },
      ],
    }).expect(201);

    expect(res.body.user).toBeUndefined();
    const person = await Person.findByPk(res.body.person.id);
    expect(person!.userId).toBeNull();
    expect(person!.staffType).toBe('obrero');
    expect(person!.position).toBe('VIGILANTE'); // uppercased by the Person hook
    expect(String(person!.hireDate).slice(0, 10)).toBe('2024-02-01');
    expect(person!.workSchedule).toHaveLength(3);
  });

  it('rejects half-filled credentials and invalid schedules', async () => {
    await agent.post('/api/auth/register').send({ ...baseStaff, username: 'x' }).expect(400);
    await agent.post('/api/auth/register').send({
      ...baseStaff, workSchedule: [{ day: 'lunes', morningStart: '12:00', morningEnd: '07:00' }],
    }).expect(400);
    await agent.post('/api/auth/register').send({
      ...baseStaff, workSchedule: [
        { day: 'lunes', morningStart: '07:00', morningEnd: '12:00' },
        { day: 'lunes', morningStart: '08:00', morningEnd: '13:00' },
      ],
    }).expect(400);
    // overlapping shifts and half-filled pairs are rejected too
    await agent.post('/api/auth/register').send({
      ...baseStaff, workSchedule: [{ day: 'lunes', morningStart: '07:00', morningEnd: '14:00', afternoonStart: '13:00', afternoonEnd: '17:00' }],
    }).expect(400);
    await agent.post('/api/auth/register').send({
      ...baseStaff, workSchedule: [{ day: 'lunes', morningStart: '07:00' }],
    }).expect(400);
    await agent.post('/api/auth/register').send({ ...baseStaff, staffType: 'astronauta' }).expect(400);
  });

  it('updateUser saves employment data and validates the schedule', async () => {
    const { person } = await createTestUser({ username: `pay_upd_${Date.now()}` });
    await agent.put(`/api/users/${person.id}`).send({
      firstName: 'Ana', lastName: 'Pérez', documentType: 'Venezolano', document: '11222333',
      gender: 'F', birthdate: '1985-03-15',
      staffType: 'administrativo', position: 'Secretaria',
      workSchedule: [{ day: 'sabado', morningStart: '08:00', morningEnd: '12:00' }],
    }).expect(200);

    const updated = await Person.findByPk(person.id);
    expect(updated!.staffType).toBe('administrativo');
    expect(updated!.workSchedule).toEqual([{ day: 'sabado', morningStart: '08:00', morningEnd: '12:00' }]);

    await agent.put(`/api/users/${person.id}`).send({
      firstName: 'Ana', lastName: 'Pérez', documentType: 'Venezolano', document: '11222333',
      gender: 'F', birthdate: '1985-03-15',
      workSchedule: [{ day: 'fundays', morningStart: '08:00', morningEnd: '12:00' }],
    }).expect(400);
  });

  it('exports a grouped Excel with only staffType people, shift labels and a grand total', async () => {
    // obrero with split shifts across the week
    await Person.create({
      firstName: 'Luis', lastName: 'Ramírez', documentType: 'Venezolano', document: '99887766',
      gender: 'M', birthdate: '1990-01-01', staffType: 'obrero', position: 'VIGILANTE',
      hireDate: '2024-02-01',
      workSchedule: [
        { day: 'lunes', morningStart: '07:00', morningEnd: '12:30' },
        { day: 'martes', morningStart: '07:00', morningEnd: '12:30' },
        { day: 'miercoles', afternoonStart: '12:30', afternoonEnd: '17:00' },
        { day: 'jueves', afternoonStart: '12:30', afternoonEnd: '17:00' },
        { day: 'viernes', afternoonStart: '12:30', afternoonEnd: '17:00' },
      ],
    } as any);
    // administrativa with a uniform schedule
    await Person.create({
      firstName: 'María', lastName: 'Pérez', documentType: 'Venezolano', document: '12345678',
      gender: 'F', birthdate: '1988-01-01', staffType: 'administrativo', position: 'SECRETARIA',
      hireDate: '2023-09-01',
      workSchedule: [
        { day: 'lunes', morningStart: '07:30', morningEnd: '13:00' },
        { day: 'martes', morningStart: '07:30', morningEnd: '13:00' },
        { day: 'miercoles', morningStart: '07:30', morningEnd: '13:00' },
        { day: 'jueves', morningStart: '07:30', morningEnd: '13:00' },
        { day: 'viernes', morningStart: '07:30', morningEnd: '13:00' },
      ],
    } as any);
    // a plain student-ish person with no staffType — must NOT appear
    await createTestUser({ username: `pay_np_${Date.now()}`, firstName: 'Noentra', lastName: 'Nómina' });

    const res = await agent.get('/api/users/payroll-export')
      .buffer(true)
      .parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body);
    const sheet = workbook.getWorksheet('Nómina');
    expect(sheet).toBeDefined();

    const texts: string[] = [];
    sheet!.eachRow(row => {
      row.eachCell({ includeEmpty: false }, cell => {
        if (cell.value != null) texts.push(String(cell.value));
      });
    });
    const joined = texts.join('\n');

    // group bands present in the right order
    const idxAdmin = joined.indexOf('ADMINISTRATIVO');
    const idxObrero = joined.indexOf('OBRERO / AMBIENTALISTA');
    expect(idxAdmin).toBeGreaterThanOrEqual(0);
    expect(idxObrero).toBeGreaterThan(idxAdmin);

    // members present, non-staff absent
    expect(joined).toContain('PÉREZ, MARÍA');
    expect(joined).toContain('RAMÍREZ, LUIS');
    expect(joined).not.toContain('NÓMINA, NOENTRA');

    // cédula formatted with prefix and thousands separator
    expect(joined).toContain('V-12.345.678');

    // shift labels, not detailed clock times: the vigilante works mornings AND
    // afternoons across the week → Mixto; the secretaria is mornings only → Mañana
    expect(joined).toContain('Mixto');
    expect(joined).toContain('Mañana');
    expect(joined).not.toContain('07:00');

    // weekly hours stay blank for non-teachers
    expect(joined).not.toContain('24.5');
    expect(joined).not.toContain('27.5');

    // hire dates formatted dd/mm/yyyy
    expect(joined).toContain('01/02/2024');

    // grand total = 2 workers (the logged-in admin has no staffType)
    expect(joined).toContain('TOTAL DE TRABAJADORES: 2');
  });

  it('shows shift labels without clock times regardless of the time_format setting', async () => {
    const { Setting } = require('@/models/index');
    await Setting.findOrCreate({ where: { key: 'time_format' }, defaults: { value: '12' } });
    await Setting.update({ value: '12' }, { where: { key: 'time_format' } });
    await Person.create({
      firstName: 'Luis', lastName: 'Ramírez', documentType: 'Venezolano', document: '99887766',
      gender: 'M', birthdate: '1990-01-01', staffType: 'obrero', position: 'VIGILANTE',
      workSchedule: [{ day: 'lunes', morningStart: '07:00', morningEnd: '12:30' }],
    } as any);

    const res = await agent.get('/api/users/payroll-export')
      .buffer(true)
      .parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body);
    const texts: string[] = [];
    workbook.eachSheet(sheet => sheet.eachRow(row =>
      row.eachCell({ includeEmpty: false }, cell => { if (cell.value != null) texts.push(String(cell.value)); })
    ));
    const joined = texts.join('\n');
    expect(joined).toContain('Mañana');
    expect(joined).not.toContain('7:00');
    expect(joined).not.toContain('07:00');
  });

  it('denies the export to non-admin roles', async () => {
    const username = `pay_ce_${Date.now()}`;
    const { person } = await createTestUser({ username });
    await PersonRole.create({ personId: person.id, roleId: (await createTestRole('Control de Estudios' as any)).id });
    const ceAgent = request.agent(app);
    await ceAgent.post('/api/auth/login').send({ username, password: 'password123' });
    await ceAgent.get('/api/users/payroll-export').expect(403);
  });
});
