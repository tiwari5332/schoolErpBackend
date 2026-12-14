import 'reflect-metadata';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { AttendanceController } from '../src/modules/attendance/attendance.controller';
import { AttendanceService } from '../src/modules/attendance/attendance.service';
import { PrismaService } from '../src/infra/db/prisma.service';
import { MailService } from '../src/infra/mail/mail.service';
import { IdGenerator } from '../src/common/id.generator';
import { Clock } from '../src/common/clock';
import { AuthGuard } from '../src/common/guards/auth.guard';
import { PermissionsGuard } from '../src/common/guards/permissions.guard';
import { EnvelopeInterceptor } from '../src/common/envelope.interceptor';
import { GlobalExceptionFilter } from '../src/common/exception.filter';
import { TokenService } from '../src/modules/auth/token.service';

function createAttendanceSyncMockDb() {
  const tenantAlpha = 'ten_att_alpha';
  const tenantBeta = 'ten_att_beta';

  const tenants = [
    { id: tenantAlpha, name: 'Alpha International School', slug: 'alpha', status: 'ACTIVE' },
    { id: tenantBeta, name: 'Beta Public School', slug: 'beta', status: 'ACTIVE' },
  ];

  const classes = [
    { id: 'cls_8s', tenantId: tenantAlpha, name: 'Grade 8 - Science', displayOrder: 8 },
    { id: 'cls_b1', tenantId: tenantBeta, name: 'Grade 1', displayOrder: 1 },
  ];

  const sections = [
    {
      id: 'sec_8sa',
      tenantId: tenantAlpha,
      classId: 'cls_8s',
      name: 'A',
      classTeacherId: 'stf_ct_a',
    },
    {
      id: 'sec_8sb',
      tenantId: tenantAlpha,
      classId: 'cls_8s',
      name: 'B',
      classTeacherId: 'stf_ct_b',
    },
    {
      id: 'sec_b1a',
      tenantId: tenantBeta,
      classId: 'cls_b1',
      name: 'A',
      classTeacherId: 'stf_beta_ct',
    },
  ];

  const timetableEntries = [
    {
      id: 'tt_1',
      tenantId: tenantAlpha,
      classId: 'cls_8s',
      sectionId: 'sec_8sa',
      dayOfWeek: 1,
      periodId: 'per_1',
      subjectId: 'sbj_phy',
      subjectName: 'Physics',
      teacherId: 'stf_tt_a',
      teacherName: 'Vikram Rao',
    },
    {
      id: 'tt_2',
      tenantId: tenantAlpha,
      classId: 'cls_8s',
      sectionId: 'sec_8sb',
      dayOfWeek: 1,
      periodId: 'per_1',
      subjectId: 'sbj_chem',
      subjectName: 'Chemistry',
      teacherId: 'stf_ct_b',
      teacherName: 'Meera Nair',
    },
  ];

  const staff = [
    {
      id: 'stf_ct_a',
      tenantId: tenantAlpha,
      userId: 'usr_ct_a',
      employeeCode: 'EMP-101',
      fullName: 'Asha Verma',
      department: 'Science',
      designation: 'Senior Teacher',
      email: 'asha@alpha.edu',
      phone: '9000000001',
      status: 'ACTIVE',
      assignments: [{ classId: 'cls_8s', sectionId: 'sec_8sa', isClassTeacher: true }],
    },
    {
      id: 'stf_sub_a',
      tenantId: tenantAlpha,
      userId: 'usr_sub_a',
      employeeCode: 'EMP-102',
      fullName: 'Priya Menon',
      department: 'Mathematics',
      designation: 'TGT Math',
      email: 'priya@alpha.edu',
      phone: '9000000002',
      status: 'ACTIVE',
      assignments: [],
    },
    {
      id: 'stf_tt_a',
      tenantId: tenantAlpha,
      userId: null, // resolved via email/phone fallback
      employeeCode: 'EMP-103',
      fullName: 'Vikram Rao',
      department: 'Science',
      designation: 'Physics Lecturer',
      email: 'vikram@alpha.edu',
      phone: '9000000003',
      status: 'ACTIVE',
      assignments: [],
    },
    {
      id: 'stf_assign_a',
      tenantId: tenantAlpha,
      userId: 'usr_assign_a',
      employeeCode: 'EMP-104',
      fullName: 'Neha Joshi',
      department: 'Languages',
      designation: 'English Teacher',
      email: 'neha@alpha.edu',
      phone: '9000000004',
      status: 'ACTIVE',
      assignments: [{ classId: 'cls_8s', sectionId: 'sec_8sa', subjectId: 'sbj_eng' }],
    },
    {
      id: 'stf_ct_b',
      tenantId: tenantAlpha,
      userId: 'usr_ct_b',
      employeeCode: 'EMP-105',
      fullName: 'Meera Nair',
      department: 'Chemistry',
      designation: 'Class Teacher 8B',
      email: 'meera@alpha.edu',
      phone: '9000000005',
      status: 'ACTIVE',
      assignments: [{ classId: 'cls_8s', sectionId: 'sec_8sb', isClassTeacher: true }],
    },
    {
      id: 'stf_resigned',
      tenantId: tenantAlpha,
      userId: 'usr_resigned',
      employeeCode: 'EMP-109',
      fullName: 'Former Staff',
      department: 'Admin',
      designation: 'Clerk',
      email: 'former@alpha.edu',
      phone: '9000000009',
      status: 'RESIGNED',
      assignments: [{ classId: 'cls_8s', sectionId: 'sec_8sa' }],
    },
    {
      id: 'stf_beta_ct',
      tenantId: tenantBeta,
      userId: 'usr_beta_ct',
      employeeCode: 'B-001',
      fullName: 'Beta Teacher',
      department: 'General',
      designation: 'Teacher',
      email: 'ct@beta.edu',
      phone: '9888888881',
      status: 'ACTIVE',
      assignments: [],
    },
  ];

  const students = [
    {
      id: 'stu_1',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-801',
      rollNo: '01',
      fullName: 'Aarav Sharma',
      classId: 'cls_8s',
      className: 'Grade 8 - Science',
      sectionId: 'sec_8sa',
      sectionName: 'A',
      status: 'ACTIVE',
      attendancePercent: 100,
      guardians: [{ name: 'Raj Sharma', relation: 'FATHER', phone: '9111111101', email: 'p1@alpha.edu', isPrimary: true }],
    },
    {
      id: 'stu_2',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-802',
      rollNo: '02',
      fullName: 'Diya Kapoor',
      classId: 'cls_8s',
      className: 'Grade 8 - Science',
      sectionId: 'sec_8sa',
      sectionName: 'A',
      status: 'ACTIVE',
      attendancePercent: 100,
      guardians: [{ name: 'Sunita Kapoor', relation: 'MOTHER', phone: '9111111102', email: 'p2@alpha.edu', isPrimary: true }],
    },
    {
      id: 'stu_3',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-803',
      rollNo: '03',
      fullName: 'Kabir Verma',
      classId: 'cls_8s',
      className: 'Grade 8 - Science',
      sectionId: 'sec_8sa',
      sectionName: 'A',
      status: 'ACTIVE',
      attendancePercent: 100,
      guardians: [{ name: 'Anil Verma', relation: 'FATHER', phone: '9111111103', email: 'p3@alpha.edu', isPrimary: true }],
    },
    {
      id: 'stu_4',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-804',
      rollNo: '04',
      fullName: 'Sara Ali',
      classId: 'cls_8s',
      className: 'Grade 8 - Science',
      sectionId: 'sec_8sa',
      sectionName: 'A',
      status: 'ACTIVE',
      attendancePercent: 100,
      guardians: [{ name: 'Imran Ali', relation: 'FATHER', phone: '9111111104', email: 'p4@alpha.edu', isPrimary: true }],
    },
    {
      id: 'stu_5_unmarked',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-805',
      rollNo: '01',
      fullName: 'Rohan Das',
      classId: 'cls_8s',
      className: 'Grade 8 - Science',
      sectionId: 'sec_8sb',
      sectionName: 'B',
      status: 'ACTIVE',
      attendancePercent: 0,
      guardians: [{ name: 'Das Parent', relation: 'FATHER', phone: '9111111105', email: 'p5@alpha.edu', isPrimary: true }],
    },
    {
      id: 'stu_beta_1',
      tenantId: tenantBeta,
      admissionNo: 'BETA-101',
      rollNo: '01',
      fullName: 'Beta Student',
      classId: 'cls_b1',
      className: 'Grade 1',
      sectionId: 'sec_b1a',
      sectionName: 'A',
      status: 'ACTIVE',
      attendancePercent: 40,
      guardians: [{ name: 'Beta Parent', relation: 'FATHER', phone: '9999999901', email: 'pb@beta.edu', isPrimary: true }],
    },
  ];

  const users = [
    {
      id: 'usr_admin',
      tenantId: tenantAlpha,
      name: 'Principal Admin',
      email: 'admin@alpha.edu',
      phone: '9000000000',
      roleKey: 'ADMIN',
      status: 'ACTIVE',
      linkedStudentIds: [],
    },
    {
      id: 'usr_ct_a',
      tenantId: tenantAlpha,
      name: 'Asha Verma',
      email: 'asha@alpha.edu',
      phone: '9000000001',
      roleKey: 'TEACHER',
      status: 'ACTIVE',
      linkedStaffId: 'stf_ct_a',
      linkedStudentIds: [],
    },
    {
      id: 'usr_sub_a',
      tenantId: tenantAlpha,
      name: 'Priya Menon',
      email: 'priya@alpha.edu',
      phone: '9000000002',
      roleKey: 'TEACHER',
      status: 'ACTIVE',
      linkedStaffId: 'stf_sub_a',
      linkedStudentIds: [],
    },
    {
      id: 'usr_tt_a',
      tenantId: tenantAlpha,
      name: 'Vikram Rao',
      email: 'vikram@alpha.edu',
      phone: '9000000003',
      roleKey: 'TEACHER',
      status: 'ACTIVE',
      linkedStaffId: null,
      linkedStudentIds: [],
    },
    {
      id: 'usr_assign_a',
      tenantId: tenantAlpha,
      name: 'Neha Joshi',
      email: 'neha@alpha.edu',
      phone: '9000000004',
      roleKey: 'TEACHER',
      status: 'ACTIVE',
      linkedStaffId: 'stf_assign_a',
      linkedStudentIds: [],
    },
    {
      id: 'usr_ct_b',
      tenantId: tenantAlpha,
      name: 'Meera Nair',
      email: 'meera@alpha.edu',
      phone: '9000000005',
      roleKey: 'TEACHER',
      status: 'ACTIVE',
      linkedStaffId: 'stf_ct_b',
      linkedStudentIds: [],
    },
    {
      id: 'usr_resigned',
      tenantId: tenantAlpha,
      name: 'Former Staff',
      email: 'former@alpha.edu',
      phone: '9000000009',
      roleKey: 'TEACHER',
      status: 'INACTIVE',
      linkedStaffId: 'stf_resigned',
      linkedStudentIds: [],
    },
    {
      id: 'usr_p1',
      tenantId: tenantAlpha,
      name: 'Raj Sharma',
      email: 'p1@alpha.edu',
      phone: '9111111101',
      roleKey: 'PARENT',
      status: 'ACTIVE',
      linkedStudentIds: ['stu_1'],
    },
    {
      id: 'usr_p2',
      tenantId: tenantAlpha,
      name: 'Sunita Kapoor',
      email: 'p2@alpha.edu',
      phone: '9111111102',
      roleKey: 'PARENT',
      status: 'ACTIVE',
      linkedStudentIds: ['stu_2'],
    },
    {
      id: 'usr_p3',
      tenantId: tenantAlpha,
      name: 'Anil Verma',
      email: 'p3@alpha.edu',
      phone: '9111111103',
      roleKey: 'PARENT',
      status: 'ACTIVE',
      linkedStudentIds: ['stu_3'],
    },
    {
      id: 'usr_p4',
      tenantId: tenantAlpha,
      name: 'Imran Ali',
      email: 'p4@alpha.edu',
      phone: '9111111104',
      roleKey: 'PARENT',
      status: 'ACTIVE',
      linkedStudentIds: ['stu_4'],
    },
    {
      id: 'usr_beta_ct',
      tenantId: tenantBeta,
      name: 'Beta Teacher',
      email: 'ct@beta.edu',
      phone: '9888888881',
      roleKey: 'TEACHER',
      status: 'ACTIVE',
      linkedStaffId: 'stf_beta_ct',
      linkedStudentIds: [],
    },
    {
      id: 'usr_beta_p',
      tenantId: tenantBeta,
      name: 'Beta Parent',
      email: 'pb@beta.edu',
      phone: '9999999901',
      roleKey: 'PARENT',
      status: 'ACTIVE',
      linkedStudentIds: ['stu_beta_1'],
    },
  ];

  const studentAttendance: any[] = [];
  const staffAttendance: any[] = [];
  const calendarEvents: any[] = [];
  const notifications: any[] = [];
  const leaves: any[] = [];

  const matchField = (actual: any, cond: any): boolean => {
    if (cond === undefined) return true;
    if (cond === null) return actual == null;
    if (typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ('in' in cond && Array.isArray(cond.in)) return cond.in.includes(actual);
      if ('lte' in cond && !(actual <= cond.lte)) return false;
      if ('gte' in cond && !(actual >= cond.gte)) return false;
      if ('startsWith' in cond && !String(actual || '').startsWith(cond.startsWith)) return false;
      if ('gt' in cond) return Number(actual) > Number(cond.gt);
      return true;
    }
    return actual === cond;
  };

  const matchWhere = (row: any, where: any): boolean => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (k === 'OR' && Array.isArray(v)) {
        if (!v.some((sub) => matchWhere(row, sub))) return false;
        continue;
      }
      if (!matchField(row[k], v)) return false;
    }
    return true;
  };

  const prisma: any = {
    tenant: {
      findFirst: vi.fn(async ({ where }: any) => tenants.find((t) => matchWhere(t, where)) || null),
    },
    schoolClass: {
      findMany: vi.fn(async ({ where }: any) => classes.filter((c) => matchWhere(c, where))),
    },
    classSection: {
      findMany: vi.fn(async ({ where }: any) => sections.filter((s) => matchWhere(s, where))),
    },
    saasTimetableEntry: {
      findMany: vi.fn(async ({ where }: any) =>
        timetableEntries.filter((e) => matchWhere(e, where)),
      ),
    },
    saasStaff: {
      findFirst: vi.fn(async ({ where }: any) => staff.find((s) => matchWhere(s, where)) || null),
      findMany: vi.fn(async ({ where }: any) => staff.filter((s) => matchWhere(s, where))),
    },
    saasStudent: {
      findFirst: vi.fn(async ({ where }: any) => students.find((s) => matchWhere(s, where)) || null),
      findMany: vi.fn(async ({ where }: any) => students.filter((s) => matchWhere(s, where))),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = students.findIndex((s) => s.id === where.id);
        if (idx >= 0) {
          students[idx] = { ...students[idx], ...data };
          return students[idx];
        }
        return null;
      }),
    },
    user: {
      findFirst: vi.fn(async ({ where }: any) => users.find((u) => matchWhere(u, where)) || null),
      findUnique: vi.fn(async ({ where }: any) => users.find((u) => matchWhere(u, where)) || null),
      findMany: vi.fn(async ({ where }: any) => users.filter((u) => matchWhere(u, where))),
    },
    calendarEvent: {
      findFirst: vi.fn(
        async ({ where }: any) => calendarEvents.find((c) => matchWhere(c, where)) || null,
      ),
      findMany: vi.fn(async ({ where }: any) => calendarEvents.filter((c) => matchWhere(c, where))),
    },
    saasLeave: {
      findFirst: vi.fn(async ({ where }: any) => leaves.find((l) => matchWhere(l, where)) || null),
    },
    saasStudentAttendance: {
      findMany: vi.fn(async ({ where }: any) =>
        studentAttendance.filter((a) => matchWhere(a, where)),
      ),
      findFirst: vi.fn(
        async ({ where }: any) => studentAttendance.find((a) => matchWhere(a, where)) || null,
      ),
      create: vi.fn(async ({ data }: any) => {
        const rec = { ...data, createdAt: new Date(), updatedAt: new Date() };
        studentAttendance.push(rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = studentAttendance.findIndex((a) => a.id === where.id);
        if (idx >= 0) {
          studentAttendance[idx] = { ...studentAttendance[idx], ...data, updatedAt: new Date() };
          return studentAttendance[idx];
        }
        return null;
      }),
    },
    saasStaffAttendance: {
      findMany: vi.fn(async ({ where }: any) =>
        staffAttendance.filter((a) => matchWhere(a, where)),
      ),
      findFirst: vi.fn(
        async ({ where }: any) => staffAttendance.find((a) => matchWhere(a, where)) || null,
      ),
      create: vi.fn(async ({ data }: any) => {
        const rec = { ...data, createdAt: new Date(), updatedAt: new Date(), markedAt: data.markedAt || new Date() };
        staffAttendance.push(rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = staffAttendance.findIndex((a) => a.id === where.id);
        if (idx >= 0) {
          staffAttendance[idx] = { ...staffAttendance[idx], ...data, updatedAt: new Date() };
          return staffAttendance[idx];
        }
        return null;
      }),
    },
    saasNotification: {
      create: vi.fn(async ({ data }: any) => {
        const rec = { ...data, createdAt: data.createdAt || new Date() };
        notifications.push(rec);
        return rec;
      }),
      createMany: vi.fn(async ({ data }: any) => {
        for (const item of data) {
          notifications.push({ ...item, createdAt: item.createdAt || new Date() });
        }
        return { count: data.length };
      }),
    },
    $executeRawUnsafe: vi.fn(async () => 0),
    $queryRawUnsafe: vi.fn(async (sql: string, ...params: any[]) => {
      if (sql.includes('FROM saas_section_subject_mappings') && sql.includes('m.section_id = $2')) {
        const [tid, sectionId] = params;
        if (tid === tenantAlpha && sectionId === 'sec_8sa') {
          return [{ teacherId: 'stf_sub_a', sectionId: 'sec_8sa' }];
        }
      }
      return [];
    }),
  };

  return {
    prisma,
    tenantAlpha,
    tenantBeta,
    students,
    staff,
    studentAttendance,
    staffAttendance,
    calendarEvents,
    notifications,
  };
}

