import 'reflect-metadata';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Reflector } from '@nestjs/core';
import { Clock } from '../src/common/clock';
import { IdGenerator } from '../src/common/id.generator';
import { DomainError } from '../src/common/domain.error';
import { PermissionsGuard } from '../src/common/guards/permissions.guard';
import { StaffService } from '../src/modules/staff/staff.service';
import { StaffController } from '../src/modules/staff/staff.controller';
import {
  StaffCreateSchema,
  StaffUpdateSchema,
  StaffStatusSchema,
} from '../src/modules/staff/dto/staff.dto';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { StudentsService } from '../src/modules/students/students.service';
import { StudentsController } from '../src/modules/students/students.controller';
import { StudentUpdateSchema } from '../src/modules/students/dto/students.dto';
import { ExamsService } from '../src/modules/exams/exams.service';
import { ReportCardGetQuerySchema } from '../src/modules/exams/dto/exams.dto';
import { FeesController } from '../src/modules/fees/fees.controller';
import { ReportsService } from '../src/modules/reports/reports.service';

// Valid 1x1 PNG pixel (68 bytes)
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF9sAAAAASUVORK5CYII=';
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

describe('Backend Staff & Student QA Regression Fixes', () => {
  const clock = new Clock();
  const idGen = new IdGenerator();
  const reflector = new Reflector();
  const permissionsGuard = new PermissionsGuard(reflector);
  const tenantId = 'ten_qa_fixes';

  function assertGuardPasses(controllerClass: any, methodName: string, user: any) {
    const handler = controllerClass.prototype[methodName];
    const ctx: any = {
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => controllerClass,
    };
    expect(permissionsGuard.canActivate(ctx)).toBe(true);
  }

  function assertGuardForbidden(controllerClass: any, methodName: string, user: any) {
    const handler = controllerClass.prototype[methodName];
    const ctx: any = {
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => controllerClass,
    };
    expect(() => permissionsGuard.canActivate(ctx)).toThrowError(DomainError);
    try {
      permissionsGuard.canActivate(ctx);
    } catch (e: any) {
      expect(e.code).toBe('FORBIDDEN');
    }
  }

  describe('A. Staff Module Backend Fixes', () => {
    let mockUsers: any[] = [];
    let mockStaff: any[] = [];
    let mockLeaves: any[] = [];
    let mockAtt: any[] = [];
    let mockSalaryTemplates: any[] = [];
    let mockLeaveTemplates: any[] = [];
    let mockExtProfiles = new Map<string, Record<string, any>>();
    let mockRefreshRevoked = false;

    let staffService: StaffService;
    let staffController: StaffController;
    let docsService: DocumentsService;

    beforeEach(() => {
      mockRefreshRevoked = false;
      mockExtProfiles = new Map();
      mockUsers = [
        { id: 'usr_1', tenantId, name: 'Existing User', email: 'priya@school.edu', status: 'ACTIVE', linkedStaffId: 'stf_1' },
      ];
      mockSalaryTemplates = [
        {
          id: 'stpl_senior',
          name: 'Senior Faculty',
          description: 'Senior scale',
          payType: 'MONTHLY',
          baseAmount: 50000,
          components: [{ id: 'c1', name: 'HRA', type: 'EARNING', calcType: 'PERCENT_OF_BASIC', value: 20 }],
        },
        {
          id: 'stpl_lead',
          name: 'Department Head',
          description: 'HOD scale',
          payType: 'MONTHLY',
          baseAmount: 70000,
          components: [{ id: 'c1', name: 'HRA', type: 'EARNING', calcType: 'PERCENT_OF_BASIC', value: 25 }],
        },
      ];
      mockLeaveTemplates = [
        {
          id: 'ltpl_full',
          name: 'Standard Permanent Policy',
          description: 'Includes maternity & other',
          convertExcessToLop: true,
          quotas: [
            { type: 'CASUAL', label: 'Casual', daysPerYear: 12, carryForward: false },
            { type: 'SICK', label: 'Sick', daysPerYear: 10, carryForward: true },
            { type: 'EARNED', label: 'Earned', daysPerYear: 15, carryForward: true },
            { type: 'MATERNITY', label: 'Maternity', daysPerYear: 90, carryForward: false },
            { type: 'OTHER', label: 'Other', daysPerYear: 5, carryForward: false },
          ],
        },
      ];
      mockStaff = [
        {
          id: 'stf_1',
          tenantId,
          employeeCode: 'EMP001',
          firstName: 'Priya',
          lastName: 'Nair',
          fullName: 'Priya Nair',
          gender: 'FEMALE',
          dob: '1990-04-12',
          email: 'priya@school.edu',
          phone: '9876543210',
          designation: 'Senior Teacher',
          department: 'Mathematics',
          joiningDate: '2022-06-01',
          qualification: 'M.Sc.',
          salaryGrade: null,
          photoUrl: TINY_PNG_DATA_URL,
          roleId: 'rol_teacher',
          status: 'ACTIVE',
          assignments: [],
          userId: 'usr_1',
        },
        {
          id: 'stf_2',
          tenantId,
          employeeCode: 'EMP002',
          firstName: 'Rahul',
          lastName: 'Verma',
          fullName: 'Rahul Verma',
          gender: 'MALE',
          dob: '1988-09-10',
          email: 'rahul@school.edu',
          phone: '9876543211',
          designation: 'Science Teacher',
          department: 'Science',
          joiningDate: '2021-04-01',
          qualification: 'M.Sc.',
          salaryGrade: null,
          photoUrl: null,
          roleId: 'rol_teacher',
          status: 'ACTIVE',
          assignments: [],
          userId: 'usr_2',
        },
      ];
      mockExtProfiles.set('stf_1', {
        address: '12 MG Road',
        bankName: 'HDFC Bank',
        bankAccountNumber: '1234567890',
        panNumber: 'ABCDE1234F',
        aadharNumber: '123412341234',
        ifscCode: 'HDFC0001234',
        esiNumber: 'ESI-99',
        pfNumber: 'PF-88',
        uanNumber: 'UAN-77',
        emergencyContact: '9998887776',
        bloodGroup: 'O+',
        signatureImage: TINY_PNG_DATA_URL,
        notes: 'Senior Math coordinator',
        leaveTemplateId: 'ltpl_full',
        leaveTemplate: 'Standard Permanent Policy',
        leaveConfig: mockLeaveTemplates[0],
        salaryTemplate: 'Senior Faculty',
      });
      mockLeaves = [
        {
          id: 'lev_1',
          tenantId,
          staffId: 'stf_1',
          staffName: 'Priya Nair',
          type: 'CASUAL',
          fromDate: `${new Date().getFullYear()}-02-10`,
          toDate: `${new Date().getFullYear()}-02-10`,
          days: 1,
          halfDay: true,
          reason: 'Morning errand',
          status: 'APPROVED',
          appliedAt: new Date(),
        },
        {
          id: 'lev_prev_year',
          tenantId,
          staffId: 'stf_1',
          staffName: 'Priya Nair',
          type: 'CASUAL',
          fromDate: `${new Date().getFullYear() - 1}-11-10`,
          toDate: `${new Date().getFullYear() - 1}-11-12`,
          days: 3,
          halfDay: false,
          reason: 'Previous year travel',
          status: 'APPROVED',
          appliedAt: new Date(),
        },
        {
          id: 'lev_mat',
          tenantId,
          staffId: 'stf_1',
          staffName: 'Priya Nair',
          type: 'MATERNITY',
          fromDate: `${new Date().getFullYear()}-03-01`,
          toDate: `${new Date().getFullYear()}-03-10`,
          days: 10,
          halfDay: false,
          reason: 'Maternity leave',
          status: 'APPROVED',
          appliedAt: new Date(),
        },
        {
          id: 'lev_other_staff',
          tenantId,
          staffId: 'stf_2',
          staffName: 'Rahul Verma',
          type: 'SICK',
          fromDate: `${new Date().getFullYear()}-04-05`,
          toDate: `${new Date().getFullYear()}-04-05`,
          days: 1,
          halfDay: false,
          reason: 'Fever',
          status: 'APPROVED',
          appliedAt: new Date(),
        },
      ];
      mockAtt = [];

      const prisma: any = {
        subscription: { findFirst: vi.fn(async () => null) },
        tenant: { findFirst: vi.fn(async () => ({ id: tenantId, name: 'QA Public School', slug: 'qa' })) },
        tenantRole: {
          findMany: vi.fn(async () => [{ id: 'rol_teacher', tenantId, key: 'TEACHER', name: 'Teacher' }]),
        },
        user: {
          findFirst: vi.fn(async ({ where }: any) => mockUsers.find((u) => (!where.id || u.id === where.id) && (!where.email || u.email === where.email)) || null),
          create: vi.fn(async ({ data }: any) => { mockUsers.push(data); return data; }),
          update: vi.fn(async ({ where, data }: any) => {
            const u = mockUsers.find((x) => x.id === where.id);
            if (u) Object.assign(u, data);
            return u;
          }),
        },
        refreshToken: {
          updateMany: vi.fn(async () => { mockRefreshRevoked = true; return { count: 1 }; }),
        },
        saasStaff: {
          findMany: vi.fn(async ({ where }: any) => mockStaff.filter((s) => s.tenantId === where.tenantId)),
          findFirst: vi.fn(async ({ where }: any) =>
            mockStaff.find((s) => s.tenantId === where.tenantId && (!where.id || s.id === where.id) && (!where.employeeCode || s.employeeCode === where.employeeCode)) || null,
          ),
          count: vi.fn(async () => mockStaff.length),
          create: vi.fn(async ({ data }: any) => { mockStaff.push(data); return data; }),
          update: vi.fn(async ({ where, data }: any) => {
            const idx = mockStaff.findIndex((s) => s.id === where.id);
            mockStaff[idx] = { ...mockStaff[idx], ...data };
            return mockStaff[idx];
          }),
        },
        saasStaffAttendance: {
          findMany: vi.fn(async ({ where }: any) => mockAtt.filter((a) => a.staffId === where.staffId)),
        },
        saasLeave: {
          findMany: vi.fn(async ({ where }: any) =>
            mockLeaves.filter((l) => l.tenantId === where.tenantId && (!where.staffId || l.staffId === where.staffId) && (!where.status || l.status === where.status)),
          ),
          count: vi.fn(async () => mockLeaves.length),
        },
        saasAcademicSession: {
          findFirst: vi.fn(async () => null),
        },
        classSection: { findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 0 })) },
        saasTimetableEntry: { findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 0 })) },
        $queryRawUnsafe: vi.fn(async (sql: string, ...args: any[]) => {
          if (sql.includes('to_regclass')) return [{ ready: true }];
          if (sql.includes('FROM saas_staff_extended_profiles WHERE staff_id')) {
            const data = mockExtProfiles.get(args[0]);
            return data ? [{ data }] : [];
          }
          if (sql.includes('FROM saas_staff_extended_profiles WHERE tenant_id')) {
            return Array.from(mockExtProfiles.entries()).map(([staff_id, data]) => ({ staff_id, data }));
          }
          if (sql.includes('FROM saas_salary_templates')) {
            return mockSalaryTemplates.map((t) => ({
              id: t.id,
              name: t.name,
              description: t.description,
              pay_type: t.payType,
              base_amount: t.baseAmount,
              components: t.components,
              created_at: new Date(),
              updated_at: new Date(),
            }));
          }
          if (sql.includes('FROM saas_leave_templates')) {
            return mockLeaveTemplates.map((t) => ({
              id: t.id,
              name: t.name,
              description: t.description,
              convert_excess_to_lop: t.convertExcessToLop,
              quotas: t.quotas,
              created_at: new Date(),
              updated_at: new Date(),
            }));
          }
          return [];
        }),
        $executeRawUnsafe: vi.fn(async (sql: string, ...args: any[]) => {
          if (sql.includes('INSERT INTO saas_staff_extended_profiles')) {
            mockExtProfiles.set(args[0], JSON.parse(args[2]));
          }
          return 1;
        }),
      };

      staffService = new StaffService(prisma, clock, idGen);
      staffController = new StaffController(staffService);
      docsService = new DocumentsService(prisma, idGen);
    });

    it('A.1: updateStaff resolves salaryTemplate into salaryConfig, salaryHistory, and salaryGrade without duplicating unchanged history', async () => {
      const updated = await staffService.updateStaff(tenantId, 'stf_1', {
        salaryTemplate: 'Department Head',
      });

      expect(updated.salaryTemplate).toBe('Department Head');
      expect(updated.salaryConfig?.templateId).toBe('stpl_lead');
      expect(updated.salaryConfig?.baseAmount).toBe(70000);
      expect(updated.salaryConfig?.grossSalary).toBe(87500);
      expect(updated.salaryGrade).toBe('70000|17500|0|0|0');
      expect(updated.salaryHistory.length).toBe(1);
      expect(updated.salaryHistory[0].templateName).toBe('Department Head');

      // Re-saving same salaryTemplate without changes must not bloat salaryHistory
      const updatedAgain = await staffService.updateStaff(tenantId, 'stf_1', {
        salaryTemplate: 'Department Head',
      });
      expect(updatedAgain.salaryHistory.length).toBe(1);
    });

    it('A.2: handles status on create/update, signatureImage, clearing nullable extended fields & resetting leaveTemplateId', async () => {
      const createDto = StaffCreateSchema.parse({
        employeeCode: 'EMP099',
        firstName: 'Meera',
        lastName: 'Das',
        gender: 'FEMALE',
        dob: '1992-01-15',
        email: 'meera@school.edu',
        phone: '9988776655',
        designation: 'Teacher',
        department: 'Arts',
        joiningDate: '2026-01-01',
        roleId: 'rol_teacher',
        status: 'RESIGNED',
        signatureImage: TINY_PNG_DATA_URL,
      });
      const created = await staffService.createStaff(tenantId, createDto);
      expect(created.status).toBe('RESIGNED');
      expect(created.signatureImage).toBe(TINY_PNG_DATA_URL);
      const meeraUser = mockUsers.find((u) => u.email === 'meera@school.edu');
      expect(meeraUser?.status).toBe('INACTIVE');

      const updateDto = StaffUpdateSchema.parse({
        status: 'TERMINATED',
        address: '',
        aadharNumber: null,
        panNumber: '',
        bankName: '',
        bankAccountNumber: null,
        ifscCode: '',
        esiNumber: '',
        pfNumber: '',
        uanNumber: null,
        emergencyContact: '',
        bloodGroup: '',
        photoUrl: '',
        signatureImage: null,
        notes: '',
        leaveTemplateId: null,
        leaveTemplate: '',
        salaryTemplate: null,
      });
      const cleared = await staffService.updateStaff(tenantId, 'stf_1', updateDto);
      expect(cleared.status).toBe('TERMINATED');
      expect(mockRefreshRevoked).toBe(true);
      expect(mockUsers.find((u) => u.id === 'usr_1')?.status).toBe('INACTIVE');
      expect(cleared.address).toBeNull();
      expect(cleared.panNumber).toBeNull();
      expect(cleared.bankName).toBeNull();
      expect(cleared.bankAccountNumber).toBeNull();
      expect(cleared.signatureImage).toBeNull();
      expect(cleared.photoUrl).toBeNull();
      expect(cleared.notes).toBeNull();
      expect(cleared.leaveTemplateId).toBeNull();
      expect(cleared.leaveTemplate).toBeNull();
      expect(cleared.leaveConfig).toBeNull();
      expect(cleared.salaryTemplate).toBeNull();
    });

    it('A.3: updateStatus persists statusReason/statusEffectiveDate and preserves full extended profile', async () => {
      const dto = StaffStatusSchema.parse({
        status: 'ON_LEAVE',
        reason: 'Sabbatical leave',
        effectiveDate: '2026-07-01',
      });
      const result = await staffService.updateStatus(tenantId, 'stf_1', dto);

      expect(result.status).toBe('ON_LEAVE');
      expect(result.statusReason).toBe('Sabbatical leave');
      expect(result.statusEffectiveDate).toBe('2026-07-01');
      // Preserves extended profile details
      expect(result.bankName).toBe('HDFC Bank');
      expect(result.panNumber).toBe('ABCDE1234F');
      expect(result.notes).toBe('Senior Math coordinator');
      expect(result.signatureImage).toBe(TINY_PNG_DATA_URL);
      expect(result.leaveTemplateId).toBe('ltpl_full');
    });

    it('A.4: calculates LATE/HALF_DAY/zero attendance, year-scoped halfDay leave balances, and GET /leaves RBAC', async () => {
      // Zero attendance -> percent: 0 (never 100)
      const zeroDetail = await staffService.getStaffById(tenantId, 'stf_1');
      expect(zeroDetail.attendanceSummary.percent).toBe(0);

      // Attendance with PRESENT, LATE, HALF_DAY, ABSENT => (1 + 1 + 0.5) / 4 = 63%
      mockAtt = [
        { staffId: 'stf_1', status: 'PRESENT' },
        { staffId: 'stf_1', status: 'LATE' },
        { staffId: 'stf_1', status: 'HALF_DAY' },
        { staffId: 'stf_1', status: 'ABSENT' },
      ];
      const detail = await staffService.getStaffById(tenantId, 'stf_1');
      expect(detail.attendanceSummary).toEqual({
        present: 2.5,
        absent: 1,
        leave: 0,
        late: 1,
        halfDay: 1,
        percent: 63,
      });

      // Leave balances: previous year leave ignored, halfDay CASUAL counted as 0.5, MATERNITY & OTHER included
      const casualBal = detail.leaveBalance.find((b) => b.type === 'CASUAL');
      const matBal = detail.leaveBalance.find((b) => b.type === 'MATERNITY');
      const otherBal = detail.leaveBalance.find((b) => b.type === 'OTHER');
      expect(casualBal).toEqual({ type: 'CASUAL', total: 12, used: 0.5 });
      expect(matBal).toEqual({ type: 'MATERNITY', total: 90, used: 10 });
      expect(otherBal).toEqual({ type: 'OTHER', total: 5, used: 0 });

      // GET /leaves RBAC: leave.view & staff.view allow ?staffId=, while self-service stays scoped to own staffId
      const leaveViewUser = {
        userId: 'usr_lv',
        tenantId,
        roleKey: 'CUSTOM_LV',
        permissions: ['leave.view'],
        linkedStaffId: 'stf_1',
      };
      assertGuardPasses(StaffController, 'getLeaves', leaveViewUser);
      const lvRes = await staffController.getLeaves(leaveViewUser as any, { staffId: 'stf_2' });
      expect(lvRes.items.map((l: any) => l.staffId)).toEqual(['stf_2']);

      const accountantUser = {
        userId: 'usr_acc',
        tenantId,
        roleKey: 'ACCOUNTANT',
        permissions: ['staff.view', 'payroll.view'],
        linkedStaffId: null,
      };
      assertGuardPasses(StaffController, 'getLeaves', accountantUser);
      const accRes = await staffController.getLeaves(accountantUser as any, { staffId: 'stf_2' });
      expect(accRes.items.map((l: any) => l.staffId)).toEqual(['stf_2']);

      const selfTeacher = {
        userId: 'usr_1',
        tenantId,
        roleKey: 'TEACHER',
        permissions: ['leave.apply'],
        linkedStaffId: 'stf_1',
      };
      assertGuardPasses(StaffController, 'getLeaves', selfTeacher);
      const selfRes = await staffController.getLeaves(selfTeacher as any, { staffId: 'stf_2' });
      expect(selfRes.items.every((l: any) => l.staffId === 'stf_1')).toBe(true);
    });

    it('A.5: generateStaffIdCardPdf embeds valid PNG photoUrl and gracefully falls back on invalid data URL', async () => {
      const withPhoto = await docsService.generateStaffIdCardPdf(tenantId, 'stf_1', {});
      expect(withPhoto.buffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');

      // Invalid/unsupported SVG or corrupted base64 must not throw
      mockStaff[0].photoUrl = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
      const withInvalidPhoto = await docsService.generateStaffIdCardPdf(tenantId, 'stf_1', {});
      expect(withInvalidPhoto.buffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');
      // Embedded XObject image should make valid-photo PDF distinct from fallback placeholder PDF
      expect(withPhoto.buffer.equals(withInvalidPhoto.buffer)).toBe(false);
    });
  });

  describe('B. Student, Exams, Fees & Reports Module Fixes', () => {
    it('B.1 & B.4: aligns saas_student_files DDL, surfaces file persist errors, saves initialDocuments on update, and returns portalProvisioning', async () => {
      const executedSql: string[] = [];
      let failFileCreate = false;
      const mockStudents: any[] = [];
      const mockFiles: any[] = [];
      const mockUsers: any[] = [];

      const prisma: any = {
        saasStudent: {
          findFirst: vi.fn(async ({ where }: any) =>
            mockStudents.find((s) => s.tenantId === where.tenantId && (!where.id || s.id === where.id) && (!where.admissionNo || s.admissionNo === where.admissionNo)) || null,
          ),
          count: vi.fn(async () => mockStudents.length),
          create: vi.fn(async ({ data }: any) => { mockStudents.push(data); return data; }),
          update: vi.fn(async ({ where, data }: any) => {
            const idx = mockStudents.findIndex((s) => s.id === where.id);
            mockStudents[idx] = { ...mockStudents[idx], ...data };
            return mockStudents[idx];
          }),
        },
        saasStudentFile: {
          create: vi.fn(async ({ data }: any) => {
            if (failFileCreate) throw new Error('DB disk full');
            mockFiles.push(data);
            return data;
          }),
        },
        subscription: { findFirst: vi.fn(async () => null) },
        schoolClass: { findFirst: vi.fn(async () => ({ id: 'cls_1', name: 'Grade 1', sections: [{ id: 'sec_1', name: 'A' }] })) },
        saasAcademicSession: { findFirst: vi.fn(async () => null) },
        tenant: { findFirst: vi.fn(async () => ({ id: tenantId, name: 'QA School', slug: 'qa' })) },
        user: {
          findFirst: vi.fn(async () => null),
          create: vi.fn(async ({ data }: any) => { mockUsers.push(data); return data; }),
        },
        tenantRole: { findFirst: vi.fn(async () => ({ id: 'rol_parent', key: 'PARENT', name: 'Parent' })) },
        $executeRawUnsafe: vi.fn(async (sql: string) => {
          executedSql.push(sql);
          return 1;
        }),
      };

      const studentsService = new StudentsService(prisma, clock, idGen);

      // Missing SMTP + missing email warns cleanly in portalProvisioning
      const created = await studentsService.createStudent(tenantId, {
        firstName: 'Ananya',
        lastName: 'Rao',
        gender: 'FEMALE',
        dob: '2015-05-05',
        classId: 'cls_1',
        sectionId: 'sec_1',
        admissionDate: '2026-04-01',
        category: 'GENERAL',
        guardians: [{ name: 'Suresh Rao', relation: 'FATHER', phone: '9876543210', email: 'suresh@example.com', isPrimary: true }],
        createStudentLogin: true, // missing student email -> warning!
        initialDocuments: [{ name: 'BirthCert.pdf', type: 'application/pdf', fileData: 'JVBERi0xLjQ=' }],
      });

      const createFilesDdl = executedSql.find((s) => s.includes('CREATE TABLE IF NOT EXISTS saas_student_files'));
      expect(createFilesDdl).toContain('mime_type');
      expect(createFilesDdl).toContain('size_bytes');
      expect(createFilesDdl).toContain('content_base64');
      expect(createFilesDdl).toContain('uploaded_at');
      expect(mockFiles.length).toBe(1);
      expect(created.portalProvisioning.guardianAccountCreated).toBe(true);
      expect(created.portalProvisioning.guardianEmailSent).toBe(false);
      expect(created.portalProvisioning.studentAccountCreated).toBe(false);
      expect(created.portalProvisioning.warnings.length).toBeGreaterThanOrEqual(1);

      // B.4: updateStudent supports initialDocuments & returns portalProvisioning
      const parsedUpdate = StudentUpdateSchema.parse({
        firstName: 'Ananya',
        initialDocuments: [{ name: 'TransferCert.pdf', type: 'application/pdf', fileData: 'JVBERi0xLjQ=' }],
      });
      const updated = await studentsService.updateStudent(tenantId, created.id, parsedUpdate);
      expect(mockFiles.length).toBe(2);
      expect(updated.documents.length).toBe(2);
      expect(updated.portalProvisioning).toEqual({
        guardianAccountCreated: false,
        guardianEmailSent: false,
        studentAccountCreated: false,
        warnings: [],
      });

      // B.1: saasStudentFile.create errors must not be silently swallowed
      failFileCreate = true;
      await expect(
        studentsService.uploadDocument(tenantId, created.id, {
          name: 'FailDoc.pdf',
          type: 'application/pdf',
          fileData: 'JVBERi0xLjQ=',
        }),
      ).rejects.toThrow('DB disk full');
    });

    it('B.2: promoteStudents honors carryForwardDues = true vs carryForwardDues = false cleanly', async () => {
      const mockStudents = [
        {
          id: 'stu_carry',
          tenantId,
          admissionNo: 'ADM-1',
          fullName: 'Carry Student',
          classId: 'cls_5',
          className: 'Grade 5',
          sectionId: 'sec_5a',
          sectionName: 'A',
          sessionId: 'ses_old',
          rollNo: '01',
          status: 'ACTIVE',
          feeDue: 2500,
          extendedProfile: {},
        },
        {
          id: 'stu_drop',
          tenantId,
          admissionNo: 'ADM-2',
          fullName: 'Drop Dues Student',
          classId: 'cls_5',
          className: 'Grade 5',
          sectionId: 'sec_5a',
          sectionName: 'A',
          sessionId: 'ses_old',
          rollNo: '02',
          status: 'ACTIVE',
          feeDue: 1800,
          extendedProfile: {},
        },
      ];
      const mockFeeLines: any[] = [
        { id: 'fln_1', tenantId, studentId: 'stu_carry', categoryName: 'Tuition', balance: 2500, status: 'PENDING' },
        { id: 'fln_2', tenantId, studentId: 'stu_drop', categoryName: 'Tuition', balance: 1800, status: 'PENDING' },
      ];

      const prisma: any = {
        saasAcademicSession: { findFirst: vi.fn(async () => ({ id: 'ses_new', name: '2026-27' })) },
        schoolClass: { findFirst: vi.fn(async () => ({ id: 'cls_6', name: 'Grade 6', sections: [{ id: 'sec_6a', name: 'A' }] })) },
        classSection: { findFirst: vi.fn(async () => ({ id: 'sec_6a', name: 'A' })) },
        saasStudent: {
          findFirst: vi.fn(async ({ where }: any) => mockStudents.find((s) => s.id === where.id && s.tenantId === where.tenantId) || null),
          update: vi.fn(async ({ where, data }: any) => {
            const st = mockStudents.find((s) => s.id === where.id)!;
            Object.assign(st, data);
            return st;
          }),
        },
        saasStudentFeeLine: {
          findMany: vi.fn(async ({ where }: any) =>
            mockFeeLines.filter(
              (l) =>
                l.tenantId === where.tenantId &&
                (typeof where.studentId === 'string' ? l.studentId === where.studentId : where.studentId.in.includes(l.studentId)) &&
                l.balance > 0,
            ),
          ),
          create: vi.fn(async ({ data }: any) => { mockFeeLines.push(data); return data; }),
          updateMany: vi.fn(async ({ where, data }: any) => {
            let count = 0;
            mockFeeLines.forEach((l) => {
              if (l.tenantId === where.tenantId && l.studentId === where.studentId && l.balance > 0) {
                Object.assign(l, data);
                count++;
              }
            });
            return { count };
          }),
        },
        $executeRawUnsafe: vi.fn(async () => 1),
      };

      const studentsService = new StudentsService(prisma, clock, idGen);

      const carryRes = await studentsService.promoteStudents(tenantId, {
        studentIds: ['stu_carry'],
        fromSessionId: 'ses_old',
        toSessionId: 'ses_new',
        toClassId: 'cls_6',
        action: 'PROMOTE',
        allotSameSection: true,
        allotSameRoll: true,
        carryForwardDues: true,
      });
      expect(carryRes.carriedForwardStudents).toBe(1);
      expect(carryRes.carriedForwardTotal).toBe(2500);
      expect(mockStudents[0].feeDue).toBe(2500);
      expect(mockStudents[0].extendedProfile.carriedForwardDues.lineIds).toEqual(['fln_1']);

      const dropRes = await studentsService.promoteStudents(tenantId, {
        studentIds: ['stu_drop'],
        fromSessionId: 'ses_old',
        toSessionId: 'ses_new',
        toClassId: 'cls_6',
        action: 'PROMOTE',
        allotSameSection: true,
        allotSameRoll: true,
        carryForwardDues: false,
      });
      expect(dropRes.priorDuesExcludedStudents).toBe(1);
      expect(dropRes.priorDuesExcludedTotal).toBe(1800);
      expect(mockStudents[1].feeDue).toBe(0);
      expect(mockFeeLines.find((l) => l.id === 'fln_2').status).toBe('PRIOR_SESSION');
      expect(mockFeeLines.find((l) => l.id === 'fln_2').balance).toBe(0);
      expect(mockStudents[1].extendedProfile.priorSessionDues.excludedAmount).toBe(1800);
    });

    it('B.3: getStudentReportCard accepts optional examId, resolves latest published exam, and preserves IDOR + publish guard', async () => {
      const parsedEmpty = ReportCardGetQuerySchema.parse({});
      expect(parsedEmpty.examId).toBeUndefined();

      const prisma: any = {
        saasStudent: {
          findFirst: vi.fn(async ({ where }: any) => {
            if (where.id === 'stu_1') {
              return { id: 'stu_1', tenantId, fullName: 'Aarav', admissionNo: 'ADM-1', rollNo: '01', classId: 'cls_6', className: 'Grade 6', sectionName: 'A', guardians: [{ email: 'parent1@example.com' }] };
            }
            return null;
          }),
        },
        user: {
          findFirst: vi.fn(async ({ where }: any) =>
            where.id === 'usr_parent2'
              ? { id: 'usr_parent2', tenantId, email: 'stranger@example.com', roleKey: 'PARENT', linkedStudentId: 'stu_other' }
              : { id: 'usr_parent1', tenantId, email: 'parent1@example.com', roleKey: 'PARENT', linkedStudentId: 'stu_1' },
          ),
        },
        saasExam: {
          findMany: vi.fn(async () => [
            { id: 'exm_draft', tenantId, name: 'Upcoming Final', status: 'DRAFT', isPublished: false, endDate: '2026-12-20', classIds: ['cls_6'] },
            { id: 'exm_old', tenantId, name: 'Unit Test 1', status: 'PUBLISHED', isPublished: true, publishedAt: new Date('2026-06-01T00:00:00Z'), classIds: ['cls_6'] },
            { id: 'exm_latest', tenantId, name: 'Half Yearly', status: 'PUBLISHED', isPublished: true, publishedAt: new Date('2026-10-15T00:00:00Z'), classIds: ['cls_6'] },
          ]),
          findFirst: vi.fn(async ({ where }: any) =>
            where.id === 'exm_draft' ? { id: 'exm_draft', tenantId, name: 'Upcoming Final', status: 'DRAFT', isPublished: false } : null,
          ),
        },
        saasExamMarks: {
          findMany: vi.fn(async ({ where }: any) => [
            { examId: 'exm_old', tenantId, studentId: 'stu_1', subjectId: 'sub_math', marks: 75, grade: 'B1', isAbsent: false },
            { examId: 'exm_latest', tenantId, studentId: 'stu_1', subjectId: 'sub_math', marks: 94, grade: 'A1', isAbsent: false },
          ].filter((m) => (!where.examId || m.examId === where.examId))),
        },
        saasExamPaper: {
          findMany: vi.fn(async () => [{ id: 'p1', tenantId, examId: 'exm_latest', classId: 'cls_6', subjectId: 'sub_math', maxMarks: 100 }]),
        },
        subject: {
          findMany: vi.fn(async () => [{ id: 'sub_math', tenantId, name: 'Mathematics' }]),
        },
        tenant: {
          findFirst: vi.fn(async () => ({ id: tenantId, name: 'QA School', board: 'CBSE' })),
        },
      };

      const examsService = new ExamsService(prisma, clock, idGen);

      // Omitting examId resolves the latest published exam ('exm_latest') cleanly
      const report = await examsService.getStudentReportCard(tenantId, 'stu_1', {}, { userId: 'usr_parent1', roleKey: 'PARENT' });
      expect(report.exam.id).toBe('exm_latest');
      expect(report.totalMarks).toBe(94);
      expect(report.grade).toBe('A1');
      expect(report.result).toBe('PASS');

      // IDOR across students blocked even when examId is omitted
      await expect(
        examsService.getStudentReportCard(tenantId, 'stu_1', {}, { userId: 'usr_parent2', roleKey: 'PARENT' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });

      // Explicit unpublished exam blocked for PARENT
      await expect(
        examsService.getStudentReportCard(tenantId, 'stu_1', { examId: 'exm_draft' }, { userId: 'usr_parent1', roleKey: 'PARENT' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('B.5: RBAC for fee template & student incidents + studentId in exam_results reports', async () => {
      // 1) GET /fees/students/:studentId/template permits SCHOOL_ADMIN + fees.view
      assertGuardPasses(FeesController, 'getStudentFeeTemplate', {
        userId: 'usr_sa',
        tenantId,
        roleKey: 'SCHOOL_ADMIN',
        permissions: ['fees.view'],
      });
      assertGuardForbidden(FeesController, 'getStudentFeeTemplate', {
        userId: 'usr_tea',
        tenantId,
        roleKey: 'TEACHER',
        permissions: ['fees.view'],
      });

      // 2) GET /students/:studentId/incidents permits RECEPTIONIST & SCHOOL_ADMIN with students.view
      assertGuardPasses(StudentsController, 'getIncidents', {
        userId: 'usr_rec',
        tenantId,
        roleKey: 'RECEPTIONIST',
        permissions: ['students.view'],
      });
      // POST /students/:studentId/incidents requires students.update (blocks RECEPTIONIST/TEACHER, allows SCHOOL_ADMIN)
      assertGuardForbidden(StudentsController, 'createIncident', {
        userId: 'usr_rec',
        tenantId,
        roleKey: 'RECEPTIONIST',
        permissions: ['students.view', 'students.create'],
      });
      assertGuardPasses(StudentsController, 'createIncident', {
        userId: 'usr_sa',
        tenantId,
        roleKey: 'SCHOOL_ADMIN',
        permissions: ['students.view', 'students.update'],
      });

      // 3) ReportsService exam_results rows include reliable studentId even on duplicate student names
      const reportsPrisma: any = {
        saasExamMarks: {
          findMany: vi.fn(async () => [
            { tenantId, studentId: 'stu_dup_1', subjectId: 'sub_1', marks: 95, isAbsent: false },
            { tenantId, studentId: 'stu_dup_2', subjectId: 'sub_1', marks: 62, isAbsent: false },
          ]),
        },
        saasStudent: {
          findMany: vi.fn(async () => [
            { id: 'stu_dup_1', tenantId, status: 'ACTIVE', fullName: 'Rohan Sharma', admissionNo: 'ADM-101', rollNo: '01', className: 'Grade 8', sectionName: 'A' },
            { id: 'stu_dup_2', tenantId, status: 'ACTIVE', fullName: 'Rohan Sharma', admissionNo: 'ADM-102', rollNo: '02', className: 'Grade 8', sectionName: 'B' },
          ]),
        },
        saasExamPaper: {
          findMany: vi.fn(async () => [{ id: 'p_1', tenantId, subjectId: 'sub_1', maxMarks: 100 }]),
        },
      };

      const reportsService = new ReportsService(reportsPrisma, clock, idGen);
      const report = await reportsService.runReport(tenantId, 'exam_results', { page: 1, pageSize: 50, filters: {} });
      expect(report.rows.length).toBe(2);
      expect(report.rows[0]).toMatchObject({ studentId: 'stu_dup_1', admissionNo: 'ADM-101', rank: 1, percentage: '95%' });
      expect(report.rows[1]).toMatchObject({ studentId: 'stu_dup_2', admissionNo: 'ADM-102', rank: 2, percentage: '62%' });
    });
  });
});
