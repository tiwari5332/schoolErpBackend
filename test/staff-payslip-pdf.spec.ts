import 'reflect-metadata';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { StaffController } from '../src/modules/staff/staff.controller';
import { StaffService } from '../src/modules/staff/staff.service';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { PrismaService } from '../src/infra/db/prisma.service';
import { IdGenerator } from '../src/common/id.generator';
import { Clock } from '../src/common/clock';
import { AuthGuard } from '../src/common/guards/auth.guard';
import { PermissionsGuard } from '../src/common/guards/permissions.guard';
import { EnvelopeInterceptor } from '../src/common/envelope.interceptor';
import { GlobalExceptionFilter } from '../src/common/exception.filter';
import { TokenService } from '../src/modules/auth/token.service';

function createPayrollVaultMockDb() {
  const tenantAlpha = 'ten_pay_alpha';
  const tenantBeta = 'ten_pay_beta';

  const tenants = [
    {
      id: tenantAlpha,
      name: 'Sunrise Public School',
      slug: 'sunrise',
      board: 'CBSE',
      udiseCode: '0911001',
      address: { line1: 'Sector 12', city: 'Noida', state: 'UP', pincode: '201301' },
      phone: '+91-120-2233445',
      email: 'office@sunrise.edu',
      status: 'ACTIVE',
    },
    {
      id: tenantBeta,
      name: 'Horizon Academy',
      slug: 'horizon',
      board: 'CBSE',
      status: 'ACTIVE',
    },
  ];

  const staff = [
    {
      id: 'stf_t1',
      tenantId: tenantAlpha,
      userId: 'usr_t1',
      employeeCode: 'EMP-001',
      firstName: 'Asha',
      lastName: 'Verma',
      fullName: 'Asha Verma',
      designation: 'Senior Teacher',
      department: 'Mathematics',
      joiningDate: '2024-04-01',
      email: 'asha@sunrise.edu',
      phone: '9876543210',
      salaryGrade: '45000|18000|2500|5400|200',
      assignments: [],
      status: 'ACTIVE',
    },
    {
      id: 'stf_t2',
      tenantId: tenantAlpha,
      userId: 'usr_t2',
      employeeCode: 'EMP-002',
      firstName: 'Ramesh',
      lastName: 'Gupta',
      fullName: 'Ramesh Gupta',
      designation: 'Science Teacher',
      department: 'Science',
      joiningDate: '2024-04-01',
      email: 'ramesh@sunrise.edu',
      phone: '9876543211',
      salaryGrade: '30000|12000|0|3600|200',
      assignments: [],
      status: 'ACTIVE',
    },
    {
      id: 'stf_beta',
      tenantId: tenantBeta,
      userId: 'usr_beta',
      employeeCode: 'EMP-B01',
      firstName: 'Beta',
      lastName: 'Faculty',
      fullName: 'Beta Faculty',
      designation: 'Teacher',
      department: 'English',
      joiningDate: '2024-04-01',
      email: 'beta@horizon.edu',
      phone: '9876543299',
      salaryGrade: '35000',
      assignments: [],
      status: 'ACTIVE',
    },
  ];

  const users = [
    { id: 'usr_t1', tenantId: tenantAlpha, name: 'Asha Verma', roleKey: 'TEACHER', email: 'asha@sunrise.edu', linkedStaffId: 'stf_t1' },
    { id: 'usr_t2', tenantId: tenantAlpha, name: 'Ramesh Gupta', roleKey: 'TEACHER', email: 'ramesh@sunrise.edu', linkedStaffId: 'stf_t2' },
    { id: 'usr_p1', tenantId: tenantAlpha, name: 'Parent One', roleKey: 'PARENT', email: 'p1@sunrise.edu' },
    { id: 'usr_beta', tenantId: tenantBeta, name: 'Beta Faculty', roleKey: 'TEACHER', email: 'beta@horizon.edu', linkedStaffId: 'stf_beta' },
  ];

  const leaves: any[] = [
    {
      id: 'lev_unpaid_1',
      tenantId: tenantAlpha,
      staffId: 'stf_t1',
      type: 'UNPAID',
      fromDate: '2026-12-07',
      toDate: '2026-12-07',
      days: 1,
      halfDay: false,
      status: 'APPROVED',
    },
  ];

  const extendedProfiles = new Map<string, Record<string, any>>([
    [
      `${tenantAlpha}:stf_t1`,
      {
        panNumber: 'ABCDE1234F',
        bankName: 'SBI',
        bankAccountNumber: '98765432101234',
        uanNumber: '100123456789',
        salaryConfig: {
          templateId: 'stpl_1',
          templateName: 'Senior Teaching Faculty',
          payType: 'MONTHLY',
          effectiveFrom: '2024-04-01',
          baseAmount: 45000,
          basicPay: 45000,
          totalAllowances: 20500,
          totalDeductions: 5600,
          grossSalary: 65500,
          netSalary: 59900,
          components: [
            { id: 'cmp_hra', name: 'HRA', type: 'EARNING', calcType: 'PERCENT_OF_BASIC', value: 40, computedAmount: 18000 },
            { id: 'cmp_conv', name: 'Conveyance Allowance', type: 'EARNING', calcType: 'FIXED', value: 2500, computedAmount: 2500 },
            { id: 'cmp_pf', name: 'Provident Fund (EPF)', type: 'DEDUCTION', calcType: 'PERCENT_OF_BASIC', value: 12, computedAmount: 5400 },
            { id: 'cmp_pt', name: 'Professional Tax', type: 'DEDUCTION', calcType: 'FIXED', value: 200, computedAmount: 200 },
          ],
        },
      },
    ],
  ]);

  const payrollRuns: any[] = [
    {
      id: 'pay_t1_2026_11',
      tenant_id: tenantAlpha,
      staff_id: 'stf_t1',
      staff_name: 'Asha Verma',
      employee_code: 'EMP-001',
      department: 'Mathematics',
      month: '2026-11',
      working_days: 25,
      present_days: 24,
      leave_days: 1,
      lop_days: 1,
      basic_salary: 45000,
      allowances: 20500,
      gross_salary: 65500,
      deductions: 8000,
      net_salary: 57500,
      breakdown: {
        monthLabel: 'November 2026',
        monthWorkingDays: 25,
        holidayDays: 1,
        weeklyOffDays: 4,
        paidDays: 24,
        paidLeaveDays: 0,
        unpaidLeaveDays: 1,
        quotaExcessLopDays: 0,
        absentDays: 0,
        halfDays: 0,
        lateMarks: 1,
        latePenaltyDays: 0,
        fixedDeductions: 5380,
        lopDeduction: 2620,
        joiningDateProrated: false,
        leaveTemplateName: 'Full-Time Teaching Faculty',
        payType: 'MONTHLY',
        earnings: [
          { label: 'Basic Pay', amount: 45000 },
          { label: 'HRA', amount: 18000 },
          { label: 'Conveyance Allowance', amount: 2500 },
        ],
        deductions: [
          { label: 'Provident Fund (EPF)', amount: 5180 },
          { label: 'Professional Tax', amount: 200 },
          { label: 'LOP Deduction', amount: 2620 },
        ],
      },
      status: 'PAID',
      paid_at: new Date('2026-11-30T10:00:00Z'),
      created_at: new Date('2026-11-30T09:00:00Z'),
    },
    {
      id: 'pay_t1_2026_10',
      tenant_id: tenantAlpha,
      staff_id: 'stf_t1',
      staff_name: 'Asha Verma',
      employee_code: 'EMP-001',
      department: 'Mathematics',
      month: '2026-10',
      working_days: 26,
      present_days: 26,
      leave_days: 0,
      lop_days: 0,
      basic_salary: 45000,
      allowances: 20500,
      gross_salary: 65500,
      deductions: 5600,
      net_salary: 59900,
      breakdown: {
        monthWorkingDays: 26,
        paidDays: 26,
      },
      status: 'GENERATED',
      paid_at: null,
      created_at: new Date('2026-10-31T09:00:00Z'),
    },
    {
      id: 'pay_t1_2025_12',
      tenant_id: tenantAlpha,
      staff_id: 'stf_t1',
      staff_name: 'Asha Verma',
      employee_code: 'EMP-001',
      department: 'Mathematics',
      month: '2025-12',
      working_days: 26,
      present_days: 26,
      leave_days: 0,
      lop_days: 0,
      basic_salary: 40000,
      allowances: 15000,
      gross_salary: 55000,
      deductions: 5000,
      net_salary: 50000,
      breakdown: {
        monthLabel: 'December 2025',
      },
      status: 'PAID',
      paid_at: new Date('2025-12-31T10:00:00Z'),
      created_at: new Date('2025-12-31T09:00:00Z'),
    },
  ];

  const sequences = new Map<string, number>();

  const matchWhere = (row: any, where: any) => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date)) {
        if ('lte' in v && !(row[k] <= (v as any).lte)) return false;
        if ('gte' in v && !(row[k] >= (v as any).gte)) return false;
        if ('in' in v && Array.isArray((v as any).in)) {
          if (!(v as any).in.includes(row[k])) return false;
          continue;
        }
        continue;
      }
      if (row[k] !== v) return false;
    }
    return true;
  };

  const prisma: any = {
    tenant: {
      findFirst: vi.fn(async ({ where }: any) => tenants.find((t) => matchWhere(t, where)) || null),
      findMany: vi.fn(async ({ where }: any) => tenants.filter((t) => matchWhere(t, where))),
    },
    user: {
      findFirst: vi.fn(async ({ where }: any) => users.find((u) => matchWhere(u, where)) || null),
      findUnique: vi.fn(async ({ where }: any) => users.find((u) => matchWhere(u, where)) || null),
    },
    saasStaff: {
      findFirst: vi.fn(async ({ where }: any) => staff.find((s) => matchWhere(s, where)) || null),
      findMany: vi.fn(async ({ where }: any) => staff.filter((s) => matchWhere(s, where))),
    },
    saasLeave: {
      findMany: vi.fn(async ({ where }: any) => leaves.filter((l) => matchWhere(l, where))),
    },
    saasStaffAttendance: {
      findMany: vi.fn(async () => []),
    },
    calendarEvent: {
      findMany: vi.fn(async () => []),
    },
    classSection: {
      findMany: vi.fn(async () => []),
    },
    saasPayrollRun: undefined,
    $executeRawUnsafe: vi.fn(async () => 1),
    $queryRawUnsafe: vi.fn(async (sql: string, ...params: any[]) => {
      if (sql.includes('INSERT INTO saas_id_sequences')) {
        const key = params[0];
        const next = (sequences.get(key) || 0) + 1;
        sequences.set(key, next);
        return [{ last_val: next }];
      }

      if (sql.includes('SELECT data FROM saas_staff_extended_profiles WHERE staff_id = $1 AND tenant_id = $2')) {
        const [sid, tid] = params;
        const data = extendedProfiles.get(`${tid}:${sid}`);
        return data ? [{ data }] : [];
      }

      if (sql.includes('SELECT staff_id, data FROM saas_staff_extended_profiles WHERE tenant_id = $1')) {
        const [tid] = params;
        const out: any[] = [];
        for (const [k, v] of extendedProfiles.entries()) {
          if (k.startsWith(`${tid}:`)) {
            out.push({ staff_id: k.split(':')[1], data: v });
          }
        }
        return out;
      }

      if (sql.includes('FROM saas_staff_settings') || sql.includes('FROM saas_leave_templates') || sql.includes('FROM saas_tenant_preferences') || sql.includes('FROM saas_section_subject_mappings')) {
        return [];
      }

      if (sql.includes('INSERT INTO saas_payroll_runs')) {
        const [
          id,
          tenant_id,
          staff_id,
          staff_name,
          employee_code,
          department,
          month,
          working_days,
          present_days,
          leave_days,
          lop_days,
          basic_salary,
          allowances,
          gross_salary,
          deductions,
          net_salary,
          breakdownJson,
        ] = params;
        const breakdown = JSON.parse(breakdownJson);
        const existingIdx = payrollRuns.findIndex(
          (r) => r.tenant_id === tenant_id && r.staff_id === staff_id && r.month === month,
        );
        const rec = {
          id,
          tenant_id,
          staff_id,
          staff_name,
          employee_code,
          department,
          month,
          working_days,
          present_days,
          leave_days,
          lop_days,
          basic_salary,
          allowances,
          gross_salary,
          deductions,
          net_salary,
          breakdown,
          status: 'GENERATED',
          paid_at: null,
          created_at: new Date(),
        };
        if (existingIdx >= 0) {
          if (payrollRuns[existingIdx].status === 'PAID') return [];
          payrollRuns[existingIdx] = rec;
        } else {
          payrollRuns.push(rec);
        }
        return [rec];
      }

      if (sql.includes('SELECT * FROM saas_payroll_runs WHERE tenant_id = $1 AND staff_id = $2 ORDER BY month DESC')) {
        const [tid, sid] = params;
        return payrollRuns
          .filter((r) => r.tenant_id === tid && r.staff_id === sid)
          .sort((a, b) => b.month.localeCompare(a.month));
      }

      if (sql.includes('SELECT * FROM saas_payroll_runs WHERE id = $1 AND tenant_id = $2 AND staff_id = $3')) {
        const [pid, tid, sid] = params;
        return payrollRuns.filter((r) => r.id === pid && r.tenant_id === tid && r.staff_id === sid);
      }

      return [];
    }),
  };

  return { prisma, payrollRuns, tenantAlpha, tenantBeta };
}

