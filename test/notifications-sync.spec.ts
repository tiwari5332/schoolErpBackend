import 'reflect-metadata';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { CommunicationController } from '../src/modules/communication/communication.controller';
import { CommunicationService } from '../src/modules/communication/communication.service';
import { DashboardController } from '../src/modules/dashboard/dashboard.controller';
import { DashboardService } from '../src/modules/dashboard/dashboard.service';
import { StaffService } from '../src/modules/staff/staff.service';
import { AttendanceService } from '../src/modules/attendance/attendance.service';
import { StudentsService } from '../src/modules/students/students.service';
import { CalendarService } from '../src/modules/calendar/calendar.service';
import { FeesService } from '../src/modules/fees/fees.service';
import { PrismaService } from '../src/infra/db/prisma.service';
import { IdGenerator } from '../src/common/id.generator';
import { Clock } from '../src/common/clock';
import { AuthGuard } from '../src/common/guards/auth.guard';
import { PermissionsGuard } from '../src/common/guards/permissions.guard';
import { EnvelopeInterceptor } from '../src/common/envelope.interceptor';
import { GlobalExceptionFilter } from '../src/common/exception.filter';
import { TokenService } from '../src/modules/auth/token.service';
import { dispatchInAppNotifications } from '../src/common/notification.util';

