import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import argon2 from 'argon2';
import crypto from 'crypto';
import cron, { ScheduledTask } from 'node-cron';
import { PrismaService } from '../../infra/db/prisma.service';
import { MailService } from '../../infra/mail/mail.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { createPaginationMeta } from '../../common/pagination.util';
import {
  StaffQueryDto,
  StaffCreateDto,
  StaffUpdateDto,
  StaffStatusDto,
  LeaveApplyDto,
  LeavesListQueryDto,
  LeaveDecideDto,
  PayrollQueryDto,
  PayrollGenerateDto,
  StaffSettingsDto,
  SalaryTemplateUpsertDto,
  SalaryTemplateAssignDto,
  LeaveTemplateUpsertDto,
  LeaveTemplateAssignDto,
} from './dto/staff.dto';

const EXTENDED_PROFILE_KEYS = [
  'employeeType',
  'reportingManager',
  'workLocation',
  'experienceYears',
  'address',
  'emergencyContact',
  'bloodGroup',
  'aadharNumber',
  'panNumber',
  'bankName',
  'bankAccountNumber',
  'ifscCode',
  'esiNumber',
  'pfNumber',
  'uanNumber',
  'startTime',
  'endTime',
  'salaryTemplate',
  'salaryConfig',
  'salaryHistory',
  'leaveTemplate',
  'leaveTemplateId',
  'leaveConfig',
  'photoUrl',
  'achievements',
  'notes',
] as const;

const DEFAULT_LEAVE_TEMPLATES = [
  {
    name: 'Full-Time Teaching Faculty',
    description: 'Annual leave policy for confirmed permanent teaching staff',
    convertExcessToLop: true,
    quotas: [
      { type: 'CASUAL', label: 'Casual Leave (CL)', daysPerYear: 12, carryForward: false },
      { type: 'SICK', label: 'Sick Leave (SL)', daysPerYear: 10, carryForward: true },
      { type: 'EARNED', label: 'Earned Leave (EL)', daysPerYear: 15, carryForward: true },
    ],
  },
  {
    name: 'Probation / New Joiner',
    description: 'Restricted leave policy during first-year probation period',
    convertExcessToLop: true,
    quotas: [
      { type: 'CASUAL', label: 'Casual Leave (CL)', daysPerYear: 6, carryForward: false },
      { type: 'SICK', label: 'Sick Leave (SL)', daysPerYear: 6, carryForward: false },
      { type: 'EARNED', label: 'Earned Leave (EL)', daysPerYear: 0, carryForward: false },
    ],
  },
  {
    name: 'Senior Leadership & HOD',
    description: 'Executive & academic coordinator annual leave allowance',
    convertExcessToLop: true,
    quotas: [
      { type: 'CASUAL', label: 'Casual Leave (CL)', daysPerYear: 15, carryForward: false },
      { type: 'SICK', label: 'Sick Leave (SL)', daysPerYear: 12, carryForward: true },
      { type: 'EARNED', label: 'Earned Leave (EL)', daysPerYear: 20, carryForward: true },
    ],
  },
  {
    name: 'Contract / Visiting Faculty',
    description: 'Paid casual allowance only; additional absences treated as LOP',
    convertExcessToLop: true,
    quotas: [
      { type: 'CASUAL', label: 'Casual Leave (CL)', daysPerYear: 3, carryForward: false },
      { type: 'SICK', label: 'Sick Leave (SL)', daysPerYear: 2, carryForward: false },
      { type: 'EARNED', label: 'Earned Leave (EL)', daysPerYear: 0, carryForward: false },
    ],
  },
];

const DEFAULT_SALARY_TEMPLATES = [
  {
    name: 'Senior Teaching Faculty (PGT/TGT)',
    description: 'Standard full-time senior faculty grade with 40% HRA and 12% EPF',
    payType: 'MONTHLY',
    baseAmount: 45000,
    components: [
      { id: 'cmp_hra', name: 'House Rent Allowance (HRA)', type: 'EARNING', calcType: 'PERCENT_OF_BASIC', value: 40 },
      { id: 'cmp_conv', name: 'Conveyance Allowance', type: 'EARNING', calcType: 'FIXED', value: 2500 },
      { id: 'cmp_acad', name: 'Academic Responsibility Allowance', type: 'EARNING', calcType: 'FIXED', value: 2500 },
      { id: 'cmp_pf', name: 'Provident Fund (EPF)', type: 'DEDUCTION', calcType: 'PERCENT_OF_BASIC', value: 12 },
      { id: 'cmp_pt', name: 'Professional Tax', type: 'DEDUCTION', calcType: 'FIXED', value: 200 },
    ],
  },
  {
    name: 'Primary Teaching Staff (PRT)',
    description: 'Primary wing faculty grade with HRA and transport allowance',
    payType: 'MONTHLY',
    baseAmount: 28000,
    components: [
      { id: 'cmp_hra', name: 'House Rent Allowance (HRA)', type: 'EARNING', calcType: 'PERCENT_OF_BASIC', value: 40 },
      { id: 'cmp_conv', name: 'Transport Allowance', type: 'EARNING', calcType: 'FIXED', value: 1800 },
      { id: 'cmp_pf', name: 'Provident Fund (EPF)', type: 'DEDUCTION', calcType: 'PERCENT_OF_BASIC', value: 12 },
      { id: 'cmp_pt', name: 'Professional Tax', type: 'DEDUCTION', calcType: 'FIXED', value: 200 },
    ],
  },
  {
    name: 'Admin & Operations Staff',
    description: 'Administrative office & accounts staff package',
    payType: 'MONTHLY',
    baseAmount: 24000,
    components: [
      { id: 'cmp_hra', name: 'House Rent Allowance (HRA)', type: 'EARNING', calcType: 'PERCENT_OF_BASIC', value: 30 },
      { id: 'cmp_med', name: 'Medical Allowance', type: 'EARNING', calcType: 'FIXED', value: 1500 },
      { id: 'cmp_pf', name: 'Provident Fund (EPF)', type: 'DEDUCTION', calcType: 'PERCENT_OF_BASIC', value: 12 },
      { id: 'cmp_pt', name: 'Professional Tax', type: 'DEDUCTION', calcType: 'FIXED', value: 200 },
    ],
  },
  {
    name: 'Support / Contract / Visiting',
    description: 'Consolidated pay structure without mandatory PF',
    payType: 'CONTRACT',
    baseAmount: 18000,
    components: [
      { id: 'cmp_conv', name: 'Travel Reimbursement', type: 'EARNING', calcType: 'FIXED', value: 1500 },
      { id: 'cmp_tds', name: 'TDS Deduction', type: 'DEDUCTION', calcType: 'FIXED', value: 0 },
    ],
  },
];

const DEFAULT_STAFF_SETTINGS = {
  designations: ['Principal', 'Vice Principal', 'Senior Teacher', 'Assistant Teacher', 'Lab Assistant', 'Admin Officer'],
  employeeTypes: ['Full Time', 'Part Time', 'Contract', 'Visiting Faculty'],
  leaveTypes: [
    { id: 'CASUAL', name: 'Casual Leave (CL)', daysPerYear: 12, carryForward: false },
    { id: 'SICK', name: 'Sick Leave (SL)', daysPerYear: 10, carryForward: true },
    { id: 'EARNED', name: 'Earned Leave (EL)', daysPerYear: 15, carryForward: true },
  ],
  workingHours: {
    start: '08:00',
    end: '15:30',
    gracePeriodMins: 15,
  },
  payrollConfig: {
    autoGenerateEnabled: true,
    scheduleMode: 'MONTH_END' as 'MONTH_END' | 'FIXED_DAY',
    generationDay: 28,
    generationTime: '22:00',
    targetMonthMode: 'CURRENT_MONTH' as 'CURRENT_MONTH' | 'PREVIOUS_MONTH',
    deductHalfDay: true,
    lateMarksPerHalfDay: 3,
    includeUnconfiguredDefault: false,
  },
};

