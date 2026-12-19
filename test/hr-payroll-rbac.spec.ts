import 'reflect-metadata';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Reflector } from '@nestjs/core';
import { Clock } from '../src/common/clock';
import { IdGenerator } from '../src/common/id.generator';
import { DomainError } from '../src/common/domain.error';
import { AuthGuard } from '../src/common/guards/auth.guard';
import { PermissionsGuard } from '../src/common/guards/permissions.guard';
import { TokenService } from '../src/modules/auth/token.service';
import { ALL_PERMISSIONS, DEFAULT_SYSTEM_ROLES } from '../src/modules/roles/default-roles';
import { PERMISSION_GROUPS_CATALOG, RolesService } from '../src/modules/roles/roles.service';
import { StaffService } from '../src/modules/staff/staff.service';
import { StaffController } from '../src/modules/staff/staff.controller';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { DocumentsController } from '../src/modules/documents/documents.controller';
import { AcademicService } from '../src/modules/academic/academic.service';
import { AcademicController } from '../src/modules/academic/academic.controller';
import { BulkService } from '../src/modules/bulk/bulk.service';
import { BulkController } from '../src/modules/bulk/bulk.controller';

describe('HR & Payroll RBAC, Permissions Catalog & Auxiliary Route Guards', () => {
  const clock = new Clock();
  const idGen = new IdGenerator();
  const tenantAlpha = 'ten_alpha_hr';
  const tenantBeta = 'ten_beta_hr';

  let db: {
    tenants: any[];
    roles: any[];
    users: any[];
    staff: any[];
    leaves: any[];
    departments: any[];
    bulkImports: any[];
    payrollRuns: any[];
    salaryTemplates: any[];
    leaveTemplates: any[];
    staffSettings: Map<string, any>;
    auditLogs: any[];
  };

  let prisma: any;
  let tokenService: TokenService;
  let rolesService: RolesService;
  let staffService: StaffService;
  let staffController: StaffController;
  let documentsController: DocumentsController;
  let academicController: AcademicController;
  let bulkController: BulkController;
  let authGuard: AuthGuard;
  let permissionsGuard: PermissionsGuard;
  let mailMock: any;

  const buildToken = (opts: {
    userId: string;
    tenantId: string;
    roleId: string;
    roleKey: string;
    roleName: string;
    permissions: string[];
    linkedStaffId?: string | null;
  }) =>
    tokenService.generateAccessToken({
      id: opts.userId,
      tenantId: opts.tenantId,
      schoolId: opts.tenantId,
      roleId: opts.roleId,
      roleKey: opts.roleKey,
      roleName: opts.roleName,
      linkedStaffId: opts.linkedStaffId ?? null,
      permissions: opts.permissions,
    });

  const runGuards = (controllerClass: any, methodName: string, accessToken: string) => {
    const handler = controllerClass.prototype[methodName];
    const req: any = {
      headers: { authorization: `Bearer ${accessToken}` },
      user: undefined,
    };
    const ctx: any = {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => handler,
      getClass: () => controllerClass,
    };
    expect(authGuard.canActivate(ctx)).toBe(true);
    expect(permissionsGuard.canActivate(ctx)).toBe(true);
    return req.user;
  };

  const expectForbidden = (controllerClass: any, methodName: string, accessToken: string) => {
    try {
      runGuards(controllerClass, methodName, accessToken);
      throw new Error(`Expected ${controllerClass.name}.${methodName} to reject with FORBIDDEN`);
    } catch (err: any) {
      expect(err).toBeInstanceOf(DomainError);
      expect(err.code).toBe('FORBIDDEN');
    }
  };

  beforeEach(() => {
    db = {
      tenants: [
        {
          id: tenantAlpha,
          name: 'Alpha Academy',
          slug: 'alpha-academy',
          board: 'CBSE',
          status: 'ACTIVE',
          email: 'office@alpha.edu',
          phone: '9999900001',
          address: { city: 'Delhi' },
          createdAt: new Date(),
        },
        {
          id: tenantBeta,
          name: 'Beta Academy',
          slug: 'beta-academy',
          board: 'CBSE',
          status: 'ACTIVE',
          email: 'office@beta.edu',
          phone: '9999900002',
          address: { city: 'Noida' },
          createdAt: new Date(),
        },
      ],
      roles: [],
      users: [],
      staff: [
        {
          id: 'stf_alpha_1',
          tenantId: tenantAlpha,
          employeeCode: 'EMP-001',
          firstName: 'Asha',
          lastName: 'Verma',
          fullName: 'Asha Verma',
          gender: 'FEMALE',
          dob: '1990-05-10',
          email: 'asha@alpha.edu',
          phone: '9876543210',
          designation: 'Senior Teacher',
          department: 'Mathematics',
          joiningDate: '2025-04-01',
          salaryGrade: '40000|10000|0|2000|0',
          roleId: 'rol_alpha_teacher',
          userId: 'usr_alpha_teacher',
          status: 'ACTIVE',
          assignments: [],
        },
        {
          id: 'stf_alpha_2',
          tenantId: tenantAlpha,
          employeeCode: 'EMP-002',
          firstName: 'Ramesh',
          lastName: 'Gupta',
          fullName: 'Ramesh Gupta',
          gender: 'MALE',
          dob: '1988-08-12',
          email: 'ramesh@alpha.edu',
          phone: '9876543211',
          designation: 'Science Teacher',
          department: 'Science',
          joiningDate: '2025-04-01',
          salaryGrade: '30000|8000|0|1500|0',
          roleId: 'rol_alpha_teacher',
          userId: 'usr_alpha_teacher_2',
          status: 'ACTIVE',
          assignments: [],
        },
        {
          id: 'stf_beta_1',
          tenantId: tenantBeta,
          employeeCode: 'EMP-B01',
          firstName: 'Beta',
          lastName: 'Staff',
          fullName: 'Beta Staff',
          gender: 'FEMALE',
          dob: '1992-01-01',
          email: 'beta@beta.edu',
          phone: '9876549999',
          designation: 'Teacher',
          department: 'Arts',
          joiningDate: '2025-04-01',
          salaryGrade: '30000|8000|0|1500|0',
          roleId: 'rol_beta_teacher',
          userId: 'usr_beta_teacher',
          status: 'ACTIVE',
          assignments: [],
        },
      ],
      leaves: [
        {
          id: 'lev_alpha_1',
          tenantId: tenantAlpha,
          staffId: 'stf_alpha_1',
          staffName: 'Asha Verma',
          type: 'CASUAL',
          fromDate: '2026-12-10',
          toDate: '2026-12-10',
          days: 1,
          halfDay: false,
          reason: 'Family event',
          status: 'PENDING',
          createdAt: new Date(),
        },
        {
          id: 'lev_alpha_2',
          tenantId: tenantAlpha,
          staffId: 'stf_alpha_2',
          staffName: 'Ramesh Gupta',
          type: 'SICK',
          fromDate: '2026-12-11',
          toDate: '2026-12-11',
          days: 1,
          halfDay: false,
          reason: 'Fever',
          status: 'PENDING',
          createdAt: new Date(),
        },
        {
          id: 'lev_beta_1',
          tenantId: tenantBeta,
          staffId: 'stf_beta_1',
          staffName: 'Beta Staff',
          type: 'CASUAL',
          fromDate: '2026-12-12',
          toDate: '2026-12-12',
          days: 1,
          halfDay: false,
          reason: 'Personal',
          status: 'PENDING',
          createdAt: new Date(),
        },
      ],
      departments: [
        {
          id: 'dep_1',
          tenantId: tenantAlpha,
          name: 'Human Resources',
          code: 'HR',
          category: 'ADMINISTRATIVE',
          description: 'People & Payroll',
          hodId: null,
          hodApprovalRequired: false,
          teacherIds: [],
          status: 'ACTIVE',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      bulkImports: [],
      payrollRuns: [
        {
          id: 'pay_alpha_1',
          tenant_id: tenantAlpha,
          staff_id: 'stf_alpha_1',
          staff_name: 'Asha Verma',
          employee_code: 'EMP-001',
          department: 'Mathematics',
          month: '2026-12',
          working_days: 26,
          present_days: 26,
          leave_days: 0,
          lop_days: 0,
          basic_salary: 40000,
          allowances: 10000,
          gross_salary: 50000,
          deductions: 2000,
          net_salary: 48000,
          breakdown: {},
          status: 'GENERATED',
          paid_at: null,
          created_at: new Date(),
        },
      ],
      salaryTemplates: [
        {
          id: 'sal_alpha_1',
          tenant_id: tenantAlpha,
          name: 'Standard PGT',
          description: 'Standard faculty pay grade',
          pay_type: 'MONTHLY',
          base_amount: 45000,
          components: [],
        },
      ],
      leaveTemplates: [
        {
          id: 'lvt_alpha_1',
          tenant_id: tenantAlpha,
          name: 'Permanent Faculty Leave',
          description: 'Annual leave policy',
          convert_excess_to_lop: true,
          quotas: [{ type: 'CASUAL', label: 'CL', daysPerYear: 12, carryForward: false }],
        },
      ],
      staffSettings: new Map(),
      auditLogs: [],
    };

    for (const def of DEFAULT_SYSTEM_ROLES) {
      db.roles.push({
        id: `rol_alpha_${def.key.toLowerCase()}`,
        tenantId: tenantAlpha,
        key: def.key,
        name: def.name,
        description: def.description,
        isSystem: true,
        permissions: def.permissions,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      db.roles.push({
        id: `rol_beta_${def.key.toLowerCase()}`,
        tenantId: tenantBeta,
        key: def.key,
        name: def.name,
        description: def.description,
        isSystem: true,
        permissions: def.permissions,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }

    db.users.push(
      {
        id: 'usr_alpha_teacher',
        tenantId: tenantAlpha,
        name: 'Asha Verma',
        email: 'asha@alpha.edu',
        phone: '9876543210',
        passwordHash: 'hash',
        roleId: 'rol_alpha_teacher',
        roleKey: 'TEACHER',
        roleName: 'Teacher',
        status: 'ACTIVE',
        linkedStaffId: 'stf_alpha_1',
        mustChangePassword: false,
      },
      {
        id: 'usr_alpha_teacher_2',
        tenantId: tenantAlpha,
        name: 'Ramesh Gupta',
        email: 'ramesh@alpha.edu',
        phone: '9876543211',
        passwordHash: 'hash',
        roleId: 'rol_alpha_teacher',
        roleKey: 'TEACHER',
        roleName: 'Teacher',
        status: 'ACTIVE',
        linkedStaffId: 'stf_alpha_2',
        mustChangePassword: false,
      },
      {
        id: 'usr_beta_teacher',
        tenantId: tenantBeta,
        name: 'Beta Staff',
        email: 'beta@beta.edu',
        phone: '9876549999',
        passwordHash: 'hash',
        roleId: 'rol_beta_teacher',
        roleKey: 'TEACHER',
        roleName: 'Teacher',
        status: 'ACTIVE',
        linkedStaffId: 'stf_beta_1',
        mustChangePassword: false,
      },
    );

    prisma = {
      tenant: {
        findFirst: vi.fn(async ({ where }: any) => db.tenants.find((t) => t.id === where?.id) || null),
        findMany: vi.fn(async ({ where }: any = {}) =>
          db.tenants.filter((t) => (!where?.id || t.id === where.id) && (!where?.status || t.status === where.status)),
        ),
      },
      tenantRole: {
        findMany: vi.fn(async ({ where }: any = {}) =>
          db.roles.filter((r) => {
            if (!where?.OR) return true;
            return where.OR.some((c: any) => c.tenantId === r.tenantId);
          }),
        ),
        findFirst: vi.fn(async ({ where }: any) =>
          db.roles.find((r) => {
            if (where?.id && r.id !== where.id) return false;
            if (where?.tenantId !== undefined && r.tenantId !== where.tenantId) return false;
            if (where?.key && r.key !== where.key) return false;
            return true;
          }) || null,
        ),
        create: vi.fn(async ({ data }: any) => {
          const row = { ...data, createdAt: new Date(), updatedAt: new Date() };
          db.roles.push(row);
          return row;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = db.roles.findIndex((r) => r.id === where.id);
          if (idx === -1) return null;
          db.roles[idx] = { ...db.roles[idx], ...data, updatedAt: new Date() };
          return db.roles[idx];
        }),
        delete: vi.fn(async ({ where }: any) => {
          db.roles = db.roles.filter((r) => r.id !== where.id);
        }),
      },
      user: {
        findFirst: vi.fn(async ({ where }: any) =>
          db.users.find((u) => {
            if (where?.tenantId && u.tenantId !== where.tenantId) return false;
            if (where?.id && u.id !== where.id) return false;
            if (where?.OR) {
              return where.OR.some(
                (c: any) =>
                  (c.id && u.id === c.id) ||
                  (c.linkedStaffId && u.linkedStaffId === c.linkedStaffId) ||
                  (c.email && u.email === c.email),
              );
            }
            return true;
          }) || null,
        ),
        findUnique: vi.fn(async ({ where }: any) => db.users.find((u) => u.id === where.id) || null),
        count: vi.fn(async ({ where }: any = {}) =>
          db.users.filter((u) => (!where?.tenantId || u.tenantId === where.tenantId) && (!where?.roleId || u.roleId === where.roleId)).length,
        ),
        groupBy: vi.fn(async () => []),
        create: vi.fn(async ({ data }: any) => {
          const u = { ...data, createdAt: new Date(), updatedAt: new Date() };
          db.users.push(u);
          return u;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = db.users.findIndex((u) => u.id === where.id);
          if (idx === -1) return null;
          db.users[idx] = { ...db.users[idx], ...data, updatedAt: new Date() };
          return db.users[idx];
        }),
      },
      refreshToken: {
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      auditLog: {
        create: vi.fn(async ({ data }: any) => {
          db.auditLogs.push(data);
          return data;
        }),
      },
      saasStaff: {
        findMany: vi.fn(async ({ where }: any) =>
          db.staff.filter((s) => {
            if (where?.tenantId && s.tenantId !== where.tenantId) return false;
            if (where?.status?.in && !where.status.in.includes(s.status)) return false;
            if (where?.id && s.id !== where.id) return false;
            return true;
          }),
        ),
        findFirst: vi.fn(async ({ where }: any) =>
          db.staff.find((s) => {
            if (where?.id && s.id !== where.id) return false;
            if (where?.tenantId && s.tenantId !== where.tenantId) return false;
            if (where?.userId && s.userId !== where.userId) return false;
            if (where?.employeeCode && s.employeeCode !== where.employeeCode) return false;
            return true;
          }) || null,
        ),
        count: vi.fn(async ({ where }: any) => db.staff.filter((s) => s.tenantId === where.tenantId).length),
        create: vi.fn(async ({ data }: any) => {
          const s = { ...data, createdAt: new Date(), updatedAt: new Date() };
          db.staff.push(s);
          return s;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = db.staff.findIndex((s) => s.id === where.id);
          if (idx === -1) return null;
          db.staff[idx] = { ...db.staff[idx], ...data, updatedAt: new Date() };
          return db.staff[idx];
        }),
      },
      saasLeave: {
        findMany: vi.fn(async ({ where, skip = 0, take = 50 }: any) =>
          db.leaves
            .filter((l) => {
              if (where?.tenantId && l.tenantId !== where.tenantId) return false;
              if (where?.staffId && l.staffId !== where.staffId) return false;
              if (where?.status && l.status !== where.status) return false;
              return true;
            })
            .slice(skip, skip + take),
        ),
        count: vi.fn(async ({ where }: any) =>
          db.leaves.filter((l) => {
            if (where?.tenantId && l.tenantId !== where.tenantId) return false;
            if (where?.staffId && l.staffId !== where.staffId) return false;
            if (where?.status && l.status !== where.status) return false;
            return true;
          }).length,
        ),
        findFirst: vi.fn(async ({ where }: any) =>
          db.leaves.find((l) => (!where?.id || l.id === where.id) && (!where?.tenantId || l.tenantId === where.tenantId)) || null,
        ),
        create: vi.fn(async ({ data }: any) => {
          const row = { ...data, createdAt: new Date() };
          db.leaves.push(row);
          return row;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = db.leaves.findIndex((l) => l.id === where.id);
          if (idx === -1) return null;
          db.leaves[idx] = { ...db.leaves[idx], ...data };
          return db.leaves[idx];
        }),
      },
      saasStaffAttendance: {
        findMany: vi.fn(async () => []),
      },
      calendarEvent: {
        findMany: vi.fn(async () => []),
      },
      saasBulkImport: {
        findMany: vi.fn(async ({ where, skip = 0, take = 50 }: any) =>
          db.bulkImports
            .filter((b) => {
              if (b.tenantId !== where.tenantId) return false;
              if (where.entity) {
                if (typeof where.entity === 'string' && b.entity !== where.entity) return false;
                if (typeof where.entity === 'object' && where.entity.not && b.entity === where.entity.not) return false;
              }
              return true;
            })
            .slice(skip, skip + take),
        ),
        count: vi.fn(async ({ where }: any) =>
          db.bulkImports.filter((b) => {
            if (b.tenantId !== where.tenantId) return false;
            if (where.entity) {
              if (typeof where.entity === 'string' && b.entity !== where.entity) return false;
              if (typeof where.entity === 'object' && where.entity.not && b.entity === where.entity.not) return false;
            }
            return true;
          }).length,
        ),
        findFirst: vi.fn(async ({ where }: any) =>
          db.bulkImports.find((b) => b.id === where.id && b.tenantId === where.tenantId) || null,
        ),
        create: vi.fn(async ({ data }: any) => {
          const row = { ...data, createdAt: new Date() };
          db.bulkImports.push(row);
          return row;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = db.bulkImports.findIndex((b) => b.id === where.id);
          if (idx === -1) return null;
          db.bulkImports[idx] = { ...db.bulkImports[idx], ...data };
          return db.bulkImports[idx];
        }),
      },
      schoolClass: {
        findMany: vi.fn(async () => []),
      },
      saasStudent: {
        count: vi.fn(async () => 0),
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: any) => data),
      },
      $transaction: vi.fn(async (cb: any) => cb(prisma)),
      $executeRawUnsafe: vi.fn(async (sql: string, ...args: any[]) => {
        if (sql.includes('INSERT INTO saas_departments')) {
          db.departments.push({
            id: args[0],
            tenantId: args[1],
            name: args[2],
            code: args[3],
            category: args[4],
            description: args[5],
            hodId: args[6],
            hodApprovalRequired: args[7],
            teacherIds: JSON.parse(args[8]),
            status: args[9],
            createdAt: args[10],
            updatedAt: args[11],
          });
        } else if (sql.includes('UPDATE saas_departments')) {
          const dep = db.departments.find((d) => d.id === args[0] && d.tenantId === args[1]);
          if (dep) {
            dep.name = args[2];
            dep.code = args[3];
            dep.status = args[9];
          }
        } else if (sql.includes('DELETE FROM saas_departments')) {
          db.departments = db.departments.filter((d) => !(d.id === args[0] && d.tenantId === args[1]));
        } else if (sql.includes('INSERT INTO saas_staff_settings')) {
          db.staffSettings.set(args[0], JSON.parse(args[1]));
        } else if (sql.includes('DELETE FROM saas_salary_templates')) {
          db.salaryTemplates = db.salaryTemplates.filter((t) => !(t.id === args[0] && t.tenant_id === args[1]));
        } else if (sql.includes('DELETE FROM saas_leave_templates')) {
          db.leaveTemplates = db.leaveTemplates.filter((t) => !(t.id === args[0] && t.tenant_id === args[1]));
        }
        return 1;
      }),
      $queryRawUnsafe: vi.fn(async (sql: string, ...args: any[]) => {
        if (sql.includes('FROM saas_departments')) {
          if (sql.includes('LOWER(name) = LOWER')) {
            return db.departments.filter(
              (d) =>
                d.tenantId === args[0] &&
                d.name.toLowerCase() === String(args[1]).toLowerCase() &&
                (!args[2] || d.id !== args[2]),
            );
          }
          if (sql.includes('AND d.id = $2')) {
            return db.departments.filter((d) => d.tenantId === args[0] && d.id === args[1]);
          }
          return db.departments.filter((d) => d.tenantId === args[0]);
        }
        if (sql.includes('FROM saas_staff_settings')) {
          const data = db.staffSettings.get(args[0]);
          return data ? [{ data }] : [];
        }
        if (sql.includes('SELECT COUNT(*)::int AS total FROM saas_payroll_runs')) {
          return [{ total: db.payrollRuns.filter((r) => r.tenant_id === args[0]).length }];
        }
        if (sql.includes('FROM saas_payroll_runs') && sql.startsWith('SELECT')) {
          return db.payrollRuns.filter((r) => r.tenant_id === args[0]);
        }
        if (sql.includes('INSERT INTO saas_payroll_runs')) {
          const existing = db.payrollRuns.find(
            (r) => r.tenant_id === args[1] && r.staff_id === args[2] && r.month === args[6],
          );
          if (existing) return [existing];
          const row = {
            id: args[0],
            tenant_id: args[1],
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
            paid_at: null,
            created_at: new Date(),
          };
          db.payrollRuns.push(row);
          return [row];
        }
        if (sql.includes('UPDATE saas_payroll_runs SET status')) {
          const row = db.payrollRuns.find((r) => r.id === args[0] && r.tenant_id === args[1]);
          if (!row) return [];
          row.status = 'PAID';
          row.paid_at = new Date();
          return [row];
        }
        if (sql.includes('FROM saas_salary_templates')) {
          return db.salaryTemplates.filter((t) => t.tenant_id === args[0]);
        }
        if (sql.includes('INSERT INTO saas_salary_templates')) {
          const row = {
            id: args[0],
            tenant_id: args[1],
            name: args[2],
            description: args[3],
            pay_type: args[4],
            base_amount: args[5],
            components: JSON.parse(args[6]),
          };
          db.salaryTemplates.push(row);
          return [row];
        }
        if (sql.includes('UPDATE saas_salary_templates')) {
          const row = db.salaryTemplates.find((t) => t.id === args[0] && t.tenant_id === args[1]);
          if (!row) return [];
          row.name = args[2];
          return [row];
        }
        if (sql.includes('FROM saas_leave_templates')) {
          return db.leaveTemplates.filter((t) => t.tenant_id === args[0]);
        }
        if (sql.includes('INSERT INTO saas_leave_templates')) {
          const row = {
            id: args[0],
            tenant_id: args[1],
            name: args[2],
            description: args[3],
            convert_excess_to_lop: args[4],
            quotas: JSON.parse(args[5]),
          };
          db.leaveTemplates.push(row);
          return [row];
        }
        if (sql.includes('UPDATE saas_leave_templates')) {
          const row = db.leaveTemplates.find((t) => t.id === args[0] && t.tenant_id === args[1]);
          if (!row) return [];
          row.name = args[2];
          return [row];
        }
        return [];
      }),
    };

    mailMock = {
      sendPortalInvitationEmail: vi.fn().mockResolvedValue(true),
      sendNotificationEmail: vi.fn().mockResolvedValue(true),
      sendMailDetailed: vi.fn().mockResolvedValue({ sent: true }),
      sendDocumentEmail: vi.fn().mockResolvedValue({ sent: true, to: 'asha@alpha.edu' }),
    };

    tokenService = new TokenService(prisma, idGen);
    rolesService = new RolesService(prisma, idGen);
    staffService = new StaffService(prisma, clock, idGen, mailMock);
    staffController = new StaffController(staffService);
    const documentsService = new DocumentsService(prisma, idGen, mailMock);
    documentsController = new DocumentsController(documentsService);
    const academicService = new AcademicService(prisma, idGen);
    academicController = new AcademicController(academicService);
    const bulkService = new BulkService(prisma, clock, idGen);
    bulkController = new BulkController(bulkService);

    const reflector = new Reflector();
    authGuard = new AuthGuard(reflector);
    permissionsGuard = new PermissionsGuard(reflector);
  });

  describe('1. Roles & Permissions Catalog', () => {
    it('exposes granular HR & Payroll permissions in ALL_PERMISSIONS and PERMISSION_GROUPS_CATALOG 1:1', () => {
      for (const perm of ['payroll.view', 'payroll.generate', 'payroll.pay', 'hr.settings.manage']) {
        expect(ALL_PERMISSIONS).toContain(perm);
      }

      const catalogKeys = PERMISSION_GROUPS_CATALOG.flatMap((g) => g.permissions.map((p) => p.key));
      expect(new Set(catalogKeys).size).toBe(catalogKeys.length);
      expect(new Set(catalogKeys)).toEqual(new Set(ALL_PERMISSIONS));
    });

    it('configures HR_MANAGER, ACCOUNTANT, ADMIN, and SUPER_ADMIN default permissions accurately', () => {
      const superAdmin = DEFAULT_SYSTEM_ROLES.find((r) => r.key === 'SUPER_ADMIN')!;
      const admin = DEFAULT_SYSTEM_ROLES.find((r) => r.key === 'ADMIN')!;
      const hrManager = DEFAULT_SYSTEM_ROLES.find((r) => r.key === 'HR_MANAGER')!;
      const accountant = DEFAULT_SYSTEM_ROLES.find((r) => r.key === 'ACCOUNTANT')!;

      expect(superAdmin.permissions).toEqual(ALL_PERMISSIONS);
      expect(admin.permissions).toContain('payroll.view');
      expect(admin.permissions).toContain('payroll.generate');
      expect(admin.permissions).toContain('payroll.pay');
      expect(admin.permissions).toContain('hr.settings.manage');
      expect(admin.permissions).not.toContain('subscription.manage');

      expect(hrManager).toBeDefined();
      expect(hrManager.isSystem).toBe(true);
      expect(hrManager.permissions).toEqual(
        expect.arrayContaining([
          'staff.view',
          'staff.create',
          'staff.update',
          'staff.delete',
          'staff.import',
          'attendance.staff.view',
          'attendance.staff.mark',
          'leave.apply',
          'leave.approve',
          'payroll.view',
          'payroll.generate',
          'payroll.pay',
          'hr.settings.manage',
          'reports.view',
          'reports.export',
        ]),
      );
      expect(hrManager.permissions).not.toContain('users.manage');
      expect(hrManager.permissions).not.toContain('fees.collect');
      expect(hrManager.permissions).not.toContain('students.delete');

      expect(accountant.permissions).toEqual(
        expect.arrayContaining(['staff.view', 'payroll.view', 'payroll.generate', 'payroll.pay']),
      );
      expect(accountant.permissions).not.toContain('staff.update');
      expect(accountant.permissions).not.toContain('hr.settings.manage');
      expect(accountant.permissions).not.toContain('users.manage');
    });

    it('lazily backfills HR_MANAGER and untouched system role permissions for pre-existing tenants without overwriting edited roles', async () => {
      // Simulate a pre-existing tenant without HR_MANAGER and with untouched ACCOUNTANT & edited ADMIN
      const oldTimestamp = new Date('2026-11-01T10:00:00Z');
      const editedTimestamp = new Date('2026-11-10T10:00:00Z');
      db.roles = [
        {
          id: 'rol_old_sa',
          tenantId: tenantAlpha,
          key: 'SUPER_ADMIN',
          name: 'Super Admin',
          isSystem: true,
          permissions: ['dashboard.view'],
          createdAt: oldTimestamp,
          updatedAt: oldTimestamp,
        },
        {
          id: 'rol_old_acc',
          tenantId: tenantAlpha,
          key: 'ACCOUNTANT',
          name: 'Accountant',
          isSystem: true,
          permissions: ['dashboard.view', 'fees.view'],
          createdAt: oldTimestamp,
          updatedAt: oldTimestamp,
        },
        {
          id: 'rol_old_adm',
          tenantId: tenantAlpha,
          key: 'ADMIN',
          name: 'Administrator',
          isSystem: true,
          permissions: ['dashboard.view', 'staff.view'], // intentionally edited by school
          createdAt: oldTimestamp,
          updatedAt: editedTimestamp,
        },
      ];

      const listed = await rolesService.getRoles(tenantAlpha);
      const hrRole = listed.items.find((r) => r.key === 'HR_MANAGER');
      const saRole = listed.items.find((r) => r.key === 'SUPER_ADMIN');
      const accRole = listed.items.find((r) => r.key === 'ACCOUNTANT');
      const admRole = listed.items.find((r) => r.key === 'ADMIN');

      expect(hrRole).toBeDefined();
      expect(saRole?.permissions).toContain('payroll.pay');
      expect(accRole?.permissions).toEqual(expect.arrayContaining(['payroll.view', 'payroll.generate', 'payroll.pay', 'staff.view']));
      expect(admRole?.permissions).toEqual(['dashboard.view', 'staff.view']);
    });

    it('creates CUSTOM_* HR roles using granular payroll/HR permissions', async () => {
      const custom = await rolesService.createRole(tenantAlpha, {
        name: 'HR & Payroll Specialist',
        description: 'Custom HR role',
        permissions: ['staff.view', 'staff.update', 'payroll.view', 'payroll.generate', 'hr.settings.manage'],
      });
      expect(custom.key).toMatch(/^CUSTOM_/);
      expect(custom.permissions).toContain('payroll.generate');
      expect(custom.permissions).toContain('hr.settings.manage');
    });
  });

  describe('2. HR_MANAGER System Role Access & Boundaries', () => {
    it('allows HR_MANAGER across HR, Payroll, Templates, Settings, Staff ID Email, Departments & Staff Bulk Import while denying 403 on unauthorized routes', async () => {
      const hrRole = DEFAULT_SYSTEM_ROLES.find((r) => r.key === 'HR_MANAGER')!;
      const token = buildToken({
        userId: 'usr_hr_mgr',
        tenantId: tenantAlpha,
        roleId: 'rol_alpha_hr_manager',
        roleKey: 'HR_MANAGER',
        roleName: 'HR Manager',
        permissions: hrRole.permissions,
      });

      // Allowed HR/Payroll/Settings/Templates routes
      const settingsUser = runGuards(StaffController, 'getStaffSettings', token);
      expect((await staffController.getStaffSettings(settingsUser)).workingHours).toBeDefined();

      const saveSettingsUser = runGuards(StaffController, 'saveStaffSettings', token);
      const saved = await staffController.saveStaffSettings(saveSettingsUser, {
        designations: ['HR Lead', 'Teacher'],
      });
      expect(saved.designations).toContain('HR Lead');

      const payrollListUser = runGuards(StaffController, 'getPayrollRuns', token);
      expect((await staffController.getPayrollRuns(payrollListUser, {})).items).toHaveLength(1);

      const payrollGenUser = runGuards(StaffController, 'generatePayroll', token);
      const genRes = await staffController.generatePayroll(payrollGenUser, { month: '2026-12' });
      expect(genRes.generatedCount).toBeGreaterThanOrEqual(1);

      const payrollPayUser = runGuards(StaffController, 'markPayrollPaid', token);
      const paidRes = await staffController.markPayrollPaid(payrollPayUser, 'pay_alpha_1');
      expect(paidRes.status).toBe('PAID');

      runGuards(StaffController, 'getPayrollSchedule', token);
      const runDueUser = runGuards(StaffController, 'runDueAutoPayrolls', token);
      const dueRes = await staffController.runDueAutoPayrolls(runDueUser);
      expect(dueRes).toHaveProperty('processedTenants');

      const leaveTplListUser = runGuards(StaffController, 'getLeaveTemplates', token);
      expect((await staffController.getLeaveTemplates(leaveTplListUser)).items).toHaveLength(1);
      runGuards(StaffController, 'createLeaveTemplate', token);
      runGuards(StaffController, 'updateLeaveTemplate', token);
      runGuards(StaffController, 'deleteLeaveTemplate', token);
      runGuards(StaffController, 'assignLeaveTemplate', token);

      const salTplListUser = runGuards(StaffController, 'getSalaryTemplates', token);
      expect((await staffController.getSalaryTemplates(salTplListUser)).items).toHaveLength(1);
      runGuards(StaffController, 'createSalaryTemplate', token);
      runGuards(StaffController, 'updateSalaryTemplate', token);
      runGuards(StaffController, 'deleteSalaryTemplate', token);
      runGuards(StaffController, 'assignSalaryTemplate', token);

      // Leaves: HR_MANAGER views all tenantAlpha leaves, applies on behalf of stf_alpha_1, cancels stf_alpha_2 leave
      const leavesListUser = runGuards(StaffController, 'getLeaves', token);
      const allLeaves = await staffController.getLeaves(leavesListUser, {});
      expect(allLeaves.items.map((l: any) => l.id)).toEqual(['lev_alpha_1', 'lev_alpha_2']);

      const applyOnBehalfUser = runGuards(StaffController, 'applyLeave', token);
      const applied = await staffController.applyLeave(applyOnBehalfUser, {
        staffId: 'stf_alpha_1',
        type: 'CASUAL',
        fromDate: '2026-12-20',
        toDate: '2026-12-20',
        reason: 'HR applied leave',
      });
      expect(applied.staffId).toBe('stf_alpha_1');

      const cancelOtherUser = runGuards(StaffController, 'cancelLeave', token);
      await staffController.cancelLeave(cancelOtherUser, 'lev_alpha_2');
      expect(db.leaves.find((l) => l.id === 'lev_alpha_2')?.status).toBe('CANCELLED');

      // Documents: templates & staff ID card email
      const tplUser = runGuards(DocumentsController, 'getTemplates', token);
      const docTemplates = await documentsController.getTemplates(tplUser, 'ID_CARD');
      expect(docTemplates.items.length).toBeGreaterThan(0);

      const emailIdUser = runGuards(DocumentsController, 'emailStaffIdCardPdf', token);
      const mailRes = await documentsController.emailStaffIdCardPdf(emailIdUser, 'stf_alpha_1', {});
      expect(mailRes.sent).toBe(true);

      // Academic Departments unlocked via staff.view / staff.update / hr.settings.manage
      const depGetUser = runGuards(AcademicController, 'getDepartments', token);
      expect((await academicController.getDepartments(depGetUser)).items).toHaveLength(1);
      const depCreateUser = runGuards(AcademicController, 'createDepartment', token);
      const depCreated = await academicController.createDepartment(depCreateUser, { name: 'Payroll Ops', code: 'PAY' });
      expect(depCreated.name).toBe('Payroll Ops');
      runGuards(AcademicController, 'updateDepartment', token);
      runGuards(AcademicController, 'deleteDepartment', token);

      // Bulk Staff Import honored via staff.import; Students Import blocked with 403
      const bulkTplUser = runGuards(BulkController, 'getTemplate', token);
      const staffTmpl = await bulkController.getTemplate(bulkTplUser, 'STAFF');
      expect(staffTmpl.entity).toBe('STAFF');
      await expect(bulkController.getTemplate(bulkTplUser, 'STUDENTS')).rejects.toMatchObject({ code: 'FORBIDDEN' });

      const bulkUploadUser = runGuards(BulkController, 'upload', token);
      const staffImport = await bulkController.upload(bulkUploadUser, {
        entity: 'STAFF',
        fileName: 'staff.csv',
        rows: [{ rowNo: 1, raw: { FirstName: 'New', LastName: 'Joiner' }, isValid: true }],
      });
      expect(staffImport.entity).toBe('STAFF');
      await expect(
        bulkController.upload(bulkUploadUser, {
          entity: 'STUDENTS',
          fileName: 'students.csv',
          rows: [],
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });

      // Seed a STUDENTS import in same tenant; HR_MANAGER must not commit/read it and history must exclude it
      db.bulkImports.push({
        id: 'imp_stu_alpha',
        tenantId: tenantAlpha,
        entity: 'STUDENTS',
        fileName: 'students.csv',
        totalRows: 1,
        validRows: 1,
        errorRows: 0,
        status: 'PARSED',
        previewRows: [],
        createdAt: new Date(),
      });
      const bulkCommitUser = runGuards(BulkController, 'commitImport', token);
      await bulkController.commitImport(bulkCommitUser, staffImport.id);
      await expect(bulkController.commitImport(bulkCommitUser, 'imp_stu_alpha')).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });

      const bulkHistoryUser = runGuards(BulkController, 'getHistory', token);
      const history = await bulkController.getHistory(bulkHistoryUser, {});
      expect(history.items.every((i: any) => i.entity === 'STAFF')).toBe(true);

      // Denied routes (403)
      expectForbidden(StaffController, 'resetStaffPassword', token);
      expectForbidden(AcademicController, 'getClasses', token);
    });
  });

  describe('3. ACCOUNTANT System Role Access & Boundaries', () => {
    it('allows ACCOUNTANT to read directory/settings/templates and run/pay payroll while blocking HR mutations & password resets (403)', async () => {
      const accRole = DEFAULT_SYSTEM_ROLES.find((r) => r.key === 'ACCOUNTANT')!;
      const token = buildToken({
        userId: 'usr_acc',
        tenantId: tenantAlpha,
        roleId: 'rol_alpha_accountant',
        roleKey: 'ACCOUNTANT',
        roleName: 'Accountant',
        permissions: accRole.permissions,
      });

      // Allowed
      runGuards(StaffController, 'getStaff', token);
      runGuards(StaffController, 'getStaffById', token);
      runGuards(StaffController, 'getStaffSettings', token);
      runGuards(StaffController, 'getPayrollRuns', token);
      runGuards(StaffController, 'generatePayroll', token);
      runGuards(StaffController, 'markPayrollPaid', token);
      runGuards(StaffController, 'getPayrollSchedule', token);
      runGuards(StaffController, 'runDueAutoPayrolls', token);
      runGuards(StaffController, 'getSalaryTemplates', token);
      runGuards(StaffController, 'getLeaveTemplates', token);
      runGuards(DocumentsController, 'downloadStaffIdCardPdf', token);
      runGuards(DocumentsController, 'emailStaffIdCardPdf', token);
      runGuards(AcademicController, 'getDepartments', token);

      // Denied (403)
      expectForbidden(StaffController, 'saveStaffSettings', token);
      expectForbidden(StaffController, 'createSalaryTemplate', token);
      expectForbidden(StaffController, 'updateSalaryTemplate', token);
      expectForbidden(StaffController, 'deleteSalaryTemplate', token);
      expectForbidden(StaffController, 'assignSalaryTemplate', token);
      expectForbidden(StaffController, 'createLeaveTemplate', token);
      expectForbidden(StaffController, 'assignLeaveTemplate', token);
      expectForbidden(StaffController, 'createStaff', token);
      expectForbidden(StaffController, 'updateStaff', token);
      expectForbidden(StaffController, 'deleteStaff', token);
      expectForbidden(StaffController, 'resetStaffPassword', token);
      expectForbidden(AcademicController, 'createDepartment', token);
      expectForbidden(BulkController, 'upload', token);
    });
  });

  describe('4. CUSTOM_* HR Roles & Least-Privilege Separation', () => {
    it('unlocks CUSTOM_* HR Lead role previously blocked by @RequireRole AND logic', async () => {
      const customRole = await rolesService.createRole(tenantAlpha, {
        name: 'People & Payroll Lead',
        permissions: [
          'staff.view',
          'staff.update',
          'leave.approve',
          'payroll.view',
          'payroll.generate',
          'payroll.pay',
          'hr.settings.manage',
          'staff.import',
        ],
      });
      const token = buildToken({
        userId: 'usr_custom_lead',
        tenantId: tenantAlpha,
        roleId: customRole.id,
        roleKey: customRole.key, // CUSTOM_XXXXXX
        roleName: customRole.name,
        permissions: customRole.permissions,
      });

      runGuards(StaffController, 'getStaffSettings', token);
      runGuards(StaffController, 'saveStaffSettings', token);
      runGuards(StaffController, 'getPayrollRuns', token);
      runGuards(StaffController, 'generatePayroll', token);
      runGuards(StaffController, 'markPayrollPaid', token);
      runGuards(StaffController, 'getPayrollSchedule', token);
      runGuards(StaffController, 'runDueAutoPayrolls', token);
      runGuards(StaffController, 'createLeaveTemplate', token);
      runGuards(StaffController, 'assignLeaveTemplate', token);
      runGuards(StaffController, 'createSalaryTemplate', token);
      runGuards(StaffController, 'assignSalaryTemplate', token);
      runGuards(DocumentsController, 'emailStaffIdCardPdf', token);
      runGuards(DocumentsController, 'getTemplates', token);
      runGuards(AcademicController, 'createDepartment', token);
      runGuards(BulkController, 'upload', token);

      const leavesUser = runGuards(StaffController, 'getLeaves', token);
      expect((await staffController.getLeaves(leavesUser, {})).items).toHaveLength(2);

      // Still denied reset-password because users.manage was not granted
      expectForbidden(StaffController, 'resetStaffPassword', token);
    });

    it('allows CUSTOM_* role with users.manage to reset staff passwords while enforcing tenant isolation', async () => {
      const customItRole = await rolesService.createRole(tenantAlpha, {
        name: 'HR Identity Admin',
        permissions: ['staff.view', 'users.manage'],
      });
      const token = buildToken({
        userId: 'usr_custom_it',
        tenantId: tenantAlpha,
        roleId: customItRole.id,
        roleKey: customItRole.key,
        roleName: customItRole.name,
        permissions: customItRole.permissions,
      });

      const resetUser = runGuards(StaffController, 'resetStaffPassword', token);
      const res = await staffController.resetStaffPassword(resetUser, 'stf_alpha_1');
      expect(res.reset).toBe(true);
      expect(res.temporaryPassword).toHaveLength(12);

      // Cross-tenant reset must fail with NOT_FOUND
      await expect(staffController.resetStaffPassword(resetUser, 'stf_beta_1')).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });

      // Lacks payroll/settings permissions -> 403
      expectForbidden(StaffController, 'generatePayroll', token);
      expectForbidden(StaffController, 'saveStaffSettings', token);
    });

    it('enforces 403 on CUSTOM_* read-only HR Clerk and blocks cross-staff leave actions', async () => {
      const clerkRole = await rolesService.createRole(tenantAlpha, {
        name: 'HR Clerk Read-Only',
        permissions: ['staff.view', 'leave.apply', 'payroll.view'],
      });
      const token = buildToken({
        userId: 'usr_alpha_teacher', // Asha Verma (stf_alpha_1) acting with restricted custom role
        tenantId: tenantAlpha,
        roleId: clerkRole.id,
        roleKey: clerkRole.key,
        roleName: clerkRole.name,
        permissions: clerkRole.permissions,
        linkedStaffId: 'stf_alpha_1',
      });

      // Read-only routes allowed
      runGuards(StaffController, 'getStaff', token);
      runGuards(StaffController, 'getStaffSettings', token);
      runGuards(StaffController, 'getPayrollRuns', token);
      runGuards(StaffController, 'getSalaryTemplates', token);
      runGuards(StaffController, 'getLeaveTemplates', token);
      runGuards(AcademicController, 'getDepartments', token);

      // Mutation/disbursement/approval routes denied at guard (403)
      expectForbidden(StaffController, 'generatePayroll', token);
      expectForbidden(StaffController, 'runDueAutoPayrolls', token);
      expectForbidden(StaffController, 'markPayrollPaid', token);
      expectForbidden(StaffController, 'saveStaffSettings', token);
      expectForbidden(StaffController, 'createSalaryTemplate', token);
      expectForbidden(StaffController, 'createLeaveTemplate', token);
      expectForbidden(StaffController, 'decideLeave', token);
      expectForbidden(StaffController, 'resetStaffPassword', token);
      expectForbidden(AcademicController, 'createDepartment', token);
      expectForbidden(BulkController, 'upload', token);

      // Service-level leave scoping: clerk with staff.view can read stf_alpha_2 leaves,
      // while a self-service role without leave.approve/staff.view/leave.view stays scoped to own staffId.
      // Cross-staff apply/cancel remains FORBIDDEN either way.
      const leavesUser = runGuards(StaffController, 'getLeaves', token);
      const staffViewLeaves = await staffController.getLeaves(leavesUser, { staffId: 'stf_alpha_2' });
      expect(staffViewLeaves.items.map((l: any) => l.staffId)).toEqual(['stf_alpha_2']);

      const selfServiceRole = await rolesService.createRole(tenantAlpha, {
        name: 'Self-Service Teacher Custom',
        permissions: ['leave.apply', 'payroll.view'],
      });
      const selfToken = buildToken({
        userId: 'usr_alpha_teacher',
        tenantId: tenantAlpha,
        roleId: selfServiceRole.id,
        roleKey: selfServiceRole.key,
        roleName: selfServiceRole.name,
        permissions: selfServiceRole.permissions,
        linkedStaffId: 'stf_alpha_1',
      });
      const selfLeavesUser = runGuards(StaffController, 'getLeaves', selfToken);
      const myLeaves = await staffController.getLeaves(selfLeavesUser, { staffId: 'stf_alpha_2' });
      expect(myLeaves.items.map((l: any) => l.staffId)).toEqual(['stf_alpha_1']);

      const applyUser = runGuards(StaffController, 'applyLeave', token);
      await expect(
        staffController.applyLeave(applyUser, {
          staffId: 'stf_alpha_2',
          type: 'CASUAL',
          fromDate: '2026-12-22',
          toDate: '2026-12-22',
          reason: 'Unauthorized proxy leave',
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });

      const cancelUser = runGuards(StaffController, 'cancelLeave', token);
      await expect(staffController.cancelLeave(cancelUser, 'lev_alpha_2')).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });

      // Direct service check for resetStaffPassword with CUSTOM_* lacking users.manage
      await expect(
        staffService.resetStaffPassword(
          tenantAlpha,
          { userId: 'usr_clerk', roleKey: clerkRole.key, permissions: clerkRole.permissions },
          'stf_alpha_1',
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });
  });

  describe('5. Existing Role Compatibility (ADMIN, SUPER_ADMIN, PRINCIPAL, TEACHER, Bulk Students)', () => {
    it('preserves ADMIN & SUPER_ADMIN full access and PRINCIPAL leave/academic access while restricting TEACHER & PARENT', async () => {
      const adminRole = DEFAULT_SYSTEM_ROLES.find((r) => r.key === 'ADMIN')!;
      const principalRole = DEFAULT_SYSTEM_ROLES.find((r) => r.key === 'PRINCIPAL')!;
      const teacherRole = DEFAULT_SYSTEM_ROLES.find((r) => r.key === 'TEACHER')!;
      const parentRole = DEFAULT_SYSTEM_ROLES.find((r) => r.key === 'PARENT')!;

      const adminToken = buildToken({
        userId: 'usr_admin',
        tenantId: tenantAlpha,
        roleId: 'rol_alpha_admin',
        roleKey: 'ADMIN',
        roleName: 'Administrator',
        permissions: adminRole.permissions,
      });
      const principalToken = buildToken({
        userId: 'usr_principal',
        tenantId: tenantAlpha,
        roleId: 'rol_alpha_principal',
        roleKey: 'PRINCIPAL',
        roleName: 'Principal',
        permissions: principalRole.permissions,
      });
      const teacherToken = buildToken({
        userId: 'usr_alpha_teacher',
        tenantId: tenantAlpha,
        roleId: 'rol_alpha_teacher',
        roleKey: 'TEACHER',
        roleName: 'Teacher',
        permissions: teacherRole.permissions,
        linkedStaffId: 'stf_alpha_1',
      });
      const parentToken = buildToken({
        userId: 'usr_parent',
        tenantId: tenantAlpha,
        roleId: 'rol_alpha_parent',
        roleKey: 'PARENT',
        roleName: 'Parent',
        permissions: parentRole.permissions,
      });

      // ADMIN can do everything in HR/Payroll & resets & departments
      runGuards(StaffController, 'generatePayroll', adminToken);
      runGuards(StaffController, 'markPayrollPaid', adminToken);
      runGuards(StaffController, 'saveStaffSettings', adminToken);
      runGuards(StaffController, 'resetStaffPassword', adminToken);
      runGuards(DocumentsController, 'emailStaffIdCardPdf', adminToken);
      runGuards(AcademicController, 'createDepartment', adminToken);
      runGuards(BulkController, 'upload', adminToken);

      // PRINCIPAL can now list leaves (has leave.approve without leave.apply), view leave templates & departments, but not run/pay payroll
      const prinLeavesUser = runGuards(StaffController, 'getLeaves', principalToken);
      expect((await staffController.getLeaves(prinLeavesUser, {})).items).toHaveLength(2);
      runGuards(StaffController, 'getLeaveTemplates', principalToken);
      runGuards(AcademicController, 'getDepartments', principalToken);
      expectForbidden(StaffController, 'getPayrollRuns', principalToken);
      expectForbidden(StaffController, 'generatePayroll', principalToken);
      expectForbidden(StaffController, 'saveStaffSettings', principalToken);

      // TEACHER can view academic departments and own leaves, but cannot access payroll, settings, or email staff ID cards
      runGuards(AcademicController, 'getDepartments', teacherToken);
      runGuards(StaffController, 'getLeaves', teacherToken);
      expectForbidden(AcademicController, 'createDepartment', teacherToken);
      expectForbidden(StaffController, 'getPayrollRuns', teacherToken);
      expectForbidden(StaffController, 'generatePayroll', teacherToken);
      expectForbidden(StaffController, 'getStaffSettings', teacherToken);
      expectForbidden(StaffController, 'getSalaryTemplates', teacherToken);
      expectForbidden(DocumentsController, 'emailStaffIdCardPdf', teacherToken);
      expectForbidden(BulkController, 'upload', teacherToken);

      // PARENT blocked from internal document templates and departments
      const parentTplUser = runGuards(DocumentsController, 'getTemplates', parentToken);
      await expect(documentsController.getTemplates(parentTplUser)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expectForbidden(AcademicController, 'getDepartments', parentToken);

      // Students-only bulk importer can import STUDENTS but is rejected on STAFF
      const stuImportRole = await rolesService.createRole(tenantAlpha, {
        name: 'Admissions Importer',
        permissions: ['students.view', 'students.import'],
      });
      const stuImportToken = buildToken({
        userId: 'usr_stu_imp',
        tenantId: tenantAlpha,
        roleId: stuImportRole.id,
        roleKey: stuImportRole.key,
        roleName: stuImportRole.name,
        permissions: stuImportRole.permissions,
      });
      const stuBulkUser = runGuards(BulkController, 'upload', stuImportToken);
      const stuRes = await bulkController.upload(stuBulkUser, {
        entity: 'STUDENTS',
        fileName: 'stu.csv',
        rows: [],
      });
      expect(stuRes.entity).toBe('STUDENTS');
      await expect(
        bulkController.upload(stuBulkUser, {
          entity: 'STAFF',
          fileName: 'staff.csv',
          rows: [],
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });
  });
});