function createNotificationsMockDb() {
  const tenantAlpha = 'ten_ntf_alpha';
  const tenantBeta = 'ten_ntf_beta';

  const tenants = [
    { id: tenantAlpha, name: 'Alpha Public School', slug: 'alpha', status: 'ACTIVE' },
    { id: tenantBeta, name: 'Beta Public School', slug: 'beta', status: 'ACTIVE' },
  ];

  const classes = [
    { id: 'cls_8', tenantId: tenantAlpha, name: 'Grade 8', displayOrder: 8 },
    { id: 'cls_9', tenantId: tenantAlpha, name: 'Grade 9', displayOrder: 9 },
    { id: 'cls_b8', tenantId: tenantBeta, name: 'Grade 8', displayOrder: 8 },
  ];

  const sections = [
    { id: 'sec_8a', tenantId: tenantAlpha, classId: 'cls_8', name: 'A', classTeacherId: 'stf_t1' },
    { id: 'sec_9a', tenantId: tenantAlpha, classId: 'cls_9', name: 'A', classTeacherId: null },
  ];

  const timetableEntries = [
    {
      id: 'tt_9a_1',
      tenantId: tenantAlpha,
      classId: 'cls_9',
      sectionId: 'sec_9a',
      dayOfWeek: 1,
      periodId: 'per_1',
      subjectId: 'sbj_sci',
      subjectName: 'Science',
      teacherId: 'stf_t2',
      teacherName: 'Ramesh Gupta',
    },
  ];

  const staff = [
    {
      id: 'stf_t1',
      tenantId: tenantAlpha,
      userId: 'usr_t1',
      fullName: 'Asha Verma',
      email: 'asha@alpha.edu',
      phone: '9000000001',
      status: 'ACTIVE',
      assignments: [{ classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_math' }],
    },
    {
      id: 'stf_t2',
      tenantId: tenantAlpha,
      userId: null, // tests email/phone fallback resolution for decideLeave & class targeting
      fullName: 'Ramesh Gupta',
      email: 'ramesh@alpha.edu',
      phone: '9000000002',
      status: 'ACTIVE',
      assignments: [],
    },
    {
      id: 'stf_inactive',
      tenantId: tenantAlpha,
      userId: 'usr_t_inactive',
      fullName: 'Former Teacher',
      email: 'former@alpha.edu',
      phone: '9000000099',
      status: 'RESIGNED',
      assignments: [{ classId: 'cls_8', sectionId: 'sec_8a' }],
    },
    {
      id: 'stf_beta',
      tenantId: tenantBeta,
      userId: 'usr_beta_t',
      fullName: 'Beta Teacher',
      email: 't@beta.edu',
      phone: '9000000088',
      status: 'ACTIVE',
      assignments: [],
    },
  ];

  const students = [
    {
      id: 'stu_8a',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-001',
      rollNo: '01',
      fullName: 'Aarav Sharma',
      classId: 'cls_8',
      className: 'Grade 8',
      sectionId: 'sec_8a',
      sectionName: 'A',
      status: 'ACTIVE',
      email: 'aarav@alpha.edu',
      feeDue: 5000,
      attendancePercent: 100,
      guardians: [{ name: 'Parent One', email: 'p1@alpha.edu', phone: '9111111111' }],
    },
    {
      id: 'stu_9a',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-002',
      rollNo: '01',
      fullName: 'Kabir Mehta',
      classId: 'cls_9',
      className: 'Grade 9',
      sectionId: 'sec_9a',
      sectionName: 'A',
      status: 'ACTIVE',
      email: 'kabir@alpha.edu',
      feeDue: 0,
      attendancePercent: 100,
      guardians: [{ name: 'Parent Two', email: 'p2@alpha.edu', phone: '9222222222' }],
    },
    {
      id: 'stu_b8',
      tenantId: tenantBeta,
      admissionNo: 'BETA-001',
      rollNo: '01',
      fullName: 'Beta Kid',
      classId: 'cls_b8',
      className: 'Grade 8',
      sectionId: 'sec_b8a',
      sectionName: 'A',
      status: 'ACTIVE',
      email: 'kid@beta.edu',
      feeDue: 2500,
      guardians: [{ name: 'Beta Parent', email: 'p@beta.edu', phone: '9333333333' }],
    },
  ];

  const users = [
    {
      id: 'usr_admin',
      tenantId: tenantAlpha,
      name: 'Admin Principal',
      email: 'admin@alpha.edu',
      phone: '9000000000',
      roleKey: 'ADMIN',
      status: 'ACTIVE',
      linkedStudentIds: [],
    },
    {
      id: 'usr_t1',
      tenantId: tenantAlpha,
      name: 'Asha Verma',
      email: 'asha@alpha.edu',
      phone: '9000000001',
      roleKey: 'TEACHER',
      status: 'ACTIVE',
      linkedStaffId: 'stf_t1',
      linkedStudentIds: [],
    },
    {
      id: 'usr_t2',
      tenantId: tenantAlpha,
      name: 'Ramesh Gupta',
      email: 'ramesh@alpha.edu',
      phone: '9000000002',
      roleKey: 'TEACHER',
      status: 'ACTIVE',
      linkedStudentIds: [],
    },
    {
      id: 'usr_t_inactive',
      tenantId: tenantAlpha,
      name: 'Former Teacher',
      email: 'former@alpha.edu',
      phone: '9000000099',
      roleKey: 'TEACHER',
      status: 'INACTIVE',
      linkedStaffId: 'stf_inactive',
      linkedStudentIds: [],
    },
    {
      id: 'usr_p1',
      tenantId: tenantAlpha,
      name: 'Parent One',
      email: 'p1@alpha.edu',
      phone: '9111111111',
      roleKey: 'PARENT',
      status: 'ACTIVE',
      linkedStudentIds: ['stu_8a'],
    },
    {
      id: 'usr_p2',
      tenantId: tenantAlpha,
      name: 'Parent Two',
      email: 'p2@alpha.edu',
      phone: '+91-9222222222',
      roleKey: 'PARENT',
      status: 'ACTIVE',
      linkedStudentIds: [], // tests guardian email/phone fallback
    },
    {
      id: 'usr_p_inactive',
      tenantId: tenantAlpha,
      name: 'Inactive Parent',
      email: 'inactive.p@alpha.edu',
      phone: '9111111199',
      roleKey: 'PARENT',
      status: 'INACTIVE',
      linkedStudentIds: ['stu_8a'],
    },
    {
      id: 'usr_s1',
      tenantId: tenantAlpha,
      name: 'Aarav Sharma',
      email: 'aarav@alpha.edu',
      phone: '9444444444',
      roleKey: 'STUDENT',
      status: 'ACTIVE',
      linkedStudentIds: ['stu_8a'],
    },
    {
      id: 'usr_beta_t',
      tenantId: tenantBeta,
      name: 'Beta Teacher',
      email: 't@beta.edu',
      phone: '9000000088',
      roleKey: 'TEACHER',
      status: 'ACTIVE',
      linkedStaffId: 'stf_beta',
      linkedStudentIds: [],
    },
    {
      id: 'usr_beta_p',
      tenantId: tenantBeta,
      name: 'Beta Parent',
      email: 'p@beta.edu',
      phone: '9333333333',
      roleKey: 'PARENT',
      status: 'ACTIVE',
      linkedStudentIds: ['stu_b8'],
    },
  ];

  const notices: any[] = [];
  const notifications: any[] = [];
  const leaves: any[] = [
    {
      id: 'lev_t1',
      tenantId: tenantAlpha,
      staffId: 'stf_t1',
      staffName: 'Asha Verma',
      type: 'CASUAL',
      fromDate: '2026-12-15',
      toDate: '2026-12-16',
      days: 2,
      halfDay: false,
      reason: 'Family event',
      status: 'PENDING',
      createdAt: new Date(),
    },
    {
      id: 'lev_t2',
      tenantId: tenantAlpha,
      staffId: 'stf_t2',
      staffName: 'Ramesh Gupta',
      type: 'SICK',
      fromDate: '2026-12-18',
      toDate: '2026-12-18',
      days: 1,
      halfDay: false,
      reason: 'Fever',
      status: 'PENDING',
      createdAt: new Date(),
    },
  ];
  const studentLeaves: any[] = [
    {
      id: 'slev_9a',
      tenantId: tenantAlpha,
      studentId: 'stu_9a',
      appliedBy: 'usr_p2',
      fromDate: '2026-12-20',
      toDate: '2026-12-21',
      reason: 'Out of town',
      status: 'PENDING',
      createdAt: new Date(),
    },
  ];
  const studentAttendance: any[] = [];
  const calendarEvents: any[] = [];

  const matchField = (actual: any, cond: any) => {
    if (cond === undefined) return true;
    if (cond === null) return actual == null;
    if (typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ('in' in cond && Array.isArray(cond.in)) return cond.in.includes(actual);
      if ('gt' in cond) return Number(actual) > Number(cond.gt);
      return true;
    }
    return actual === cond;
  };

  const matchWhere = (row: any, where: any) => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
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
      findMany: vi.fn(async ({ where }: any) => timetableEntries.filter((e) => matchWhere(e, where))),
    },
    saasStaff: {
      findFirst: vi.fn(async ({ where }: any) => staff.find((s) => matchWhere(s, where)) || null),
      findMany: vi.fn(async ({ where }: any) => staff.filter((s) => matchWhere(s, where))),
      count: vi.fn(async ({ where }: any) => staff.filter((s) => matchWhere(s, where)).length),
    },
    saasStudent: {
      findFirst: vi.fn(async ({ where }: any) => students.find((s) => matchWhere(s, where)) || null),
      findMany: vi.fn(async ({ where }: any) => students.filter((s) => matchWhere(s, where))),
      count: vi.fn(async ({ where }: any) => students.filter((s) => matchWhere(s, where)).length),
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
    saasNotice: {
      findMany: vi.fn(async ({ where, skip = 0, take = 50 }: any) => {
        return notices
          .filter((n) => matchWhere(n, where))
          .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
          .slice(skip, skip + take);
      }),
      count: vi.fn(async ({ where }: any) => notices.filter((n) => matchWhere(n, where)).length),
      findFirst: vi.fn(async ({ where }: any) => notices.find((n) => matchWhere(n, where)) || null),
      create: vi.fn(async ({ data }: any) => {
        const n = { ...data, createdAt: new Date() };
        notices.push(n);
        return n;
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
      count: vi.fn(async ({ where }: any) => notifications.filter((n) => matchWhere(n, where)).length),
      findMany: vi.fn(async ({ where, skip = 0, take = 20 }: any) => {
        return notifications
          .filter((n) => matchWhere(n, where))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(skip, skip + take);
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const n of notifications) {
          if (matchWhere(n, where)) {
            Object.assign(n, data);
            count++;
          }
        }
        return { count };
      }),
    },
    saasLeave: {
      findFirst: vi.fn(async ({ where }: any) => leaves.find((l) => matchWhere(l, where)) || null),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = leaves.findIndex((l) => l.id === where.id);
        if (idx >= 0) {
          leaves[idx] = { ...leaves[idx], ...data };
          return leaves[idx];
        }
        return null;
      }),
    },
    saasStudentLeave: {
      findFirst: vi.fn(async ({ where }: any) => studentLeaves.find((l) => matchWhere(l, where)) || null),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = studentLeaves.findIndex((l) => l.id === where.id);
        if (idx >= 0) {
          studentLeaves[idx] = { ...studentLeaves[idx], ...data };
          return studentLeaves[idx];
        }
        return null;
      }),
    },
    saasStudentAttendance: {
      findMany: vi.fn(async ({ where }: any) => studentAttendance.filter((a) => matchWhere(a, where))),
      create: vi.fn(async ({ data }: any) => {
        studentAttendance.push(data);
        return data;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = studentAttendance.findIndex((a) => a.id === where.id);
        if (idx >= 0) {
          studentAttendance[idx] = { ...studentAttendance[idx], ...data };
          return studentAttendance[idx];
        }
        return null;
      }),
    },
    calendarEvent: {
      create: vi.fn(async ({ data }: any) => {
        const evt = { ...data, createdAt: new Date() };
        calendarEvents.push(evt);
        return evt;
      }),
    },
    $executeRawUnsafe: vi.fn(async () => 0),
    $queryRawUnsafe: vi.fn(async (sql: string, ...params: any[]) => {
      if (sql.includes('FROM saas_section_subject_mappings') && sql.includes('s.class_id = ANY')) {
        const [tid, classIds] = params;
        if (tid === tenantAlpha && Array.isArray(classIds) && classIds.includes('cls_9')) {
          return [{ teacherId: 'stf_t2', classId: 'cls_9', sectionId: 'sec_9a' }];
        }
      }
      if (sql.includes('FROM saas_section_subject_mappings') && sql.includes('m.teacher_id = $2')) {
        const [tid, teacherId] = params;
        if (tid === tenantAlpha && teacherId === 'stf_t2') {
          return [{ classId: 'cls_9' }];
        }
      }
      return [];
    }),
  };

  return {
    prisma,
    notices,
    notifications,
    leaves,
    studentLeaves,
    tenantAlpha,
    tenantBeta,
  };
}

