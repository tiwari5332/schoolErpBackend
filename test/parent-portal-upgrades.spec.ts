import 'reflect-metadata';
import crypto from 'crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { ExamsController } from '../src/modules/exams/exams.controller';
import { ExamsService } from '../src/modules/exams/exams.service';
import { FeesController } from '../src/modules/fees/fees.controller';
import { FeesService } from '../src/modules/fees/fees.service';
import { AiController } from '../src/modules/ai/ai.controller';
import { AiService } from '../src/modules/ai/ai.service';
import { PtmController } from '../src/modules/ptm/ptm.controller';
import { PtmService } from '../src/modules/ptm/ptm.service';
import { PortalController } from '../src/modules/portal/portal.controller';
import { PortalService } from '../src/modules/portal/portal.service';
import { StudentsService } from '../src/modules/students/students.service';
import { CommunicationController } from '../src/modules/communication/communication.controller';
import { CommunicationService } from '../src/modules/communication/communication.service';
import { PrismaService } from '../src/infra/db/prisma.service';
import { IdGenerator } from '../src/common/id.generator';
import { Clock } from '../src/common/clock';
import { AuthGuard } from '../src/common/guards/auth.guard';
import { PermissionsGuard } from '../src/common/guards/permissions.guard';
import { EnvelopeInterceptor } from '../src/common/envelope.interceptor';
import { GlobalExceptionFilter } from '../src/common/exception.filter';
import { TokenService } from '../src/modules/auth/token.service';
import { DEFAULT_SYSTEM_ROLES } from '../src/modules/roles/default-roles';

