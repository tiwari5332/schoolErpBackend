import { describe, it, expect, beforeEach, vi } from 'vitest';
import { StudentsService } from '../src/modules/students/students.service';
import { StaffService } from '../src/modules/staff/staff.service';
import { Clock } from '../src/common/clock';
import { IdGenerator } from '../src/common/id.generator';
import { DomainError } from '../src/common/domain.error';

describe('Phase B3: Students & Staff Module Suite', () => {
  const clock = new Clock();
  const idGen = new IdGenerator();
  const tenantId = 'ten_b3_test';

  let mockStudents: any[] = [];
  let mockStaff: any[] = [];
  let mockLeaves: any[] = [];
  let mockUsers: any[] = [];
  let mockSubscriptions: any[] = [];
  let mockClasses: any[] = [];
  let mockSections: any[] = [];

  const createMockPrisma = () => {
    return {
      saasStudent: {
        findMany: vi.fn(async ({ where, skip = 0, take = 50 }: any) => {
          return mockStudents
            .filter((s) => {
              if (s.tenantId !== where.tenantId) return false;
              if (where.classId && s.classId !== where.classId) return false;
              if (where.sectionId && s.sectionId !== where.sectionId) return false;
              if (where.status && s.status !== where.status) return false;
              return true;
            })
            .slice(skip, skip + take);
        }),
        count: vi.fn(async ({ where }: any) => {
          return mockStudents.filter((s) => {
            if (s.tenantId !== where.tenantId) return false;
            if (where.classId && s.classId !== where.classId) return false;
            if (where.sectionId && s.sectionId !== where.sectionId) return false;
            if (where.status && s.status !== where.status) return false;
            return true;
          }).length;
        }),
        findFirst: vi.fn(async ({ where }: any) => {
          return mockStudents.find((s) => {
            if (where.id && s.id !== where.id) return false;
            if (where.tenantId && s.tenantId !== where.tenantId) return false;
            if (where.admissionNo && s.admissionNo !== where.admissionNo) return false;
            return true;
          });
        }),
        create: vi.fn(async ({ data }: any) => {
          const s = { ...data, createdAt: new Date(), updatedAt: new Date() };
          mockStudents.push(s);
          return s;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockStudents.findIndex((s) => s.id === where.id);
          if (idx !== -1) {
            mockStudents[idx] = { ...mockStudents[idx], ...data, updatedAt: new Date() };
            return mockStudents[idx];
          }
          return null;
        }),
        delete: vi.fn(async ({ where }: any) => {
          const idx = mockStudents.findIndex((s) => s.id === where.id);
          if (idx !== -1) {
            mockStudents.splice(idx, 1);
          }
        }),
      },
      saasStaff: {
        findMany: vi.fn(async ({ where, skip = 0, take = 50 }: any) => {
          return mockStaff
            .filter((st) => {
              if (st.tenantId !== where.tenantId) return false;
              if (where.department && st.department !== where.department) return false;
              if (where.status && st.status !== where.status) return false;
              return true;
            })
            .slice(skip, skip + take);
        }),
        count: vi.fn(async ({ where }: any) => {
          return mockStaff.filter((st) => {
            if (st.tenantId !== where.tenantId) return false;
            if (where.department && st.department !== where.department) return false;
            if (where.status && st.status !== where.status) return false;
            return true;
          }).length;
        }),
        findFirst: vi.fn(async ({ where }: any) => {
          return mockStaff.find((st) => {
            if (where.id && st.id !== where.id) return false;
            if (where.tenantId && st.tenantId !== where.tenantId) return false;
            if (where.employeeCode && st.employeeCode !== where.employeeCode) return false;
            if (where.userId && st.userId !== where.userId) return false;
            return true;
          });
        }),
        create: vi.fn(async ({ data }: any) => {
          const st = { ...data, createdAt: new Date(), updatedAt: new Date() };
          mockStaff.push(st);
          return st;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockStaff.findIndex((st) => st.id === where.id);
          if (idx !== -1) {
            mockStaff[idx] = { ...mockStaff[idx], ...data, updatedAt: new Date() };
            return mockStaff[idx];
          }
          return null;
        }),
        delete: vi.fn(async ({ where }: any) => {
          const idx = mockStaff.findIndex((st) => st.id === where.id);
          if (idx !== -1) {
            mockStaff.splice(idx, 1);
          }
        }),
      },
      saasLeave: {
        findMany: vi.fn(async ({ where, skip = 0, take = 50 }: any) => {
          return mockLeaves
            .filter((l) => {
              if (l.tenantId !== where.tenantId) return false;
              if (where.status && l.status !== where.status) return false;
              if (where.staffId && l.staffId !== where.staffId) return false;
              return true;
            })
            .slice(skip, skip + take);
        }),
        count: vi.fn(async ({ where }: any) => {
          return mockLeaves.filter((l) => {
            if (l.tenantId !== where.tenantId) return false;
            if (where.status && l.status !== where.status) return false;
            if (where.staffId && l.staffId !== where.staffId) return false;
            return true;
          }).length;
        }),
        findFirst: vi.fn(async ({ where }: any) => {
          return mockLeaves.find((l) => {
            if (where.id && l.id !== where.id) return false;
            if (where.tenantId && l.tenantId !== where.tenantId) return false;
            return true;
          });
        }),
        create: vi.fn(async ({ data }: any) => {
          const l = { ...data, createdAt: new Date(), updatedAt: new Date() };
          mockLeaves.push(l);
          return l;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockLeaves.findIndex((l) => l.id === where.id);
          if (idx !== -1) {
            mockLeaves[idx] = { ...mockLeaves[idx], ...data, updatedAt: new Date() };
            return mockLeaves[idx];
          }
          return null;
        }),
      },
      subscription: {
        findFirst: vi.fn(async ({ where }: any) => {
          return mockSubscriptions.find((sub) => sub.tenantId === where.tenantId);
        }),
      },
      schoolClass: {
        findFirst: vi.fn(async ({ where }: any) => {
          const c = mockClasses.find((cls) => cls.id === where.id && cls.tenantId === where.tenantId);
          if (!c) return null;
          return {
            ...c,
            sections: mockSections.filter((s) => s.classId === c.id),
          };
        }),
      },
      classSection: {
        findFirst: vi.fn(async ({ where }: any) => {
          return mockSections.find((s) => s.id === where.id && s.tenantId === where.tenantId);
        }),
      },
      user: {
        findFirst: vi.fn(async ({ where }: any) => {
          if (where.OR && Array.isArray(where.OR)) {
            return mockUsers.find((u) => {
              if (where.tenantId && u.tenantId !== where.tenantId) return false;
              return where.OR.some(
                (cond: any) =>
                  (cond.linkedStaffId && u.linkedStaffId === cond.linkedStaffId) ||
                  (cond.email && u.email === cond.email),
              );
            });
          }
          return mockUsers.find((u) => u.email === where.email && u.tenantId === where.tenantId);
        }),
        create: vi.fn(async ({ data }: any) => {
          const u = { ...data, createdAt: new Date(), updatedAt: new Date() };
          mockUsers.push(u);
          return u;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockUsers.findIndex((u) => u.id === where.id);
          if (idx !== -1) {
            mockUsers[idx] = { ...mockUsers[idx], ...data, updatedAt: new Date() };
            return mockUsers[idx];
          }
          return null;
        }),
      },
      refreshToken: {
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      auditLog: {
        create: vi.fn(async ({ data }: any) => data),
      },
      $transaction: vi.fn(async (cb: any) => cb(mockPrisma)),
    };
  };

  let mockPrisma: any;
  let studentsService: StudentsService;
  let staffService: StaffService;

  beforeEach(() => {
    mockStudents = [];
    mockStaff = [];
    mockLeaves = [];
    mockUsers = [];
    mockSubscriptions = [];
    mockClasses = [
      { id: 'cls_1', tenantId, name: 'Grade 10', numericOrder: 10 },
      { id: 'cls_2', tenantId, name: 'Grade 11', numericOrder: 11 },
    ];
    mockSections = [
      { id: 'sec_1', tenantId, classId: 'cls_1', name: 'A', capacity: 40 },
      { id: 'sec_2', tenantId, classId: 'cls_2', name: 'A', capacity: 40 },
    ];

    mockPrisma = createMockPrisma();
    studentsService = new StudentsService(mockPrisma as any, clock, idGen);
    staffService = new StaffService(mockPrisma as any, clock, idGen);
  });

  describe('StudentsService', () => {
    it('creates a new student and verifies admission uniqueness', async () => {
      const student = await studentsService.createStudent(tenantId, {
        admissionNo: 'ADM-2026-001',
        firstName: 'Aarav',
        lastName: 'Sharma',
        gender: 'MALE',
        dob: '2012-05-15',
        classId: 'cls_1',
        sectionId: 'sec_1',
        admissionDate: '2026-04-01',
        rollNo: '101',
        guardians: [
          {
            name: 'Rajesh Sharma',
            relation: 'FATHER',
            phone: '9876543210',
            isPrimary: true,
          },
        ],
      });

      expect(student).toBeDefined();
      expect(student.admissionNo).toBe('ADM-2026-001');
      expect(student.fullName).toBe('Aarav Sharma');
      expect(student.status).toBe('ACTIVE');

      // Attempt duplicate admission number
      await expect(
        studentsService.createStudent(tenantId, {
          admissionNo: 'ADM-2026-001',
          firstName: 'Another',
          lastName: 'Student',
          gender: 'FEMALE',
          dob: '2012-06-15',
          classId: 'cls_1',
          sectionId: 'sec_1',
          admissionDate: '2026-04-01',
        }),
      ).rejects.toThrow(DomainError);
    });

    it('enforces plan student limits', async () => {
      mockSubscriptions.push({
        tenantId,
        limits: { students: 1, staff: 10 },
      });

      await studentsService.createStudent(tenantId, {
        admissionNo: 'ADM-001',
        firstName: 'First',
        lastName: 'Student',
        gender: 'MALE',
        dob: '2012-01-01',
        classId: 'cls_1',
        sectionId: 'sec_1',
        admissionDate: '2026-04-01',
      });

      // Next student should exceed limit
      await expect(
        studentsService.createStudent(tenantId, {
          admissionNo: 'ADM-002',
          firstName: 'Second',
          lastName: 'Student',
          gender: 'FEMALE',
          dob: '2012-02-02',
          classId: 'cls_1',
          sectionId: 'sec_1',
          admissionDate: '2026-04-01',
        }),
      ).rejects.toThrow(DomainError);
    });

    it('retrieves paginated student list and student by ID', async () => {
      const created = await studentsService.createStudent(tenantId, {
        admissionNo: 'ADM-010',
        firstName: 'Priya',
        lastName: 'Patel',
        gender: 'FEMALE',
        dob: '2011-08-20',
        classId: 'cls_1',
        sectionId: 'sec_1',
        admissionDate: '2026-04-01',
      });

      const list = await studentsService.getStudents(tenantId, { page: 1, pageSize: 10 });
      expect(list.items.length).toBe(1);
      expect(list.meta.total).toBe(1);

      const profile = await studentsService.getStudentById(tenantId, created.id);
      expect(profile.student.fullName).toBe('Priya Patel');
      expect(profile.attendanceSummary).toBeDefined();
    });

    it('updates student details and status', async () => {
      const created = await studentsService.createStudent(tenantId, {
        admissionNo: 'ADM-020',
        firstName: 'Rohan',
        lastName: 'Gupta',
        gender: 'MALE',
        dob: '2011-10-10',
        classId: 'cls_1',
        sectionId: 'sec_1',
        admissionDate: '2026-04-01',
      });

      const updated = await studentsService.updateStudent(tenantId, created.id, {
        firstName: 'Rohan',
        lastName: 'Verma',
        rollNo: '105',
      });
      expect(updated.fullName).toBe('Rohan Verma');
      expect(updated.rollNo).toBe('105');

      const statusUpdated = await studentsService.updateStatus(tenantId, created.id, {
        status: 'INACTIVE',
      });
      expect(statusUpdated.status).toBe('INACTIVE');
    });

    it('prevents TC generation when pending fee dues exist', async () => {
      const student = await studentsService.createStudent(tenantId, {
        admissionNo: 'ADM-030',
        firstName: 'Dev',
        lastName: 'Kumar',
        gender: 'MALE',
        dob: '2010-03-12',
        classId: 'cls_1',
        sectionId: 'sec_1',
        admissionDate: '2026-04-01',
      });

      // Simulate outstanding fee dues
      const idx = mockStudents.findIndex((s) => s.id === student.id);
      mockStudents[idx].feeDue = 2500;

      await expect(
        studentsService.generateTc(tenantId, student.id, {
          reason: 'Family relocated',
          leavingDate: '2026-05-01',
        }),
      ).rejects.toThrow(DomainError);

      // Clear fee dues and generate TC
      mockStudents[idx].feeDue = 0;
      const tc = await studentsService.generateTc(tenantId, student.id, {
        reason: 'Family relocated',
        leavingDate: '2026-05-01',
      });
      expect(tc.tcNumber).toBeDefined();
      expect(mockStudents[idx].status).toBe('TRANSFERRED');
    });

    it('supports batch promotion and generates next admission number', async () => {
      const s1 = await studentsService.createStudent(tenantId, {
        admissionNo: 'ADM-001',
        firstName: 'Student',
        lastName: 'One',
        gender: 'MALE',
        dob: '2012-01-01',
        classId: 'cls_1',
        sectionId: 'sec_1',
        admissionDate: '2026-04-01',
      });

      const promotionResult = await studentsService.promoteStudents(tenantId, {
        fromSessionId: 'ses_2025',
        toSessionId: 'ses_2026',
        fromClassId: 'cls_1',
        fromSectionId: 'sec_1',
        toClassId: 'cls_2',
        toSectionId: 'sec_2',
        studentIds: [s1.id],
        action: 'PROMOTE',
      });
      expect(promotionResult.succeeded).toBe(1);

      const nextAdm = await studentsService.getNextAdmissionNo(tenantId);
      expect(nextAdm.admissionNo).toBeDefined();
      expect(typeof nextAdm.admissionNo).toBe('string');
    });
  });

  describe('StaffService', () => {
    it('creates staff member and optionally provisions login user', async () => {
      const staff = await staffService.createStaff(tenantId, {
        employeeCode: 'EMP-101',
        firstName: 'Amit',
        lastName: 'Saxena',
        gender: 'MALE',
        dob: '1985-07-22',
        email: 'amit.saxena@school.edu',
        phone: '9811223344',
        designation: 'Senior Teacher',
        department: 'Science',
        joiningDate: '2020-06-01',
        roleId: 'rol_teacher',
        createLogin: true,
      });

      expect(staff).toBeDefined();
      expect(staff.employeeCode).toBe('EMP-101');
      expect(staff.fullName).toBe('Amit Saxena');
      expect(staff.userId).toBeDefined();
      expect(mockUsers.length).toBe(1);
      expect(mockUsers[0].email).toBe('amit.saxena@school.edu');

      // Duplicate employeeCode rejection
      await expect(
        staffService.createStaff(tenantId, {
          employeeCode: 'EMP-101',
          firstName: 'Another',
          lastName: 'Staff',
          gender: 'FEMALE',
          dob: '1990-01-01',
          phone: '9811223399',
          designation: 'Lab Assistant',
          department: 'Science',
          joiningDate: '2022-01-01',
          roleId: 'rol_teacher',
        }),
      ).rejects.toThrow(DomainError);
    });

    it('enforces plan staff limits', async () => {
      mockSubscriptions.push({
        tenantId,
        limits: { staff: 1 },
      });

      await staffService.createStaff(tenantId, {
        employeeCode: 'EMP-001',
        firstName: 'Staff',
        lastName: 'One',
        gender: 'MALE',
        dob: '1988-02-14',
        phone: '9876500001',
        designation: 'Math Teacher',
        department: 'Mathematics',
        joiningDate: '2021-04-01',
        roleId: 'rol_teacher',
      });

      // Second staff creation should fail
      await expect(
        staffService.createStaff(tenantId, {
          employeeCode: 'EMP-002',
          firstName: 'Staff',
          lastName: 'Two',
          gender: 'FEMALE',
          dob: '1989-05-15',
          phone: '9876500002',
          designation: 'English Teacher',
          department: 'Languages',
          joiningDate: '2021-04-01',
          roleId: 'rol_teacher',
        }),
      ).rejects.toThrow(DomainError);
    });

    it('retrieves staff list and staff profile with attendance and leave balances', async () => {
      const created = await staffService.createStaff(tenantId, {
        employeeCode: 'EMP-005',
        firstName: 'Kavita',
        lastName: 'Nair',
        gender: 'FEMALE',
        dob: '1992-09-18',
        phone: '9876500005',
        designation: 'Music Teacher',
        department: 'Arts',
        joiningDate: '2022-07-01',
        roleId: 'rol_teacher',
      });

      const list = await staffService.getStaff(tenantId, { page: 1, pageSize: 10 });
      expect(list.items.length).toBe(1);

      const profile = await staffService.getStaffById(tenantId, created.id);
      expect(profile.staff.fullName).toBe('Kavita Nair');
      expect(profile.attendanceSummary.present).toBe(20);
      expect(profile.leaveBalance.length).toBeGreaterThan(0);
    });

    it('handles leave workflow: apply, list, decide, and cancel', async () => {
      const staff = await staffService.createStaff(tenantId, {
        employeeCode: 'EMP-010',
        firstName: 'Sunil',
        lastName: 'Yadav',
        gender: 'MALE',
        dob: '1986-11-25',
        phone: '9876500010',
        designation: 'Sports Teacher',
        department: 'Physical Education',
        joiningDate: '2019-01-15',
        roleId: 'rol_teacher',
      });

      // Apply leave
      const leave = await staffService.applyLeave(tenantId, staff.userId || 'usr_test', {
        type: 'CASUAL',
        fromDate: '2026-06-10',
        toDate: '2026-06-12',
        reason: 'Personal function',
        halfDay: false,
      });

      expect(leave).toBeDefined();
      expect(leave.status).toBe('PENDING');
      expect(leave.days).toBe(3);

      // Invalid dates rejection (fromDate > toDate)
      await expect(
        staffService.applyLeave(tenantId, staff.userId || 'usr_test', {
          type: 'CASUAL',
          fromDate: '2026-06-15',
          toDate: '2026-06-10',
          reason: 'Invalid dates',
        }),
      ).rejects.toThrow(DomainError);

      // List leaves
      const leavesList = await staffService.getLeaves(tenantId, { page: 1, pageSize: 10 });
      expect(leavesList.items.length).toBe(1);

      // Decide leave (Approve)
      const approved = await staffService.decideLeave(tenantId, leave.id, 'usr_admin', {
        decision: 'APPROVED',
        note: 'Approved by Principal',
      });
      expect(approved.status).toBe('APPROVED');
      expect(approved.decisionNote).toBe('Approved by Principal');

      // Cancel a second leave
      const leave2 = await staffService.applyLeave(tenantId, staff.userId || 'usr_test', {
        type: 'SICK',
        fromDate: '2026-07-01',
        toDate: '2026-07-01',
        reason: 'Flu',
        halfDay: false,
      });

      await staffService.cancelLeave(tenantId, leave2.id);
      const cancelled = mockLeaves.find((l) => l.id === leave2.id);
      expect(cancelled.status).toBe('CANCELLED');
    });

    it('returns default HR settings and supports applying leave directly for a chosen staffId', async () => {
      const targetStaff = await staffService.createStaff(tenantId, {
        employeeCode: 'EMP-099',
        firstName: 'Neha',
        lastName: 'Verma',
        gender: 'FEMALE',
        dob: '1991-03-14',
        phone: '9876500099',
        designation: 'Teacher',
        department: 'Mathematics',
        joiningDate: '2024-01-10',
        roleId: 'rol_teacher',
      });

      const settings = await staffService.getStaffSettings(tenantId);
      expect(Array.isArray(settings.designations)).toBe(true);
      expect(Array.isArray(settings.leaveTypes)).toBe(true);
      expect(settings.workingHours.start).toBeDefined();

      const adminAppliedLeave = await staffService.applyLeave(tenantId, 'usr_admin', {
        staffId: targetStaff.id,
        type: 'SICK',
        fromDate: '2026-08-05',
        toDate: '2026-08-06',
        reason: 'Medical checkup',
      });
      expect(adminAppliedLeave.staffId).toBe(targetStaff.id);
      expect(adminAppliedLeave.staffName).toBe('Neha Verma');
    });

    it('provides role-based salary templates and computes percentage-of-basic components', async () => {
      const staff = await staffService.createStaff(tenantId, {
        employeeCode: 'EMP-205',
        firstName: 'Rakesh',
        lastName: 'Sharma',
        gender: 'MALE',
        dob: '1987-06-12',
        phone: '9876500205',
        designation: 'Senior Teacher',
        department: 'Physics',
        joiningDate: '2023-05-01',
        roleId: 'rol_teacher',
      });

      const templates = await staffService.getSalaryTemplates(tenantId);
      expect(templates.length).toBeGreaterThanOrEqual(4);
      expect(templates[0].netSalary).toBeGreaterThan(0);

      const updated = await staffService.updateStaff(tenantId, staff.id, {
        salaryTemplate: 'Custom PGT Package',
        salaryConfig: {
          payType: 'MONTHLY',
          baseAmount: 40000,
          components: [
            { id: 'c1', name: 'HRA', type: 'EARNING', calcType: 'PERCENT_OF_BASIC', value: 40 },
            { id: 'c2', name: 'Lab Allowance', type: 'EARNING', calcType: 'FIXED', value: 3000 },
            { id: 'c3', name: 'EPF', type: 'DEDUCTION', calcType: 'PERCENT_OF_BASIC', value: 12 },
          ],
        },
      });
      // Compact salaryGrade should summarize: Basic 40000 | HRA 16000 | OtherAllow 3000 | PF 4800 | OtherDed 0
      expect(updated.salaryGrade).toBe('40000|16000|3000|4800|0');
    });

    it('provides role-based leave templates and calculates dynamic pro-rata LOP & schedule dates in payroll', async () => {
      const leaveTemplates = await staffService.getLeaveTemplates(tenantId);
      expect(leaveTemplates.length).toBeGreaterThanOrEqual(4);
      const probationTpl = leaveTemplates.find((lt) => lt.name.includes('Probation'));
      expect(probationTpl).toBeDefined();

      // Test schedule info & fixed-day trigger computation via in-memory mock service
      const scheduleInfo = await staffService.getPayrollSchedule(tenantId);
      expect(scheduleInfo.payrollConfig.scheduleMode).toBe('MONTH_END');
      expect(scheduleInfo.nextRunDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      // Build isolated prisma mock with SQL capture to test exact dynamic pro-rata & LOP arithmetic
      const insertedPayloads: any[][] = [];
      const payrollPrisma: any = {
        saasStaff: {
          findMany: vi.fn(async () => [
            {
              id: 'stf_prorata',
              tenantId,
              employeeCode: 'EMP-900',
              fullName: 'Ritu Verma',
              department: 'Science',
              joiningDate: '2026-11-01',
              salaryGrade: '20000|5000|0|1000|0', // Gross 25,000, Fixed Ded 1,000
              status: 'ACTIVE',
            },
            {
              id: 'stf_unconfigured',
              tenantId,
              employeeCode: 'EMP-901',
              fullName: 'Unassigned Staff',
              department: 'Art',
              joiningDate: '2026-01-01',
              salaryGrade: null,
              status: 'ACTIVE',
            },
          ]),
        },
        saasLeave: {
          findMany: vi.fn(async () => [
            {
              id: 'lev_unpaid',
              staffId: 'stf_prorata',
              type: 'UNPAID',
              fromDate: '2026-11-10',
              toDate: '2026-11-10',
              halfDay: false,
              days: 1,
              status: 'APPROVED',
            },
          ]),
        },
        saasStaffAttendance: {
          findMany: vi.fn(async () => [
            { staffId: 'stf_prorata', date: '2026-11-11', status: 'HALF_DAY' },
            { staffId: 'stf_prorata', date: '2026-11-12', status: 'ABSENT' },
          ]),
        },
        calendarEvent: {
          findMany: vi.fn(async () => [
            { startDate: '2026-11-02', endDate: '2026-11-02', title: 'Founder Day' },
          ]),
        },
        $executeRawUnsafe: vi.fn(async () => 1),
        $queryRawUnsafe: vi.fn(async (sql: string, ...args: any[]) => {
          if (sql.includes('INSERT INTO saas_payroll_runs')) {
            insertedPayloads.push(args);
            return [
              {
                id: args[0],
                staff_id: args[2],
                staff_name: args[3],
                employee_code: args[4],
                department: args[5],
                month: args[6],
                working_days: args[7],
                present_days: args[8],
                leave_days: args[9],
                lop_days: args[10],
                basic_salary: args[11],
                allowances: args[12],
                gross_salary: args[13],
                deductions: args[14],
                net_salary: args[15],
                breakdown: JSON.parse(args[16]),
                status: 'GENERATED',
              },
            ];
          }
          return [];
        }),
      };

      const dynamicSvc = new StaffService(payrollPrisma, clock, idGen);
      const res = await dynamicSvc.generatePayroll(tenantId, { month: '2026-11' });

      // Nov 2026 has 30 days, 5 Sundays (1,8,15,22,29) + 1 Holiday (Nov 2) => 24 working days
      expect(res.calendar.totalWorkingDays).toBe(24);
      // Skipped the unconfigured staff instead of generating bogus salary
      expect(res.skippedUnconfiguredCount).toBe(1);
      expect(res.generatedCount).toBe(1);

      const item = res.items[0];
      // LOP = 1 (UNPAID leave Nov 10) + 0.5 (HALF_DAY Nov 11) + 1 (ABSENT Nov 12) = 2.5 days
      expect(item.lopDays).toBe(2.5);
      expect(item.presentDays).toBe(21.5);
      // Net must be strictly less than full month net (24,000) because of 2.5 LOP days
      expect(item.netSalary).toBeLessThan(24000);
      expect(item.breakdown.holidayDays).toBe(1);
      expect(item.breakdown.lopDeduction).toBeGreaterThan(2000);
    });

    it('should create login with mustChangePassword=true and send portal invitation email with ID and dummy password on teacher onboard', async () => {
      const mockMailService = {
        sendPortalInvitationEmail: vi.fn().mockResolvedValue(true),
      } as any;
      const svcWithMail = new StaffService(mockPrisma as any, clock, idGen, mockMailService);

      const created = await svcWithMail.createStaff(tenantId, {
        employeeCode: 'EMP-099',
        firstName: 'Meera',
        lastName: 'Nair',
        gender: 'FEMALE',
        dob: '1992-03-10',
        email: 'meera.nair@sunrise.edu',
        phone: '9876543299',
        designation: 'Mathematics Teacher',
        department: 'Mathematics',
        joiningDate: '2026-12-01',
        roleId: 'rol_teacher',
        assignments: [],
      });

      expect(created.employeeCode).toBe('EMP-099');
      expect(created.userId).toBeTruthy();

      const createdUser = mockUsers.find((u) => u.email === 'meera.nair@sunrise.edu');
      expect(createdUser).toBeDefined();
      expect(createdUser.mustChangePassword).toBe(true);

      expect(mockMailService.sendPortalInvitationEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          toEmail: 'meera.nair@sunrise.edu',
          userName: 'Meera Nair',
          roleName: 'Teacher',
          userId: 'EMP-099',
          tempPassword: expect.any(String),
          loginUrl: expect.stringContaining('/login'),
        }),
      );
    });

    it('allows School Admin to reset staff password, revokes refresh tokens, sets mustChangePassword=true, and emails temporary password', async () => {
      const mockMailService = {
        sendPortalInvitationEmail: vi.fn().mockResolvedValue(true),
        sendMailDetailed: vi.fn().mockResolvedValue({ sent: true }),
      } as any;
      const svcWithMail = new StaffService(mockPrisma as any, clock, idGen, mockMailService);

      const created = await svcWithMail.createStaff(tenantId, {
        employeeCode: 'EMP-100',
        firstName: 'Arjun',
        lastName: 'Mehta',
        gender: 'MALE',
        dob: '1990-05-12',
        email: 'arjun.mehta@sunrise.edu',
        phone: '9876543210',
        designation: 'Physics Teacher',
        department: 'Science',
        joiningDate: '2026-12-01',
        roleId: 'rol_teacher',
        assignments: [],
      });

      const beforeUser = mockUsers.find((u) => u.email === 'arjun.mehta@sunrise.edu');
      expect(beforeUser).toBeDefined();
      const oldHash = beforeUser.passwordHash;
      beforeUser.mustChangePassword = false;

      const res = await svcWithMail.resetStaffPassword(
        tenantId,
        { userId: 'usr_admin', roleKey: 'SCHOOL_ADMIN' },
        created.id,
      );

      expect(res.reset).toBe(true);
      expect(res.emailSent).toBe(true);
      expect(res.targetEmail).toBe('arjun.mehta@sunrise.edu');
      expect(res.temporaryPassword).toHaveLength(12);

      const updatedUser = mockUsers.find((u) => u.id === beforeUser.id);
      expect(updatedUser.mustChangePassword).toBe(true);
      expect(updatedUser.passwordHash).not.toBe(oldHash);
      expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId: beforeUser.id, isRevoked: false },
        data: { isRevoked: true },
      });
      expect(mockMailService.sendMailDetailed).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          to: 'arjun.mehta@sunrise.edu',
          subject: 'Your School ERP Temporary Password',
          text: expect.stringContaining(res.temporaryPassword),
        }),
      );
      expect(mockPrisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'STAFF_PASSWORD_RESET',
            entityType: 'Staff',
            entityId: created.id,
          }),
        }),
      );
    });

    it('auto-provisions portal login if staff member has no linked user yet on resetStaffPassword', async () => {
      const mockMailService = {
        sendMailDetailed: vi.fn().mockResolvedValue({ sent: true }),
      } as any;
      const svcWithMail = new StaffService(mockPrisma as any, clock, idGen, mockMailService);

      const created = await svcWithMail.createStaff(tenantId, {
        employeeCode: 'EMP-101',
        firstName: 'Kavita',
        lastName: 'Nair',
        gender: 'FEMALE',
        dob: '1991-08-20',
        email: 'kavita.nair@sunrise.edu',
        phone: '9876500101',
        designation: 'Math Teacher',
        department: 'Mathematics',
        joiningDate: '2026-12-01',
        roleId: 'rol_teacher',
        createLogin: false,
        assignments: [],
      });

      expect(mockUsers.find((u) => u.email === 'kavita.nair@sunrise.edu')).toBeUndefined();

      const res = await svcWithMail.resetStaffPassword(
        tenantId,
        { userId: 'usr_admin', roleKey: 'SCHOOL_ADMIN' },
        created.id,
      );

      expect(res.reset).toBe(true);
      expect(res.emailSent).toBe(true);
      expect(res.temporaryPassword).toHaveLength(12);
      const provisioned = mockUsers.find((u) => u.email === 'kavita.nair@sunrise.edu');
      expect(provisioned).toBeDefined();
      expect(provisioned.mustChangePassword).toBe(true);
    });

    it('rejects staff password reset with FORBIDDEN when caller is not a School Admin', async () => {
      await expect(
        staffService.resetStaffPassword(
          tenantId,
          { userId: 'usr_teacher', roleKey: 'TEACHER' },
          'stf_any',
        ),
      ).rejects.toThrow(DomainError);

      try {
        await staffService.resetStaffPassword(
          tenantId,
          { userId: 'usr_teacher', roleKey: 'TEACHER' },
          'stf_any',
        );
      } catch (err: any) {
        expect(err).toBeInstanceOf(DomainError);
        expect(err.code).toBe('FORBIDDEN');
      }
    });
  });
});