describe('Notifications & Notices Cross-Portal Sync Suite', () => {
  let app: NestFastifyApplication;
  let db: ReturnType<typeof createNotificationsMockDb>;
  let staffService: StaffService;
  let attendanceService: AttendanceService;
  let studentsService: StudentsService;
  let calendarService: CalendarService;
  let feesService: FeesService;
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
    db = createNotificationsMockDb();
    const reflector = new Reflector();

    Reflect.defineMetadata('design:paramtypes', [CommunicationService], CommunicationController);
    Reflect.defineMetadata('design:paramtypes', [DashboardService], DashboardController);

    const moduleRef = await Test.createTestingModule({
      controllers: [CommunicationController, DashboardController],
      providers: [
        {
          provide: CommunicationService,
          useFactory: () => new CommunicationService(db.prisma, clock, idGen),
        },
        {
          provide: DashboardService,
          useFactory: () => new DashboardService(db.prisma, clock, idGen),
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

    staffService = new StaffService(db.prisma, clock, idGen);
    attendanceService = new AttendanceService(db.prisma, clock, idGen);
    studentsService = new StudentsService(db.prisma, clock, idGen);
    calendarService = new CalendarService(db.prisma, clock, idGen);
    feesService = new FeesService(db.prisma, clock, idGen);
  });

  afterEach(async () => {
    await app.close();
  });

  it('fans out SaasNotification rows for ALL, STAFF, PARENTS, and CLASS notices without cross-tenant or untargeted leaks', async () => {
    const adminToken = tokenFor({
      userId: 'usr_admin',
      tenantId: db.tenantAlpha,
      roleKey: 'ADMIN',
      permissions: ['communication.send', 'communication.view'],
    });

    // 1. ALL audience with IN_APP channel
    const resAll = await app.inject({
      method: 'POST',
      url: '/api/v1/communication/notices',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        title: 'Winter Break Schedule',
        body: 'School closes on December 25.',
        targetAudience: 'ALL',
        channels: ['IN_APP'],
      },
    });
    expect(resAll.statusCode).toBe(201);

    const allRecipients = db.notifications
      .filter((n) => n.title === 'Winter Break Schedule')
      .map((n) => n.userId)
      .sort();
    expect(allRecipients).toEqual(['usr_admin', 'usr_p1', 'usr_p2', 'usr_s1', 'usr_t1', 'usr_t2']);
    expect(allRecipients).not.toContain('usr_t_inactive');
    expect(allRecipients).not.toContain('usr_p_inactive');
    expect(allRecipients).not.toContain('usr_beta_t');
    expect(allRecipients).not.toContain('usr_beta_p');
    expect(db.notifications.every((n) => n.type === 'NOTICE' && n.link === '/notices')).toBe(true);

    // 2. STAFF audience with EMAIL channel still fans out in-app notifications
    db.notifications.length = 0;
    const resStaff = await app.inject({
      method: 'POST',
      url: '/api/v1/communication/notices',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        title: 'Staff Meeting 4 PM',
        body: 'Mandatory staff briefing in auditorium.',
        targetAudience: 'STAFF',
        channels: ['EMAIL'],
      },
    });
    expect(resStaff.statusCode).toBe(201);
    expect(db.notifications.map((n) => n.userId).sort()).toEqual(['usr_admin', 'usr_t1', 'usr_t2']);

    // 3. PARENTS audience
    db.notifications.length = 0;
    const resParents = await app.inject({
      method: 'POST',
      url: '/api/v1/communication/notices',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        title: 'PTM Registration Open',
        body: 'Book your PTM slot before Friday.',
        targetAudience: 'PARENTS',
        channels: ['IN_APP'],
      },
    });
    expect(resParents.statusCode).toBe(201);
    expect(db.notifications.map((n) => n.userId).sort()).toEqual(['usr_p1', 'usr_p2']);

    // 4. CLASS audience for cls_8 targets cls_8 parents/students + cls_8 assigned teacher ONLY
    db.notifications.length = 0;
    const resClass8 = await app.inject({
      method: 'POST',
      url: '/api/v1/communication/notices',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        title: 'Grade 8 Science Lab',
        body: 'Bring lab coats tomorrow.',
        targetAudience: 'CLASS',
        targetClassIds: ['cls_8'],
        channels: ['IN_APP'],
      },
    });
    expect(resClass8.statusCode).toBe(201);
    expect(db.notifications.map((n) => n.userId).sort()).toEqual(['usr_p1', 'usr_s1', 'usr_t1']);

    // 5. CLASS audience for cls_9 resolves guardian fallback parent (usr_p2) + timetable/mapping teacher (usr_t2)
    db.notifications.length = 0;
    const resClass9 = await app.inject({
      method: 'POST',
      url: '/api/v1/communication/notices',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        title: 'Grade 9 Field Trip',
        body: 'Consent form due Monday.',
        targetAudience: 'CLASS',
        targetClassIds: ['cls_9'],
        channels: ['IN_APP'],
      },
    });
    expect(resClass9.statusCode).toBe(201);
    expect(db.notifications.map((n) => n.userId).sort()).toEqual(['usr_p2', 'usr_t2']);
  });

  it('lists unreadCount + items on GET /notifications and marks single/all notifications read cleanly', async () => {
    const adminToken = tokenFor({
      userId: 'usr_admin',
      tenantId: db.tenantAlpha,
      roleKey: 'ADMIN',
      permissions: ['communication.send'],
    });
    const t1Token = tokenFor({
      userId: 'usr_t1',
      tenantId: db.tenantAlpha,
      roleKey: 'TEACHER',
      linkedStaffId: 'stf_t1',
    });
    const p1Token = tokenFor({
      userId: 'usr_p1',
      tenantId: db.tenantAlpha,
      roleKey: 'PARENT',
    });

    await app.inject({
      method: 'POST',
      url: '/api/v1/communication/notices',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        title: 'Circular 1',
        body: 'First announcement',
        targetAudience: 'ALL',
        channels: ['IN_APP'],
      },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/communication/notices',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        title: 'Circular 2',
        body: 'Second announcement',
        targetAudience: 'ALL',
        channels: ['IN_APP'],
      },
    });

    // Teacher sees 2 unread notifications
    const t1List = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(t1List.statusCode).toBe(200);
    const t1Body = t1List.json();
    expect(t1Body.data.unreadCount).toBe(2);
    expect(t1Body.data.items).toHaveLength(2);
    expect(t1Body.data.items[0].type).toBe('NOTICE');
    expect(t1Body.data.items[0].link).toBe('/notices');

    // Mark single notification read for teacher
    const firstId = t1Body.data.items[0].id;
    const readOne = await app.inject({
      method: 'PATCH',
      url: `/api/v1/notifications/${firstId}/read`,
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(readOne.statusCode).toBe(204);

    const t1AfterOne = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(t1AfterOne.json().data.unreadCount).toBe(1);

    // Parent still has 2 unread notifications, then marks all read
    const p1Before = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications',
      headers: { authorization: `Bearer ${p1Token}` },
    });
    expect(p1Before.json().data.unreadCount).toBe(2);

    const p1ReadAll = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/read-all',
      headers: { authorization: `Bearer ${p1Token}` },
    });
    expect(p1ReadAll.statusCode).toBe(204);

    const p1After = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications',
      headers: { authorization: `Bearer ${p1Token}` },
    });
    expect(p1After.json().data.unreadCount).toBe(0);
    expect(p1After.json().data.items.every((i: any) => i.isRead === true)).toBe(true);
  });

  it('scopes GET /portal/notices to linked child classes and scopes GET /communication/notices for teachers', async () => {
    const adminToken = tokenFor({
      userId: 'usr_admin',
      tenantId: db.tenantAlpha,
      roleKey: 'ADMIN',
      permissions: ['communication.send', 'communication.view'],
    });
    const t1Token = tokenFor({
      userId: 'usr_t1',
      tenantId: db.tenantAlpha,
      roleKey: 'TEACHER',
      linkedStaffId: 'stf_t1',
      permissions: ['communication.view', 'communication.send'],
    });
    const p1Token = tokenFor({
      userId: 'usr_p1',
      tenantId: db.tenantAlpha,
      roleKey: 'PARENT',
    });
    const p2Token = tokenFor({
      userId: 'usr_p2',
      tenantId: db.tenantAlpha,
      roleKey: 'PARENT',
    });

    const payloads = [
      { title: 'All School Notice', body: 'Open to all', targetAudience: 'ALL', channels: ['IN_APP'] },
      { title: 'Staff Only Policy', body: 'Teachers & staff', targetAudience: 'STAFF', channels: ['IN_APP'] },
      { title: 'Parents Fee Info', body: 'Parents notice', targetAudience: 'PARENTS', channels: ['IN_APP'] },
      {
        title: 'Grade 8 Notice',
        body: 'Class 8 only',
        targetAudience: 'CLASS',
        targetClassIds: ['cls_8'],
        channels: ['IN_APP'],
      },
      {
        title: 'Grade 9 Notice',
        body: 'Class 9 only',
        targetAudience: 'CLASS',
        targetClassIds: ['cls_9'],
        channels: ['IN_APP'],
      },
    ];

    for (const payload of payloads) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/communication/notices',
        headers: { authorization: `Bearer ${adminToken}` },
        payload,
      });
    }

    // Internal draft by admin + cross-tenant notice
    db.notices.push(
      {
        id: 'ntc_draft_admin',
        tenantId: db.tenantAlpha,
        title: 'Internal Admin Draft',
        body: 'Not published',
        targetAudience: 'ALL',
        targetClassIds: [],
        channels: ['IN_APP'],
        attachments: [],
        publishedBy: 'usr_admin',
        recipientCount: 0,
        status: 'DRAFT',
        publishedAt: new Date(),
      },
      {
        id: 'ntc_beta_all',
        tenantId: db.tenantBeta,
        title: 'Beta School Holiday',
        body: 'Beta only',
        targetAudience: 'ALL',
        targetClassIds: [],
        channels: ['IN_APP'],
        attachments: [],
        publishedBy: 'usr_beta_t',
        recipientCount: 1,
        publishedAt: new Date(),
      },
    );

    // Parent 1 (linked to stu_8a in cls_8)
    const p1Portal = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/notices',
      headers: { authorization: `Bearer ${p1Token}` },
    });
    expect(p1Portal.statusCode).toBe(200);
    const p1Items = p1Portal.json().data.items;
    expect(p1Items.map((i: any) => i.title).sort()).toEqual([
      'All School Notice',
      'Grade 8 Notice',
      'Parents Fee Info',
    ]);
    expect(p1Items[0]).toHaveProperty('publishedAt');
    expect(p1Items[0]).toHaveProperty('targetAudience');
    expect(p1Items[0]).toHaveProperty('targetClassIds');

    // Parent 2 (guardian email/phone fallback -> stu_9a in cls_9)
    const p2Portal = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/notices',
      headers: { authorization: `Bearer ${p2Token}` },
    });
    expect(p2Portal.statusCode).toBe(200);
    expect(p2Portal.json().data.items.map((i: any) => i.title).sort()).toEqual([
      'All School Notice',
      'Grade 9 Notice',
      'Parents Fee Info',
    ]);

    // Teacher 1 (assigned to cls_8) sees ALL, STAFF, Grade 8, NOT Parents-only, Grade 9, Admin Draft, or Beta
    const t1Notices = await app.inject({
      method: 'GET',
      url: '/api/v1/communication/notices',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(t1Notices.statusCode).toBe(200);
    expect(t1Notices.json().data.items.map((i: any) => i.title).sort()).toEqual([
      'All School Notice',
      'Grade 8 Notice',
      'Staff Only Policy',
    ]);
  });

  it('dispatches in-app SaasNotification rows from StaffService.decideLeave & AttendanceService.markStudentAttendance', async () => {
    // Staff leave decision via direct staff.userId
    await staffService.decideLeave(db.tenantAlpha, 'lev_t1', 'usr_admin', {
      decision: 'APPROVED',
      note: 'Enjoy your leave',
    });
    // Staff leave decision via email/phone fallback (staff.userId === null)
    await staffService.decideLeave(db.tenantAlpha, 'lev_t2', 'usr_admin', {
      decision: 'REJECTED',
      note: 'Exam duty scheduled',
    });

    const leaveNotifs = db.notifications.filter((n) => n.type === 'LEAVE');
    expect(leaveNotifs).toHaveLength(2);
    expect(leaveNotifs.find((n) => n.userId === 'usr_t1')?.title).toBe('Leave Request APPROVED');
    expect(leaveNotifs.find((n) => n.userId === 'usr_t1')?.link).toBe('/leaves');
    expect(leaveNotifs.find((n) => n.userId === 'usr_t2')?.title).toBe('Leave Request REJECTED');

    // Attendance absent alert
    db.notifications.length = 0;
    await attendanceService.markStudentAttendance(db.tenantAlpha, 'usr_t1', {
      classId: 'cls_8',
      sectionId: 'sec_8a',
      date: '2026-12-10',
      records: [
        { studentId: 'stu_8a', status: 'ABSENT', remark: 'Sick' },
        { studentId: 'stu_9a', status: 'PRESENT', remark: null },
      ],
      notifyParentsOfAbsent: true,
    });

    expect(db.notifications).toHaveLength(1);
    expect(db.notifications[0]).toMatchObject({
      tenantId: db.tenantAlpha,
      userId: 'usr_p1',
      type: 'PARENT_ATTENDANCE',
      link: '/attendance',
    });
    expect(db.notifications[0].body).toContain('Aarav Sharma');
    expect(db.notifications[0].body).toContain('2026-12-10');
  });

  it('dispatches in-app SaasNotification rows from StudentsService.decideStudentLeave, CalendarService.createEvent, and FeesService.sendReminders', async () => {
    // 1. Student leave decision
    await studentsService.decideStudentLeave(db.tenantAlpha, 'stu_9a', 'slev_9a', 'usr_admin', {
      status: 'APPROVED',
      decisionNote: 'Approved',
    });
    const stuLeaveNotifs = db.notifications.filter((n) => n.type === 'LEAVE');
    expect(stuLeaveNotifs).toHaveLength(1);
    expect(stuLeaveNotifs[0]).toMatchObject({
      userId: 'usr_p2',
      title: 'Student Leave APPROVED',
      type: 'LEAVE',
      link: '/leaves',
    });

    // 2. Calendar event (notify: true vs notify: false)
    db.notifications.length = 0;
    await calendarService.createEvent(db.tenantAlpha, {
      title: 'Annual Sports Day',
      type: 'EVENT',
      startDate: '2026-12-22',
      endDate: '2026-12-22',
      allDay: true,
      audience: 'STAFF',
      isHoliday: false,
      color: '#6366F1',
      description: 'Track events start 9 AM',
      notify: true,
    });
    expect(db.notifications.map((n) => n.userId).sort()).toEqual(['usr_admin', 'usr_t1', 'usr_t2']);
    expect(db.notifications.every((n) => n.type === 'CALENDAR' && n.link === '/calendar')).toBe(true);

    db.notifications.length = 0;
    await calendarService.createEvent(db.tenantAlpha, {
      title: 'Silent Internal Note',
      type: 'OTHER',
      startDate: '2026-12-23',
      endDate: '2026-12-23',
      allDay: true,
      audience: 'ALL',
      isHoliday: false,
      color: '#6366F1',
      description: '',
      notify: false,
    });
    expect(db.notifications).toHaveLength(0);

    // 3. Fee reminders
    await feesService.sendReminders(db.tenantAlpha, {
      studentIds: ['stu_8a'],
      channel: 'EMAIL',
    });
    expect(db.notifications).toHaveLength(1);
    expect(db.notifications[0]).toMatchObject({
      userId: 'usr_p1',
      title: 'Fee Payment Reminder',
      type: 'FEES',
      link: '/fees',
    });
    expect(db.notifications[0].body).toContain('Aarav Sharma');
    expect(db.notifications[0].body).toContain('5000');

    // 4. Batch fan-out (>10 recipients) uses single createMany with unique ntf_ IDs
    db.notifications.length = 0;
    const nextIdSpy = vi.spyOn(idGen, 'nextId');
    const manyUserIds = Array.from({ length: 15 }, (_, i) => `usr_batch_${i}`);
    await dispatchInAppNotifications(db.prisma, idGen, db.tenantAlpha, {
      userIds: [...manyUserIds, 'usr_batch_0'], // includes duplicate to verify deduplication
      title: 'Mass Notice',
      body: 'Batch dispatch test',
      type: 'NOTICE',
      link: '/notices',
    });
    expect(db.notifications).toHaveLength(15);
    expect(nextIdSpy).not.toHaveBeenCalled();
    expect(new Set(db.notifications.map((n) => n.id)).size).toBe(15);
    expect(db.notifications.every((n) => n.id.startsWith('ntf_'))).toBe(true);
  });
});