function createPortalUpgradeMockDb() {
  const tenantAlpha = 'ten_portal_alpha';
  const tenantBeta = 'ten_portal_beta';
  const todayIso = new Date().toISOString().split('T')[0];
  const jsDay = new Date().getDay();
  const todayDow = jsDay === 0 ? 7 : jsDay;

  const tenants = [
    { id: tenantAlpha, name: 'Sunrise Public School', slug: 'sunrise', status: 'ACTIVE' },
    { id: tenantBeta, name: 'Oakridge School', slug: 'oakridge', status: 'ACTIVE' },
  ];

  const users: any[] = [
    {
      id: 'usr_admin',
      tenantId: tenantAlpha,
      name: 'School Admin',
      email: 'admin@sunrise.edu',
      roleKey: 'ADMIN',
      status: 'ACTIVE',
      linkedStaffId: null,
      linkedStudentIds: [],
    },
    {
      id: 'usr_t1',
      tenantId: tenantAlpha,
      name: 'Asha Verma',
      email: 'asha@sunrise.edu',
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
      email: 'ramesh@sunrise.edu',
      phone: '9000000002',
      roleKey: 'TEACHER',
      status: 'ACTIVE',
      linkedStaffId: 'stf_t2',
      linkedStudentIds: [],
    },
    {
      id: 'usr_t_resigned',
      tenantId: tenantAlpha,
      name: 'Former Teacher',
      email: 'former@sunrise.edu',
      phone: '9000000099',
      roleKey: 'TEACHER',
      status: 'ACTIVE',
      linkedStaffId: 'stf_resigned',
      linkedStudentIds: [],
    },
    {
      id: 'usr_parent_a',
      tenantId: tenantAlpha,
      name: 'Parent Aarav',
      email: 'parent.a@sunrise.edu',
      phone: '9111111111',
      roleKey: 'PARENT',
      status: 'ACTIVE',
      linkedStaffId: null,
      linkedStudentIds: ['stu_a1'],
    },
    {
      id: 'usr_parent_b',
      tenantId: tenantAlpha,
      name: 'Parent Kabir',
      email: 'parent.b@sunrise.edu',
      phone: '9222222222',
      roleKey: 'PARENT',
      status: 'ACTIVE',
      linkedStaffId: null,
      linkedStudentIds: ['stu_a2'],
    },
    {
      id: 'usr_student_a1',
      tenantId: tenantAlpha,
      name: 'Aarav Sharma',
      email: 'aarav@sunrise.edu',
      phone: '9333333333',
      roleKey: 'STUDENT',
      status: 'ACTIVE',
      linkedStaffId: null,
      linkedStudentIds: ['stu_a1'],
    },
    {
      id: 'usr_beta_teacher',
      tenantId: tenantBeta,
      name: 'Beta Teacher',
      email: 'teacher@oakridge.edu',
      roleKey: 'TEACHER',
      status: 'ACTIVE',
      linkedStaffId: 'stf_beta',
      linkedStudentIds: [],
    },
  ];

  const staff: any[] = [
    {
      id: 'stf_t1',
      tenantId: tenantAlpha,
      userId: 'usr_t1',
      fullName: 'Asha Verma',
      firstName: 'Asha',
      lastName: 'Verma',
      designation: 'Senior Maths Teacher',
      email: 'asha@sunrise.edu',
      phone: '9000000001',
      status: 'ACTIVE',
      assignments: [{ classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_math', isClassTeacher: true }],
    },
    {
      id: 'stf_t2',
      tenantId: tenantAlpha,
      userId: 'usr_t2',
      fullName: 'Ramesh Gupta',
      firstName: 'Ramesh',
      lastName: 'Gupta',
      designation: 'Science Faculty',
      email: 'ramesh@sunrise.edu',
      phone: '9000000002',
      status: 'ACTIVE',
      assignments: [{ classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_sci' }],
    },
    {
      id: 'stf_t3',
      tenantId: tenantAlpha,
      userId: null,
      fullName: 'Meera English',
      firstName: 'Meera',
      lastName: 'English',
      designation: 'English Teacher',
      email: 'meera@sunrise.edu',
      phone: '9000000003',
      status: 'ACTIVE',
      assignments: [],
    },
    {
      id: 'stf_resigned',
      tenantId: tenantAlpha,
      userId: 'usr_t_resigned',
      fullName: 'Former Teacher',
      firstName: 'Former',
      lastName: 'Teacher',
      designation: 'History Teacher',
      email: 'former@sunrise.edu',
      phone: '9000000099',
      status: 'RESIGNED',
      assignments: [{ classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_eng' }],
    },
  ];

  const sections: any[] = [
    {
      id: 'sec_8a',
      tenantId: tenantAlpha,
      classId: 'cls_8',
      name: 'A',
      classTeacherId: 'stf_t1',
      classTeacherName: 'Asha Verma',
    },
  ];

  const subjects: any[] = [
    { id: 'sbj_math', tenantId: tenantAlpha, name: 'Mathematics' },
    { id: 'sbj_sci', tenantId: tenantAlpha, name: 'Science' },
    { id: 'sbj_eng', tenantId: tenantAlpha, name: 'English' },
  ];

  const students: any[] = [
    {
      id: 'stu_a1',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-001',
      rollNo: '01',
      fullName: 'Aarav Sharma',
      gender: 'MALE',
      dob: '2013-05-10',
      bloodGroup: 'O+',
      photoUrl: 'https://cdn.sunrise.edu/photos/aarav.jpg',
      classId: 'cls_8',
      className: 'Grade 8',
      sectionId: 'sec_8a',
      sectionName: 'A',
      status: 'ACTIVE',
      email: 'aarav@sunrise.edu',
      attendancePercent: 92,
      feeDue: 4500,
      address: { line1: '42 Lake Road', city: 'Jaipur', state: 'RJ', pincode: '302001' },
      guardians: [
        {
          name: 'Parent Aarav',
          relation: 'FATHER',
          email: 'parent.a@sunrise.edu',
          phone: '9111111111',
          isPrimary: true,
        },
      ],
      extendedProfile: {
        house: 'Emerald',
        busRoute: 'Route 4',
        medical: {
          allergies: 'Peanuts',
          emergencyContactName: 'Sunita Sharma',
          emergencyContactPhone: '9888877777',
        },
      },
    },
    {
      id: 'stu_a2',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-002',
      rollNo: '02',
      fullName: 'Kabir Mehta',
      classId: 'cls_8',
      className: 'Grade 8',
      sectionId: 'sec_8a',
      sectionName: 'A',
      status: 'ACTIVE',
      email: 'kabir@sunrise.edu',
      attendancePercent: 85,
      feeDue: 2000,
      guardians: [{ name: 'Parent Kabir', email: 'parent.b@sunrise.edu', phone: '9222222222' }],
    },
    {
      id: 'stu_beta',
      tenantId: tenantBeta,
      admissionNo: 'OAK-001',
      rollNo: '01',
      fullName: 'Beta Kid',
      classId: 'cls_b8',
      className: 'Grade 8',
      sectionId: 'sec_b8a',
      sectionName: 'A',
      status: 'ACTIVE',
      email: 'kid@oakridge.edu',
      attendancePercent: 90,
      feeDue: 1000,
      guardians: [],
    },
  ];

  const feeLines: any[] = [
    {
      id: 'fln_1',
      tenantId: tenantAlpha,
      studentId: 'stu_a1',
      categoryName: 'Tuition Fee',
      period: '2026-11',
      dueDate: '2026-11-10',
      amount: 3000,
      concession: 0,
      lateFee: 0,
      paid: 0,
      balance: 3000,
      status: 'PENDING',
    },
    {
      id: 'fln_2',
      tenantId: tenantAlpha,
      studentId: 'stu_a1',
      categoryName: 'Science Lab',
      period: '2026-12',
      dueDate: '2026-12-10',
      amount: 1500,
      concession: 0,
      lateFee: 0,
      paid: 0,
      balance: 1500,
      status: 'PENDING',
    },
  ];
  const feePayments: any[] = [];
  const feeOnlineOrders: any[] = [];

  const exams: any[] = [
    {
      id: 'exm_pub_1',
      tenantId: tenantAlpha,
      name: 'Unit Test 1',
      type: 'UNIT',
      startDate: '2026-09-10',
      endDate: '2026-09-15',
      classIds: ['cls_8'],
      status: 'PUBLISHED',
      isPublished: true,
      publishedAt: new Date('2026-09-20T10:00:00Z'),
      updatedAt: new Date('2026-09-20T10:00:00Z'),
    },
    {
      id: 'exm_pub_2',
      tenantId: tenantAlpha,
      name: 'Term 1 Exam',
      type: 'TERM',
      startDate: '2026-11-10',
      endDate: '2026-11-20',
      classIds: ['cls_8'],
      status: 'PUBLISHED',
      isPublished: true,
      publishedAt: new Date('2026-11-25T10:00:00Z'),
      updatedAt: new Date('2026-11-25T10:00:00Z'),
    },
    {
      id: 'exm_sched',
      tenantId: tenantAlpha,
      name: 'Pre-Board Exam',
      type: 'FINAL',
      startDate: '2026-12-20',
      endDate: '2026-12-28',
      classIds: ['cls_8'],
      status: 'SCHEDULED',
      isPublished: false,
      publishedAt: null,
      updatedAt: new Date('2026-12-01T10:00:00Z'),
    },
    {
      id: 'exm_draft',
      tenantId: tenantAlpha,
      name: 'Secret Draft Exam',
      type: 'CLASS_TEST',
      startDate: '2026-12-29',
      endDate: '2026-12-30',
      classIds: ['cls_8'],
      status: 'DRAFT',
      isPublished: false,
      publishedAt: null,
      updatedAt: new Date('2026-12-02T10:00:00Z'),
    },
  ];

  const examPapers: any[] = [
    {
      id: 'ppr_1_math',
      tenantId: tenantAlpha,
      examId: 'exm_pub_1',
      classId: 'cls_8',
      subjectId: 'sbj_math',
      subjectName: 'Mathematics',
      date: '2026-09-10',
      startTime: '09:00',
      endTime: '11:00',
      maxMarks: 100,
      passMarks: 33,
      room: 'Room 101',
    },
    {
      id: 'ppr_1_sci',
      tenantId: tenantAlpha,
      examId: 'exm_pub_1',
      classId: 'cls_8',
      subjectId: 'sbj_sci',
      subjectName: 'Science',
      date: '2026-09-12',
      startTime: '09:00',
      endTime: '11:00',
      maxMarks: 100,
      passMarks: 33,
      room: 'Room 101',
    },
    {
      id: 'ppr_2_math',
      tenantId: tenantAlpha,
      examId: 'exm_pub_2',
      classId: 'cls_8',
      subjectId: 'sbj_math',
      subjectName: 'Mathematics',
      date: '2026-11-10',
      startTime: '09:00',
      endTime: '12:00',
      maxMarks: 100,
      passMarks: 33,
      room: 'Hall A',
    },
    {
      id: 'ppr_2_sci',
      tenantId: tenantAlpha,
      examId: 'exm_pub_2',
      classId: 'cls_8',
      subjectId: 'sbj_sci',
      subjectName: 'Science',
      date: '2026-11-12',
      startTime: '09:00',
      endTime: '12:00',
      maxMarks: 100,
      passMarks: 33,
      room: 'Hall A',
    },
    {
      id: 'ppr_sched_math',
      tenantId: tenantAlpha,
      examId: 'exm_sched',
      classId: 'cls_8',
      subjectId: 'sbj_math',
      subjectName: 'Mathematics',
      date: '2026-12-21',
      startTime: '09:30',
      endTime: '12:30',
      maxMarks: 100,
      passMarks: 35,
      room: 'Exam Hall 2',
    },
    {
      id: 'ppr_draft_math',
      tenantId: tenantAlpha,
      examId: 'exm_draft',
      classId: 'cls_8',
      subjectId: 'sbj_math',
      subjectName: 'Mathematics',
      date: '2026-12-29',
      startTime: '09:00',
      endTime: '10:00',
      maxMarks: 50,
      passMarks: 18,
      room: null,
    },
  ];

  const examMarks: any[] = [
    // Unit Test 1 (Aarav: Math 80, Sci 70 -> 75%; Kabir: Math 90, Sci 80 -> 85%)
    { id: 'mk_1', tenantId: tenantAlpha, examId: 'exm_pub_1', paperId: 'ppr_1_math', classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_math', studentId: 'stu_a1', marks: 80, isAbsent: false, grade: 'B1', createdAt: new Date('2026-09-16') },
    { id: 'mk_2', tenantId: tenantAlpha, examId: 'exm_pub_1', paperId: 'ppr_1_sci', classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_sci', studentId: 'stu_a1', marks: 70, isAbsent: false, grade: 'B2', createdAt: new Date('2026-09-16') },
    { id: 'mk_3', tenantId: tenantAlpha, examId: 'exm_pub_1', paperId: 'ppr_1_math', classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_math', studentId: 'stu_a2', marks: 90, isAbsent: false, grade: 'A2', createdAt: new Date('2026-09-16') },
    { id: 'mk_4', tenantId: tenantAlpha, examId: 'exm_pub_1', paperId: 'ppr_1_sci', classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_sci', studentId: 'stu_a2', marks: 80, isAbsent: false, grade: 'B1', createdAt: new Date('2026-09-16') },
    // Term 1 (Aarav: Math 95, Sci 75 -> 85%; Kabir: Math 70, Sci 65 -> 67.5%)
    // Cumulative Published Avg: Aarav = (80+70+95+75)/4 = 80%; Kabir = (90+80+70+65)/4 = 76.25% => Aarav Rank 1 / 2
    { id: 'mk_5', tenantId: tenantAlpha, examId: 'exm_pub_2', paperId: 'ppr_2_math', classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_math', studentId: 'stu_a1', marks: 95, isAbsent: false, grade: 'A1', createdAt: new Date('2026-11-22') },
    { id: 'mk_6', tenantId: tenantAlpha, examId: 'exm_pub_2', paperId: 'ppr_2_sci', classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_sci', studentId: 'stu_a1', marks: 75, isAbsent: false, grade: 'B1', createdAt: new Date('2026-11-22') },
    { id: 'mk_7', tenantId: tenantAlpha, examId: 'exm_pub_2', paperId: 'ppr_2_math', classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_math', studentId: 'stu_a2', marks: 70, isAbsent: false, grade: 'B2', createdAt: new Date('2026-11-22') },
    { id: 'mk_8', tenantId: tenantAlpha, examId: 'exm_pub_2', paperId: 'ppr_2_sci', classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_sci', studentId: 'stu_a2', marks: 65, isAbsent: false, grade: 'B2', createdAt: new Date('2026-11-22') },
    // Unpublished Draft Exam marks (must NOT leak into Parent AI analytics!)
    { id: 'mk_9', tenantId: tenantAlpha, examId: 'exm_draft', paperId: 'ppr_draft_math', classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_math', studentId: 'stu_a1', marks: 10, isAbsent: false, grade: 'E', createdAt: new Date('2026-12-02') },
  ];

  const periods: any[] = [
    { id: 'per_1', tenantId: tenantAlpha, name: 'Period 1', startTime: '08:30', endTime: '09:15', isBreak: false, order: 1, workingDays: [1, 2, 3, 4, 5, 6] },
    { id: 'per_2', tenantId: tenantAlpha, name: 'Period 2', startTime: '09:15', endTime: '10:00', isBreak: false, order: 2, workingDays: [1, 2, 3, 4, 5, 6] },
  ];
  const timetableEntries: any[] = [
    {
      id: 'tt_1',
      tenantId: tenantAlpha,
      classId: 'cls_8',
      sectionId: 'sec_8a',
      dayOfWeek: todayDow,
      periodId: 'per_1',
      subjectId: 'sbj_math',
      subjectName: 'Mathematics',
      teacherId: 'stf_t1',
      teacherName: 'Asha Verma',
      room: '101',
    },
    {
      id: 'tt_2',
      tenantId: tenantAlpha,
      classId: 'cls_8',
      sectionId: 'sec_8a',
      dayOfWeek: todayDow,
      periodId: 'per_2',
      subjectId: 'sbj_sci',
      subjectName: 'Science',
      teacherId: 'stf_t2',
      teacherName: 'Ramesh Gupta',
      room: 'Lab 2',
    },
  ];
  const substitutions: any[] = [
    {
      id: 'sbs_1',
      tenantId: tenantAlpha,
      date: todayIso,
      entryId: 'tt_1',
      substituteTeacherId: 'stf_t2',
      reason: 'Staff meeting',
    },
  ];

  const studentAttendance: any[] = [
    { id: 'att_1', tenantId: tenantAlpha, studentId: 'stu_a1', date: '2026-12-01', status: 'PRESENT' },
    { id: 'att_2', tenantId: tenantAlpha, studentId: 'stu_a1', date: '2026-12-02', status: 'PRESENT' },
    { id: 'att_3', tenantId: tenantAlpha, studentId: 'stu_a1', date: '2026-12-03', status: 'ABSENT' },
    { id: 'att_4', tenantId: tenantAlpha, studentId: 'stu_a1', date: '2026-12-04', status: 'PRESENT' },
  ];

  const studentLeaves: any[] = [];
  const approvals: any[] = [];
  const notifications: any[] = [];
  const studyPlans: any[] = [];
  const ptmSlots: any[] = [];
  const remarks: any[] = [
    {
      id: 'rmk_initial_1',
      tenant_id: tenantAlpha,
      student_id: 'stu_a1',
      student_name: 'Aarav Sharma',
      remark: 'Shows strong analytical focus in Maths.',
      notified_at: new Date('2026-12-10T09:00:00Z'),
      created_by: 'usr_t1',
      updated_at: new Date('2026-12-10T09:00:00Z'),
    },
  ];
  const calendarEvents: any[] = [];
  const ssmRows: any[] = [
    { tenant_id: tenantAlpha, section_id: 'sec_8a', subject_id: 'sbj_eng', teacher_id: 'stf_t3', subjectName: 'English' },
    { tenant_id: tenantAlpha, section_id: 'sec_8a', subject_id: 'sbj_eng', teacher_id: 'stf_resigned', subjectName: 'English' },
  ];
  const chatThreads: any[] = [];
  const chatMessages: any[] = [];
  const seqMap = new Map<string, number>();

  const prisma: any = {
    tenant: {
      findFirst: vi.fn(async ({ where }: any) => tenants.find((t) => t.id === where.id) || null),
    },
    user: {
      findFirst: vi.fn(async ({ where }: any) => {
        return users.find((u) => {
          if (where.id && u.id !== where.id) return false;
          if (where.tenantId && u.tenantId !== where.tenantId) return false;
          return true;
        }) || null;
      }),
      findUnique: vi.fn(async ({ where }: any) => users.find((u) => u.id === where.id) || null),
      findMany: vi.fn(async ({ where }: any) => {
        return users.filter((u) => {
          if (where?.tenantId && u.tenantId !== where.tenantId) return false;
          if (where?.roleKey && u.roleKey !== where.roleKey) return false;
          if (where?.id?.in && !where.id.in.includes(u.id)) return false;
          return true;
        });
      }),
    },
    saasStaff: {
      findFirst: vi.fn(async ({ where }: any) => {
        return staff.find((s) => {
          if (where.id && s.id !== where.id) return false;
          if (where.tenantId && s.tenantId !== where.tenantId) return false;
          if (where.fullName && s.fullName !== where.fullName) return false;
          return true;
        }) || null;
      }),
      findMany: vi.fn(async ({ where }: any) => {
        return staff.filter((s) => {
          if (where?.tenantId && s.tenantId !== where.tenantId) return false;
          if (where?.status && s.status !== where.status) return false;
          if (where?.id?.in && !where.id.in.includes(s.id)) return false;
          return true;
        });
      }),
    },
    calendarEvent: {
      findMany: vi.fn(async ({ where }: any) => {
        return calendarEvents.filter((e) => {
          if (where?.tenantId && e.tenantId !== where.tenantId) return false;
          if (where?.startDate?.lte && e.startDate > where.startDate.lte) return false;
          if (where?.endDate?.gte && e.endDate < where.endDate.gte) return false;
          return true;
        });
      }),
    },
    classSection: {
      findFirst: vi.fn(async ({ where }: any) => {
        return sections.find((s) => {
          if (where.id && s.id !== where.id) return false;
          if (where.tenantId && s.tenantId !== where.tenantId) return false;
          return true;
        }) || null;
      }),
      findMany: vi.fn(async ({ where }: any) => {
        return sections.filter((s) => (!where?.tenantId || s.tenantId === where.tenantId));
      }),
    },
    schoolSubject: {
      findMany: vi.fn(async ({ where }: any) => {
        return subjects.filter((s) => (!where?.tenantId || s.tenantId === where.tenantId));
      }),
    },
    saasStudent: {
      findFirst: vi.fn(async ({ where }: any) => {
        return students.find((s) => {
          if (where.id && s.id !== where.id) return false;
          if (where.tenantId && s.tenantId !== where.tenantId) return false;
          return true;
        }) || null;
      }),
      findMany: vi.fn(async ({ where }: any) => {
        return students.filter((s) => {
          if (where?.tenantId && s.tenantId !== where.tenantId) return false;
          if (where?.classId && s.classId !== where.classId) return false;
          if (where?.sectionId && s.sectionId !== where.sectionId) return false;
          if (where?.status && s.status !== where.status) return false;
          if (where?.id?.in && !where.id.in.includes(s.id)) return false;
          return true;
        });
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = students.findIndex((s) => s.id === where.id);
        if (idx >= 0) {
          students[idx] = { ...students[idx], ...data };
          return students[idx];
        }
        return null;
      }),
    },
    saasStudentFeeLine: {
      findMany: vi.fn(async ({ where }: any) => {
        return feeLines.filter((l) => {
          if (where?.tenantId && l.tenantId !== where.tenantId) return false;
          if (where?.studentId && l.studentId !== where.studentId) return false;
          if (where?.id?.in && !where.id.in.includes(l.id)) return false;
          if (where?.balance?.gt !== undefined && l.balance <= where.balance.gt) return false;
          if (where?.status?.not && l.status === where.status.not) return false;
          return true;
        });
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        return feeLines.find((l) => {
          if (where.id && l.id !== where.id) return false;
          if (where.tenantId && l.tenantId !== where.tenantId) return false;
          if (where.studentId && l.studentId !== where.studentId) return false;
          return true;
        }) || null;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = feeLines.findIndex((l) => l.id === where.id);
        if (idx >= 0) {
          feeLines[idx] = { ...feeLines[idx], ...data };
          return feeLines[idx];
        }
        return null;
      }),
    },
    saasFeePayment: {
      count: vi.fn(async ({ where }: any) => feePayments.filter((p) => p.tenantId === where.tenantId).length),
      findMany: vi.fn(async ({ where }: any) => feePayments.filter((p) => p.tenantId === where.tenantId && (!where.studentId || p.studentId === where.studentId))),
      findFirst: vi.fn(async ({ where }: any) => feePayments.find((p) => p.id === where.id && p.tenantId === where.tenantId) || null),
      create: vi.fn(async ({ data }: any) => {
        const p = { ...data, paidAt: new Date(), createdAt: new Date() };
        feePayments.push(p);
        return p;
      }),
    },
    saasExam: {
      findMany: vi.fn(async ({ where }: any) => {
        return exams.filter((e) => {
          if (where?.tenantId && e.tenantId !== where.tenantId) return false;
          if (where?.status && e.status !== where.status) return false;
          return true;
        });
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        return exams.find((e) => e.id === where.id && e.tenantId === where.tenantId) || null;
      }),
    },
    saasExamPaper: {
      findMany: vi.fn(async ({ where }: any) => {
        return examPapers.filter((p) => {
          if (where?.tenantId && p.tenantId !== where.tenantId) return false;
          if (where?.examId && p.examId !== where.examId) return false;
          if (where?.classId && p.classId !== where.classId) return false;
          return true;
        });
      }),
    },
    saasExamMarks: {
      findMany: vi.fn(async ({ where }: any) => {
        return examMarks.filter((m) => {
          if (where?.tenantId && m.tenantId !== where.tenantId) return false;
          if (where?.examId && typeof where.examId === 'string' && m.examId !== where.examId) return false;
          if (where?.examId?.in && !where.examId.in.includes(m.examId)) return false;
          if (where?.classId && m.classId !== where.classId) return false;
          if (where?.studentId && m.studentId !== where.studentId) return false;
          return true;
        });
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        return examMarks.find((m) => {
          if (where?.tenantId && m.tenantId !== where.tenantId) return false;
          if (where?.examId && m.examId !== where.examId) return false;
          if (where?.studentId && m.studentId !== where.studentId) return false;
          return true;
        }) || null;
      }),
    },
    saasPeriod: {
      findMany: vi.fn(async ({ where }: any) => periods.filter((p) => p.tenantId === where.tenantId)),
    },
    saasTimetableEntry: {
      findMany: vi.fn(async ({ where }: any) => {
        return timetableEntries.filter((e) => {
          if (where?.tenantId && e.tenantId !== where.tenantId) return false;
          if (where?.classId && e.classId !== where.classId) return false;
          if (where?.sectionId && e.sectionId !== where.sectionId) return false;
          if (where?.dayOfWeek && e.dayOfWeek !== where.dayOfWeek) return false;
          return true;
        });
      }),
    },
    saasTimetableSubstitution: {
      findMany: vi.fn(async ({ where }: any) => {
        return substitutions.filter((s) => s.tenantId === where.tenantId && (!where.date || s.date === where.date));
      }),
    },
    saasStudentAttendance: {
      findMany: vi.fn(async ({ where }: any) => {
        return studentAttendance.filter((a) => {
          if (where?.tenantId && a.tenantId !== where.tenantId) return false;
          if (where?.studentId && a.studentId !== where.studentId) return false;
          return true;
        });
      }),
      findFirst: vi.fn(async () => null),
    },
    saasStudentLeave: {
      findMany: vi.fn(async ({ where }: any) => {
        return studentLeaves.filter((l) => l.tenantId === where.tenantId && l.studentId === where.studentId);
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        return studentLeaves.find((l) => {
          if (where.id && l.id !== where.id) return false;
          if (where.tenantId && l.tenantId !== where.tenantId) return false;
          if (where.studentId && l.studentId !== where.studentId) return false;
          return true;
        }) || null;
      }),
      create: vi.fn(async ({ data }: any) => {
        const rec = { ...data, createdAt: new Date() };
        studentLeaves.push(rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = studentLeaves.findIndex((l) => l.id === where.id);
        if (idx >= 0) {
          studentLeaves[idx] = { ...studentLeaves[idx], ...data };
          return studentLeaves[idx];
        }
        return null;
      }),
    },
    saasApproval: {
      findMany: vi.fn(async ({ where }: any) => {
        return approvals.filter((a) => {
          if (where?.tenantId && a.tenantId !== where.tenantId) return false;
          if (where?.type && a.type !== where.type) return false;
          if (where?.status && a.status !== where.status) return false;
          return true;
        });
      }),
      create: vi.fn(async ({ data }: any) => {
        const rec = { ...data, createdAt: new Date() };
        approvals.push(rec);
        return rec;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const a of approvals) {
          if (where?.tenantId && a.tenantId !== where.tenantId) continue;
          if (where?.id?.in && !where.id.in.includes(a.id)) continue;
          Object.assign(a, data);
          count += 1;
        }
        return { count };
      }),
    },
    saasNotification: {
      createMany: vi.fn(async ({ data }: any) => {
        notifications.push(...data);
        return { count: data.length };
      }),
      create: vi.fn(async ({ data }: any) => {
        notifications.push(data);
        return data;
      }),
    },
    saasChatThread: {
      findMany: vi.fn(async ({ where }: any) => chatThreads.filter((t) => t.tenantId === where.tenantId)),
      findFirst: vi.fn(async ({ where }: any) => chatThreads.find((t) => t.id === where.id && t.tenantId === where.tenantId) || null),
      create: vi.fn(async ({ data }: any) => {
        const t = { ...data, createdAt: new Date() };
        chatThreads.push(t);
        return t;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = chatThreads.findIndex((t) => t.id === where.id);
        if (idx >= 0) {
          chatThreads[idx] = { ...chatThreads[idx], ...data };
          return chatThreads[idx];
        }
        return null;
      }),
    },
    saasChatMessage: {
      findMany: vi.fn(async ({ where }: any) => {
        return chatMessages.filter((m) => {
          if (where?.tenantId && m.tenantId !== where.tenantId) return false;
          if (where?.threadId && typeof where.threadId === 'string' && m.threadId !== where.threadId) return false;
          if (where?.threadId?.in && !where.threadId.in.includes(m.threadId)) return false;
          return true;
        });
      }),
      create: vi.fn(async ({ data }: any) => {
        const m = { ...data };
        chatMessages.push(m);
        return m;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const m of chatMessages) {
          if (m.threadId !== where.threadId || m.tenantId !== where.tenantId) continue;
          if (where.senderId?.not && m.senderId === where.senderId.not) continue;
          Object.assign(m, data);
          count += 1;
        }
        return { count };
      }),
    },
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: any[]) => {
      if (sql.includes('INSERT INTO saas_fee_online_orders')) {
        const [order_id, tenant_id, student_id, line_ids_json, expected_amount, expires_at] = params;
        feeOnlineOrders.push({
          order_id,
          tenant_id,
          student_id,
          line_ids: JSON.parse(line_ids_json),
          expected_amount,
          status: 'PENDING',
          payment_id: null,
          expires_at,
        });
        return 1;
      }
      if (sql.includes('UPDATE saas_fee_online_orders')) {
        const [order_id, payment_id, tenant_id] = params;
        const row = feeOnlineOrders.find((o) => o.order_id === order_id && o.tenant_id === tenant_id);
        if (row) {
          row.status = 'PAID';
          row.payment_id = payment_id;
          row.paid_at = new Date();
        }
        return 1;
      }
      if (sql.includes('INSERT INTO saas_student_study_plans')) {
        const [tenant_id, student_id, completed_json] = params;
        const completed_tasks = JSON.parse(completed_json);
        const idx = studyPlans.findIndex((p) => p.tenant_id === tenant_id && p.student_id === student_id);
        if (idx >= 0) {
          studyPlans[idx] = { ...studyPlans[idx], synced: true, completed_tasks, updated_at: new Date() };
        } else {
          studyPlans.push({ tenant_id, student_id, synced: true, completed_tasks, updated_at: new Date() });
        }
        return 1;
      }
      if (sql.includes('INSERT INTO saas_ptm_slots')) {
        const [id, tenant_id, student_id, teacher_name, slot_label, meeting_mode, topic_note] = params;
        const idx = ptmSlots.findIndex((s) => s.tenant_id === tenant_id && s.student_id === student_id);
        const row = {
          id,
          tenant_id,
          student_id,
          teacher_name,
          slot_label,
          status: 'Booked',
          meeting_mode,
          topic_note,
          updated_at: new Date(),
        };
        if (idx >= 0) ptmSlots[idx] = row;
        else ptmSlots.push(row);
        return 1;
      }
      if (sql.includes('DELETE FROM saas_ptm_slots')) {
        const [tenant_id, student_id] = params;
        const idx = ptmSlots.findIndex((s) => s.tenant_id === tenant_id && s.student_id === student_id);
        if (idx >= 0) ptmSlots.splice(idx, 1);
        return 1;
      }
      if (sql.includes('INSERT INTO saas_student_remarks')) {
        const [id, tenant_id, student_id, student_name, roll_no, remark, notified_at, created_by] = params;
        const idx = remarks.findIndex((r) => r.tenant_id === tenant_id && r.student_id === student_id);
        const now = new Date();
        if (idx >= 0) {
          remarks[idx] = {
            ...remarks[idx],
            student_name,
            roll_no,
            remark,
            notified_at: notified_at ?? remarks[idx].notified_at,
            created_by: created_by ?? remarks[idx].created_by,
            updated_at: now,
          };
        } else {
          remarks.push({
            id,
            tenant_id,
            student_id,
            student_name,
            roll_no,
            remark,
            notified_at,
            created_by,
            updated_at: now,
          });
        }
        return 1;
      }
      return 0;
    }),
    $queryRawUnsafe: vi.fn(async (sql: string, ...params: any[]) => {
      if (sql.includes('INSERT INTO saas_id_sequences')) {
        const key = String(params[0]);
        const next = (seqMap.get(key) || 0) + 1;
        seqMap.set(key, next);
        return [{ last_seq: next }];
      }
      if (sql.includes('FROM saas_fee_online_orders')) {
        const [order_id] = params;
        return feeOnlineOrders.filter((o) => o.order_id === order_id);
      }
      if (sql.includes('FROM saas_student_study_plans')) {
        const [tenant_id, student_id] = params;
        return studyPlans.filter((p) => p.tenant_id === tenant_id && p.student_id === student_id);
      }
      if (sql.includes('FROM saas_ptm_slots')) {
        const [tenant_id, student_id] = params;
        if (student_id) {
          return ptmSlots.filter((s) => s.tenant_id === tenant_id && s.student_id === student_id);
        }
        return ptmSlots.filter((s) => s.tenant_id === tenant_id);
      }
      if (sql.includes('FROM saas_student_remarks')) {
        const [tenant_id, student_id] = params;
        return remarks.filter((r) => r.tenant_id === tenant_id && r.student_id === student_id);
      }
      if (sql.includes('FROM saas_section_subject_mappings')) {
        const [tenant_id, section_id] = params;
        return ssmRows
          .filter((r) => r.tenant_id === tenant_id && r.section_id === section_id)
          .map((r) => ({
            teacherId: r.teacher_id,
            subjectId: r.subject_id,
            subjectName: r.subjectName,
          }));
      }
      return [];
    }),
  };

  return {
    prisma,
    tenantAlpha,
    tenantBeta,
    feeLines,
    feePayments,
    feeOnlineOrders,
    notifications,
    studentLeaves,
    approvals,
    ptmSlots,
    studyPlans,
    chatThreads,
    calendarEvents,
    remarks,
  };
}

describe('Section 8.7.4 Parent Portal Upgrades, Security & Scoped Endpoints', () => {
  let app: NestFastifyApplication;
  let db: ReturnType<typeof createPortalUpgradeMockDb>;
  let studentsService: StudentsService;
  const tokenService = new TokenService();
  const originalRzpSecret = process.env.RAZORPAY_KEY_SECRET;

  const permsForRole = (roleKey: string) =>
    DEFAULT_SYSTEM_ROLES.find((r) => r.key === roleKey)?.permissions || [];

  const tokenFor = (opts: {
    userId: string;
    tenantId: string;
    roleKey: string;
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
      permissions: permsForRole(opts.roleKey),
    });

  beforeEach(async () => {
    delete process.env.RAZORPAY_KEY_SECRET;
    db = createPortalUpgradeMockDb();
    const clock = new Clock();
    const idGen = new IdGenerator(db.prisma);
    const reflector = new Reflector();

    Reflect.defineMetadata('design:paramtypes', [ExamsService], ExamsController);
    Reflect.defineMetadata('design:paramtypes', [FeesService], FeesController);
    Reflect.defineMetadata('design:paramtypes', [AiService], AiController);
    Reflect.defineMetadata('design:paramtypes', [PtmService], PtmController);
    Reflect.defineMetadata('design:paramtypes', [PortalService], PortalController);
    Reflect.defineMetadata('design:paramtypes', [CommunicationService], CommunicationController);

    studentsService = new StudentsService(db.prisma, clock, idGen);

    const moduleRef = await Test.createTestingModule({
      controllers: [
        ExamsController,
        FeesController,
        AiController,
        PtmController,
        PortalController,
        CommunicationController,
      ],
      providers: [
        { provide: ExamsService, useFactory: () => new ExamsService(db.prisma, clock, idGen) },
        { provide: FeesService, useFactory: () => new FeesService(db.prisma, clock, idGen) },
        { provide: AiService, useFactory: () => new AiService(db.prisma, idGen) },
        { provide: PtmService, useFactory: () => new PtmService(db.prisma, idGen) },
        { provide: PortalService, useFactory: () => new PortalService(db.prisma, clock, idGen) },
        { provide: CommunicationService, useFactory: () => new CommunicationService(db.prisma, clock, idGen) },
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
    if (originalRzpSecret !== undefined) {
      process.env.RAZORPAY_KEY_SECRET = originalRzpSecret;
    } else {
      delete process.env.RAZORPAY_KEY_SECRET;
    }
    if (app) {
      await app.close();
    }
  });

  it('1. Locks REPORT_CARD_GET against cross-student IDOR and unpublished exams for PARENT/STUDENT while permitting staff preview', async () => {
    const parentAToken = tokenFor({ userId: 'usr_parent_a', tenantId: db.tenantAlpha, roleKey: 'PARENT' });
    const studentToken = tokenFor({ userId: 'usr_student_a1', tenantId: db.tenantAlpha, roleKey: 'STUDENT' });
    const teacherToken = tokenFor({ userId: 'usr_t1', tenantId: db.tenantAlpha, roleKey: 'TEACHER', linkedStaffId: 'stf_t1' });

    // Parent A can read own child's published report card
    const ownPublished = await app.inject({
      method: 'GET',
      url: '/api/v1/students/stu_a1/report-card?examId=exm_pub_2',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(ownPublished.statusCode).toBe(200);
    expect(ownPublished.json().data.student.name).toBe('Aarav Sharma');

    // Parent A blocked from classmate stu_a2 (IDOR)
    const classmateRes = await app.inject({
      method: 'GET',
      url: '/api/v1/students/stu_a2/report-card?examId=exm_pub_2',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(classmateRes.statusCode).toBe(403);

    // Parent A blocked from cross-tenant student stu_beta
    const crossTenantRes = await app.inject({
      method: 'GET',
      url: '/api/v1/students/stu_beta/report-card?examId=exm_pub_2',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(crossTenantRes.statusCode).toBe(403);

    // Parent A & Student blocked from unpublished/draft exam report card
    const parentUnpublished = await app.inject({
      method: 'GET',
      url: '/api/v1/students/stu_a1/report-card?examId=exm_draft',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(parentUnpublished.statusCode).toBe(403);

    const studentUnpublished = await app.inject({
      method: 'GET',
      url: '/api/v1/students/stu_a1/report-card?examId=exm_draft',
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(studentUnpublished.statusCode).toBe(403);

    // Student blocked from classmate
    const studentIdor = await app.inject({
      method: 'GET',
      url: '/api/v1/students/stu_a2/report-card?examId=exm_pub_2',
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(studentIdor.statusCode).toBe(403);

    // Teacher CAN preview unpublished report card
    const teacherPreview = await app.inject({
      method: 'GET',
      url: '/api/v1/students/stu_a1/report-card?examId=exm_draft',
      headers: { authorization: `Bearer ${teacherToken}` },
    });
    expect(teacherPreview.statusCode).toBe(200);
    expect(teacherPreview.json().data.exam.id).toBe('exm_draft');
  });

  it('2. Settles only selected lineIds via FEE_ONLINE_CONFIRM, verifies order/amount/HMAC, formats receipt titles, and notifies PARENT', async () => {
    const parentAToken = tokenFor({ userId: 'usr_parent_a', tenantId: db.tenantAlpha, roleKey: 'PARENT' });
    const parentBToken = tokenFor({ userId: 'usr_parent_b', tenantId: db.tenantAlpha, roleKey: 'PARENT' });

    // Initiate specifically for fln_2 (Science Lab 1500), skipping earlier fln_1 (Tuition Fee 3000)
    const initRes = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/initiate',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: { studentId: 'stu_a1', lineIds: ['fln_2'], amount: 1500 },
    });
    expect(initRes.statusCode).toBe(200);
    const { orderId } = initRes.json().data;
    expect(db.feeOnlineOrders).toHaveLength(1);
    expect(db.feeOnlineOrders[0].line_ids).toEqual(['fln_2']);

    // Amount mismatch rejected (422)
    const mismatchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/confirm',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {
        orderId,
        paymentId: 'pay_wrong_amt',
        studentId: 'stu_a1',
        amount: 999,
      },
    });
    expect(mismatchRes.statusCode).toBe(422);

    // Cross-student order hijacking blocked
    const hijackRes = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/confirm',
      headers: { authorization: `Bearer ${parentBToken}` },
      payload: {
        orderId,
        paymentId: 'pay_hijack',
        studentId: 'stu_a2',
        amount: 1500,
      },
    });
    expect(hijackRes.statusCode).toBe(403);

    // Enable Razorpay secret and verify strict HMAC check
    process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret_12345';
    const invalidSigRes = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/confirm',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {
        orderId,
        paymentId: 'pay_rzp_001',
        signature: 'bad_signature_hex',
        studentId: 'stu_a1',
        amount: 1500,
      },
    });
    expect(invalidSigRes.statusCode).toBe(409);

    const validSig = crypto
      .createHmac('sha256', 'rzp_test_secret_12345')
      .update(`${orderId}|pay_rzp_001`)
      .digest('hex');

    const confirmRes = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/confirm',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {
        orderId,
        paymentId: 'pay_rzp_001',
        signature: validSig,
        studentId: 'stu_a1',
        amount: 1500,
        lineIds: ['fln_2'],
      },
    });
    expect(confirmRes.statusCode).toBe(200);
    const confirmBody = confirmRes.json().data;
    expect(confirmBody.success).toBe(true);
    expect(confirmBody.receiptId).toBeDefined();

    // Verify ONLY fln_2 is PAID; earlier fln_1 remains untouched!
    expect(db.feeLines.find((l) => l.id === 'fln_1')?.status).toBe('PENDING');
    expect(db.feeLines.find((l) => l.id === 'fln_1')?.balance).toBe(3000);
    expect(db.feeLines.find((l) => l.id === 'fln_2')?.status).toBe('PAID');
    expect(db.feeLines.find((l) => l.id === 'fln_2')?.balance).toBe(0);
    expect(db.feeOnlineOrders[0].status).toBe('PAID');

    // Replay blocked (409 CONFLICT)
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/confirm',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {
        orderId,
        paymentId: 'pay_rzp_001',
        signature: validSig,
        studentId: 'stu_a1',
        amount: 1500,
      },
    });
    expect(replayRes.statusCode).toBe(409);

    // Notification dispatched to linked PARENT
    const feeNotif = db.notifications.find(
      (n) => n.userId === 'usr_parent_a' && n.type === 'FEES' && n.link === '/fees',
    );
    expect(feeNotif).toBeDefined();
    expect(feeNotif.title).toBe('Online Fee Payment Confirmed');

    // Receipt includes title alongside categoryName & period
    const receiptRes = await app.inject({
      method: 'GET',
      url: `/api/v1/fees/payments/${confirmBody.receiptId}/receipt`,
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(receiptRes.statusCode).toBe(200);
    expect(receiptRes.json().data.lines[0].categoryName).toBe('Science Lab');
    expect(receiptRes.json().data.lines[0].title).toBe('Science Lab (2026-12)');
  });

  it('3. Computes attendanceRate, predictedRank, scoreTrend & persistent per-task studyPlan sync cleanly', async () => {
    const parentAToken = tokenFor({ userId: 'usr_parent_a', tenantId: db.tenantAlpha, roleKey: 'PARENT' });

    const analyticsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/ai-analytics',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(analyticsRes.statusCode).toBe(200);
    const data = analyticsRes.json().data;
    expect(data.attendanceRate).toBe(75); // 3 of 4 marked days present
    expect(data.predictedRank).toBe('1 / 2'); // Aarav 80% vs Kabir 76.25% across published exams
    expect(data.scoreTrend).toEqual([
      { exam: 'Unit Test 1', avg: 75 },
      { exam: 'Term 1 Exam', avg: 85 },
    ]);
    expect(data.studyPlan).toHaveLength(1); // Science is 75% (< 85%), Math is 95%
    expect(data.studyPlan[0].id).toBe('task_science');
    expect(data.studyPlan[0].title).toBe(data.studyPlan[0].task);
    expect(data.studyPlan[0].duration).toBe('25 min');
    expect(data.studyPlan[0].completed).toBe(false);

    // Toggle per-task completion
    const syncRes = await app.inject({
      method: 'POST',
      url: '/api/v1/portal/children/stu_a1/study-plan/sync',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: { taskId: 'task_science', completed: true },
    });
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.json().data.synced).toBe(true);
    expect(syncRes.json().data.tasks[0].completed).toBe(true);

    // Empty body sync remains backwards compatible and preserves task completion
    const emptySyncRes = await app.inject({
      method: 'POST',
      url: '/api/v1/portal/children/stu_a1/study-plan/sync',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {},
    });
    expect(emptySyncRes.statusCode).toBe(200);
    expect(emptySyncRes.json().data.tasks[0].completed).toBe(true);

    // Subsequent analytics fetch retains completed status
    const afterAnalytics = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/ai-analytics',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(afterAnalytics.json().data.studyPlan[0].completed).toBe(true);
    expect(afterAnalytics.json().data.studyPlanSynced).toBe(true);
  });

  it('4. Enforces PTM slot contention across classmates, supports meetingMode/topicNote, notifies teacher & cancels cleanly', async () => {
    const parentAToken = tokenFor({ userId: 'usr_parent_a', tenantId: db.tenantAlpha, roleKey: 'PARENT' });
    const parentBToken = tokenFor({ userId: 'usr_parent_b', tenantId: db.tenantAlpha, roleKey: 'PARENT' });

    // Cancel before booking -> 404
    const earlyCancel = await app.inject({
      method: 'POST',
      url: '/api/v1/portal/children/stu_a1/ptm/cancel',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(earlyCancel.statusCode).toBe(404);

    // Parent A books 10:00 AM slot with VIDEO mode & topic note
    const bookA = await app.inject({
      method: 'POST',
      url: '/api/v1/portal/children/stu_a1/ptm/book',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {
        slotLabel: '10:00 AM – 10:15 AM',
        meetingMode: 'VIDEO',
        topicNote: 'Discuss Science lab readiness',
      },
    });
    expect(bookA.statusCode).toBe(200);
    const ptmA = bookA.json().data;
    expect(ptmA.status).toBe('Booked');
    expect(ptmA.meetingMode).toBe('VIDEO');
    expect(ptmA.topicNote).toBe('Discuss Science lab readiness');
    expect(ptmA.availableSlots[0]).toMatchObject({
      label: '10:00 AM – 10:15 AM',
      booked: true,
      bookedBySelf: true,
    });

    // Teacher received PTM booking notification
    expect(
      db.notifications.some((n) => n.userId === 'usr_t1' && n.type === 'PTM' && n.title.includes('Booked')),
    ).toBe(true);

    // Parent B sees slot as booked by someone else and gets 409 CONFLICT if trying to book same slot
    const ptmBView = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a2/ptm',
      headers: { authorization: `Bearer ${parentBToken}` },
    });
    expect(ptmBView.statusCode).toBe(200);
    expect(ptmBView.json().data.availableSlots[0]).toMatchObject({
      label: '10:00 AM – 10:15 AM',
      booked: true,
      bookedBySelf: false,
    });

    const conflictB = await app.inject({
      method: 'POST',
      url: '/api/v1/portal/children/stu_a2/ptm/book',
      headers: { authorization: `Bearer ${parentBToken}` },
      payload: { slotLabel: '10:00 AM – 10:15 AM' },
    });
    expect(conflictB.statusCode).toBe(409);

    // Parent A cancels PTM slot -> slot becomes available and Teacher notified
    const cancelA = await app.inject({
      method: 'POST',
      url: '/api/v1/portal/children/stu_a1/ptm/cancel',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(cancelA.statusCode).toBe(200);
    expect(cancelA.json().data.status).toBe('Not Booked');
    expect(cancelA.json().data.availableSlots[0].booked).toBe(false);
    expect(
      db.notifications.some((n) => n.userId === 'usr_t1' && n.type === 'PTM' && n.title.includes('Cancelled')),
    ).toBe(true);
  });

  it('5. Enforces student leave date-order, statusKey/statusLabel, Class Teacher notification, leave cancel & SaasApproval sync', async () => {
    const parentAToken = tokenFor({ userId: 'usr_parent_a', tenantId: db.tenantAlpha, roleKey: 'PARENT' });

    // Invalid date range fromDate > toDate -> 422
    const badRange = await app.inject({
      method: 'POST',
      url: '/api/v1/portal/children/stu_a1/leave',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: { fromDate: '2026-12-20', toDate: '2026-12-18', reason: 'Travel' },
    });
    expect(badRange.statusCode).toBe(422);

    // Valid apply -> notifies Class Teacher + creates linked SaasApproval
    const apply1 = await app.inject({
      method: 'POST',
      url: '/api/v1/portal/children/stu_a1/leave',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: { fromDate: '2026-12-18', toDate: '2026-12-19', reason: 'Fever', category: 'Medical' },
    });
    expect(apply1.statusCode).toBe(201);
    const leaveId1 = apply1.json().data.id;
    expect(db.approvals[0].referenceId).toBe(leaveId1);
    expect(
      db.notifications.some((n) => n.userId === 'usr_t1' && n.type === 'LEAVE' && n.link === '/leaves'),
    ).toBe(true);

    // Cancel pending leave -> status CANCELLED + approval synced
    const cancel1 = await app.inject({
      method: 'POST',
      url: `/api/v1/portal/children/stu_a1/leaves/${leaveId1}/cancel`,
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(cancel1.statusCode).toBe(200);
    expect(cancel1.json().data.statusKey).toBe('CANCELLED');
    expect(db.approvals[0].status).toBe('CANCELLED');

    // Second apply + Teacher/Admin approves -> SaasApproval synced to APPROVED, getLeaves has statusKey + statusLabel, cancel rejects 409
    const apply2 = await app.inject({
      method: 'POST',
      url: '/api/v1/portal/children/stu_a1/leave',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: { fromDate: '2026-12-22', toDate: '2026-12-22', reason: 'Family event' },
    });
    const leaveId2 = apply2.json().data.id;

    await studentsService.decideStudentLeave(db.tenantAlpha, 'stu_a1', leaveId2, 'usr_t1', {
      status: 'APPROVED',
      decisionNote: 'Approved',
    });
    expect(db.approvals[1].status).toBe('APPROVED');

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/leaves',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    const approvedItem = listRes.json().data.items.find((i: any) => i.id === leaveId2);
    expect(approvedItem.statusKey).toBe('APPROVED');
    expect(approvedItem.statusLabel).toBe('Approved by Asha Verma');
    expect(approvedItem.status).toBe('Approved by Asha Verma');

    const cancelApproved = await app.inject({
      method: 'POST',
      url: `/api/v1/portal/children/stu_a1/leaves/${leaveId2}/cancel`,
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(cancelApproved.statusCode).toBe(409);
  });

  it('6. Exposes scoped timetable, exams, ?examId= results, teachers directory & PARENT-safe chat threads', async () => {
    const parentAToken = tokenFor({ userId: 'usr_parent_a', tenantId: db.tenantAlpha, roleKey: 'PARENT' });
    const parentBToken = tokenFor({ userId: 'usr_parent_b', tenantId: db.tenantAlpha, roleKey: 'PARENT' });

    // Scoped timetable with active substitution
    const ttRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/timetable',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(ttRes.statusCode).toBe(200);
    const ttData = ttRes.json().data;
    expect(ttData.classId).toBe('cls_8');
    expect(ttData.periods).toHaveLength(2);
    expect(ttData.entries[0].isSubstitutedToday).toBe(true);
    expect(ttData.entries[0].substituteTeacherName).toBe('Ramesh Gupta');

    // Scoped exams datesheet (DRAFT excluded)
    const examsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/exams',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(examsRes.statusCode).toBe(200);
    const examIds = examsRes.json().data.items.map((i: any) => i.examId);
    expect(examIds).toContain('exm_sched');
    expect(examIds).toContain('exm_pub_1');
    expect(examIds).not.toContain('exm_draft');
    const sched = examsRes.json().data.items.find((i: any) => i.examId === 'exm_sched');
    expect(sched.papers[0].room).toBe('Exam Hall 2');

    // Scoped results ?examId=exm_pub_1 switches reportCard accurately; draft examId rejected 404
    const resPub1 = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/results?examId=exm_pub_1',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(resPub1.statusCode).toBe(200);
    expect(resPub1.json().data.reportCard.examId).toBe('exm_pub_1');
    expect(resPub1.json().data.reportCard.overallPct).toBe(75);
    expect(resPub1.json().data.reportCard.teacherRemark).toBe('Shows strong analytical focus in Maths.');

    const resDraft = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/results?examId=exm_draft',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(resDraft.statusCode).toBe(404);

    // Scoped teachers directory (active teachers only; RESIGNED excluded)
    const teachersRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/teachers',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(teachersRes.statusCode).toBe(200);
    const teacherItems = teachersRes.json().data.items;
    expect(teacherItems.map((t: any) => t.staffId)).toEqual(['stf_t1', 'stf_t3', 'stf_t2']);
    expect(teacherItems[0]).toMatchObject({
      staffId: 'stf_t1',
      userId: 'usr_t1',
      isClassTeacher: true,
    });
    expect(teacherItems.some((t: any) => t.staffId === 'stf_resigned')).toBe(false);

    // IDOR block on scoped endpoints for Parent B accessing stu_a1
    const idorTeachers = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/teachers',
      headers: { authorization: `Bearer ${parentBToken}` },
    });
    expect(idorTeachers.statusCode).toBe(403);

    // Chat threads: PARENT blocked from messaging another parent, student, resigned teacher, or cross-tenant user
    const badParentTarget = await app.inject({
      method: 'POST',
      url: '/api/v1/communication/threads',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {
        studentId: 'stu_a1',
        participantIds: ['usr_parent_b'],
        subject: 'Hi',
        initialMessage: 'Hello',
      },
    });
    expect(badParentTarget.statusCode).toBe(403);

    const badResignedTarget = await app.inject({
      method: 'POST',
      url: '/api/v1/communication/threads',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {
        studentId: 'stu_a1',
        participantIds: ['usr_t_resigned'],
        subject: 'Hi',
        initialMessage: 'Hello',
      },
    });
    expect(badResignedTarget.statusCode).toBe(403);

    const badCrossTenant = await app.inject({
      method: 'POST',
      url: '/api/v1/communication/threads',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {
        participantIds: ['usr_beta_teacher'],
        subject: 'Hi',
        initialMessage: 'Hello',
      },
    });
    expect(badCrossTenant.statusCode).toBe(403);

    // PARENT succeeds creating thread with active Class Teacher usr_t1, listing, replying, reading
    const createThread = await app.inject({
      method: 'POST',
      url: '/api/v1/communication/threads',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {
        studentId: 'stu_a1',
        participantIds: ['usr_t1'],
        subject: 'Science Doubt',
        initialMessage: 'Could you share practice sheets?',
      },
    });
    expect(createThread.statusCode).toBe(201);
    const threadId = createThread.json().data.id;

    const listThreads = await app.inject({
      method: 'GET',
      url: '/api/v1/communication/threads',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(listThreads.statusCode).toBe(200);
    expect(listThreads.json().data.items).toHaveLength(1);

    const sendReply = await app.inject({
      method: 'POST',
      url: `/api/v1/communication/threads/${threadId}/messages`,
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: { content: 'Thanks!' },
    });
    expect(sendReply.statusCode).toBe(201);

    const getMessages = await app.inject({
      method: 'GET',
      url: `/api/v1/communication/threads/${threadId}/messages`,
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(getMessages.statusCode).toBe(200);
    expect(getMessages.json().data.items).toHaveLength(2);

    const markRead = await app.inject({
      method: 'POST',
      url: `/api/v1/communication/threads/${threadId}/read`,
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(markRead.statusCode).toBe(200);
    expect(markRead.json().data.success).toBe(true);
  });

  it('7. Exposes GET /portal/calendar with tenant/audience isolation, multi-day holiday date expansion, upcoming window & query validation', async () => {
    const parentAToken = tokenFor({ userId: 'usr_parent_a', tenantId: db.tenantAlpha, roleKey: 'PARENT' });
    const studentToken = tokenFor({ userId: 'usr_student_a1', tenantId: db.tenantAlpha, roleKey: 'STUDENT' });
    const accountantToken = tokenFor({ userId: 'usr_acc', tenantId: db.tenantAlpha, roleKey: 'ACCOUNTANT' });

    const today = new Date();
    const todayIso = today.toISOString().split('T')[0];
    const in10DaysIso = new Date(today.getTime() + 10 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const in45DaysIso = new Date(today.getTime() + 45 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    db.calendarEvents.push(
      {
        id: 'evt_winter_break',
        tenantId: db.tenantAlpha,
        title: 'Winter Break',
        type: 'HOLIDAY',
        startDate: '2026-12-24',
        endDate: '2026-12-26',
        allDay: true,
        audience: 'ALL',
        isHoliday: true,
        description: 'School closed for winter break',
      },
      {
        id: 'evt_type_holiday_only',
        tenantId: db.tenantAlpha,
        title: 'Foundation Day',
        type: 'HOLIDAY',
        startDate: '2026-12-15',
        endDate: '2026-12-15',
        allDay: true,
        audience: 'PARENTS',
        isHoliday: false,
      },
      {
        id: 'evt_sports',
        tenantId: db.tenantAlpha,
        title: 'Annual Sports Meet',
        type: 'EVENT',
        startDate: '2026-12-18',
        endDate: '2026-12-18',
        allDay: true,
        audience: 'STUDENTS',
        isHoliday: false,
      },
      {
        id: 'evt_staff_only',
        tenantId: db.tenantAlpha,
        title: 'Staff Appraisal Board',
        type: 'MEETING',
        startDate: '2026-12-20',
        endDate: '2026-12-20',
        allDay: true,
        audience: 'STAFF',
        isHoliday: true,
      },
      {
        id: 'evt_upcoming_10',
        tenantId: db.tenantAlpha,
        title: 'Science Fair',
        type: 'EVENT',
        startDate: in10DaysIso,
        endDate: in10DaysIso,
        allDay: true,
        audience: 'ALL',
        isHoliday: false,
      },
      {
        id: 'evt_upcoming_45',
        tenantId: db.tenantAlpha,
        title: 'Far Future Gala',
        type: 'EVENT',
        startDate: in45DaysIso,
        endDate: in45DaysIso,
        allDay: true,
        audience: 'ALL',
        isHoliday: false,
      },
      {
        id: 'evt_cross_tenant',
        tenantId: db.tenantBeta,
        title: 'Beta School Holiday',
        type: 'HOLIDAY',
        startDate: '2026-12-10',
        endDate: '2026-12-10',
        allDay: true,
        audience: 'ALL',
        isHoliday: true,
      },
    );

    const badMonth = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/calendar?month=2026-13',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(badMonth.statusCode).toBe(422);

    const badDays = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/calendar?month=2026-12&days=181',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(badDays.statusCode).toBe(422);

    const deniedRole = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/calendar?month=2026-12',
      headers: { authorization: `Bearer ${accountantToken}` },
    });
    expect(deniedRole.statusCode).toBe(403);

    const calRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/calendar?month=2026-12&days=30',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(calRes.statusCode).toBe(200);
    const calData = calRes.json().data;
    expect(calData.month).toBe('2026-12');
    expect(calData.holidays).toEqual(['2026-12-15', '2026-12-24', '2026-12-25', '2026-12-26']);
    expect(calData.events.map((e: any) => e.id)).not.toContain('evt_staff_only');
    expect(calData.events.map((e: any) => e.id)).not.toContain('evt_cross_tenant');
    expect(calData.events.map((e: any) => e.id)).toEqual(
      expect.arrayContaining(['evt_type_holiday_only', 'evt_sports', 'evt_winter_break']),
    );
    expect(calData.upcoming.some((e: any) => e.id === 'evt_upcoming_10')).toBe(true);
    expect(calData.upcoming.some((e: any) => e.id === 'evt_upcoming_45')).toBe(false);

    // Increasing days=60 includes evt_upcoming_45; STUDENT role also permitted
    const calRes60 = await app.inject({
      method: 'GET',
      url: `/api/v1/portal/calendar?month=${todayIso.slice(0, 7)}&days=60`,
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(calRes60.statusCode).toBe(200);
    expect(calRes60.json().data.upcoming.some((e: any) => e.id === 'evt_upcoming_45')).toBe(true);

    // Safe fallback when prisma.calendarEvent is unavailable
    const portalNoCalendar = new PortalService({ ...db.prisma, calendarEvent: undefined }, new Clock(), new IdGenerator(db.prisma));
    const safeRes = await portalNoCalendar.getCalendar(db.tenantAlpha, { month: '2026-12', days: 30 });
    expect(safeRes).toEqual({ month: '2026-12', holidays: [], events: [], upcoming: [] });
  });

  it('8. Overlays tenant CalendarEvent holidayDates & holidays map on PORTAL_ATTENDANCE safely with IDOR protection', async () => {
    const parentAToken = tokenFor({ userId: 'usr_parent_a', tenantId: db.tenantAlpha, roleKey: 'PARENT' });
    const parentBToken = tokenFor({ userId: 'usr_parent_b', tenantId: db.tenantAlpha, roleKey: 'PARENT' });

    db.calendarEvents.push(
      {
        id: 'evt_xmas',
        tenantId: db.tenantAlpha,
        title: 'Christmas Holiday',
        type: 'HOLIDAY',
        startDate: '2026-12-25',
        endDate: '2026-12-26',
        allDay: true,
        audience: 'ALL',
        isHoliday: true,
      },
      {
        id: 'evt_staff_holiday',
        tenantId: db.tenantAlpha,
        title: 'Faculty Retreat',
        type: 'HOLIDAY',
        startDate: '2026-12-28',
        endDate: '2026-12-28',
        allDay: true,
        audience: 'STAFF',
        isHoliday: true,
      },
      {
        id: 'evt_beta_holiday',
        tenantId: db.tenantBeta,
        title: 'Beta Only Day',
        type: 'HOLIDAY',
        startDate: '2026-12-29',
        endDate: '2026-12-29',
        allDay: true,
        audience: 'ALL',
        isHoliday: true,
      },
    );

    const attRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/attendance?month=2026-12',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(attRes.statusCode).toBe(200);
    const att = attRes.json().data;
    expect(att.month).toBe('2026-12');
    expect(att.marks['2026-12-01']).toBe('PRESENT');
    expect(att.percent).toBe(75);
    expect(att.holidayDates).toEqual(['2026-12-25', '2026-12-26']);
    expect(att.holidays).toEqual({
      '2026-12-25': 'Christmas Holiday',
      '2026-12-26': 'Christmas Holiday',
    });

    const idorAtt = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/attendance?month=2026-12',
      headers: { authorization: `Bearer ${parentBToken}` },
    });
    expect(idorAtt.statusCode).toBe(403);

    // Works when prisma.calendarEvent is not defined in unit test mocks
    const portalNoCalendar = new PortalService({ ...db.prisma, calendarEvent: undefined }, new Clock(), new IdGenerator(db.prisma));
    const safeAtt = await portalNoCalendar.getAttendance(db.tenantAlpha, 'stu_a1', { month: '2026-12' });
    expect(safeAtt.holidayDates).toEqual([]);
    expect(safeAtt.holidays).toEqual({});
  });

  it('9. Serves GET /portal/children/:studentId/remarks with teacherName resolution, live remark update & IDOR block', async () => {
    const parentAToken = tokenFor({ userId: 'usr_parent_a', tenantId: db.tenantAlpha, roleKey: 'PARENT' });
    const parentBToken = tokenFor({ userId: 'usr_parent_b', tenantId: db.tenantAlpha, roleKey: 'PARENT' });
    const studentToken = tokenFor({ userId: 'usr_student_a1', tenantId: db.tenantAlpha, roleKey: 'STUDENT' });
    const teacher2Token = tokenFor({ userId: 'usr_t2', tenantId: db.tenantAlpha, roleKey: 'TEACHER', linkedStaffId: 'stf_t2' });
    const accountantToken = tokenFor({ userId: 'usr_acc', tenantId: db.tenantAlpha, roleKey: 'ACCOUNTANT' });

    const rmkRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/remarks',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(rmkRes.statusCode).toBe(200);
    const rmkData = rmkRes.json().data;
    expect(rmkData.studentId).toBe('stu_a1');
    expect(rmkData.studentName).toBe('Aarav Sharma');
    expect(rmkData.items).toHaveLength(1);
    expect(rmkData.items[0]).toMatchObject({
      id: 'rmk_initial_1',
      remark: 'Shows strong analytical focus in Maths.',
      teacherName: 'Asha Verma',
    });
    expect(rmkData.items[0].notifiedAt).toBeTruthy();
    expect(rmkData.items[0].updatedAt).toBeTruthy();

    // Student can read own remarks
    const stuRmkRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/remarks',
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(stuRmkRes.statusCode).toBe(200);

    // Student with no remarks returns empty items[]
    const emptyRmkRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a2/remarks',
      headers: { authorization: `Bearer ${parentBToken}` },
    });
    expect(emptyRmkRes.statusCode).toBe(200);
    expect(emptyRmkRes.json().data).toEqual({
      studentId: 'stu_a2',
      studentName: 'Kabir Mehta',
      items: [],
    });

    // Updating remark via teacher notify preserves UNIQUE (tenant_id, student_id) and updates teacherName
    const notifyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/teacher/remarks/stu_a1/notify',
      headers: { authorization: `Bearer ${teacher2Token}` },
      payload: { remark: 'Excellent lab experiment presentation.', notifyParent: true },
    });
    expect(notifyRes.statusCode).toBe(200);
    expect(db.remarks.filter((r) => r.student_id === 'stu_a1')).toHaveLength(1);

    const updatedRmkRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/remarks',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(updatedRmkRes.statusCode).toBe(200);
    expect(updatedRmkRes.json().data.items[0].remark).toBe('Excellent lab experiment presentation.');
    expect(updatedRmkRes.json().data.items[0].teacherName).toBe('Ramesh Gupta');

    // Cross-student IDOR & unauthorized role blocked
    const idorRmk = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/remarks',
      headers: { authorization: `Bearer ${parentBToken}` },
    });
    expect(idorRmk.statusCode).toBe(403);

    const crossTenantRmk = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_beta/remarks',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(crossTenantRmk.statusCode).toBe(403);

    const roleBlocked = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/remarks',
      headers: { authorization: `Bearer ${accountantToken}` },
    });
    expect(roleBlocked.statusCode).toBe(403);
  });

  it('10. Enriches PORTAL_PROFILE backwards-compatibly with gender, photoUrl, address, emergencyContact, medicalNotes & guardians[]', async () => {
    const parentAToken = tokenFor({ userId: 'usr_parent_a', tenantId: db.tenantAlpha, roleKey: 'PARENT' });
    const parentBToken = tokenFor({ userId: 'usr_parent_b', tenantId: db.tenantAlpha, roleKey: 'PARENT' });

    const profRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a1/profile',
      headers: { authorization: `Bearer ${parentAToken}` },
    });
    expect(profRes.statusCode).toBe(200);
    const prof = profRes.json().data;
    expect(prof).toMatchObject({
      id: 'stu_a1',
      name: 'Aarav Sharma',
      gender: 'MALE',
      className: 'Grade 8',
      sectionName: 'A',
      rollNo: '01',
      admissionNo: 'ADM-001',
      dob: '2013-05-10',
      bloodGroup: 'O+',
      house: 'Emerald',
      busRoute: 'Route 4',
      photoUrl: 'https://cdn.sunrise.edu/photos/aarav.jpg',
      address: '42 Lake Road, Jaipur, RJ, 302001',
      emergencyContact: 'Sunita Sharma • 9888877777',
      medicalNotes: 'Allergies: Peanuts',
      classTeacher: 'Asha Verma',
      teacherPhone: '9000000001',
      guardians: [
        {
          name: 'Parent Aarav',
          relation: 'FATHER',
          phone: '9111111111',
          email: 'parent.a@sunrise.edu',
        },
      ],
    });

    // Minimal student record still returns clean defaults without errors
    const minProfRes = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_a2/profile',
      headers: { authorization: `Bearer ${parentBToken}` },
    });
    expect(minProfRes.statusCode).toBe(200);
    expect(minProfRes.json().data).toMatchObject({
      id: 'stu_a2',
      name: 'Kabir Mehta',
      gender: '',
      photoUrl: null,
      address: '',
      emergencyContact: '9222222222',
      medicalNotes: '',
    });
    expect(minProfRes.json().data.guardians).toHaveLength(1);
  });

  it('11. Supports optional payment mode (UPI/CARD/NET_BANKING) on FEE_ONLINE_CONFIRM while preserving UPI default', async () => {
    const parentAToken = tokenFor({ userId: 'usr_parent_a', tenantId: db.tenantAlpha, roleKey: 'PARENT' });
    const parentBToken = tokenFor({ userId: 'usr_parent_b', tenantId: db.tenantAlpha, roleKey: 'PARENT' });

    // 1. Initiate & confirm with mode: 'CARD'
    const initCard = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/initiate',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: { studentId: 'stu_a1', lineIds: ['fln_1'], amount: 3000 },
    });
    expect(initCard.statusCode).toBe(200);
    const cardOrderId = initCard.json().data.orderId;

    // Invalid mode rejected (422)
    const badMode = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/confirm',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {
        orderId: cardOrderId,
        paymentId: 'pay_bad_mode',
        mode: 'CASH',
        studentId: 'stu_a1',
        amount: 3000,
      },
    });
    expect(badMode.statusCode).toBe(422);

    const confirmCard = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/confirm',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {
        orderId: cardOrderId,
        paymentId: 'pay_card_001',
        mode: 'CARD',
        studentId: 'stu_a1',
        amount: 3000,
      },
    });
    expect(confirmCard.statusCode).toBe(200);
    const cardPayment = db.feePayments.find((p) => p.id === confirmCard.json().data.receiptId);
    expect(cardPayment?.mode).toBe('CARD');

    // 2. Initiate & confirm with mode: 'NET_BANKING'
    const initNb = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/initiate',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: { studentId: 'stu_a1', lineIds: ['fln_2'], amount: 1500 },
    });
    expect(initNb.statusCode).toBe(200);

    const confirmNb = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/confirm',
      headers: { authorization: `Bearer ${parentAToken}` },
      payload: {
        orderId: initNb.json().data.orderId,
        paymentId: 'pay_nb_001',
        mode: 'NET_BANKING',
        studentId: 'stu_a1',
        amount: 1500,
      },
    });
    expect(confirmNb.statusCode).toBe(200);
    const nbPayment = db.feePayments.find((p) => p.id === confirmNb.json().data.receiptId);
    expect(nbPayment?.mode).toBe('NET_BANKING');

    // 3. Omitting mode defaults to 'UPI'
    const initDefault = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/initiate',
      headers: { authorization: `Bearer ${parentBToken}` },
      payload: { studentId: 'stu_a2', lineIds: ['default'], amount: 1000 },
    });
    expect(initDefault.statusCode).toBe(200);

    const confirmDefault = await app.inject({
      method: 'POST',
      url: '/api/v1/fees/online/confirm',
      headers: { authorization: `Bearer ${parentBToken}` },
      payload: {
        orderId: initDefault.json().data.orderId,
        paymentId: 'pay_upi_default',
        studentId: 'stu_a2',
        amount: 1000,
      },
    });
    expect(confirmDefault.statusCode).toBe(200);
    const defaultPayment = db.feePayments.find((p) => p.id === confirmDefault.json().data.receiptId);
    expect(defaultPayment?.mode).toBe('UPI');
  });
});