describe('Attendance Module Sync Features (Section 8.6.4)', () => {
  let app: NestFastifyApplication;
  let db: ReturnType<typeof createAttendanceSyncMockDb>;
  let mailMock: { sendNotificationEmail: ReturnType<typeof vi.fn> };
  const tokenService = new TokenService();
  const idGen = new IdGenerator();
  const clock = new Clock();

  const tokenFor = (opts: {
    userId: string;
    tenantId: string;
    roleKey: string;
    permissions?: string[];
    linkedStaffId?: string | null;
  }) =>
    tokenService.generateAccessToken({
      id: opts.userId,
      tenantId: opts.tenantId,
      schoolId: opts.tenantId,
      roleId: `rol_${opts.roleKey.toLowerCase()}`,
      roleKey: opts.roleKey,
      roleName: opts.roleKey,
      linkedStaffId: opts.linkedStaffId ?? null,
      permissions: opts.permissions || [],
    });

  beforeEach(async () => {
    db = createAttendanceSyncMockDb();
    mailMock = {
      sendNotificationEmail: vi.fn(async () => true),
    };
    const reflector = new Reflector();

    Reflect.defineMetadata('design:paramtypes', [AttendanceService], AttendanceController);

    const moduleRef = await Test.createTestingModule({
      controllers: [AttendanceController],
      providers: [
        {
          provide: AttendanceService,
          useFactory: () => new AttendanceService(db.prisma, clock, idGen, mailMock as unknown as MailService),
        },
        { provide: PrismaService, useValue: db.prisma },
      ],
    }).compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalGuards(new AuthGuard(reflector), new PermissionsGuard(reflector));
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it('enforces .view | .mark OR-guards on student & staff read routes and protects write routes & /staff/me', async () => {
    const stuMarkOnlyToken = tokenFor({
      userId: 'usr_ct_a',
      tenantId: db.tenantAlpha,
      roleKey: 'CUSTOM_TEACHER',
      permissions: ['attendance.student.mark'], // NO attendance.student.view
    });
    const stuViewOnlyToken = tokenFor({
      userId: 'usr_principal',
      tenantId: db.tenantAlpha,
      roleKey: 'PRINCIPAL',
      permissions: ['attendance.student.view'],
    });
    const hrManagerToken = tokenFor({
      userId: 'usr_hr',
      tenantId: db.tenantAlpha,
      roleKey: 'HR_MANAGER',
      permissions: ['attendance.staff.view', 'attendance.staff.mark'],
    });
    const staffMarkOnlyToken = tokenFor({
      userId: 'usr_sub_a',
      tenantId: db.tenantAlpha,
      roleKey: 'CUSTOM_HR',
      permissions: ['attendance.staff.mark'], // NO attendance.staff.view
    });
    const staffViewOnlyToken = tokenFor({
      userId: 'usr_auditor',
      tenantId: db.tenantAlpha,
      roleKey: 'PRINCIPAL',
      permissions: ['attendance.staff.view'],
    });
    const coordinatorToken = tokenFor({
      userId: 'usr_ct_a',
      tenantId: db.tenantAlpha,
      roleKey: 'CUSTOM_COORDINATOR',
      permissions: [], // zero attendance permissions, still non-portal staff
    });
    const parentToken = tokenFor({
      userId: 'usr_p1',
      tenantId: db.tenantAlpha,
      roleKey: 'PARENT',
      permissions: [],
    });

    // 1. attendance.student.mark WITHOUT attendance.student.view can read all 4 student GET routes
    for (const url of [
      '/api/v1/attendance/students?classId=cls_8s&sectionId=sec_8sa&date=2026-12-12',
      '/api/v1/attendance/students/summary?date=2026-12-12',
      '/api/v1/attendance/students/monthly?classId=cls_8s&sectionId=sec_8sa&month=2026-12',
      '/api/v1/attendance/students/low-attendance',
    ]) {
      const res = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${stuMarkOnlyToken}` },
      });
      expect(res.statusCode).toBe(200);
    }

    // 2. attendance.student.view ONLY can read, but gets 403 on write & notify
    const viewSummary = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/students/summary?date=2026-12-12',
      headers: { authorization: `Bearer ${stuViewOnlyToken}` },
    });
    expect(viewSummary.statusCode).toBe(200);

    const viewOnlyPost = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/students',
      headers: { authorization: `Bearer ${stuViewOnlyToken}` },
      payload: {
        classId: 'cls_8s',
        sectionId: 'sec_8sa',
        date: '2026-12-12',
        records: [{ studentId: 'stu_1', status: 'PRESENT' }],
      },
    });
    expect(viewOnlyPost.statusCode).toBe(403);

    const viewOnlyNotify = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/students/low-attendance/notify',
      headers: { authorization: `Bearer ${stuViewOnlyToken}` },
      payload: { studentIds: ['stu_1'] },
    });
    expect(viewOnlyNotify.statusCode).toBe(403);

    // 3. HR_MANAGER can access staff routes, blocked 403 from student routes
    const hrStaffGet = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/staff?date=2026-12-12',
      headers: { authorization: `Bearer ${hrManagerToken}` },
    });
    expect(hrStaffGet.statusCode).toBe(200);

    const hrStudentSummary = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/students/summary?date=2026-12-12',
      headers: { authorization: `Bearer ${hrManagerToken}` },
    });
    expect(hrStudentSummary.statusCode).toBe(403);

    // 4. attendance.staff.mark WITHOUT attendance.staff.view can call staff GET & monthly GET
    for (const url of [
      '/api/v1/attendance/staff?date=2026-12-12',
      '/api/v1/attendance/staff/monthly?month=2026-12',
    ]) {
      const res = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${staffMarkOnlyToken}` },
      });
      expect(res.statusCode).toBe(200);
    }

    // 5. attendance.staff.view ONLY blocked 403 from staff POST & self check-in
    const staffViewPost = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/staff',
      headers: { authorization: `Bearer ${staffViewOnlyToken}` },
      payload: {
        date: '2026-12-12',
        records: [{ staffId: 'stf_ct_a', status: 'PRESENT' }],
      },
    });
    expect(staffViewPost.statusCode).toBe(403);

    const staffViewCheckIn = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/staff/check-in',
      headers: { authorization: `Bearer ${staffViewOnlyToken}` },
      payload: { action: 'CHECK_IN' },
    });
    expect(staffViewCheckIn.statusCode).toBe(403);

    // 6. GET /attendance/staff/me stays open to authenticated non-portal staff, rejects PARENT
    const meStaff = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/staff/me',
      headers: { authorization: `Bearer ${coordinatorToken}` },
    });
    expect(meStaff.statusCode).toBe(200);

    const meParent = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/staff/me',
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(meParent.statusCode).toBe(403);
  });

  it('preserves existing staff remark & source when omitted, updates when provided, and dispatches STAFF_ATTENDANCE notifications excluding actor', async () => {
    const adminToken = tokenFor({
      userId: 'usr_admin',
      tenantId: db.tenantAlpha,
      roleKey: 'ADMIN',
      permissions: ['attendance.staff.view', 'attendance.staff.mark'],
    });
    const teacherToken = tokenFor({
      userId: 'usr_ct_a',
      tenantId: db.tenantAlpha,
      roleKey: 'TEACHER',
      linkedStaffId: 'stf_ct_a',
      permissions: ['attendance.staff.mark'],
    });

    // Teacher self check-in with GPS -> sets MOBILE_GPS source & GPS Geofence remark
    const punchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/staff/check-in',
      headers: { authorization: `Bearer ${teacherToken}` },
      payload: { action: 'CHECK_IN', lat: 28.5355, lng: 77.391 },
    });
    expect(punchRes.statusCode).toBe(200);
    const today = clock.now().toISOString().split('T')[0];

    const punchedRow = db.staffAttendance.find((a) => a.staffId === 'stf_ct_a' && a.date === today);
    expect(punchedRow.source).toBe('MOBILE_GPS');
    expect(punchedRow.remark).toContain('GPS Verified');

    // Admin saves staff roll call WITHOUT remark & source (simulating AttendanceView.tsx)
    // Also marks stf_tt_a (no userId, email fallback) and stf_resigned (inactive, must NOT notify)
    db.notifications.length = 0;
    const saveOmittingRemark = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/staff',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        date: today,
        records: [
          { staffId: 'stf_ct_a', status: 'PRESENT' },
          { staffId: 'stf_tt_a', status: 'HALF_DAY', checkIn: '08:30', checkOut: '12:30', remark: 'Half day approved' },
          { staffId: 'stf_resigned', status: 'ABSENT' },
        ],
      },
    });
    expect(saveOmittingRemark.statusCode).toBe(200);
    expect(saveOmittingRemark.json().data).toEqual({
      present: 1,
      absent: 1,
      leave: 1,
      notified: 2,
    });

    // Verify GPS remark & MOBILE_GPS source were preserved!
    const preservedRow = db.staffAttendance.find((a) => a.staffId === 'stf_ct_a' && a.date === today);
    expect(preservedRow.remark).toContain('GPS Verified');
    expect(preservedRow.source).toBe('MOBILE_GPS');

    // New row created by admin defaulted to MANUAL
    const ttRow = db.staffAttendance.find((a) => a.staffId === 'stf_tt_a' && a.date === today);
    expect(ttRow.source).toBe('MANUAL');
    expect(ttRow.remark).toBe('Half day approved');

    // Verify STAFF_ATTENDANCE notifications dispatched (including email fallback usr_tt_a, excluding resigned & beta)
    expect(db.notifications.map((n) => n.userId).sort()).toEqual(['usr_ct_a', 'usr_tt_a']);
    expect(db.notifications.every((n) => n.type === 'STAFF_ATTENDANCE' && n.link === '/attendance')).toBe(true);
    const ttNotif = db.notifications.find((n) => n.userId === 'usr_tt_a');
    expect(ttNotif.body).toContain('HALF DAY');
    expect(ttNotif.body).toContain('Principal Admin');
    expect(ttNotif.body).toContain('In: 08:30');
    expect(ttNotif.body).toContain('Out: 12:30');
    expect(ttNotif.body).toContain('Half day approved');

    // Actor self-exclusion & explicit remark clear + notifyStaff: false
    db.notifications.length = 0;
    const teacherSelfSave = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/staff',
      headers: { authorization: `Bearer ${teacherToken}` },
      payload: {
        date: today,
        records: [
          { staffId: 'stf_ct_a', status: 'PRESENT', remark: null, source: 'MANUAL' },
          { staffId: 'stf_sub_a', status: 'ON_LEAVE' },
        ],
        notifyStaff: true,
      },
    });
    expect(teacherSelfSave.statusCode).toBe(200);
    const clearedRow = db.staffAttendance.find((a) => a.staffId === 'stf_ct_a' && a.date === today);
    expect(clearedRow.remark).toBeNull();
    expect(clearedRow.source).toBe('MANUAL');
    // usr_ct_a (actor) excluded, only usr_sub_a notified
    expect(db.notifications.map((n) => n.userId)).toEqual(['usr_sub_a']);

    // notifyStaff: false suppresses all staff notifications
    db.notifications.length = 0;
    const silentSave = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/staff',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        date: today,
        records: [{ staffId: 'stf_sub_a', status: 'PRESENT' }],
        notifyStaff: false,
      },
    });
    expect(silentSave.statusCode).toBe(200);
    expect(silentSave.json().data.notified).toBe(0);
    expect(db.notifications).toHaveLength(0);
  });

  it('implements notifyParentsMode (NONE/ABSENT_ONLY/EXCEPTIONS/ALL), halfDay counts, and notifyTeachers excluding actor', async () => {
    const adminToken = tokenFor({
      userId: 'usr_admin',
      tenantId: db.tenantAlpha,
      roleKey: 'ADMIN',
      permissions: ['attendance.student.mark', 'attendance.student.view'],
    });
    const classTeacherToken = tokenFor({
      userId: 'usr_ct_a',
      tenantId: db.tenantAlpha,
      roleKey: 'TEACHER',
      linkedStaffId: 'stf_ct_a',
      permissions: ['attendance.student.mark', 'attendance.student.view'],
    });

    const baseRecords = [
      { studentId: 'stu_1', status: 'PRESENT', remark: null },
      { studentId: 'stu_2', status: 'ABSENT', remark: 'Fever' },
      { studentId: 'stu_3', status: 'LATE', remark: 'Bus delay' },
      { studentId: 'stu_4', status: 'HALF_DAY', remark: 'Doctor visit' },
    ];

    // 1. EXCEPTIONS mode by Class Teacher -> notifies ABSENT, LATE, HALF_DAY parents (not PRESENT),
    //    emails ONLY ABSENT (stu_2), and notifies section teachers EXCLUDING actor (usr_ct_a) & EXCLUDING Sec B (usr_ct_b) & resigned (usr_resigned)
    const resExceptions = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/students',
      headers: { authorization: `Bearer ${classTeacherToken}` },
      payload: {
        classId: 'cls_8s',
        sectionId: 'sec_8sa',
        date: '2026-12-10',
        records: baseRecords,
        notifyParentsMode: 'EXCEPTIONS',
        notifyTeachers: true,
      },
    });
    expect(resExceptions.statusCode).toBe(200);
    expect(resExceptions.json().data).toEqual({
      date: '2026-12-10',
      present: 1,
      absent: 1,
      late: 1,
      halfDay: 1,
      notified: 3,
      teachersNotified: 3, // usr_sub_a (mapping), usr_tt_a (timetable), usr_assign_a (assignments); usr_ct_a excluded!
      emailsDelivered: 1, // ONLY stu_2 (ABSENT)
    });
    expect(mailMock.sendNotificationEmail).toHaveBeenCalledTimes(1);
    expect(mailMock.sendNotificationEmail.mock.calls[0][0].to).toBe('p2@alpha.edu');

    const parentNotifsEx = db.notifications.filter((n) => n.type === 'PARENT_ATTENDANCE');
    expect(parentNotifsEx.map((n) => n.userId).sort()).toEqual(['usr_p2', 'usr_p3', 'usr_p4']);
    expect(parentNotifsEx.find((n) => n.userId === 'usr_p2')?.title).toContain('Absence Alert');
    expect(parentNotifsEx.find((n) => n.userId === 'usr_p3')?.title).toContain('Late Arrival Alert');
    expect(parentNotifsEx.find((n) => n.userId === 'usr_p4')?.title).toContain('Half-Day Attendance');

    const teacherNotifsEx = db.notifications.filter((n) => n.type === 'ATTENDANCE');
    expect(teacherNotifsEx.map((n) => n.userId).sort()).toEqual([
      'usr_assign_a',
      'usr_sub_a',
      'usr_tt_a',
    ]);
    expect(teacherNotifsEx[0].title).toBe('Attendance Recorded: Grade 8 - Science - A');
    expect(teacherNotifsEx[0].body).toContain('1 Present, 1 Absent, 1 Late, 1 Half Day');
    expect(teacherNotifsEx[0].link).toBe('/attendance');

    // 2. ALL mode by Admin -> notifies ALL 4 parents (including PRESENT), keeps email scoped to ABSENT only, notifies all 4 sec_8sa teachers
    db.notifications.length = 0;
    mailMock.sendNotificationEmail.mockClear();
    const resAll = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/students',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        classId: 'cls_8s',
        sectionId: 'sec_8sa',
        date: '2026-12-11',
        records: baseRecords,
        notifyParentsMode: 'ALL',
        notifyTeachers: true,
      },
    });
    expect(resAll.statusCode).toBe(200);
    expect(resAll.json().data).toEqual({
      date: '2026-12-11',
      present: 1,
      absent: 1,
      late: 1,
      halfDay: 1,
      notified: 4,
      teachersNotified: 4,
      emailsDelivered: 1,
    });
    expect(mailMock.sendNotificationEmail).toHaveBeenCalledTimes(1);
    expect(
      db.notifications.filter((n) => n.type === 'PARENT_ATTENDANCE').map((n) => n.userId).sort(),
    ).toEqual(['usr_p1', 'usr_p2', 'usr_p3', 'usr_p4']);

    // 3. NONE mode overrides notifyParentsOfAbsent: true, and notifyTeachers: false suppresses teacher notifications
    db.notifications.length = 0;
    mailMock.sendNotificationEmail.mockClear();
    const resNone = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/students',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        classId: 'cls_8s',
        sectionId: 'sec_8sa',
        date: '2026-12-12',
        records: baseRecords,
        notifyParentsOfAbsent: true,
        notifyParentsMode: 'NONE',
        notifyTeachers: false,
      },
    });
    expect(resNone.statusCode).toBe(200);
    expect(resNone.json().data).toEqual({
      date: '2026-12-12',
      present: 1,
      absent: 1,
      late: 1,
      halfDay: 1,
      notified: 0,
      teachersNotified: 0,
      emailsDelivered: 0,
    });
    expect(db.notifications).toHaveLength(0);
    expect(mailMock.sendNotificationEmail).not.toHaveBeenCalled();

    // 4. Backwards compatibility: omitting notifyParentsMode with notifyParentsOfAbsent: true behaves as ABSENT_ONLY
    db.notifications.length = 0;
    mailMock.sendNotificationEmail.mockClear();
    const resLegacy = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/students',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        classId: 'cls_8s',
        sectionId: 'sec_8sa',
        date: '2026-12-13',
        records: baseRecords,
        notifyParentsOfAbsent: true,
        notifyTeachers: false,
      },
    });
    expect(resLegacy.statusCode).toBe(200);
    expect(resLegacy.json().data.notified).toBe(1);
    expect(
      db.notifications.filter((n) => n.type === 'PARENT_ATTENDANCE').map((n) => n.userId),
    ).toEqual(['usr_p2']);
  });

  it('enriches student summary, student monthly, staff daily, and staff monthly with explicit metadata & holidayDates', async () => {
    const adminToken = tokenFor({
      userId: 'usr_admin',
      tenantId: db.tenantAlpha,
      roleKey: 'ADMIN',
      permissions: ['attendance.student.view', 'attendance.student.mark', 'attendance.staff.view', 'attendance.staff.mark'],
    });

    // Multi-day holiday spanning Dec 24-25 + single holiday on Dec 10
    db.calendarEvents.push(
      {
        id: 'evt_h1',
        tenantId: db.tenantAlpha,
        title: 'Founders Day',
        type: 'EVENT',
        isHoliday: true,
        startDate: '2026-12-10',
        endDate: '2026-12-10',
      },
      {
        id: 'evt_h2',
        tenantId: db.tenantAlpha,
        title: 'Winter Break Start',
        type: 'HOLIDAY',
        isHoliday: true,
        startDate: '2026-12-24',
        endDate: '2026-12-25',
      },
      {
        id: 'evt_beta_h',
        tenantId: db.tenantBeta,
        title: 'Beta Holiday',
        type: 'HOLIDAY',
        isHoliday: true,
        startDate: '2026-12-15',
        endDate: '2026-12-15',
      },
    );

    await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/students',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        classId: 'cls_8s',
        sectionId: 'sec_8sa',
        date: '2026-12-10',
        records: [
          { studentId: 'stu_1', status: 'PRESENT' },
          { studentId: 'stu_2', status: 'ABSENT' },
          { studentId: 'stu_3', status: 'LATE' },
          { studentId: 'stu_4', status: 'HALF_DAY' },
        ],
      },
    });

    // 1. Enriched summary with hyphenated className intact, markedByName, isHoliday, unmarked
    const summaryRes = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/students/summary?date=2026-12-10',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(summaryRes.statusCode).toBe(200);
    const summaryData = summaryRes.json().data;
    expect(summaryData.date).toBe('2026-12-10');
    expect(summaryData.isHoliday).toBe(true);
    expect(summaryData.classes).toHaveLength(2);

    const secA = summaryData.classes.find((c: any) => c.sectionId === 'sec_8sa');
    expect(secA).toMatchObject({
      classId: 'cls_8s',
      sectionId: 'sec_8sa',
      className: 'Grade 8 - Science',
      sectionName: 'A',
      label: 'Grade 8 - Science-A',
      total: 4,
      present: 1,
      late: 1,
      halfDay: 1,
      absent: 1,
      unmarked: 0,
      percent: 62.5, // (1 + 1 + 0.5) / 4 = 62.5%
      isMarked: true,
      markedBy: 'usr_admin',
      markedByName: 'Principal Admin',
    });
    expect(secA.markedAt).toBeTruthy();

    const secB = summaryData.classes.find((c: any) => c.sectionId === 'sec_8sb');
    expect(secB).toMatchObject({
      className: 'Grade 8 - Science',
      sectionName: 'B',
      total: 1,
      unmarked: 1,
      isMarked: false,
      markedBy: null,
      markedByName: null,
      markedAt: null,
    });

    // 2. Enriched Student Monthly
    const stuMonthlyRes = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/students/monthly?classId=cls_8s&sectionId=sec_8sa&month=2026-12',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(stuMonthlyRes.statusCode).toBe(200);
    const stuMonthly = stuMonthlyRes.json().data;
    expect(stuMonthly.holidayDates).toEqual(['2026-12-10', '2026-12-24', '2026-12-25']);
    const stu4Row = stuMonthly.students.find((s: any) => s.studentId === 'stu_4');
    expect(stu4Row).toMatchObject({
      rollNo: '04',
      admissionNo: 'ADM-804',
      lateCount: 0,
      halfDayCount: 1,
      totalMarked: 1,
      percent: 50,
    });

    // 3. Enriched Staff Daily & Monthly
    const staffBeforeRes = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/staff?date=2026-12-10',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(staffBeforeRes.statusCode).toBe(200);
    const staffBefore = staffBeforeRes.json().data;
    expect(staffBefore.isHoliday).toBe(true);
    expect(staffBefore.isMarked).toBe(false);
    expect(staffBefore.records[0]).toMatchObject({
      employeeCode: 'EMP-101',
      department: 'Science',
      designation: 'Senior Teacher',
      source: null,
      markedBy: null,
      markedAt: null,
    });

    await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/staff',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        date: '2026-12-10',
        records: [
          { staffId: 'stf_ct_a', status: 'PRESENT', checkIn: '08:10', remark: 'On time' },
          { staffId: 'stf_sub_a', status: 'ON_LEAVE', remark: 'Casual leave' },
          { staffId: 'stf_tt_a', status: 'HALF_DAY', checkIn: '08:15', checkOut: '12:15' },
          { staffId: 'stf_assign_a', status: 'ABSENT' },
        ],
        notifyStaff: false,
      },
    });

    const staffAfterRes = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/staff?date=2026-12-10',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(staffAfterRes.statusCode).toBe(200);
    const staffAfter = staffAfterRes.json().data;
    expect(staffAfter.isHoliday).toBe(true);
    expect(staffAfter.isMarked).toBe(true);
    const ctRecord = staffAfter.records.find((r: any) => r.staffId === 'stf_ct_a');
    expect(ctRecord).toMatchObject({
      employeeCode: 'EMP-101',
      department: 'Science',
      designation: 'Senior Teacher',
      status: 'PRESENT',
      checkIn: '08:10',
      remark: 'On time',
      source: 'MANUAL',
      markedBy: 'usr_admin',
    });
    expect(ctRecord.markedAt).toBeTruthy();

    const staffMonthlyRes = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/staff/monthly?month=2026-12',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(staffMonthlyRes.statusCode).toBe(200);
    const staffMonthly = staffMonthlyRes.json().data;
    expect(staffMonthly.holidayDates).toEqual(['2026-12-10', '2026-12-24', '2026-12-25']);
    expect(staffMonthly.staff.find((s: any) => s.staffId === 'stf_sub_a')).toMatchObject({
      employeeCode: 'EMP-102',
      department: 'Mathematics',
      designation: 'TGT Math',
      presentCount: 0,
      absentCount: 0,
      leaveCount: 1,
      halfDayCount: 0,
      totalMarked: 1,
      percent: 0,
    });
    expect(staffMonthly.staff.find((s: any) => s.staffId === 'stf_tt_a')).toMatchObject({
      employeeCode: 'EMP-103',
      halfDayCount: 1,
      totalMarked: 1,
      percent: 50,
    });
  });

  it('aggregates low-attendance watchlist with pagination/filtering, notifies parents & class teacher, and enforces strict tenant isolation', async () => {
    const alphaAdminToken = tokenFor({
      userId: 'usr_admin',
      tenantId: db.tenantAlpha,
      roleKey: 'ADMIN',
      permissions: ['attendance.student.view', 'attendance.student.mark'],
    });

    // Seed 4 days in Dec 2026 for Alpha students and 4 days for Beta student
    const dates = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
    for (let i = 0; i < dates.length; i++) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/attendance/students',
        headers: { authorization: `Bearer ${alphaAdminToken}` },
        payload: {
          classId: 'cls_8s',
          sectionId: 'sec_8sa',
          date: dates[i],
          records: [
            { studentId: 'stu_1', status: 'PRESENT' }, // 4/4 = 100%
            { studentId: 'stu_2', status: i === 0 ? 'PRESENT' : 'ABSENT' }, // 1/4 = 25%
            { studentId: 'stu_3', status: i < 2 ? 'PRESENT' : i === 2 ? 'HALF_DAY' : 'ABSENT' }, // 2.5/4 = 62.5%
            { studentId: 'stu_4', status: i < 3 ? 'LATE' : 'ABSENT' }, // 3/4 = 75% (not < 75, yes < 80)
          ],
          notifyTeachers: false,
        },
      });
    }

    // Beta student with 25% attendance in Tenant Beta (must NEVER appear in Alpha watchlist)
    db.studentAttendance.push(
      { id: 'att_b1', tenantId: db.tenantBeta, date: '2026-12-01', classId: 'cls_b1', sectionId: 'sec_b1a', studentId: 'stu_beta_1', status: 'ABSENT', markedBy: 'usr_beta_ct', markedAt: new Date() },
      { id: 'att_b2', tenantId: db.tenantBeta, date: '2026-12-02', classId: 'cls_b1', sectionId: 'sec_b1a', studentId: 'stu_beta_1', status: 'ABSENT', markedBy: 'usr_beta_ct', markedAt: new Date() },
    );

    // 1. Default threshold 75% -> returns stu_2 (25%) and stu_3 (62.5%) sorted ascending; excludes stu_4 (75%), stu_5 (0 marks), stu_beta_1
    const lowRes = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/students/low-attendance?month=2026-12&page=1&pageSize=1',
      headers: { authorization: `Bearer ${alphaAdminToken}` },
    });
    expect(lowRes.statusCode).toBe(200);
    const lowData = lowRes.json().data;
    expect(lowData.threshold).toBe(75);
    expect(lowData.totalAtRisk).toBe(2);
    expect(lowData.totalPages).toBe(2);
    expect(lowData.items).toHaveLength(1);
    expect(lowData.items[0]).toMatchObject({
      studentId: 'stu_2',
      admissionNo: 'ADM-802',
      rollNo: '02',
      name: 'Diya Kapoor',
      classId: 'cls_8s',
      className: 'Grade 8 - Science',
      sectionId: 'sec_8sa',
      sectionName: 'A',
      guardianPhone: '9111111102',
      guardianEmail: 'p2@alpha.edu',
      presentDays: 1,
      absentDays: 3,
      lateDays: 0,
      halfDays: 0,
      totalMarked: 4,
      percent: 25,
    });

    // Threshold 80% includes stu_4 (75%)
    const low80 = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/students/low-attendance?threshold=80&classId=cls_8s&sectionId=sec_8sa',
      headers: { authorization: `Bearer ${alphaAdminToken}` },
    });
    expect(low80.statusCode).toBe(200);
    expect(low80.json().data.items.map((i: any) => i.studentId)).toEqual(['stu_2', 'stu_3', 'stu_4']);

    // Validation rejects invalid query bounds
    const badQuery = await app.inject({
      method: 'GET',
      url: '/api/v1/attendance/students/low-attendance?threshold=0',
      headers: { authorization: `Bearer ${alphaAdminToken}` },
    });
    expect(badQuery.statusCode).toBe(422);

    // 2. Notify low attendance (includes cross-tenant stu_beta_1 attempt -> MUST be ignored!)
    db.notifications.length = 0;
    const notifyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/attendance/students/low-attendance/notify',
      headers: { authorization: `Bearer ${alphaAdminToken}` },
      payload: {
        studentIds: ['stu_2', 'stu_3', 'stu_beta_1'],
        threshold: 75,
        customMessage: 'Please meet the class teacher this Friday.',
        notifyParents: true,
        notifyClassTeacher: true,
      },
    });
    expect(notifyRes.statusCode).toBe(200);
    expect(notifyRes.json().data).toEqual({
      threshold: 75,
      studentsCount: 2,
      parentsNotified: 2,
      teachersNotified: 2,
      notified: 4,
    });

    // Tenant Beta parent & teacher NEVER notified
    expect(db.notifications.some((n) => n.tenantId === db.tenantBeta)).toBe(false);
    expect(db.notifications.some((n) => n.userId === 'usr_beta_p' || n.userId === 'usr_beta_ct')).toBe(false);

    const p2Advisory = db.notifications.find((n) => n.userId === 'usr_p2' && n.type === 'PARENT_ATTENDANCE');
    expect(p2Advisory).toBeDefined();
    expect(p2Advisory.link).toBe('/attendance');
    expect(p2Advisory.body).toContain('Diya Kapoor (Grade 8 - Science-A)');
    expect(p2Advisory.body).toContain('25% attendance (1/4 days), below the 75% school requirement.');
    expect(p2Advisory.body).toContain('Please meet the class teacher this Friday.');

    // Section class teacher (usr_ct_a) notified for both students, NOT subject teacher usr_sub_a
    const ctAlerts = db.notifications.filter((n) => n.type === 'ATTENDANCE');
    expect(ctAlerts).toHaveLength(2);
    expect(ctAlerts.every((n) => n.userId === 'usr_ct_a' && n.link === '/attendance')).toBe(true);
    expect(ctAlerts.some((n) => n.body.includes('Diya Kapoor') && n.body.includes('25%'))).toBe(true);
    expect(ctAlerts.some((n) => n.body.includes('Kabir Verma') && n.body.includes('62.5%'))).toBe(true);
  });
});