describe('Staff Payroll Vault Filtering & Server-Side Payslip PDF', () => {
  let app: NestFastifyApplication;
  let db: ReturnType<typeof createPayrollVaultMockDb>;
  let staffService: StaffService;
  const tokenService = new TokenService();

  const tokenFor = (opts: { userId: string; tenantId: string; roleKey: string; linkedStaffId?: string | null }) =>
    tokenService.generateAccessToken({
      id: opts.userId,
      tenantId: opts.tenantId,
      schoolId: opts.tenantId,
      roleId: `rol_${opts.roleKey.toLowerCase()}`,
      roleKey: opts.roleKey,
      roleName: opts.roleKey,
      linkedStaffId: opts.linkedStaffId ?? null,
      permissions: [],
    });

  beforeEach(async () => {
    db = createPayrollVaultMockDb();
    const idGen = new IdGenerator();
    const clock = new Clock();
    const reflector = new Reflector();
    const docsService = new DocumentsService(db.prisma, idGen);
    Reflect.defineMetadata('design:paramtypes', [StaffService], StaffController);

    const moduleRef = await Test.createTestingModule({
      controllers: [StaffController],
      providers: [
        {
          provide: StaffService,
          useFactory: () => new StaffService(db.prisma, clock, idGen, undefined, docsService),
        },
        { provide: DocumentsService, useValue: docsService },
        { provide: PrismaService, useValue: db.prisma },
      ],
    }).compile();

    staffService = moduleRef.get(StaffService);
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalGuards(new AuthGuard(reflector), new PermissionsGuard(reflector));
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  it('persists monthLabel and itemized earnings/deductions (including LOP Deduction) during generatePayroll', async () => {
    const gen = await staffService.generatePayroll(db.tenantAlpha, {
      month: '2026-12',
      staffId: 'stf_t1',
    });

    expect(gen.generatedCount).toBe(1);
    const created = gen.items[0];
    expect(created.lopDays).toBe(1);
    expect(created.breakdown.monthLabel).toBe('December 2026');
    expect(created.breakdown.earnings).toEqual([
      { label: 'Basic Pay', amount: 45000 },
      { label: 'HRA', amount: 18000 },
      { label: 'Conveyance Allowance', amount: 2500 },
    ]);
    expect(created.breakdown.deductions.some((d: any) => d.label === 'LOP Deduction' && d.amount > 0)).toBe(true);
    expect(created.breakdown.deductions.some((d: any) => d.label === 'Provident Fund (EPF)')).toBe(true);
  });

  it('filters GET /staff/me/payslips by year and month, returns availableYears, formatted monthLabel, attendance, and breakdown', async () => {
    const t1Token = tokenFor({ userId: 'usr_t1', tenantId: db.tenantAlpha, roleKey: 'TEACHER', linkedStaffId: 'stf_t1' });
    const parentToken = tokenFor({ userId: 'usr_p1', tenantId: db.tenantAlpha, roleKey: 'PARENT' });

    // Parent blocked
    const parentRes = await app.inject({
      method: 'GET',
      url: '/api/v1/staff/me/payslips',
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(parentRes.statusCode).toBe(403);

    // Unfiltered -> returns all 3 slips, availableYears descending, 2026 YTD net paid
    const allRes = await app.inject({
      method: 'GET',
      url: '/api/v1/staff/me/payslips',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(allRes.statusCode).toBe(200);
    const allData = allRes.json().data;
    expect(allData.availableYears).toEqual(['2026', '2025']);
    expect(allData.selectedYear).toBeNull();
    expect(allData.selectedMonth).toBeNull();
    expect(allData.slipsCount).toBe(3);
    expect(allData.ytdNetPaid).toBe(57500 + 59900);
    expect(allData.filteredNetPaid).toBe(57500 + 59900 + 50000);
    // Legacy Oct 2026 row without breakdown.monthLabel still formats cleanly
    const octSlip = allData.items.find((s: any) => s.month === '2026-10');
    expect(octSlip.monthLabel).toBe('October 2026');
    expect(octSlip.payDate).toBe('');

    // Filter by year=2026 & numeric month=11
    const novRes = await app.inject({
      method: 'GET',
      url: '/api/v1/staff/me/payslips?year=2026&month=11',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(novRes.statusCode).toBe(200);
    const novData = novRes.json().data;
    expect(novData.selectedYear).toBe('2026');
    expect(novData.selectedMonth).toBe('2026-11');
    expect(novData.slipsCount).toBe(1);
    expect(novData.ytdNetPaid).toBe(57500 + 59900);
    expect(novData.filteredNetPaid).toBe(57500);

    const novSlip = novData.items[0];
    expect(novSlip.monthLabel).toBe('November 2026');
    expect(novSlip.payDate).toBe('2026-11-30');
    expect(novSlip.workingDays).toBe(25);
    expect(novSlip.presentDays).toBe(24);
    expect(novSlip.leaveDays).toBe(1);
    expect(novSlip.lopDays).toBe(1);
    expect(novSlip.earnings).toHaveLength(3);
    expect(novSlip.deductions.some((d: any) => d.label === 'LOP Deduction' && d.amount === 2620)).toBe(true);
    expect(novSlip.breakdown.leaveTemplateName).toBe('Full-Time Teaching Faculty');

    // Filter by month=YYYY-MM directly
    const dec2025Res = await app.inject({
      method: 'GET',
      url: '/api/v1/staff/me/payslips?month=2025-12',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(dec2025Res.statusCode).toBe(200);
    expect(dec2025Res.json().data.selectedYear).toBe('2025');
    expect(dec2025Res.json().data.ytdNetPaid).toBe(50000);
    expect(dec2025Res.json().data.slipsCount).toBe(1);

    // Invalid query params rejected with 422
    const badYear = await app.inject({
      method: 'GET',
      url: '/api/v1/staff/me/payslips?year=26',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(badYear.statusCode).toBe(422);

    const badMonth = await app.inject({
      method: 'GET',
      url: '/api/v1/staff/me/payslips?month=2026-13',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(badMonth.statusCode).toBe(422);
  });

  it('streams valid PDF for own payslip and blocks cross-staff, cross-tenant, and portal IDOR access', async () => {
    const t1Token = tokenFor({ userId: 'usr_t1', tenantId: db.tenantAlpha, roleKey: 'TEACHER', linkedStaffId: 'stf_t1' });
    const t2Token = tokenFor({ userId: 'usr_t2', tenantId: db.tenantAlpha, roleKey: 'TEACHER', linkedStaffId: 'stf_t2' });
    const betaToken = tokenFor({ userId: 'usr_beta', tenantId: db.tenantBeta, roleKey: 'TEACHER', linkedStaffId: 'stf_beta' });
    const parentToken = tokenFor({ userId: 'usr_p1', tenantId: db.tenantAlpha, roleKey: 'PARENT' });

    // Teacher 1 downloads own payslip PDF (also proves route does NOT collide with /staff/:staffId)
    const pdfRes = await app.inject({
      method: 'GET',
      url: '/api/v1/staff/me/payslips/pay_t1_2026_11/pdf',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(pdfRes.statusCode).toBe(200);
    expect(pdfRes.headers['content-type']).toBe('application/pdf');
    expect(pdfRes.headers['x-content-type-options']).toBe('nosniff');
    expect(pdfRes.headers['content-disposition']).toBe('attachment; filename="Payslip_EMP-001_2026-11.pdf"');
    expect(pdfRes.rawPayload.toString('utf8', 0, 5)).toBe('%PDF-');
    expect(pdfRes.rawPayload.length).toBeGreaterThan(1000);

    // Cross-staff IDOR: Teacher 2 in same school gets 404 NOT_FOUND
    const crossStaffRes = await app.inject({
      method: 'GET',
      url: '/api/v1/staff/me/payslips/pay_t1_2026_11/pdf',
      headers: { authorization: `Bearer ${t2Token}` },
    });
    expect(crossStaffRes.statusCode).toBe(404);

    // Cross-tenant IDOR: Beta school teacher gets 404 NOT_FOUND
    const crossTenantRes = await app.inject({
      method: 'GET',
      url: '/api/v1/staff/me/payslips/pay_t1_2026_11/pdf',
      headers: { authorization: `Bearer ${betaToken}` },
    });
    expect(crossTenantRes.statusCode).toBe(404);

    // Missing payroll ID gets 404
    const missingRes = await app.inject({
      method: 'GET',
      url: '/api/v1/staff/me/payslips/pay_nonexistent/pdf',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(missingRes.statusCode).toBe(404);

    // Parent gets 403 FORBIDDEN
    const parentRes = await app.inject({
      method: 'GET',
      url: '/api/v1/staff/me/payslips/pay_t1_2026_11/pdf',
      headers: { authorization: `Bearer ${parentToken}` },
    });
    expect(parentRes.statusCode).toBe(403);
  });
});