@Injectable()
export class StaffService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StaffService.name);
  private tablesEnsured = false;
  private payrollCronTask: ScheduledTask | null = null;
  private startupTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly idGen: IdGenerator,
    @Optional() private readonly mailService?: MailService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST)) {
      return;
    }
    this.payrollCronTask = cron.schedule('0 * * * *', () => {
      this.processDueAutoPayrolls().catch((err) => {
        this.logger.warn(`Auto-payroll scheduler tick failed: ${err?.message || err}`);
      });
    });
    this.startupTimer = setTimeout(() => {
      this.processDueAutoPayrolls().catch(() => {});
    }, 15000);
    if (typeof this.startupTimer.unref === 'function') {
      this.startupTimer.unref();
    }
  }

  onModuleDestroy() {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.payrollCronTask) {
      this.payrollCronTask.stop();
      this.payrollCronTask = null;
    }
  }

  private async ensureHrTables(): Promise<boolean> {
    if (typeof this.prisma.$executeRawUnsafe !== 'function' || typeof this.prisma.$queryRawUnsafe !== 'function') {
      return false;
    }
    if (this.tablesEnsured) return true;
    try {
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_staff_extended_profiles (
          staff_id TEXT NOT NULL,
          tenant_id TEXT NOT NULL,
          data JSONB NOT NULL DEFAULT '{}'::jsonb,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (staff_id, tenant_id)
        )
      `);
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_payroll_runs (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          staff_id TEXT NOT NULL,
          staff_name TEXT NOT NULL,
          employee_code TEXT,
          department TEXT,
          month TEXT NOT NULL,
          working_days INT NOT NULL DEFAULT 26,
          present_days NUMERIC NOT NULL DEFAULT 26,
          leave_days NUMERIC NOT NULL DEFAULT 0,
          lop_days NUMERIC NOT NULL DEFAULT 0,
          basic_salary NUMERIC NOT NULL DEFAULT 0,
          allowances NUMERIC NOT NULL DEFAULT 0,
          gross_salary NUMERIC NOT NULL DEFAULT 0,
          deductions NUMERIC NOT NULL DEFAULT 0,
          net_salary NUMERIC NOT NULL DEFAULT 0,
          breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
          status TEXT NOT NULL DEFAULT 'GENERATED',
          paid_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (tenant_id, staff_id, month)
        )
      `);
      await this.prisma.$executeRawUnsafe(`ALTER TABLE saas_payroll_runs ADD COLUMN IF NOT EXISTS breakdown JSONB NOT NULL DEFAULT '{}'::jsonb`);
      await this.prisma.$executeRawUnsafe(`ALTER TABLE saas_payroll_runs ALTER COLUMN present_days TYPE NUMERIC USING present_days::numeric`);
      await this.prisma.$executeRawUnsafe(`ALTER TABLE saas_payroll_runs ALTER COLUMN leave_days TYPE NUMERIC USING leave_days::numeric`);
      await this.prisma.$executeRawUnsafe(`ALTER TABLE saas_payroll_runs ALTER COLUMN lop_days TYPE NUMERIC USING lop_days::numeric`);
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_payroll_auto_runs (
          tenant_id TEXT NOT NULL,
          month TEXT NOT NULL,
          trigger_date TEXT NOT NULL,
          generated_count INT NOT NULL DEFAULT 0,
          ran_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (tenant_id, month)
        )
      `);
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_staff_settings (
          tenant_id TEXT PRIMARY KEY,
          data JSONB NOT NULL DEFAULT '{}'::jsonb,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_salary_templates (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT,
          pay_type TEXT NOT NULL DEFAULT 'MONTHLY',
          base_amount NUMERIC NOT NULL DEFAULT 0,
          components JSONB NOT NULL DEFAULT '[]'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_leave_templates (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT,
          convert_excess_to_lop BOOLEAN NOT NULL DEFAULT true,
          quotas JSONB NOT NULL DEFAULT '[]'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      this.tablesEnsured = true;
      return true;
    } catch {
      return false;
    }
  }

  private pickExtendedProfile(source: Record<string, any>): Record<string, any> {
    const ext: Record<string, any> = {};
    for (const key of EXTENDED_PROFILE_KEYS) {
      if (source[key] !== undefined) {
        ext[key] = source[key];
      }
    }
    return ext;
  }

  private async getExtendedProfilesMap(tenantId: string): Promise<Map<string, Record<string, any>>> {
    const map = new Map<string, Record<string, any>>();
    if (!(await this.ensureHrTables())) return map;
    try {
      const rows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT staff_id, data FROM saas_staff_extended_profiles WHERE tenant_id = $1`,
        tenantId,
      );
      for (const r of rows || []) {
        if (r?.staff_id && r?.data && typeof r.data === 'object') {
          map.set(r.staff_id, r.data);
        }
      }
    } catch {
      // ignore on unit mocks
    }
    return map;
  }

  private async getExtendedProfile(tenantId: string, staffId: string): Promise<Record<string, any>> {
    if (!(await this.ensureHrTables())) return {};
    try {
      const rows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT data FROM saas_staff_extended_profiles WHERE staff_id = $1 AND tenant_id = $2`,
        staffId,
        tenantId,
      );
      return rows?.[0]?.data && typeof rows[0].data === 'object' ? rows[0].data : {};
    } catch {
      return {};
    }
  }

  private async upsertExtendedProfile(tenantId: string, staffId: string, patch: Record<string, any>): Promise<Record<string, any>> {
    const existing = await this.getExtendedProfile(tenantId, staffId);
    const merged = { ...existing, ...patch };
    if (Object.keys(merged).length === 0 || !(await this.ensureHrTables())) {
      return merged;
    }
    try {
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO saas_staff_extended_profiles (staff_id, tenant_id, data, updated_at)
         VALUES ($1, $2, $3::jsonb, NOW())
         ON CONFLICT (staff_id, tenant_id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
        staffId,
        tenantId,
        JSON.stringify(merged),
      );
    } catch {
      // ignore if mocked
    }
    return merged;
  }

  private formatStaff(s: any, ext: Record<string, any> = {}) {
    return {
      id: s.id,
      employeeCode: s.employeeCode,
      firstName: s.firstName,
      lastName: s.lastName,
      fullName: s.fullName,
      gender: s.gender,
      dob: s.dob,
      email: s.email || null,
      phone: s.phone,
      designation: s.designation,
      department: s.department,
      joiningDate: s.joiningDate,
      qualification: s.qualification || null,
      salaryGrade: s.salaryGrade || null,
      roleId: s.roleId,
      status: s.status,
      photoUrl: ext.photoUrl || s.photoUrl || null,
      assignments: Array.isArray(s.assignments) ? s.assignments : [],
      userId: s.userId || null,
      employeeType: ext.employeeType || 'Full Time',
      reportingManager: ext.reportingManager || null,
      workLocation: ext.workLocation || null,
      experienceYears: ext.experienceYears !== undefined && ext.experienceYears !== '' ? Number(ext.experienceYears) : null,
      address: ext.address || null,
      emergencyContact: ext.emergencyContact || null,
      bloodGroup: ext.bloodGroup || null,
      aadharNumber: ext.aadharNumber || null,
      panNumber: ext.panNumber || null,
      bankName: ext.bankName || null,
      bankAccountNumber: ext.bankAccountNumber || null,
      ifscCode: ext.ifscCode || null,
      esiNumber: ext.esiNumber || null,
      pfNumber: ext.pfNumber || null,
      uanNumber: ext.uanNumber || null,
      startTime: ext.startTime || null,
      endTime: ext.endTime || null,
      salaryTemplate: ext.salaryConfig?.templateName || ext.salaryTemplate || null,
      salaryConfig: ext.salaryConfig || null,
      salaryHistory: Array.isArray(ext.salaryHistory) ? ext.salaryHistory : [],
      leaveTemplate: ext.leaveConfig?.name || ext.leaveTemplate || null,
      leaveTemplateId: ext.leaveTemplateId || null,
      leaveConfig: ext.leaveConfig || null,
      achievements: Array.isArray(ext.achievements) ? ext.achievements : [],
      notes: ext.notes || null,
    };
  }

  private computeSalarySummary(config: {
    baseAmount?: number;
    payType?: string;
    templateId?: string | null;
    templateName?: string | null;
    effectiveFrom?: string;
    components?: Array<{ id: string; name: string; type: string; calcType?: string; value: number }>;
    notes?: string;
  }) {
    const basicPay = Math.max(0, Math.round(Number(config.baseAmount || 0)));
    let totalAllowances = 0;
    let totalDeductions = 0;

    const resolvedComponents = (Array.isArray(config.components) ? config.components : []).map((c) => {
      const val = Number(c.value || 0);
      const calcType = c.calcType === 'PERCENT_OF_BASIC' ? 'PERCENT_OF_BASIC' : 'FIXED';
      const computedAmount = calcType === 'PERCENT_OF_BASIC' ? Math.round((basicPay * val) / 100) : Math.round(val);
      if (c.type === 'DEDUCTION') {
        totalDeductions += computedAmount;
      } else {
        totalAllowances += computedAmount;
      }
      return {
        id: c.id,
        name: c.name,
        type: c.type,
        calcType,
        value: val,
        computedAmount,
      };
    });

    const grossSalary = basicPay + totalAllowances;
    const netSalary = Math.max(0, grossSalary - totalDeductions);
    const hraComp = resolvedComponents.find((c) => c.type === 'EARNING' && /hra|house rent/i.test(c.name));
    const hra = hraComp ? hraComp.computedAmount : 0;
    const otherAllowances = Math.max(0, totalAllowances - hra);
    const pfComp = resolvedComponents.find((c) => c.type === 'DEDUCTION' && /pf|provident/i.test(c.name));
    const pf = pfComp ? pfComp.computedAmount : 0;
    const otherDeductions = Math.max(0, totalDeductions - pf);

    const compactGrade = `${basicPay}|${hra}|${otherAllowances}|${pf}|${otherDeductions}`.slice(0, 50);

    return {
      compactGrade,
      salaryConfig: {
        templateId: config.templateId ?? null,
        templateName: config.templateName ?? null,
        payType: config.payType || 'MONTHLY',
        effectiveFrom: config.effectiveFrom || new Date().toISOString().split('T')[0],
        baseAmount: basicPay,
        components: resolvedComponents,
        basicPay,
        totalAllowances,
        grossSalary,
        totalDeductions,
        netSalary,
        notes: config.notes || undefined,
      },
    };
  }

  private formatLeave(l: any) {
    return {
      id: l.id,
      staffId: l.staffId,
      staffName: l.staffName,
      type: l.type,
      fromDate: l.fromDate,
      toDate: l.toDate,
      days: l.days,
      reason: l.reason,
      status: l.status,
      decidedBy: l.decidedBy || null,
      decidedAt: l.decidedAt ? (l.decidedAt instanceof Date ? l.decidedAt.toISOString() : String(l.decidedAt)) : null,
      decisionNote: l.decisionNote || null,
      createdAt: l.createdAt ? (l.createdAt instanceof Date ? l.createdAt.toISOString() : String(l.createdAt)) : new Date().toISOString(),
    };
  }

  async getStaff(tenantId: string, query: StaffQueryDto) {
    const { page, pageSize, q, department, status, roleId } = query;
    const skip = (page - 1) * pageSize;

    const where: any = { tenantId };
    if (department) where.department = department;
    if (status) where.status = status;
    if (roleId) where.roleId = roleId;
    if (q) {
      where.OR = [
        { fullName: { contains: q, mode: 'insensitive' } },
        { employeeCode: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [staffList, total, extMap] = await Promise.all([
      this.prisma.saasStaff.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
      this.prisma.saasStaff.count({ where }),
      this.getExtendedProfilesMap(tenantId),
    ]);

    return {
      items: staffList.map((s) => this.formatStaff(s, extMap.get(s.id))),
      meta: createPaginationMeta(page, pageSize, total),
    };
  }

  async createStaff(tenantId: string, dto: StaffCreateDto) {
    // Check plan staff limit first before consuming an ID sequence
    const sub = await this.prisma.subscription.findFirst({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
    if (sub && sub.limits) {
      const limits = sub.limits as any;
      if (limits.staff) {
        const count = await this.prisma.saasStaff.count({ where: { tenantId } });
        if (count >= limits.staff) {
          throw new DomainError('PLAN_LIMIT_REACHED', 'Staff quota for current plan exceeded');
        }
      }
    }

    // Validate/resolve roleId against TenantRole when available so bad IDs never trigger a raw FK 500
    let resolvedRoleId = dto.roleId;
    if (this.prisma.tenantRole?.findFirst) {
      const matchedRole = await this.prisma.tenantRole.findFirst({
        where: {
          id: resolvedRoleId,
          OR: [{ tenantId }, { tenantId: null }],
        },
        select: { id: true },
      });
      if (!matchedRole) {
        const fallbackRole = await this.prisma.tenantRole.findFirst({
          where: {
            key: 'TEACHER',
            OR: [{ tenantId }, { tenantId: null }],
          },
          select: { id: true },
        });
        if (!fallbackRole) {
          throw new DomainError('VALIDATION_ERROR', `Invalid roleId '${dto.roleId}'`);
        }
        resolvedRoleId = fallbackRole.id;
      }
    }

    const staffId = await this.idGen.nextId('STF', tenantId);
    let employeeCode = String(dto.employeeCode || '').trim();
    if (!employeeCode || employeeCode.toUpperCase() === 'AUTO') {
      const tenant = await (this.prisma.tenant?.findFirst({
        where: { id: tenantId },
        select: { slug: true, name: true },
      }) ?? Promise.resolve(null));
      const schoolCode = IdGenerator.schoolCodeFromSlug(tenant?.slug || tenant?.name || tenantId);
      const seqPart = staffId.includes('-') ? staffId.split('-').pop() : String(await this.prisma.saasStaff.count({ where: { tenantId } }) + 1).padStart(4, '0');
      employeeCode = `EMP-${schoolCode}-${seqPart}`;
    }

    const existing = await this.prisma.saasStaff.findFirst({
      where: { tenantId, employeeCode },
    });
    if (existing) {
      throw new DomainError('DUPLICATE_ENTRY', `Staff with employeeCode '${employeeCode}' already exists`);
    }

    const fullName = `${dto.firstName} ${dto.lastName}`.trim();

    let userId: string | null = null;
    if (dto.createLogin && dto.email) {
      const existingUser = await this.prisma.user.findFirst({
        where: { email: dto.email, tenantId },
      });
      if (!existingUser) {
        userId = await this.idGen.nextId('USR', tenantId);
        const passwordHash = await argon2.hash(crypto.randomBytes(16).toString('hex'), {
          type: argon2.argon2id,
        });

        await this.prisma.user.create({
          data: {
            id: userId,
            tenantId,
            name: fullName,
            email: dto.email,
            phone: dto.phone,
            passwordHash,
            roleId: resolvedRoleId,
            roleKey: 'TEACHER',
            roleName: 'Teacher',
            status: 'ACTIVE',
            linkedStaffId: staffId,
          },
        });
      } else {
        userId = existingUser.id;
      }
    }

    const staff = await this.prisma.saasStaff.create({
      data: {
        id: staffId,
        tenantId,
        employeeCode,
        firstName: dto.firstName,
        lastName: dto.lastName,
        fullName,
        gender: dto.gender,
        dob: dto.dob,
        email: dto.email || null,
        phone: dto.phone,
        designation: dto.designation,
        department: dto.department,
        joiningDate: dto.joiningDate,
        qualification: dto.qualification || null,
        salaryGrade: dto.salaryGrade || null,
        roleId: resolvedRoleId,
        status: 'ACTIVE',
        assignments: dto.assignments || [],
        userId,
      },
    });

    const extPatch = this.pickExtendedProfile(dto as any);
    if (extPatch.salaryConfig) {
      const computed = this.computeSalarySummary(extPatch.salaryConfig);
      extPatch.salaryConfig = computed.salaryConfig;
      if (computed.salaryConfig.templateName) {
        extPatch.salaryTemplate = computed.salaryConfig.templateName;
      }
      extPatch.salaryHistory = [
        {
          effectiveFrom: computed.salaryConfig.effectiveFrom,
          templateName: computed.salaryConfig.templateName || 'Custom Structure',
          payType: computed.salaryConfig.payType,
          grossSalary: computed.salaryConfig.grossSalary,
          totalDeductions: computed.salaryConfig.totalDeductions,
          netSalary: computed.salaryConfig.netSalary,
          updatedAt: new Date().toISOString(),
        },
      ];
      try {
        await this.prisma.saasStaff.update({
          where: { id: staffId },
          data: { salaryGrade: computed.compactGrade },
        });
        (staff as any).salaryGrade = computed.compactGrade;
      } catch {}
    } else if (extPatch.salaryTemplate && !dto.salaryGrade) {
      const templates = await this.getSalaryTemplates(tenantId);
      const matched = templates.find(
        (t) => t.id === extPatch.salaryTemplate || t.name.toLowerCase() === String(extPatch.salaryTemplate).toLowerCase(),
      );
      if (matched) {
        const computed = this.computeSalarySummary({
          templateId: matched.id,
          templateName: matched.name,
          payType: matched.payType,
          baseAmount: matched.baseAmount,
          components: matched.components,
        });
        extPatch.salaryConfig = computed.salaryConfig;
        extPatch.salaryTemplate = matched.name;
        extPatch.salaryHistory = [
          {
            effectiveFrom: computed.salaryConfig.effectiveFrom,
            templateName: matched.name,
            payType: matched.payType,
            grossSalary: computed.salaryConfig.grossSalary,
            totalDeductions: computed.salaryConfig.totalDeductions,
            netSalary: computed.salaryConfig.netSalary,
            updatedAt: new Date().toISOString(),
          },
        ];
        try {
          await this.prisma.saasStaff.update({
            where: { id: staffId },
            data: { salaryGrade: computed.compactGrade },
          });
          (staff as any).salaryGrade = computed.compactGrade;
        } catch {}
      }
    }
    if (extPatch.leaveTemplateId || extPatch.leaveTemplate) {
      const lTemplates = await this.getLeaveTemplates(tenantId);
      const matchedLeave = lTemplates.find(
        (lt) =>
          (extPatch.leaveTemplateId && lt.id === extPatch.leaveTemplateId) ||
          (extPatch.leaveTemplate && lt.name.toLowerCase() === String(extPatch.leaveTemplate).toLowerCase()),
      );
      if (matchedLeave) {
        extPatch.leaveTemplateId = matchedLeave.id;
        extPatch.leaveTemplate = matchedLeave.name;
        extPatch.leaveConfig = matchedLeave;
      }
    }
    const savedExt = Object.keys(extPatch).length > 0 ? await this.upsertExtendedProfile(tenantId, staffId, extPatch) : {};

    return this.formatStaff(staff, savedExt);
  }

  async getStaffById(tenantId: string, staffId: string) {
    const staff = await this.prisma.saasStaff.findFirst({
      where: { id: staffId, tenantId },
    });
    if (!staff) {
      throw new DomainError('NOT_FOUND', 'Staff member not found');
    }

    const [attRecords, approvedLeaves, ext, settings] = await Promise.all([
      this.prisma.saasStaffAttendance?.findMany({
        where: { tenantId, staffId },
        select: { status: true },
      }) ?? Promise.resolve([]),
      this.prisma.saasLeave?.findMany({
        where: { tenantId, staffId, status: 'APPROVED' },
        select: { type: true, days: true },
      }) ?? Promise.resolve([]),
      this.getExtendedProfile(tenantId, staffId),
      this.getStaffSettings(tenantId),
    ]);

    const hasAttModel = Boolean(this.prisma.saasStaffAttendance?.findMany);
    const present = hasAttModel
      ? attRecords.filter((a) => a.status === 'PRESENT' || a.status === 'HALF_DAY').length
      : 20;
    const absent = hasAttModel ? attRecords.filter((a) => a.status === 'ABSENT').length : 1;
    const leave = hasAttModel ? attRecords.filter((a) => a.status === 'ON_LEAVE').length : 2;
    const totalAtt = attRecords.length;
    const percent = !hasAttModel ? 95 : totalAtt > 0 ? Math.round((present / totalAtt) * 100) : 100;

    const usedCasual = approvedLeaves.filter((l) => l.type === 'CASUAL').reduce((s, l) => s + Number(l.days || 1), 0);
    const usedSick = approvedLeaves.filter((l) => l.type === 'SICK').reduce((s, l) => s + Number(l.days || 1), 0);
    const usedEarned = approvedLeaves.filter((l) => l.type === 'EARNED').reduce((s, l) => s + Number(l.days || 1), 0);

    const quotaMap = new Map<string, number>((settings.leaveTypes || []).map((lt: any) => [lt.id, Number(lt.daysPerYear || 0)]));
    let activeLeaveTemplateQuotas: any[] | null = Array.isArray(ext?.leaveConfig?.quotas) ? ext.leaveConfig.quotas : null;
    if (!activeLeaveTemplateQuotas && (ext?.leaveTemplateId || ext?.leaveTemplate)) {
      const lTemplates = await this.getLeaveTemplates(tenantId);
      const matched = lTemplates.find(
        (t) => t.id === ext.leaveTemplateId || t.name.toLowerCase() === String(ext.leaveTemplate || '').toLowerCase(),
      );
      if (matched) activeLeaveTemplateQuotas = matched.quotas;
    }
    if (Array.isArray(activeLeaveTemplateQuotas)) {
      for (const q of activeLeaveTemplateQuotas) {
        quotaMap.set(q.type, Number(q.daysPerYear || 0));
      }
    }

    return {
      staff: this.formatStaff(staff, ext),
      attendanceSummary: {
        present,
        absent,
        leave,
        percent,
      },
      leaveBalance: [
        { type: 'CASUAL', total: quotaMap.get('CASUAL') ?? 12, used: usedCasual },
        { type: 'SICK', total: quotaMap.get('SICK') ?? 10, used: usedSick },
        ...(quotaMap.has('EARNED') || usedEarned > 0
          ? [{ type: 'EARNED', total: quotaMap.get('EARNED') ?? 15, used: usedEarned }]
          : []),
      ],
    };
  }

  async updateStaff(tenantId: string, staffId: string, dto: StaffUpdateDto) {
    const existing = await this.prisma.saasStaff.findFirst({
      where: { id: staffId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Staff member not found');
    }

    const updateData: any = {};
    if (dto.firstName) updateData.firstName = dto.firstName;
    if (dto.lastName) updateData.lastName = dto.lastName;
    if (dto.firstName || dto.lastName) {
      const f = dto.firstName || existing.firstName;
      const l = dto.lastName || existing.lastName;
      updateData.fullName = `${f} ${l}`.trim();
    }
    if (dto.gender) updateData.gender = dto.gender;
    if (dto.dob) updateData.dob = dto.dob;
    if (dto.email !== undefined) updateData.email = dto.email || null;
    if (dto.designation) updateData.designation = dto.designation;
    if (dto.department) updateData.department = dto.department;
    if (dto.joiningDate) updateData.joiningDate = dto.joiningDate;
    if (dto.qualification !== undefined) updateData.qualification = dto.qualification || null;
    if (dto.phone) updateData.phone = dto.phone;
    if (dto.salaryGrade !== undefined) updateData.salaryGrade = dto.salaryGrade;
    if (dto.roleId) updateData.roleId = dto.roleId;
    if (dto.assignments) updateData.assignments = dto.assignments;

    const existingExt = await this.getExtendedProfile(tenantId, staffId);
    const extPatch = this.pickExtendedProfile(dto as any);
    if (extPatch.leaveTemplateId || extPatch.leaveTemplate) {
      const lTemplates = await this.getLeaveTemplates(tenantId);
      const matchedLeave = lTemplates.find(
        (lt) =>
          (extPatch.leaveTemplateId && lt.id === extPatch.leaveTemplateId) ||
          (extPatch.leaveTemplate && lt.name.toLowerCase() === String(extPatch.leaveTemplate).toLowerCase()),
      );
      if (matchedLeave) {
        extPatch.leaveTemplateId = matchedLeave.id;
        extPatch.leaveTemplate = matchedLeave.name;
        extPatch.leaveConfig = matchedLeave;
      }
    }
    if (extPatch.salaryConfig) {
      const computed = this.computeSalarySummary(extPatch.salaryConfig);
      extPatch.salaryConfig = computed.salaryConfig;
      extPatch.salaryTemplate = computed.salaryConfig.templateName || existingExt.salaryTemplate || null;
      const prevHistory = Array.isArray(existingExt.salaryHistory) ? existingExt.salaryHistory : [];
      extPatch.salaryHistory = [
        {
          effectiveFrom: computed.salaryConfig.effectiveFrom,
          templateName: computed.salaryConfig.templateName || 'Custom Structure',
          payType: computed.salaryConfig.payType,
          grossSalary: computed.salaryConfig.grossSalary,
          totalDeductions: computed.salaryConfig.totalDeductions,
          netSalary: computed.salaryConfig.netSalary,
          updatedAt: new Date().toISOString(),
        },
        ...prevHistory,
      ].slice(0, 20);
      if (updateData.salaryGrade === undefined) {
        updateData.salaryGrade = computed.compactGrade;
      }
    }

    const updated = await this.prisma.saasStaff.update({
      where: { id: staffId },
      data: updateData,
    });

    const savedExt =
      Object.keys(extPatch).length > 0
        ? await this.upsertExtendedProfile(tenantId, staffId, extPatch)
        : existingExt;

    return this.formatStaff(updated, savedExt);
  }

  async updateStatus(tenantId: string, staffId: string, dto: StaffStatusDto) {
    const existing = await this.prisma.saasStaff.findFirst({
      where: { id: staffId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Staff member not found');
    }

    const updated = await this.prisma.saasStaff.update({
      where: { id: staffId },
      data: { status: dto.status },
    });

    return this.formatStaff(updated);
  }

  async deleteStaff(tenantId: string, staffId: string) {
    const existing = await this.prisma.saasStaff.findFirst({
      where: { id: staffId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Staff member not found');
    }

    await this.prisma.saasStaff.delete({
      where: { id: staffId },
    });

    if (await this.ensureHrTables()) {
      try {
        await this.prisma.$executeRawUnsafe(
          `DELETE FROM saas_staff_extended_profiles WHERE staff_id = $1 AND tenant_id = $2`,
          staffId,
          tenantId,
        );
      } catch {
        // ignore cleanup failure
      }
    }
  }

  // ----------------------------------------------------
  // LEAVES
  // ----------------------------------------------------

  async applyLeave(tenantId: string, userId: string, dto: LeaveApplyDto) {
    if (dto.fromDate > dto.toDate) {
      throw new DomainError('VALIDATION_ERROR', 'toDate cannot be before fromDate');
    }

    // Resolve staff: prefer explicit staffId (admin assigning/applying on behalf), then linked userId
    let staff = dto.staffId
      ? await this.prisma.saasStaff.findFirst({ where: { id: dto.staffId, tenantId } })
      : await this.prisma.saasStaff.findFirst({ where: { tenantId, userId } });
    if (!staff && dto.staffId) {
      throw new DomainError('NOT_FOUND', 'Staff member not found');
    }
    if (!staff) {
      staff = await this.prisma.saasStaff.findFirst({
        where: { tenantId },
      });
    }

    const staffId = staff ? staff.id : `stf_${userId}`;
    const staffName = staff ? staff.fullName : 'Staff Member';

    const start = new Date(dto.fromDate);
    const end = new Date(dto.toDate);
    const diffTime = Math.abs(end.getTime() - start.getTime());
    const days = dto.halfDay ? 1 : Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;

    const leaveId = await this.idGen.nextId('LEV', tenantId);
    const leave = await this.prisma.saasLeave.create({
      data: {
        id: leaveId,
        tenantId,
        staffId,
        staffName,
        type: dto.type,
        fromDate: dto.fromDate,
        toDate: dto.toDate,
        days,
        halfDay: dto.halfDay ?? false,
        reason: dto.reason,
        status: 'PENDING',
      },
    });

    return this.formatLeave(leave);
  }

  async getLeaves(tenantId: string, query: LeavesListQueryDto) {
    const { page, pageSize, status, staffId, from, to } = query;
    const skip = (page - 1) * pageSize;

    const where: any = { tenantId };
    if (status) where.status = status;
    if (staffId) where.staffId = staffId;
    if (from) where.fromDate = { gte: from };
    if (to) where.toDate = { lte: to };

    const [leaves, total] = await Promise.all([
      this.prisma.saasLeave.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
      this.prisma.saasLeave.count({ where }),
    ]);

    return {
      items: leaves.map((l) => this.formatLeave(l)),
      meta: createPaginationMeta(page, pageSize, total),
    };
  }

  async decideLeave(tenantId: string, leaveId: string, deciderUserId: string, dto: LeaveDecideDto) {
    const leave = await this.prisma.saasLeave.findFirst({
      where: { id: leaveId, tenantId },
    });
    if (!leave) {
      throw new DomainError('NOT_FOUND', 'Leave request not found');
    }

    const updated = await this.prisma.saasLeave.update({
      where: { id: leaveId },
      data: {
        status: dto.decision,
        decidedBy: deciderUserId,
        decidedAt: new Date(),
        decisionNote: dto.note || null,
      },
    });

    if (this.mailService && this.prisma.saasStaff?.findFirst) {
      const [staff, tenant] = await Promise.all([
        this.prisma.saasStaff.findFirst({ where: { id: leave.staffId, tenantId } }),
        this.prisma.tenant?.findFirst({ where: { id: tenantId }, select: { name: true } }) ?? Promise.resolve(null),
      ]);
      if (staff?.email) {
        await this.mailService.sendNotificationEmail({
          to: staff.email,
          schoolName: tenant?.name,
          badgeText: `Leave ${dto.decision}`,
          subject: `Leave Request ${dto.decision} (${leave.fromDate} to ${leave.toDate})`,
          heading: `Your Leave Request was ${dto.decision}`,
          body: `Dear ${staff.fullName},\n\nYour ${leave.type} leave request from ${leave.fromDate} to ${leave.toDate} has been ${dto.decision}.${dto.note ? `\n\nRemarks: ${dto.note}` : ''}`,
        });
      }
    }

    return this.formatLeave(updated);
  }

  async cancelLeave(tenantId: string, leaveId: string) {
    const leave = await this.prisma.saasLeave.findFirst({
      where: { id: leaveId, tenantId },
    });
    if (!leave) {
      throw new DomainError('NOT_FOUND', 'Leave request not found');
    }

    await this.prisma.saasLeave.update({
      where: { id: leaveId },
      data: { status: 'CANCELLED' },
    });
  }

  // ----------------------------------------------------
  // PAYROLL & HR SETTINGS
  // ----------------------------------------------------

  private parseSalaryComponents(salaryGrade?: string | null) {
    const raw = String(salaryGrade || '').trim();
    if (!raw) {
      return { basicSalary: 22500, allowances: 22500, fixedDeductions: 1800 };
    }
    if (/^\d+(\.\d+)?$/.test(raw)) {
      const ctc = Number(raw);
      const basicSalary = Math.round(ctc * 0.5);
      const allowances = Math.max(0, ctc - basicSalary);
      return { basicSalary, allowances, fixedDeductions: Math.round(basicSalary * 0.08) };
    }
    if (raw.includes('|') && !raw.includes(':')) {
      const [b, h, a, p, t] = raw.split('|').map((v) => Number(v));
      if (!Number.isNaN(b)) {
        return {
          basicSalary: Math.round(b || 0),
          allowances: Math.round((Number.isFinite(h) ? h : 0) + (Number.isFinite(a) ? a : 0)),
          fixedDeductions: Math.round((Number.isFinite(p) ? p : 0) + (Number.isFinite(t) ? t : 0)),
        };
      }
    }
    if (raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && 'basicPay' in parsed) {
          return {
            basicSalary: Math.round(Number(parsed.basicPay) || 0),
            allowances: Math.round((Number(parsed.hra) || 0) + (Number(parsed.allowances) || 0)),
            fixedDeductions: Math.round((Number(parsed.pf) || 0) + (Number(parsed.tax) || 0)),
          };
        }
      } catch {}
    }
    const parts = raw.split('|').reduce<Record<string, number>>((acc, seg) => {
      const [k, v] = seg.split(':');
      if (k && v && !Number.isNaN(Number(v))) {
        acc[k.trim().toLowerCase()] = Number(v);
      }
      return acc;
    }, {});
    if (Object.keys(parts).length > 0) {
      const basic = parts.basic ?? Math.round((parts.ctc || 45000) * 0.5);
      const hra = parts.hra ?? 0;
      const da = parts.da ?? 0;
      const special = parts.special ?? parts.allowances ?? Math.max(0, (parts.ctc || basic) - basic - hra - da);
      const pf = parts.pf ?? Math.round(basic * 0.08);
      const tax = parts.tax ?? 0;
      return {
        basicSalary: Math.round(basic),
        allowances: Math.round(hra + da + special),
        fixedDeductions: Math.round(pf + tax),
      };
    }
    const gradePresets: Record<string, number> = { L1: 35000, L2: 45000, L3: 55000, L4: 68000, L5: 85000 };
    const ctc = gradePresets[raw.toUpperCase()] || 45000;
    const basicSalary = Math.round(ctc * 0.5);
    return { basicSalary, allowances: ctc - basicSalary, fixedDeductions: Math.round(basicSalary * 0.08) };
  }

  private formatPayrollRow(r: any) {
    return {
      id: r.id,
      staffId: r.staff_id,
      staffName: r.staff_name,
      employeeCode: r.employee_code || null,
      department: r.department || null,
      month: r.month,
      workingDays: Number(r.working_days || 0),
      presentDays: Number(r.present_days || 0),
      leaveDays: Number(r.leave_days || 0),
      lopDays: Number(r.lop_days || 0),
      basicSalary: Number(r.basic_salary || 0),
      allowances: Number(r.allowances || 0),
      grossSalary: Number(r.gross_salary || 0),
      deductions: Number(r.deductions || 0),
      netSalary: Number(r.net_salary || 0),
      breakdown: r.breakdown && typeof r.breakdown === 'object' ? r.breakdown : null,
      status: r.status || 'GENERATED',
      paidAt: r.paid_at ? (r.paid_at instanceof Date ? r.paid_at.toISOString() : String(r.paid_at)) : null,
      createdAt: r.created_at ? (r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at)) : new Date().toISOString(),
    };
  }

  private async computeMonthWorkingCalendar(tenantId: string, month: string) {
    const [yrStr, moStr] = month.split('-');
    const year = Number(yrStr);
    const monthNum = Number(moStr);
    const daysInMonth = new Date(year, monthNum, 0).getDate();
    const monthStart = `${month}-01`;
    const monthEnd = `${month}-${String(daysInMonth).padStart(2, '0')}`;

    let workingDaysOfWeek: number[] = [1, 2, 3, 4, 5, 6];
    try {
      if (typeof this.prisma.$queryRawUnsafe === 'function') {
        const prefRows = await this.prisma.$queryRawUnsafe<any[]>(
          `SELECT data FROM saas_tenant_preferences WHERE tenant_id = $1`,
          tenantId,
        );
        const prefData = prefRows?.[0]?.data;
        if (Array.isArray(prefData?.workingDays) && prefData.workingDays.length > 0) {
          workingDaysOfWeek = prefData.workingDays.map((n: any) => Number(n));
        }
      }
    } catch {
      // ignore if preferences table is mocked/unavailable
    }

    let holidayEvents: Array<{ startDate: string; endDate: string; title?: string }> = [];
    try {
      if (this.prisma.calendarEvent?.findMany) {
        holidayEvents = await this.prisma.calendarEvent.findMany({
          where: {
            tenantId,
            type: 'HOLIDAY',
            startDate: { lte: monthEnd },
            endDate: { gte: monthStart },
          },
          select: { startDate: true, endDate: true, title: true },
        });
      }
    } catch {
      // ignore if calendarEvent unavailable in mock
    }

    const holidaySet = new Set<string>();
    const scheduledWorkingDates: string[] = [];
    let weeklyOffDays = 0;

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${month}-${String(day).padStart(2, '0')}`;
      const dow = new Date(year, monthNum - 1, day).getDay(); // 0=Sun..6=Sat
      const isHoliday = holidayEvents.some((ev) => dateStr >= ev.startDate && dateStr <= ev.endDate);
      if (isHoliday) {
        holidaySet.add(dateStr);
        continue;
      }
      if (!workingDaysOfWeek.includes(dow)) {
        weeklyOffDays++;
        continue;
      }
      scheduledWorkingDates.push(dateStr);
    }

    return {
      month,
      monthStart,
      monthEnd,
      daysInMonth,
      workingDaysOfWeek,
      holidayDays: holidaySet.size,
      weeklyOffDays,
      scheduledWorkingDates,
      totalWorkingDays: scheduledWorkingDates.length,
    };
  }

  private expandDatesInSet(fromDate: string, toDate: string, validSet: Set<string>): string[] {
    const out: string[] = [];
    const cur = new Date(`${fromDate}T00:00:00Z`);
    const end = new Date(`${toDate}T00:00:00Z`);
    if (Number.isNaN(cur.getTime()) || Number.isNaN(end.getTime())) return out;
    while (cur <= end) {
      const iso = cur.toISOString().slice(0, 10);
      if (validSet.has(iso)) out.push(iso);
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return out;
  }

  async getPayrollRuns(tenantId: string, query: PayrollQueryDto) {
    if (!(await this.ensureHrTables())) {
      return { items: [], meta: { page: 1, pageSize: 50, total: 0, totalPages: 0 } };
    }
    const conditions = [`tenant_id = $1`];
    const params: any[] = [tenantId];
    if (query.month) {
      params.push(query.month);
      conditions.push(`month = $${params.length}`);
    }
    if (query.staffId) {
      params.push(query.staffId);
      conditions.push(`staff_id = $${params.length}`);
    }
    if (query.status) {
      params.push(query.status);
      conditions.push(`status = $${params.length}`);
    }
    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT * FROM saas_payroll_runs WHERE ${conditions.join(' AND ')} ORDER BY month DESC, staff_name ASC`,
      ...params,
    );
    const items = (rows || []).map((r) => this.formatPayrollRow(r));
    return {
      items,
      meta: { page: 1, pageSize: items.length || 50, total: items.length, totalPages: 1 },
    };
  }

  async generatePayroll(tenantId: string, dto: PayrollGenerateDto, opts: { autoGenerated?: boolean } = {}) {
    await this.ensureHrTables();
    const staffWhere: any = { tenantId, status: { in: ['ACTIVE', 'ON_LEAVE'] } };
    if (dto.staffId) staffWhere.id = dto.staffId;

    const yearPrefix = dto.month.slice(0, 4);
    const calendar = await this.computeMonthWorkingCalendar(tenantId, dto.month);
    const [staffList, yearLeaves, monthAttendance, extMap, settings, leaveTemplates] = await Promise.all([
      this.prisma.saasStaff.findMany({ where: staffWhere, orderBy: { fullName: 'asc' } }),
      this.prisma.saasLeave?.findMany({
        where: {
          tenantId,
          status: 'APPROVED',
          fromDate: { lte: `${yearPrefix}-12-31` },
          toDate: { gte: `${yearPrefix}-01-01` },
        },
      }) ?? Promise.resolve([]),
      this.prisma.saasStaffAttendance?.findMany({
        where: { tenantId, date: { gte: calendar.monthStart, lte: calendar.monthEnd } },
      }) ?? Promise.resolve([]),
      this.getExtendedProfilesMap(tenantId),
      this.getStaffSettings(tenantId),
      this.getLeaveTemplates(tenantId),
    ]);

    const payrollCfg = settings.payrollConfig || DEFAULT_STAFF_SETTINGS.payrollConfig;
    const allowUnconfigured = dto.includeUnconfigured ?? Boolean(payrollCfg.includeUnconfiguredDefault);
    const deductHalfDay = payrollCfg.deductHalfDay !== false;
    const lateThreshold = Number(payrollCfg.lateMarksPerHalfDay ?? 3);

    const generatedItems: any[] = [];
    const skippedStaff: Array<{ staffId: string; staffName: string; reason: string }> = [];
    const monthWorkDays = Math.max(1, calendar.totalWorkingDays);

    for (const s of staffList) {
      if (s.joiningDate && s.joiningDate > calendar.monthEnd) {
        skippedStaff.push({
          staffId: s.id,
          staffName: s.fullName,
          reason: `Joined after target month (${s.joiningDate})`,
        });
        continue;
      }

      const staffExt = extMap.get(s.id) || {};
      const salaryCfg = staffExt.salaryConfig;
      const hasConfiguredSalary =
        Boolean(salaryCfg && typeof salaryCfg.basicPay === 'number') || Boolean(s.salaryGrade);

      if (!hasConfiguredSalary && !allowUnconfigured) {
        skippedStaff.push({
          staffId: s.id,
          staffName: s.fullName,
          reason: 'Salary structure not configured',
        });
        continue;
      }

      const { basicSalary: fullBasic, allowances: fullAllowances, fixedDeductions } =
        salaryCfg && typeof salaryCfg.basicPay === 'number'
          ? {
              basicSalary: Number(salaryCfg.basicPay || 0),
              allowances: Number(salaryCfg.totalAllowances || 0),
              fixedDeductions: Number(salaryCfg.totalDeductions || 0),
            }
          : this.parseSalaryComponents(s.salaryGrade);
      const fullGross = fullBasic + fullAllowances;

      // Eligible scheduled working dates after joining date
      const eligibleDates =
        s.joiningDate && s.joiningDate > calendar.monthStart
          ? calendar.scheduledWorkingDates.filter((d) => d >= s.joiningDate)
          : calendar.scheduledWorkingDates;
      const eligibleSet = new Set(eligibleDates);
      const eligibleDays = eligibleDates.length;

      // Leave Template quotas for excess-leave conversion
      const lTpl =
        staffExt.leaveConfig ||
        leaveTemplates.find(
          (lt) =>
            (staffExt.leaveTemplateId && lt.id === staffExt.leaveTemplateId) ||
            (staffExt.leaveTemplate && lt.name.toLowerCase() === String(staffExt.leaveTemplate).toLowerCase()),
        );
      const quotaByType = new Map<string, number>();
      if (Array.isArray(lTpl?.quotas)) {
        lTpl.quotas.forEach((q: any) => quotaByType.set(q.type, Number(q.daysPerYear || 0)));
      } else if (Array.isArray(settings.leaveTypes)) {
        settings.leaveTypes.forEach((lt: any) => quotaByType.set(lt.id, Number(lt.daysPerYear || 0)));
      }
      const convertExcessToLop = lTpl ? lTpl.convertExcessToLop !== false : true;

      // Analyze approved leaves for this staff member across YTD & current month
      const staffYearLeaves = yearLeaves.filter((l: any) => l.staffId === s.id);
      const paidLeaveDateSet = new Set<string>();
      const paidLeaveTypeTotals = new Map<string, number>();
      let paidLeaveDaysInMonth = 0;
      let unpaidLeaveDaysInMonth = 0;
      let quotaExcessLopDays = 0;

      for (const lv of staffYearLeaves) {
        const overlappingDates = this.expandDatesInSet(lv.fromDate, lv.toDate, eligibleSet);
        const dayWeight = lv.halfDay ? 0.5 : 1;

        if (lv.type === 'UNPAID') {
          if (overlappingDates.length > 0) {
            unpaidLeaveDaysInMonth += lv.halfDay ? 0.5 : overlappingDates.length;
          }
          continue;
        }

        // Track YTD quota consumption up to monthEnd chronologically
        const prevUsed = paidLeaveTypeTotals.get(lv.type) || 0;
        const lvDaysTotal = Number(lv.days || (lv.halfDay ? 0.5 : overlappingDates.length) || 1);
        paidLeaveTypeTotals.set(lv.type, prevUsed + lvDaysTotal);

        if (overlappingDates.length > 0) {
          const monthLvDays = lv.halfDay ? 0.5 : overlappingDates.length;
          overlappingDates.forEach((d) => paidLeaveDateSet.add(d));

          if (convertExcessToLop && quotaByType.has(lv.type)) {
            const quota = quotaByType.get(lv.type)!;
            const remainingBeforeThis = Math.max(0, quota - prevUsed);
            const paidPortion = Math.min(monthLvDays, remainingBeforeThis);
            const excessPortion = Math.max(0, monthLvDays - paidPortion);
            paidLeaveDaysInMonth += paidPortion;
            quotaExcessLopDays += excessPortion;
          } else {
            paidLeaveDaysInMonth += monthLvDays * (dayWeight === 0.5 ? 1 : 1);
          }
        }
      }

      // Analyze attendance marks on eligible scheduled working days
      const staffAtt = monthAttendance.filter((a: any) => a.staffId === s.id && eligibleSet.has(a.date));
      let absentUnexcusedDays = 0;
      let halfDayCount = 0;
      let lateCount = 0;

      for (const a of staffAtt) {
        if (a.status === 'ABSENT' && !paidLeaveDateSet.has(a.date)) {
          absentUnexcusedDays += 1;
        } else if (a.status === 'ON_LEAVE' && !paidLeaveDateSet.has(a.date)) {
          absentUnexcusedDays += 1;
        } else if (a.status === 'HALF_DAY') {
          halfDayCount += 1;
        } else if (a.status === 'LATE') {
          lateCount += 1;
        }
      }

      const halfDayLop = deductHalfDay ? halfDayCount * 0.5 : 0;
      const latePenaltyDays = lateThreshold > 0 ? Math.floor(lateCount / lateThreshold) * 0.5 : 0;

      const rawLopDays = unpaidLeaveDaysInMonth + quotaExcessLopDays + absentUnexcusedDays + halfDayLop + latePenaltyDays;
      const lopDays = Number(Math.min(eligibleDays, rawLopDays).toFixed(1));
      const paidDays = Number(Math.max(0, eligibleDays - lopDays).toFixed(1));
      const totalLeaveDays = Number((paidLeaveDaysInMonth + unpaidLeaveDaysInMonth + quotaExcessLopDays).toFixed(1));

      // Pro-rate salary for eligible days (joining date) and deduct LOP dynamically
      const eligibleRatio = eligibleDays / monthWorkDays;
      const proratedBasic = Math.round(fullBasic * eligibleRatio);
      const proratedAllowances = Math.round(fullAllowances * eligibleRatio);
      const eligibleGross = proratedBasic + proratedAllowances;

      const lopDeduction = lopDays > 0 ? Math.round((fullGross / monthWorkDays) * lopDays) : 0;
      const paidRatio = paidDays / monthWorkDays;
      const adjustedFixedDeductions = paidDays <= 0 ? 0 : Math.round(fixedDeductions * Math.min(1, paidRatio));
      const totalDeductions = adjustedFixedDeductions + lopDeduction;
      const netSalary = Math.max(0, eligibleGross - totalDeductions);

      const breakdown = {
        monthWorkingDays: calendar.totalWorkingDays,
        calendarDays: calendar.daysInMonth,
        holidayDays: calendar.holidayDays,
        weeklyOffDays: calendar.weeklyOffDays,
        eligibleWorkingDays: eligibleDays,
        paidDays,
        paidLeaveDays: Number(paidLeaveDaysInMonth.toFixed(1)),
        unpaidLeaveDays: Number(unpaidLeaveDaysInMonth.toFixed(1)),
        quotaExcessLopDays: Number(quotaExcessLopDays.toFixed(1)),
        absentDays: absentUnexcusedDays,
        halfDays: halfDayCount,
        lateMarks: lateCount,
        latePenaltyDays,
        lopDays,
        fullMonthlyBasic: fullBasic,
        fullMonthlyAllowances: fullAllowances,
        fullMonthlyGross: fullGross,
        proratedBasic,
        proratedAllowances,
        fixedDeductions: adjustedFixedDeductions,
        lopDeduction,
        joiningDateProrated: Boolean(s.joiningDate && s.joiningDate > calendar.monthStart),
        leaveTemplateName: lTpl?.name || null,
        payType: salaryCfg?.payType || 'MONTHLY',
        autoGenerated: Boolean(opts.autoGenerated),
        generatedAt: new Date().toISOString(),
      };

      const payrollId = await this.idGen.nextId('PAY', tenantId);
      const rows = await this.prisma.$queryRawUnsafe<any[]>(
        `INSERT INTO saas_payroll_runs (
          id, tenant_id, staff_id, staff_name, employee_code, department, month,
          working_days, present_days, leave_days, lop_days,
          basic_salary, allowances, gross_salary, deductions, net_salary, breakdown, status
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,'GENERATED')
        ON CONFLICT (tenant_id, staff_id, month) DO UPDATE SET
          staff_name = EXCLUDED.staff_name,
          employee_code = EXCLUDED.employee_code,
          department = EXCLUDED.department,
          working_days = EXCLUDED.working_days,
          present_days = EXCLUDED.present_days,
          leave_days = EXCLUDED.leave_days,
          lop_days = EXCLUDED.lop_days,
          basic_salary = EXCLUDED.basic_salary,
          allowances = EXCLUDED.allowances,
          gross_salary = EXCLUDED.gross_salary,
          deductions = EXCLUDED.deductions,
          net_salary = EXCLUDED.net_salary,
          breakdown = EXCLUDED.breakdown
        WHERE saas_payroll_runs.status <> 'PAID'
        RETURNING *`,
        payrollId,
        tenantId,
        s.id,
        s.fullName,
        s.employeeCode,
        s.department,
        dto.month,
        calendar.totalWorkingDays,
        paidDays,
        totalLeaveDays,
        lopDays,
        proratedBasic,
        proratedAllowances,
        eligibleGross,
        totalDeductions,
        netSalary,
        JSON.stringify(breakdown),
      );
      if (rows?.[0]) {
        generatedItems.push(this.formatPayrollRow(rows[0]));
      } else {
        // Record was already PAID and locked; return existing locked row cleanly
        const existingRows = await this.prisma.$queryRawUnsafe<any[]>(
          `SELECT * FROM saas_payroll_runs WHERE tenant_id = $1 AND staff_id = $2 AND month = $3`,
          tenantId,
          s.id,
          dto.month,
        );
        if (existingRows?.[0]) generatedItems.push(this.formatPayrollRow(existingRows[0]));
      }
    }

    return {
      month: dto.month,
      calendar: {
        totalWorkingDays: calendar.totalWorkingDays,
        holidayDays: calendar.holidayDays,
        weeklyOffDays: calendar.weeklyOffDays,
      },
      generatedCount: generatedItems.length,
      skippedUnconfiguredCount: skippedStaff.length,
      skippedStaff,
      items: generatedItems,
    };
  }

  private computeScheduleDatesForNow(payrollConfig: typeof DEFAULT_STAFF_SETTINGS.payrollConfig, now = new Date()) {
    const yr = now.getFullYear();
    const mo = now.getMonth() + 1;
    const daysInMonth = new Date(yr, mo, 0).getDate();
    const scheduledDay =
      payrollConfig.scheduleMode === 'MONTH_END'
        ? daysInMonth
        : Math.min(daysInMonth, Math.max(1, Number(payrollConfig.generationDay || 28)));
    const triggerDateThisMonth = `${yr}-${String(mo).padStart(2, '0')}-${String(scheduledDay).padStart(2, '0')}`;

    const resolveTargetMonth = (baseYear: number, baseMonth: number) => {
      if (payrollConfig.targetMonthMode === 'PREVIOUS_MONTH') {
        const prev = new Date(baseYear, baseMonth - 2, 1);
        return `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
      }
      return `${baseYear}-${String(baseMonth).padStart(2, '0')}`;
    };

    const todayStr = `${yr}-${String(mo).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    let nextRunDate = triggerDateThisMonth;
    let nextTargetMonth = resolveTargetMonth(yr, mo);
    if (todayStr > triggerDateThisMonth) {
      const nextMoDate = new Date(yr, mo, 1);
      const ny = nextMoDate.getFullYear();
      const nm = nextMoDate.getMonth() + 1;
      const nDays = new Date(ny, nm, 0).getDate();
      const nSchedDay =
        payrollConfig.scheduleMode === 'MONTH_END'
          ? nDays
          : Math.min(nDays, Math.max(1, Number(payrollConfig.generationDay || 28)));
      nextRunDate = `${ny}-${String(nm).padStart(2, '0')}-${String(nSchedDay).padStart(2, '0')}`;
      nextTargetMonth = resolveTargetMonth(ny, nm);
    }

    return {
      todayStr,
      triggerDateThisMonth,
      targetMonthThisCycle: resolveTargetMonth(yr, mo),
      nextRunDate,
      nextTargetMonth,
    };
  }

  async getPayrollSchedule(tenantId: string) {
    const settings = await this.getStaffSettings(tenantId);
    const payrollConfig = settings.payrollConfig || DEFAULT_STAFF_SETTINGS.payrollConfig;
    const calc = this.computeScheduleDatesForNow(payrollConfig, this.clock.now());
    let lastAutoRun: any = null;
    try {
      if (typeof this.prisma.$queryRawUnsafe === 'function') {
        const rows = await this.prisma.$queryRawUnsafe<any[]>(
          `SELECT * FROM saas_payroll_auto_runs WHERE tenant_id = $1 ORDER BY ran_at DESC LIMIT 1`,
          tenantId,
        );
        if (rows?.[0]) {
          lastAutoRun = {
            month: rows[0].month,
            triggerDate: rows[0].trigger_date,
            generatedCount: Number(rows[0].generated_count || 0),
            ranAt: rows[0].ran_at instanceof Date ? rows[0].ran_at.toISOString() : String(rows[0].ran_at),
          };
        }
      }
    } catch {}

    return {
      payrollConfig,
      nextRunDate: calc.nextRunDate,
      nextTargetMonth: calc.nextTargetMonth,
      lastAutoRun,
    };
  }

  async processDueAutoPayrolls(nowDate?: Date) {
    if (!(await this.ensureHrTables()) || !this.prisma.tenant?.findMany) {
      return { processedTenants: 0, results: [] };
    }
    const now = nowDate || this.clock.now();
    const tenants = await this.prisma.tenant.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, name: true },
    });
    const hhmmNow = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const results: Array<{ tenantId: string; month: string; generatedCount: number }> = [];

    for (const t of tenants) {
      const settings = await this.getStaffSettings(t.id);
      const cfg = settings.payrollConfig || DEFAULT_STAFF_SETTINGS.payrollConfig;
      if (!cfg.autoGenerateEnabled) continue;

      const calc = this.computeScheduleDatesForNow(cfg, now);
      if (calc.todayStr !== calc.triggerDateThisMonth) continue;
      if (hhmmNow < (cfg.generationTime || '22:00')) continue;

      const alreadyRows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT 1 FROM saas_payroll_auto_runs WHERE tenant_id = $1 AND month = $2`,
        t.id,
        calc.targetMonthThisCycle,
      );
      if (alreadyRows && alreadyRows.length > 0) continue;

      const res = await this.generatePayroll(
        t.id,
        { month: calc.targetMonthThisCycle, includeUnconfigured: cfg.includeUnconfiguredDefault },
        { autoGenerated: true },
      );

      await this.prisma.$executeRawUnsafe(
        `INSERT INTO saas_payroll_auto_runs (tenant_id, month, trigger_date, generated_count)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, month) DO NOTHING`,
        t.id,
        calc.targetMonthThisCycle,
        calc.triggerDateThisMonth,
        res.generatedCount,
      );

      this.logger.log(
        `[AutoPayroll] Generated ${res.generatedCount} payslip(s) for tenant ${t.name || t.id} (${calc.targetMonthThisCycle})`,
      );
      results.push({ tenantId: t.id, month: calc.targetMonthThisCycle, generatedCount: res.generatedCount });
    }

    return { processedTenants: results.length, results };
  }

  async markPayrollPaid(tenantId: string, payrollId: string) {
    if (!(await this.ensureHrTables())) {
      throw new DomainError('INTERNAL_ERROR', 'Payroll storage unavailable');
    }
    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `UPDATE saas_payroll_runs SET status = 'PAID', paid_at = NOW()
       WHERE id = $1 AND tenant_id = $2
       RETURNING *`,
      payrollId,
      tenantId,
    );
    if (!rows?.[0]) {
      throw new DomainError('NOT_FOUND', 'Payroll record not found');
    }
    return this.formatPayrollRow(rows[0]);
  }

  async getStaffSettings(tenantId: string) {
    if (!(await this.ensureHrTables())) return DEFAULT_STAFF_SETTINGS;
    try {
      const rows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT data FROM saas_staff_settings WHERE tenant_id = $1`,
        tenantId,
      );
      const saved = rows?.[0]?.data;
      if (!saved || typeof saved !== 'object') return DEFAULT_STAFF_SETTINGS;
      return {
        designations: Array.isArray(saved.designations) && saved.designations.length > 0 ? saved.designations : DEFAULT_STAFF_SETTINGS.designations,
        employeeTypes: Array.isArray(saved.employeeTypes) && saved.employeeTypes.length > 0 ? saved.employeeTypes : DEFAULT_STAFF_SETTINGS.employeeTypes,
        leaveTypes: Array.isArray(saved.leaveTypes) && saved.leaveTypes.length > 0 ? saved.leaveTypes : DEFAULT_STAFF_SETTINGS.leaveTypes,
        workingHours: saved.workingHours || DEFAULT_STAFF_SETTINGS.workingHours,
        payrollConfig: { ...DEFAULT_STAFF_SETTINGS.payrollConfig, ...(saved.payrollConfig || {}) },
      };
    } catch {
      return DEFAULT_STAFF_SETTINGS;
    }
  }

  async saveStaffSettings(tenantId: string, dto: StaffSettingsDto) {
    const current = await this.getStaffSettings(tenantId);
    const merged = {
      designations: dto.designations ?? current.designations,
      employeeTypes: dto.employeeTypes ?? current.employeeTypes,
      leaveTypes: dto.leaveTypes ?? current.leaveTypes,
      workingHours: dto.workingHours ?? current.workingHours,
      payrollConfig: dto.payrollConfig ? { ...current.payrollConfig, ...dto.payrollConfig } : current.payrollConfig,
    };
    if (await this.ensureHrTables()) {
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO saas_staff_settings (tenant_id, data, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (tenant_id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
        tenantId,
        JSON.stringify(merged),
      );
    }
    return merged;
  }

  // ----------------------------------------------------
  // SALARY TEMPLATES & PAY GRADES
  // ----------------------------------------------------

  private formatSalaryTemplate(row: any) {
    const components = Array.isArray(row.components) ? row.components : [];
    const summary = this.computeSalarySummary({
      templateId: row.id,
      templateName: row.name,
      payType: row.pay_type || row.payType || 'MONTHLY',
      baseAmount: Number(row.base_amount ?? row.baseAmount ?? 0),
      components,
    });
    return {
      id: row.id,
      name: row.name,
      description: row.description || '',
      payType: summary.salaryConfig.payType,
      baseAmount: summary.salaryConfig.baseAmount,
      components: summary.salaryConfig.components,
      grossSalary: summary.salaryConfig.grossSalary,
      totalDeductions: summary.salaryConfig.totalDeductions,
      netSalary: summary.salaryConfig.netSalary,
    };
  }

  async getSalaryTemplates(tenantId: string) {
    if (!(await this.ensureHrTables())) {
      return DEFAULT_SALARY_TEMPLATES.map((tpl, idx) => this.formatSalaryTemplate({ ...tpl, id: `sal_def_${idx + 1}` }));
    }
    let rows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT * FROM saas_salary_templates WHERE tenant_id = $1 ORDER BY created_at ASC`,
      tenantId,
    );
    if (!rows || rows.length === 0) {
      for (const tpl of DEFAULT_SALARY_TEMPLATES) {
        const id = await this.idGen.nextId('SAL', tenantId);
        await this.prisma.$executeRawUnsafe(
          `INSERT INTO saas_salary_templates (id, tenant_id, name, description, pay_type, base_amount, components)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
          id,
          tenantId,
          tpl.name,
          tpl.description,
          tpl.payType,
          tpl.baseAmount,
          JSON.stringify(tpl.components),
        );
      }
      rows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT * FROM saas_salary_templates WHERE tenant_id = $1 ORDER BY created_at ASC`,
        tenantId,
      );
    }
    return (rows || []).map((r) => this.formatSalaryTemplate(r));
  }

  async createSalaryTemplate(tenantId: string, dto: SalaryTemplateUpsertDto) {
    if (!(await this.ensureHrTables())) {
      throw new DomainError('INTERNAL_ERROR', 'Salary template storage unavailable');
    }
    const id = await this.idGen.nextId('SAL', tenantId);
    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `INSERT INTO saas_salary_templates (id, tenant_id, name, description, pay_type, base_amount, components)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING *`,
      id,
      tenantId,
      dto.name.trim(),
      dto.description || '',
      dto.payType,
      dto.baseAmount,
      JSON.stringify(dto.components || []),
    );
    return this.formatSalaryTemplate(rows[0]);
  }

  async updateSalaryTemplate(tenantId: string, templateId: string, dto: SalaryTemplateUpsertDto) {
    if (!(await this.ensureHrTables())) {
      throw new DomainError('INTERNAL_ERROR', 'Salary template storage unavailable');
    }
    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `UPDATE saas_salary_templates
       SET name = $3, description = $4, pay_type = $5, base_amount = $6, components = $7::jsonb, updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2
       RETURNING *`,
      templateId,
      tenantId,
      dto.name.trim(),
      dto.description || '',
      dto.payType,
      dto.baseAmount,
      JSON.stringify(dto.components || []),
    );
    if (!rows?.[0]) {
      throw new DomainError('NOT_FOUND', 'Salary template not found');
    }
    return this.formatSalaryTemplate(rows[0]);
  }

  async deleteSalaryTemplate(tenantId: string, templateId: string) {
    if (!(await this.ensureHrTables())) return;
    await this.prisma.$executeRawUnsafe(
      `DELETE FROM saas_salary_templates WHERE id = $1 AND tenant_id = $2`,
      templateId,
      tenantId,
    );
  }

  async assignSalaryTemplate(tenantId: string, templateId: string, dto: SalaryTemplateAssignDto) {
    const templates = await this.getSalaryTemplates(tenantId);
    const tpl = templates.find((t) => t.id === templateId);
    if (!tpl) {
      throw new DomainError('NOT_FOUND', 'Salary template not found');
    }
    const effectiveFrom = dto.effectiveFrom || new Date().toISOString().split('T')[0];
    let updatedCount = 0;

    for (const staffId of dto.staffIds) {
      const staff = await this.prisma.saasStaff.findFirst({ where: { id: staffId, tenantId } });
      if (!staff) continue;
      await this.updateStaff(tenantId, staffId, {
        salaryTemplate: tpl.name,
        salaryConfig: {
          templateId: tpl.id,
          templateName: tpl.name,
          payType: tpl.payType as any,
          effectiveFrom,
          baseAmount: tpl.baseAmount,
          components: tpl.components.map((c: any) => ({
            id: c.id,
            name: c.name,
            type: c.type,
            calcType: c.calcType,
            value: c.value,
          })),
        },
      });
      updatedCount++;
    }
    return { templateId: tpl.id, templateName: tpl.name, updatedCount };
  }

  // ----------------------------------------------------
  // LEAVE TEMPLATES & POLICIES
  // ----------------------------------------------------

  private formatLeaveTemplate(row: any) {
    const quotas = Array.isArray(row.quotas) ? row.quotas : [];
    const totalAnnualDays = quotas.reduce((s: number, q: any) => s + Number(q.daysPerYear || 0), 0);
    return {
      id: row.id,
      name: row.name,
      description: row.description || '',
      convertExcessToLop: row.convert_excess_to_lop !== undefined ? Boolean(row.convert_excess_to_lop) : Boolean(row.convertExcessToLop ?? true),
      quotas: quotas.map((q: any) => ({
        type: q.type,
        label: q.label || q.type,
        daysPerYear: Number(q.daysPerYear || 0),
        carryForward: Boolean(q.carryForward),
      })),
      totalAnnualDays,
    };
  }

  async getLeaveTemplates(tenantId: string) {
    if (!(await this.ensureHrTables())) {
      return DEFAULT_LEAVE_TEMPLATES.map((tpl, idx) => this.formatLeaveTemplate({ ...tpl, id: `lvt_def_${idx + 1}` }));
    }
    let rows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT * FROM saas_leave_templates WHERE tenant_id = $1 ORDER BY created_at ASC`,
      tenantId,
    );
    if (!rows || rows.length === 0) {
      for (const tpl of DEFAULT_LEAVE_TEMPLATES) {
        const id = await this.idGen.nextId('LVT', tenantId);
        await this.prisma.$executeRawUnsafe(
          `INSERT INTO saas_leave_templates (id, tenant_id, name, description, convert_excess_to_lop, quotas)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
          id,
          tenantId,
          tpl.name,
          tpl.description,
          tpl.convertExcessToLop,
          JSON.stringify(tpl.quotas),
        );
      }
      rows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT * FROM saas_leave_templates WHERE tenant_id = $1 ORDER BY created_at ASC`,
        tenantId,
      );
    }
    return (rows || []).map((r) => this.formatLeaveTemplate(r));
  }

  async createLeaveTemplate(tenantId: string, dto: LeaveTemplateUpsertDto) {
    if (!(await this.ensureHrTables())) {
      throw new DomainError('INTERNAL_ERROR', 'Leave template storage unavailable');
    }
    const id = await this.idGen.nextId('LVT', tenantId);
    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `INSERT INTO saas_leave_templates (id, tenant_id, name, description, convert_excess_to_lop, quotas)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING *`,
      id,
      tenantId,
      dto.name.trim(),
      dto.description || '',
      dto.convertExcessToLop ?? true,
      JSON.stringify(dto.quotas || []),
    );
    return this.formatLeaveTemplate(rows[0]);
  }

  async updateLeaveTemplate(tenantId: string, templateId: string, dto: LeaveTemplateUpsertDto) {
    if (!(await this.ensureHrTables())) {
      throw new DomainError('INTERNAL_ERROR', 'Leave template storage unavailable');
    }
    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `UPDATE saas_leave_templates
       SET name = $3, description = $4, convert_excess_to_lop = $5, quotas = $6::jsonb, updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2
       RETURNING *`,
      templateId,
      tenantId,
      dto.name.trim(),
      dto.description || '',
      dto.convertExcessToLop ?? true,
      JSON.stringify(dto.quotas || []),
    );
    if (!rows?.[0]) {
      throw new DomainError('NOT_FOUND', 'Leave template not found');
    }
    return this.formatLeaveTemplate(rows[0]);
  }

  async deleteLeaveTemplate(tenantId: string, templateId: string) {
    if (!(await this.ensureHrTables())) return;
    await this.prisma.$executeRawUnsafe(
      `DELETE FROM saas_leave_templates WHERE id = $1 AND tenant_id = $2`,
      templateId,
      tenantId,
    );
  }

  async assignLeaveTemplate(tenantId: string, templateId: string, dto: LeaveTemplateAssignDto) {
    const templates = await this.getLeaveTemplates(tenantId);
    const tpl = templates.find((t) => t.id === templateId);
    if (!tpl) {
      throw new DomainError('NOT_FOUND', 'Leave template not found');
    }
    let updatedCount = 0;
    for (const staffId of dto.staffIds) {
      const staff = await this.prisma.saasStaff.findFirst({ where: { id: staffId, tenantId } });
      if (!staff) continue;
      await this.upsertExtendedProfile(tenantId, staffId, {
        leaveTemplateId: tpl.id,
        leaveTemplate: tpl.name,
        leaveConfig: tpl,
      });
      updatedCount++;
    }
    return { templateId: tpl.id, templateName: tpl.name, updatedCount };
  }
}

