import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import argon2 from 'argon2';
import crypto from 'crypto';
import cron, { ScheduledTask } from 'node-cron';
import { PrismaService } from '../../infra/db/prisma.service';
import { MailService } from '../../infra/mail/mail.service';
import { DocumentsService } from '../documents/documents.service';
import { env } from '../../config/env.config';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { createPaginationMeta } from '../../common/pagination.util';
import { assertTenantId } from '../../common/tenant-guard.util';
import { dispatchInAppNotifications, resolveStaffUserIds } from '../../common/notification.util';
import {
  StaffQueryDto,
  StaffCreateDto,
  StaffUpdateDto,
  StaffStatusDto,
  LeaveApplyDto,
  LeavesListQueryDto,
  LeaveDecideDto,
  PayrollQueryDto,
  MyPayslipsQueryDto,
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
  'signatureImage',
  'achievements',
  'notes',
  'statusReason',
  'statusEffectiveDate',
] as const;

const NULLABLE_EXTENDED_STRING_KEYS = new Set<string>([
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
  'leaveTemplate',
  'leaveTemplateId',
  'photoUrl',
  'signatureImage',
  'notes',
  'statusReason',
  'statusEffectiveDate',
]);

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
  private tablesPromise: Promise<boolean> | null = null;
  private payrollCronTask: ScheduledTask | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private readonly pinRateStore = new Map<string, { count: number; lockedUntil?: number; expiresAt: number }>();
  private readonly extFallback = new Map<string, Record<string, any>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly idGen: IdGenerator,
    @Optional() private readonly mailService?: MailService,
    @Optional() private readonly documentsService?: DocumentsService,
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
    if (this.tablesPromise) return this.tablesPromise;
    this.tablesPromise = (async () => {
      try {
        const check = await this.prisma.$queryRawUnsafe<Array<{ ready?: boolean }>>(
          `SELECT (
            to_regclass('public.saas_staff_extended_profiles') IS NOT NULL AND
            to_regclass('public.saas_payroll_runs') IS NOT NULL AND
            to_regclass('public.saas_payroll_auto_runs') IS NOT NULL AND
            to_regclass('public.saas_staff_settings') IS NOT NULL AND
            to_regclass('public.saas_salary_templates') IS NOT NULL AND
            to_regclass('public.saas_leave_templates') IS NOT NULL AND
            EXISTS (
              SELECT 1 FROM information_schema.columns
              WHERE table_schema = current_schema()
                AND table_name = 'saas_payroll_runs'
                AND column_name = 'breakdown'
            )
          ) AS ready`,
        ).catch(() => []);
        if (Array.isArray(check) && check[0]?.ready === true) {
          this.tablesEnsured = true;
          return true;
        }

        await Promise.all([
          this.prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS saas_staff_extended_profiles (
              staff_id TEXT NOT NULL,
              tenant_id TEXT NOT NULL,
              data JSONB NOT NULL DEFAULT '{}'::jsonb,
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              PRIMARY KEY (staff_id, tenant_id)
            )
          `),
          this.prisma.$executeRawUnsafe(`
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
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS saas_payroll_auto_runs (
              tenant_id TEXT NOT NULL,
              month TEXT NOT NULL,
              trigger_date TEXT NOT NULL,
              generated_count INT NOT NULL DEFAULT 0,
              ran_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              PRIMARY KEY (tenant_id, month)
            )
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS saas_staff_settings (
              tenant_id TEXT PRIMARY KEY,
              data JSONB NOT NULL DEFAULT '{}'::jsonb,
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `),
          this.prisma.$executeRawUnsafe(`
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
          `),
          this.prisma.$executeRawUnsafe(`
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
          `),
        ]);
        await this.prisma.$executeRawUnsafe(`
          ALTER TABLE saas_payroll_runs
            ADD COLUMN IF NOT EXISTS breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
            ALTER COLUMN present_days TYPE NUMERIC USING present_days::numeric,
            ALTER COLUMN leave_days TYPE NUMERIC USING leave_days::numeric,
            ALTER COLUMN lop_days TYPE NUMERIC USING lop_days::numeric
        `);
        this.tablesEnsured = true;
        return true;
      } catch {
        return false;
      } finally {
        this.tablesPromise = null;
      }
    })();
    return this.tablesPromise;
  }

  private hashPayrollPin(tenantId: string, staffId: string, pin: string): string {
    return crypto
      .createHmac('sha256', env.JWT_SECRET)
      .update(`${tenantId}:${staffId}:${pin}`)
      .digest('hex');
  }

  private applyPayrollPinPatch(
    tenantId: string,
    staffId: string,
    patch: Record<string, any>,
    rawPin?: string | null,
  ): void {
    if (rawPin === undefined) return;
    const trimmed = String(rawPin ?? '').trim();
    if (!trimmed) {
      patch.payrollPin = null;
      patch.payrollPinHash = null;
      return;
    }
    if (!/^\d{4}$/.test(trimmed)) {
      throw new DomainError('VALIDATION_ERROR', 'payrollPin must be a 4-digit PIN');
    }
    patch.payrollPinHash = this.hashPayrollPin(tenantId, staffId, trimmed);
    patch.payrollPin = null;
  }

  private inferRoleMeta(roleId?: string | null, roleKey?: string | null, roleName?: string | null) {
    const cleanKey = String(roleKey || '').trim().toUpperCase();
    const cleanId = String(roleId || '').trim();
    const derivedKey =
      cleanKey ||
      (cleanId ? cleanId.replace(/^rol_/i, '').replace(/[\s-]+/g, '_').toUpperCase() : 'TEACHER') ||
      'TEACHER';
    const defaultName =
      derivedKey === 'TEACHER'
        ? 'Teacher'
        : derivedKey
            .split('_')
            .filter(Boolean)
            .map((part) => part.charAt(0) + part.slice(1).toLowerCase())
            .join(' ');
    return {
      id: cleanId || `rol_${derivedKey.toLowerCase()}`,
      key: derivedKey,
      name: String(roleName || '').trim() || defaultName,
    };
  }

  private async resolveTenantRole(
    tenantId: string,
    dtoRoleId?: string | null,
    dtoRoleKey?: string | null,
    dtoRoleName?: string | null,
  ): Promise<{ id: string; key: string; name: string }> {
    const reqId = String(dtoRoleId || '').trim();
    const reqKey = String(dtoRoleKey || '').trim().toUpperCase();
    const reqName = String(dtoRoleName || '').trim();

    if (this.prisma.tenantRole?.findMany) {
      const roles: any[] = await this.prisma.tenantRole.findMany({
        where: { OR: [{ tenantId }, { tenantId: null }] },
        select: { id: true, tenantId: true, key: true, name: true },
      });
      const prioritized = [...roles].sort(
        (a, b) => (a.tenantId === tenantId ? 0 : 1) - (b.tenantId === tenantId ? 0 : 1),
      );
      const normalizedFromId = reqId ? reqId.replace(/^rol_/i, '').toUpperCase() : '';
      const matched =
        (reqId ? prioritized.find((r) => r.id === reqId) : undefined) ||
        (reqKey ? prioritized.find((r) => String(r.key || '').toUpperCase() === reqKey) : undefined) ||
        (reqId
          ? prioritized.find(
              (r) =>
                String(r.key || '').toUpperCase() === reqId.toUpperCase() ||
                String(r.key || '').toUpperCase() === normalizedFromId,
            )
          : undefined) ||
        (reqName
          ? prioritized.find((r) => String(r.name || '').trim().toLowerCase() === reqName.toLowerCase())
          : undefined) ||
        (!reqId && !reqKey && !reqName
          ? prioritized.find((r) => String(r.key || '').toUpperCase() === 'TEACHER')
          : undefined);

      if (!matched) {
        if (reqId.toLowerCase() === 'rol_teacher') {
          const teacherFallback = prioritized.find((r) => String(r.key || '').toUpperCase() === 'TEACHER');
          if (teacherFallback) {
            return {
              id: teacherFallback.id,
              key: teacherFallback.key || 'TEACHER',
              name: teacherFallback.name || 'Teacher',
            };
          }
        }
        throw new DomainError('VALIDATION_ERROR', `Invalid roleId '${reqId || reqKey || reqName}'`);
      }

      const inferred = this.inferRoleMeta(matched.id, matched.key || reqKey, matched.name || reqName);
      return {
        id: matched.id,
        key: inferred.key,
        name: inferred.name,
      };
    }

    if (this.prisma.tenantRole?.findFirst) {
      const matchedRole: any = reqId
        ? await this.prisma.tenantRole.findFirst({
            where: { id: reqId, OR: [{ tenantId }, { tenantId: null }] },
            select: { id: true, key: true, name: true },
          })
        : null;
      if (matchedRole) {
        const inferred = this.inferRoleMeta(matchedRole.id, matchedRole.key || reqKey, matchedRole.name || reqName);
        return { id: matchedRole.id, key: inferred.key, name: inferred.name };
      }

      const keyToFind = reqKey || (reqId ? reqId.replace(/^rol_/i, '').toUpperCase() : 'TEACHER');
      const fallbackRole: any = await this.prisma.tenantRole.findFirst({
        where: { key: keyToFind, OR: [{ tenantId }, { tenantId: null }] },
        select: { id: true, key: true, name: true },
      });
      if (!fallbackRole) {
        throw new DomainError('VALIDATION_ERROR', `Invalid roleId '${reqId || reqKey}'`);
      }
      const inferred = this.inferRoleMeta(fallbackRole.id, fallbackRole.key || keyToFind, fallbackRole.name || reqName);
      return { id: fallbackRole.id, key: inferred.key, name: inferred.name };
    }

    return this.inferRoleMeta(reqId, reqKey, reqName);
  }

  private async resolveAndEnrichAssignments(tenantId: string, assignments: any[]) {
    if (!Array.isArray(assignments) || assignments.length === 0) {
      return [];
    }

    const classIds = Array.from(new Set(assignments.map((a) => String(a?.classId || '').trim()).filter(Boolean)));
    const sectionIds = Array.from(new Set(assignments.map((a) => String(a?.sectionId || '').trim()).filter(Boolean)));
    const subjectIds = Array.from(new Set(assignments.map((a) => String(a?.subjectId || '').trim()).filter(Boolean)));

    const [classes, sections, subjects] = await Promise.all([
      classIds.length === 0
        ? Promise.resolve([])
        : this.prisma.schoolClass?.findMany
          ? this.prisma.schoolClass.findMany({
              where: { tenantId, id: { in: classIds } },
              select: { id: true, name: true },
            })
          : this.prisma.schoolClass?.findFirst
            ? Promise.all(
                classIds.map((id) => this.prisma.schoolClass.findFirst({ where: { tenantId, id } })),
              ).then((rows) => rows.filter(Boolean))
            : Promise.resolve([]),
      sectionIds.length === 0
        ? Promise.resolve([])
        : this.prisma.classSection?.findMany
          ? this.prisma.classSection.findMany({
              where: { tenantId, id: { in: sectionIds } },
              select: { id: true, classId: true, name: true },
            })
          : this.prisma.classSection?.findFirst
            ? Promise.all(
                sectionIds.map((id) => this.prisma.classSection.findFirst({ where: { tenantId, id } })),
              ).then((rows) => rows.filter(Boolean))
            : Promise.resolve([]),
      subjectIds.length === 0
        ? Promise.resolve([])
        : this.prisma.schoolSubject?.findMany
          ? this.prisma.schoolSubject.findMany({
              where: { tenantId, id: { in: subjectIds } },
              select: { id: true, name: true },
            })
          : this.prisma.schoolSubject?.findFirst
            ? Promise.all(
                subjectIds.map((id) => this.prisma.schoolSubject.findFirst({ where: { tenantId, id } })),
              ).then((rows) => rows.filter(Boolean))
            : Promise.resolve([]),
    ]);

    const classMap = new Map<string, any>((classes as any[]).map((c) => [c.id, c]));
    const sectionMap = new Map<string, any>((sections as any[]).map((s) => [s.id, s]));
    const subjectMap = new Map<string, any>((subjects as any[]).map((sub) => [sub.id, sub]));

    const hasClassLookup = Boolean(this.prisma.schoolClass?.findMany || this.prisma.schoolClass?.findFirst);
    const hasSectionLookup = Boolean(this.prisma.classSection?.findMany || this.prisma.classSection?.findFirst);
    const hasSubjectLookup = Boolean(this.prisma.schoolSubject?.findMany || this.prisma.schoolSubject?.findFirst);

    return assignments.map((a) => {
      const cls = classMap.get(a.classId);
      if (hasClassLookup && !cls) {
        throw new DomainError('NOT_FOUND', `Assigned class '${a.classId}' not found in this school`);
      }
      const sec = sectionMap.get(a.sectionId);
      if (hasSectionLookup && (!sec || sec.classId !== a.classId)) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `Assigned section '${a.sectionId}' does not belong to class '${a.classId}' in this school`,
        );
      }
      const subj = a.subjectId ? subjectMap.get(a.subjectId) : null;
      if (a.subjectId && hasSubjectLookup && !subj) {
        throw new DomainError('NOT_FOUND', `Assigned subject '${a.subjectId}' not found in this school`);
      }
      return {
        classId: a.classId,
        className: cls?.name || a.className || '',
        sectionId: a.sectionId,
        sectionName: sec?.name || a.sectionName || '',
        subjectId: a.subjectId || '',
        subjectName: subj?.name || a.subjectName || '',
        isClassTeacher: Boolean(a.isClassTeacher),
      };
    });
  }

  private async syncAssignmentLinks(
    tenantId: string,
    staffId: string,
    staffName: string,
    nextAssignments: any[],
    prevAssignments: any[] = [],
    dbClient?: any,
  ): Promise<void> {
    const db = dbClient || this.prisma;
    const nextClassTeacherSecIds = Array.from(
      new Set(nextAssignments.filter((a) => a?.isClassTeacher && a?.sectionId).map((a) => String(a.sectionId))),
    );
    const prevClassTeacherSecIds = Array.from(
      new Set(prevAssignments.filter((a) => a?.isClassTeacher && a?.sectionId).map((a) => String(a.sectionId))),
    );
    const removedClassTeacherSecIds = prevClassTeacherSecIds.filter((id) => !nextClassTeacherSecIds.includes(id));

    if (removedClassTeacherSecIds.length > 0 && db.classSection?.updateMany) {
      await db.classSection.updateMany({
        where: { tenantId, id: { in: removedClassTeacherSecIds }, classTeacherId: staffId },
        data: { classTeacherId: null, classTeacherName: null },
      });
    }
    if (nextClassTeacherSecIds.length > 0 && db.classSection?.updateMany) {
      await db.classSection.updateMany({
        where: { tenantId, id: { in: nextClassTeacherSecIds } },
        data: { classTeacherId: staffId, classTeacherName: staffName },
      });
    }

    if (typeof db.$executeRawUnsafe === 'function') {
      try {
        await db.$executeRawUnsafe(`
          CREATE TABLE IF NOT EXISTS saas_section_subject_mappings (
            id VARCHAR(64) PRIMARY KEY,
            tenant_id VARCHAR(64) NOT NULL,
            section_id VARCHAR(64) NOT NULL,
            subject_id VARCHAR(64) NOT NULL,
            teacher_id VARCHAR(64),
            updated_at TIMESTAMP DEFAULT NOW(),
            UNIQUE(tenant_id, section_id, subject_id)
          )
        `);

        const nextPairs = new Set(
          nextAssignments
            .filter((a) => a?.sectionId && a?.subjectId)
            .map((a) => `${a.sectionId}::${a.subjectId}`),
        );
        for (const prev of prevAssignments) {
          if (prev?.sectionId && prev?.subjectId && !nextPairs.has(`${prev.sectionId}::${prev.subjectId}`)) {
            await db.$executeRawUnsafe(
              `UPDATE saas_section_subject_mappings
               SET teacher_id = NULL, updated_at = NOW()
               WHERE tenant_id = $1 AND section_id = $2 AND subject_id = $3 AND teacher_id = $4`,
              tenantId,
              prev.sectionId,
              prev.subjectId,
              staffId,
            );
          }
        }
        for (const a of nextAssignments) {
          if (a?.sectionId && a?.subjectId) {
            const ssmId = await this.idGen.nextId('SSM', tenantId);
            await db.$executeRawUnsafe(
              `INSERT INTO saas_section_subject_mappings (id, tenant_id, section_id, subject_id, teacher_id, updated_at)
               VALUES ($1, $2, $3, $4, $5, NOW())
               ON CONFLICT (tenant_id, section_id, subject_id)
               DO UPDATE SET teacher_id = EXCLUDED.teacher_id, updated_at = NOW()`,
              ssmId,
              tenantId,
              a.sectionId,
              a.subjectId,
              staffId,
            );
          }
        }
      } catch {
        // ignore if raw SQL is not supported on unit test mock
      }
    }
  }

  private async findUserByIdInTenant(tenantId: string, userId: string): Promise<any | null> {
    if (!userId) return null;
    if (this.prisma.user?.findUnique) {
      const u = await this.prisma.user.findUnique({ where: { id: userId } });
      if (u && (!u.tenantId || u.tenantId === tenantId)) return u;
      return null;
    }
    if (this.prisma.user?.findFirst) {
      return this.prisma.user.findFirst({ where: { id: userId, tenantId } });
    }
    return null;
  }

  private pickExtendedProfile(source: Record<string, any>): Record<string, any> {
    const ext: Record<string, any> = {};
    for (const key of EXTENDED_PROFILE_KEYS) {
      if (source[key] !== undefined) {
        const val = source[key];
        if (NULLABLE_EXTENDED_STRING_KEYS.has(key) && (val === '' || val === null)) {
          ext[key] = null;
        } else {
          ext[key] = val;
        }
      }
    }
    return ext;
  }

  private async getExtendedProfilesMap(tenantId: string): Promise<Map<string, Record<string, any>>> {
    const map = new Map<string, Record<string, any>>();
    const prefix = `${tenantId}:`;
    for (const [k, v] of this.extFallback.entries()) {
      if (k.startsWith(prefix)) {
        map.set(k.slice(prefix.length), v);
      }
    }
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
    const fallback = this.extFallback.get(`${tenantId}:${staffId}`) || {};
    if (!(await this.ensureHrTables())) return fallback;
    try {
      const rows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT data FROM saas_staff_extended_profiles WHERE staff_id = $1 AND tenant_id = $2`,
        staffId,
        tenantId,
      );
      return rows?.[0]?.data && typeof rows[0].data === 'object' ? rows[0].data : fallback;
    } catch {
      return fallback;
    }
  }

  private async upsertExtendedProfile(tenantId: string, staffId: string, patch: Record<string, any>): Promise<Record<string, any>> {
    const existing = await this.getExtendedProfile(tenantId, staffId);
    const merged = { ...existing, ...patch };
    if (Object.keys(merged).length === 0) {
      return merged;
    }
    if (!(await this.ensureHrTables())) {
      this.extFallback.set(`${tenantId}:${staffId}`, merged);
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
      this.extFallback.set(`${tenantId}:${staffId}`, merged);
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
      statusReason: ext.statusReason || null,
      statusEffectiveDate: ext.statusEffectiveDate || null,
      photoUrl: ext.photoUrl || s.photoUrl || null,
      signatureImage: ext.signatureImage || null,
      assignments: Array.isArray(s.assignments) ? s.assignments : [],
      userId: s.userId || null,
      employeeType: ext.employeeType || 'Full Time',
      reportingManager: ext.reportingManager || null,
      workLocation: ext.workLocation || null,
      experienceYears:
        ext.experienceYears !== undefined && ext.experienceYears !== null && ext.experienceYears !== ''
          ? Number(ext.experienceYears)
          : null,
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

  private buildSalaryHistoryEntry(
    salaryConfig: {
      effectiveFrom?: string;
      payType?: string;
      grossSalary: number;
      totalDeductions: number;
      netSalary: number;
    },
    templateName: string,
  ) {
    return {
      effectiveFrom: salaryConfig.effectiveFrom,
      templateName,
      payType: salaryConfig.payType,
      grossSalary: salaryConfig.grossSalary,
      totalDeductions: salaryConfig.totalDeductions,
      netSalary: salaryConfig.netSalary,
      updatedAt: new Date().toISOString(),
    };
  }

  private async resolveCurrentLeavePeriod(tenantId: string): Promise<{ periodStart: string; periodEnd: string }> {
    const todayStr = this.clock.today();
    const currentYear = todayStr.slice(0, 4);
    if (typeof this.prisma.saasAcademicSession?.findFirst === 'function') {
      const activeSession = await this.prisma.saasAcademicSession
        .findFirst({ where: { tenantId, isActive: true } })
        .catch(() => null);
      if (
        activeSession?.startDate &&
        activeSession?.endDate &&
        todayStr >= activeSession.startDate &&
        todayStr <= activeSession.endDate
      ) {
        return { periodStart: activeSession.startDate, periodEnd: activeSession.endDate };
      }
    }
    return { periodStart: `${currentYear}-01-01`, periodEnd: `${currentYear}-12-31` };
  }

  private computeApprovedLeaveDaysInPeriod(leave: any, periodStart: string, periodEnd: string): number {
    const fromDate = leave?.fromDate ? String(leave.fromDate).slice(0, 10) : '';
    const toDate = leave?.toDate ? String(leave.toDate).slice(0, 10) : fromDate;

    if (fromDate && toDate) {
      if (fromDate > periodEnd || toDate < periodStart) {
        return 0;
      }
      if (leave?.halfDay) {
        return 0.5;
      }
      if (fromDate >= periodStart && toDate <= periodEnd) {
        return Number(leave?.days || 1);
      }
      const clampedStart = fromDate > periodStart ? fromDate : periodStart;
      const clampedEnd = toDate < periodEnd ? toDate : periodEnd;
      const startMs = new Date(`${clampedStart}T00:00:00Z`).getTime();
      const endMs = new Date(`${clampedEnd}T00:00:00Z`).getTime();
      if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) {
        return 0;
      }
      return Math.floor((endMs - startMs) / (1000 * 60 * 60 * 24)) + 1;
    }

    return leave?.halfDay ? 0.5 : Number(leave?.days || 1);
  }

  private async buildStaffLeaveBalance(
    tenantId: string,
    ext: Record<string, any>,
    settings: any,
    approvedLeaves: any[],
    periodStart: string,
    periodEnd: string,
  ): Promise<Array<{ type: string; total: number; used: number }>> {
    const usedByType = new Map<string, number>();
    for (const l of approvedLeaves || []) {
      const daysUsed = this.computeApprovedLeaveDaysInPeriod(l, periodStart, periodEnd);
      if (daysUsed <= 0) continue;
      const leaveType = String(l.type || 'CASUAL').toUpperCase();
      usedByType.set(leaveType, Number(((usedByType.get(leaveType) || 0) + daysUsed).toFixed(1)));
    }

    const quotaMap = new Map<string, number>(
      (settings?.leaveTypes || []).map((lt: any) => [String(lt.id || '').toUpperCase(), Number(lt.daysPerYear || 0)]),
    );
    let activeLeaveTemplateQuotas: any[] | null = Array.isArray(ext?.leaveConfig?.quotas)
      ? ext.leaveConfig.quotas
      : null;
    if (!activeLeaveTemplateQuotas && (ext?.leaveTemplateId || ext?.leaveTemplate)) {
      const lTemplates = await this.getLeaveTemplates(tenantId);
      const matched = lTemplates.find(
        (t) => t.id === ext.leaveTemplateId || t.name.toLowerCase() === String(ext.leaveTemplate || '').toLowerCase(),
      );
      if (matched) activeLeaveTemplateQuotas = matched.quotas;
    }
    if (Array.isArray(activeLeaveTemplateQuotas)) {
      for (const q of activeLeaveTemplateQuotas) {
        quotaMap.set(String(q.type || '').toUpperCase(), Number(q.daysPerYear || 0));
      }
    }

    const defaultTotals: Record<string, number> = {
      CASUAL: 12,
      SICK: 10,
      EARNED: 15,
      MATERNITY: 0,
      OTHER: 0,
      UNPAID: 0,
    };

    const orderedTypes = ['CASUAL', 'SICK', 'EARNED', 'MATERNITY', 'OTHER', 'UNPAID'];
    for (const key of quotaMap.keys()) {
      if (key && !orderedTypes.includes(key)) orderedTypes.push(key);
    }
    for (const key of usedByType.keys()) {
      if (key && !orderedTypes.includes(key)) orderedTypes.push(key);
    }

    const balances: Array<{ type: string; total: number; used: number }> = [];
    for (const type of orderedTypes) {
      const used = usedByType.get(type) ?? 0;
      const alwaysShow = type === 'CASUAL' || type === 'SICK';
      if (!alwaysShow && !quotaMap.has(type) && used <= 0) {
        continue;
      }
      balances.push({
        type,
        total: quotaMap.get(type) ?? defaultTotals[type] ?? 0,
        used,
      });
    }
    return balances;
  }

  private formatLeave(l: any) {
    const halfDay = Boolean(l.halfDay);
    return {
      id: l.id,
      staffId: l.staffId,
      staffName: l.staffName,
      type: l.type,
      fromDate: l.fromDate,
      toDate: l.toDate,
      days: halfDay ? 0.5 : Number(l.days ?? 1),
      halfDay,
      reason: l.reason,
      status: l.status,
      decidedBy: l.decidedBy || null,
      decidedAt: l.decidedAt ? (l.decidedAt instanceof Date ? l.decidedAt.toISOString() : String(l.decidedAt)) : null,
      decisionNote: l.decisionNote || null,
      createdAt: l.createdAt ? (l.createdAt instanceof Date ? l.createdAt.toISOString() : String(l.createdAt)) : new Date().toISOString(),
    };
  }

  async getStaff(tenantId: string, query: StaffQueryDto) {
    assertTenantId(tenantId);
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
    assertTenantId(tenantId);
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

    // Resolve role strictly against TenantRole (honoring dto.roleId / roleKey / roleName)
    const resolvedRole = await this.resolveTenantRole(tenantId, dto.roleId, dto.roleKey, dto.roleName);
    const resolvedRoleId = resolvedRole.id;

    const tenant = await (this.prisma.tenant?.findFirst({
      where: { id: tenantId },
      select: { slug: true, name: true },
    }) ?? Promise.resolve(null));

    const staffId = await this.idGen.nextId('STF', tenantId);
    let employeeCode = String(dto.employeeCode || '').trim();
    if (!employeeCode || employeeCode.toUpperCase() === 'AUTO') {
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

    const enrichedAssignments = await this.resolveAndEnrichAssignments(tenantId, dto.assignments || []);
    const fullName = `${dto.firstName} ${dto.lastName}`.trim();
    const initialStatus = dto.status || 'ACTIVE';
    const linkedUserStatus =
      initialStatus === 'RESIGNED' || initialStatus === 'TERMINATED' ? 'INACTIVE' : 'ACTIVE';
    const cleanEmail = dto.email && dto.email.trim() ? dto.email.trim() : null;
    const shouldProvisionLogin = Boolean(
      (dto.createLogin !== false && cleanEmail) || (dto.createLogin === true && dto.phone),
    );
    const loginEmail = cleanEmail || `${employeeCode.toLowerCase()}@staff.local`;

    let existingUser: any = null;
    if (shouldProvisionLogin) {
      existingUser = await this.prisma.user.findFirst({
        where: { email: loginEmail, tenantId },
      });
      if (existingUser) {
        const linkedStaff = existingUser.linkedStaffId
          ? await this.prisma.saasStaff.findFirst({ where: { id: existingUser.linkedStaffId, tenantId } })
          : await this.prisma.saasStaff.findFirst({ where: { tenantId, userId: existingUser.id } });
        if (linkedStaff) {
          throw new DomainError(
            'DUPLICATE_ENTRY',
            `User '${loginEmail}' is already linked to another staff member in this school`,
          );
        }
      }
    }

    let userId: string | null = existingUser ? existingUser.id : null;
    let tempPassword: string | null = null;
    let passwordHash: string | null = null;
    if (shouldProvisionLogin && !existingUser) {
      userId = await this.idGen.nextId('USR', tenantId);
      tempPassword = crypto.randomBytes(6).toString('base64url').slice(0, 10);
      passwordHash = await argon2.hash(tempPassword, {
        type: argon2.argon2id,
      });
    } else if (shouldProvisionLogin && existingUser && !existingUser.passwordHash) {
      tempPassword = crypto.randomBytes(6).toString('base64url').slice(0, 10);
      passwordHash = await argon2.hash(tempPassword, {
        type: argon2.argon2id,
      });
    }

    const runTx = async <T>(fn: (tx: any) => Promise<T>): Promise<T> =>
      typeof this.prisma.$transaction === 'function' ? this.prisma.$transaction(fn) : fn(this.prisma);

    const staff = await runTx(async (tx) => {
      if (shouldProvisionLogin) {
        if (!existingUser && userId && passwordHash) {
          await tx.user.create({
            data: {
              id: userId,
              tenantId,
              name: fullName,
              email: loginEmail,
              phone: dto.phone,
              passwordHash,
              roleId: resolvedRole.id,
              roleKey: resolvedRole.key,
              roleName: resolvedRole.name,
              status: linkedUserStatus,
              mustChangePassword: true,
              linkedStaffId: staffId,
            },
          });
        } else if (existingUser) {
          await tx.user.update({
            where: { id: existingUser.id },
            data: {
              name: fullName,
              phone: dto.phone || existingUser.phone,
              roleId: resolvedRole.id,
              roleKey: resolvedRole.key,
              roleName: resolvedRole.name,
              linkedStaffId: staffId,
              ...(passwordHash
                ? { passwordHash, mustChangePassword: true, status: linkedUserStatus }
                : { status: linkedUserStatus }),
            },
          });
        }
      }

      const createdStaff = await tx.saasStaff.create({
        data: {
          id: staffId,
          tenantId,
          employeeCode,
          firstName: dto.firstName,
          lastName: dto.lastName,
          fullName,
          gender: dto.gender,
          dob: dto.dob,
          email: cleanEmail,
          phone: dto.phone,
          designation: dto.designation,
          department: dto.department,
          joiningDate: dto.joiningDate,
          qualification: dto.qualification || null,
          salaryGrade: dto.salaryGrade || null,
          photoUrl: dto.photoUrl || null,
          roleId: resolvedRoleId,
          status: initialStatus,
          assignments: enrichedAssignments,
          userId,
        },
      });

      await this.syncAssignmentLinks(tenantId, staffId, fullName, enrichedAssignments, [], tx);
      return createdStaff;
    });

    const extPatch = this.pickExtendedProfile(dto as any);
    this.applyPayrollPinPatch(tenantId, staffId, extPatch, (dto as any).payrollPin);
    if (extPatch.salaryConfig) {
      const computed = this.computeSalarySummary(extPatch.salaryConfig);
      extPatch.salaryConfig = computed.salaryConfig;
      if (computed.salaryConfig.templateName) {
        extPatch.salaryTemplate = computed.salaryConfig.templateName;
      }
      extPatch.salaryHistory = [
        this.buildSalaryHistoryEntry(
          computed.salaryConfig,
          computed.salaryConfig.templateName || 'Custom Structure',
        ),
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
        extPatch.salaryHistory = [this.buildSalaryHistoryEntry(computed.salaryConfig, matched.name)];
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

    if (this.mailService && dto.createLogin !== false && cleanEmail && tempPassword && linkedUserStatus === 'ACTIVE') {
      const frontendUrl = process.env.FRONTEND_URL || process.env.APP_URL || 'http://localhost:5173';
      const slugParam = tenant?.slug ? `slug=${encodeURIComponent(tenant.slug)}&` : '';
      const loginUrl = `${frontendUrl}/login?${slugParam}email=${encodeURIComponent(cleanEmail)}`;

      this.mailService
        .sendPortalInvitationEmail({
          toEmail: cleanEmail,
          userName: fullName,
          schoolName: tenant?.name || 'School Administration',
          roleName: resolvedRole.name,
          roleIdLabel: 'Employee ID',
          userId: employeeCode,
          tempPassword,
          loginUrl,
          tenantId,
        })
        .catch((err) => {
          this.logger.error(`Failed to send staff invitation email to ${cleanEmail}: ${err.message}`);
        });
    }

    return this.formatStaff(staff, savedExt);
  }

  async getStaffById(tenantId: string, staffId: string) {
    assertTenantId(tenantId);
    const staff = await this.prisma.saasStaff.findFirst({
      where: { id: staffId, tenantId },
    });
    if (!staff) {
      throw new DomainError('NOT_FOUND', 'Staff member not found');
    }

    const { periodStart, periodEnd } = await this.resolveCurrentLeavePeriod(tenantId);
    const [attRecords, approvedLeaves, ext, settings] = await Promise.all([
      this.prisma.saasStaffAttendance?.findMany({
        where: { tenantId, staffId },
        select: { status: true },
      }) ?? Promise.resolve([]),
      this.prisma.saasLeave?.findMany({
        where: {
          tenantId,
          staffId,
          status: 'APPROVED',
          fromDate: { lte: periodEnd },
          toDate: { gte: periodStart },
        },
        select: { type: true, days: true, halfDay: true, fromDate: true, toDate: true },
      }) ?? Promise.resolve([]),
      this.getExtendedProfile(tenantId, staffId),
      this.getStaffSettings(tenantId),
    ]);

    const hasAttModel = Boolean(this.prisma.saasStaffAttendance?.findMany);
    let present = 20;
    let absent = 1;
    let leave = 2;
    let late = 0;
    let halfDay = 0;
    let percent = 95;

    if (hasAttModel) {
      const fullPresent = attRecords.filter((a) => a.status === 'PRESENT').length;
      late = attRecords.filter((a) => a.status === 'LATE').length;
      halfDay = attRecords.filter((a) => a.status === 'HALF_DAY').length;
      absent = attRecords.filter((a) => a.status === 'ABSENT').length;
      leave = attRecords.filter((a) => a.status === 'ON_LEAVE').length;
      const totalAtt = attRecords.length;
      const effectivePresent = fullPresent + late + 0.5 * halfDay;
      present = Number(effectivePresent.toFixed(1));
      percent = totalAtt > 0 ? Math.round((effectivePresent / totalAtt) * 100) : 0;
    }

    const leaveBalance = await this.buildStaffLeaveBalance(
      tenantId,
      ext,
      settings,
      approvedLeaves,
      periodStart,
      periodEnd,
    );

    return {
      staff: this.formatStaff(staff, ext),
      attendanceSummary: {
        present,
        absent,
        leave,
        late,
        halfDay,
        percent,
      },
      leaveBalance,
    };
  }

  async updateStaff(tenantId: string, staffId: string, dto: StaffUpdateDto) {
    assertTenantId(tenantId);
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
    if (dto.email !== undefined) updateData.email = dto.email && dto.email.trim() ? dto.email.trim() : null;
    if (dto.designation) updateData.designation = dto.designation;
    if (dto.department) updateData.department = dto.department;
    if (dto.joiningDate) updateData.joiningDate = dto.joiningDate;
    if (dto.qualification !== undefined) updateData.qualification = dto.qualification || null;
    if (dto.phone) updateData.phone = dto.phone;
    if (dto.salaryGrade !== undefined) updateData.salaryGrade = dto.salaryGrade;
    if (dto.photoUrl !== undefined) updateData.photoUrl = dto.photoUrl || null;
    if (dto.status !== undefined) updateData.status = dto.status;

    let resolvedRole: { id: string; key: string; name: string } | null = null;
    if (dto.roleId || dto.roleKey || dto.roleName) {
      resolvedRole = await this.resolveTenantRole(tenantId, dto.roleId, dto.roleKey, dto.roleName);
      updateData.roleId = resolvedRole.id;
    }

    let enrichedAssignments: any[] | undefined;
    if (dto.assignments !== undefined) {
      enrichedAssignments = await this.resolveAndEnrichAssignments(tenantId, dto.assignments);
      updateData.assignments = enrichedAssignments;
    }

    const existingExt = await this.getExtendedProfile(tenantId, staffId);
    const extPatch = this.pickExtendedProfile(dto as any);
    this.applyPayrollPinPatch(tenantId, staffId, extPatch, (dto as any).payrollPin);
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
    } else if (
      dto.leaveTemplateId === null ||
      dto.leaveTemplateId === '' ||
      dto.leaveTemplate === null ||
      dto.leaveTemplate === ''
    ) {
      extPatch.leaveTemplateId = null;
      extPatch.leaveTemplate = null;
      extPatch.leaveConfig = null;
    }

    if (extPatch.salaryConfig) {
      const computed = this.computeSalarySummary(extPatch.salaryConfig);
      extPatch.salaryConfig = computed.salaryConfig;
      extPatch.salaryTemplate =
        computed.salaryConfig.templateName ||
        (extPatch.salaryTemplate !== undefined ? extPatch.salaryTemplate : existingExt.salaryTemplate) ||
        null;
      const prevHistory = Array.isArray(existingExt.salaryHistory) ? existingExt.salaryHistory : [];
      extPatch.salaryHistory = [
        this.buildSalaryHistoryEntry(
          computed.salaryConfig,
          computed.salaryConfig.templateName || 'Custom Structure',
        ),
        ...prevHistory,
      ].slice(0, 20);
      if (updateData.salaryGrade === undefined) {
        updateData.salaryGrade = computed.compactGrade;
      }
    } else if (dto.salaryConfig === null || extPatch.salaryTemplate === null) {
      extPatch.salaryTemplate = null;
      extPatch.salaryConfig = null;
      if (updateData.salaryGrade === undefined && existingExt.salaryConfig) {
        updateData.salaryGrade = null;
      }
    } else if (extPatch.salaryTemplate) {
      const templates = await this.getSalaryTemplates(tenantId);
      const matched = templates.find(
        (t) =>
          t.id === extPatch.salaryTemplate ||
          t.name.toLowerCase() === String(extPatch.salaryTemplate).toLowerCase(),
      );
      if (matched) {
        const prevCfg = existingExt.salaryConfig;
        const sameTemplateUnchanged =
          Boolean(prevCfg) &&
          (prevCfg.templateId === matched.id ||
            String(prevCfg.templateName || '').toLowerCase() === matched.name.toLowerCase()) &&
          Number(prevCfg.baseAmount || 0) === Number(matched.baseAmount || 0) &&
          Array.isArray(prevCfg.components) &&
          prevCfg.components.length === (Array.isArray(matched.components) ? matched.components.length : 0);

        extPatch.salaryTemplate = matched.name;
        if (!sameTemplateUnchanged) {
          const computed = this.computeSalarySummary({
            templateId: matched.id,
            templateName: matched.name,
            payType: matched.payType,
            baseAmount: matched.baseAmount,
            components: matched.components,
          });
          extPatch.salaryConfig = computed.salaryConfig;
          const prevHistory = Array.isArray(existingExt.salaryHistory) ? existingExt.salaryHistory : [];
          extPatch.salaryHistory = [
            this.buildSalaryHistoryEntry(computed.salaryConfig, matched.name),
            ...prevHistory,
          ].slice(0, 20);
          if (updateData.salaryGrade === undefined) {
            updateData.salaryGrade = computed.compactGrade;
          }
        }
      }
    }

    const runTx = async <T>(fn: (tx: any) => Promise<T>): Promise<T> =>
      typeof this.prisma.$transaction === 'function' ? this.prisma.$transaction(fn) : fn(this.prisma);

    const updated = await runTx(async (tx) => {
      const nextStaff = await tx.saasStaff.update({
        where: { id: staffId },
        data: updateData,
      });

      if (existing.userId) {
        const userSync: any = {};
        if (updateData.fullName) userSync.name = updateData.fullName;
        if (dto.email && dto.email.trim()) userSync.email = dto.email.trim();
        if (dto.phone) userSync.phone = dto.phone;
        if (resolvedRole) {
          userSync.roleId = resolvedRole.id;
          userSync.roleKey = resolvedRole.key;
          userSync.roleName = resolvedRole.name;
        }
        if (dto.status === 'RESIGNED' || dto.status === 'TERMINATED') {
          userSync.status = 'INACTIVE';
        } else if (dto.status === 'ACTIVE' || dto.status === 'ON_LEAVE') {
          userSync.status = 'ACTIVE';
        }
        if (Object.keys(userSync).length > 0 && tx.user?.update) {
          await tx.user.update({ where: { id: existing.userId }, data: userSync }).catch(() => {});
        }
        if ((dto.status === 'RESIGNED' || dto.status === 'TERMINATED') && tx.refreshToken?.updateMany) {
          await tx.refreshToken
            .updateMany({ where: { userId: existing.userId, isRevoked: false }, data: { isRevoked: true } })
            .catch(() => {});
        }
      }

      if (enrichedAssignments !== undefined || updateData.fullName) {
        await this.syncAssignmentLinks(
          tenantId,
          staffId,
          nextStaff.fullName,
          enrichedAssignments !== undefined
            ? enrichedAssignments
            : Array.isArray(nextStaff.assignments)
              ? nextStaff.assignments
              : [],
          Array.isArray(existing.assignments) ? existing.assignments : [],
          tx,
        );
      }

      return nextStaff;
    });

    const savedExt =
      Object.keys(extPatch).length > 0
        ? await this.upsertExtendedProfile(tenantId, staffId, extPatch)
        : existingExt;

    return this.formatStaff(updated, savedExt);
  }

  async updateStatus(tenantId: string, staffId: string, dto: StaffStatusDto) {
    assertTenantId(tenantId);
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

    if ((dto.status === 'RESIGNED' || dto.status === 'TERMINATED') && existing.userId) {
      await this.prisma.user
        .update({ where: { id: existing.userId }, data: { status: 'INACTIVE' } })
        .catch(() => {});
      await this.prisma.refreshToken
        ?.updateMany({ where: { userId: existing.userId, isRevoked: false }, data: { isRevoked: true } })
        .catch(() => {});
    } else if ((dto.status === 'ACTIVE' || dto.status === 'ON_LEAVE') && existing.userId) {
      await this.prisma.user
        .update({ where: { id: existing.userId }, data: { status: 'ACTIVE' } })
        .catch(() => {});
    }

    let ext = await this.getExtendedProfile(tenantId, staffId);
    const statusPatch: Record<string, any> = {};
    if (dto.reason !== undefined) {
      statusPatch.statusReason = dto.reason?.trim() || null;
    }
    if (dto.effectiveDate !== undefined) {
      statusPatch.statusEffectiveDate = dto.effectiveDate?.trim() || null;
    }
    if (Object.keys(statusPatch).length > 0) {
      ext = await this.upsertExtendedProfile(tenantId, staffId, statusPatch);
    }

    return this.formatStaff(updated, ext);
  }

  async deleteStaff(tenantId: string, staffId: string) {
    assertTenantId(tenantId);
    const existing = await this.prisma.saasStaff.findFirst({
      where: { id: staffId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Staff member not found');
    }

    if (this.prisma.classSection?.updateMany) {
      await this.prisma.classSection
        .updateMany({
          where: { tenantId, classTeacherId: staffId },
          data: { classTeacherId: null, classTeacherName: null },
        })
        .catch(() => {});
    }
    if (typeof this.prisma.$executeRawUnsafe === 'function') {
      await this.prisma
        .$executeRawUnsafe(
          `UPDATE saas_section_subject_mappings SET teacher_id = NULL, updated_at = NOW() WHERE tenant_id = $1 AND teacher_id = $2`,
          tenantId,
          staffId,
        )
        .catch(() => {});
    }

    if (existing.userId) {
      await this.prisma.user
        .update({ where: { id: existing.userId }, data: { status: 'INACTIVE', linkedStaffId: null } })
        .catch(() => {});
      await this.prisma.refreshToken
        ?.updateMany({ where: { userId: existing.userId, isRevoked: false }, data: { isRevoked: true } })
        .catch(() => {});
    }

    await this.prisma.saasStaff.delete({
      where: { id: staffId },
    });

    this.extFallback.delete(`${tenantId}:${staffId}`);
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

  private hasElevatedRole(actor?: { roleKey?: string; isPlatformOwner?: boolean }): boolean {
    if (actor?.isPlatformOwner) return true;
    const role = String(actor?.roleKey || '').toUpperCase();
    return role === 'PLATFORM_OWNER' || role === 'SUPER_ADMIN';
  }

  private hasActorPermission(
    actor: { roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean } | undefined,
    requiredPermissions: string[],
    legacyFallbackRoles: string[],
  ): boolean {
    if (!actor) return false;
    if (this.hasElevatedRole(actor)) return true;
    if (Array.isArray(actor.permissions)) {
      return requiredPermissions.some((p) => actor.permissions!.includes(p));
    }
    const role = String(actor.roleKey || '').toUpperCase();
    return legacyFallbackRoles.includes(role);
  }

  async applyLeave(
    tenantId: string,
    userId: string,
    dto: LeaveApplyDto,
    actorOrRoleKey?: string | { userId?: string; roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean },
  ) {
    assertTenantId(tenantId);
    if (dto.fromDate > dto.toDate) {
      throw new DomainError('VALIDATION_ERROR', 'toDate cannot be before fromDate');
    }

    const staff = dto.staffId
      ? await this.prisma.saasStaff.findFirst({ where: { id: dto.staffId, tenantId } })
      : await this.resolveMyStaff(tenantId, userId);
    if (!staff && dto.staffId) {
      throw new DomainError('NOT_FOUND', 'Staff member not found');
    }

    const actor =
      typeof actorOrRoleKey === 'string'
        ? { userId, roleKey: actorOrRoleKey }
        : actorOrRoleKey;
    const canApplyForOthers =
      !actor ||
      this.hasActorPermission(
        actor,
        ['leave.approve', 'staff.update'],
        ['PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL'],
      );

    if (dto.staffId && staff && !canApplyForOthers && staff.userId !== userId) {
      const ownStaff = await this.resolveMyStaff(tenantId, userId);
      if (!ownStaff || ownStaff.id !== staff.id) {
        throw new DomainError('FORBIDDEN', 'You can only apply leave for your own staff profile');
      }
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

  async getLeaves(
    tenantId: string,
    query: LeavesListQueryDto,
    actor?: { userId?: string; roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean },
  ) {
    assertTenantId(tenantId);
    const { page, pageSize, status, staffId, from, to } = query;
    const skip = (page - 1) * pageSize;

    const where: any = { tenantId };
    if (status) where.status = status;
    if (staffId) where.staffId = staffId;
    if (from) where.fromDate = { gte: from };
    if (to) where.toDate = { lte: to };

    if (actor?.userId) {
      const canViewAll = this.hasActorPermission(
        actor,
        ['leave.approve', 'leave.view', 'staff.view'],
        ['PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL'],
      );
      if (!canViewAll) {
        const ownStaff = await this.resolveMyStaff(tenantId, actor.userId);
        where.staffId = ownStaff ? ownStaff.id : `stf_${actor.userId}`;
      }
    }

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
    assertTenantId(tenantId);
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

    const [staff, tenant] = await Promise.all([
      this.prisma.saasStaff?.findFirst
        ? this.prisma.saasStaff.findFirst({ where: { id: leave.staffId, tenantId } }).catch(() => null)
        : Promise.resolve(null),
      this.mailService && this.prisma.tenant?.findFirst
        ? this.prisma.tenant.findFirst({ where: { id: tenantId }, select: { name: true } }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const staffUserIds = await resolveStaffUserIds(this.prisma, tenantId, leave.staffId, staff, {
      allowOnLeave: true,
    });

    await Promise.all([
      dispatchInAppNotifications(this.prisma, this.idGen, tenantId, {
        userIds: staffUserIds,
        title: `Leave Request ${dto.decision}`,
        body: `Your ${leave.type} leave request (${leave.fromDate} to ${leave.toDate}) was ${dto.decision}.${dto.note ? ` Remarks: ${dto.note}` : ''}`,
        type: 'LEAVE',
        link: '/leaves',
      }).catch(() => {}),
      this.mailService && staff?.email
        ? this.mailService
            .sendNotificationEmail({
              to: staff.email,
              schoolName: tenant?.name,
              badgeText: `Leave ${dto.decision}`,
              subject: `Leave Request ${dto.decision} (${leave.fromDate} to ${leave.toDate})`,
              heading: `Your Leave Request was ${dto.decision}`,
              body: `Dear ${staff.fullName},\n\nYour ${leave.type} leave request from ${leave.fromDate} to ${leave.toDate} has been ${dto.decision}.${dto.note ? `\n\nRemarks: ${dto.note}` : ''}`,
            })
            .catch(() => false)
        : Promise.resolve(false),
    ]);

    return this.formatLeave(updated);
  }

  async cancelLeave(
    tenantId: string,
    leaveId: string,
    actor?: { userId?: string; roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean },
  ) {
    assertTenantId(tenantId);
    const leave = await this.prisma.saasLeave.findFirst({
      where: { id: leaveId, tenantId },
    });
    if (!leave) {
      throw new DomainError('NOT_FOUND', 'Leave request not found');
    }

    if (actor) {
      const canCancelAny = this.hasActorPermission(
        actor,
        ['leave.approve'],
        ['PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL'],
      );
      if (!canCancelAny) {
        const ownStaff = actor.userId ? await this.resolveMyStaff(tenantId, actor.userId) : null;
        const ownId = ownStaff?.id || `stf_${actor.userId}`;
        if (leave.staffId !== ownId) {
          throw new DomainError('FORBIDDEN', 'You can only cancel your own leave requests');
        }
      }
    }

    const actorRole = String(actor?.roleKey || '').toUpperCase();
    const isAdmin =
      Boolean(actor?.isPlatformOwner) ||
      ['PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL'].includes(actorRole);

    if (!isAdmin && leave.status !== 'PENDING') {
      throw new DomainError(
        'FORBIDDEN',
        'Only pending leave requests can be cancelled by staff',
      );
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
    assertTenantId(tenantId);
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
    const page = Math.max(1, Number(query.page || 1));
    const pageSize = Math.min(200, Math.max(1, Number(query.pageSize || 50)));
    const offset = (page - 1) * pageSize;

    const whereClause = conditions.join(' AND ');
    const countParams = [...params];
    const limitParamIdx = params.length + 1;
    const offsetParamIdx = params.length + 2;

    const [countRows, rows] = await Promise.all([
      this.prisma.$queryRawUnsafe<any[]>(
        `SELECT COUNT(*)::int AS total FROM saas_payroll_runs WHERE ${whereClause}`,
        ...countParams,
      ),
      this.prisma.$queryRawUnsafe<any[]>(
        `SELECT * FROM saas_payroll_runs WHERE ${whereClause} ORDER BY month DESC, staff_name ASC LIMIT $${limitParamIdx} OFFSET $${offsetParamIdx}`,
        ...params,
        pageSize,
        offset,
      ),
    ]);
    const total = Number(countRows?.[0]?.total ?? rows?.length ?? 0);
    const items = (rows || []).map((r) => this.formatPayrollRow(r));
    return {
      items,
      meta: createPaginationMeta(page, pageSize, total),
    };
  }

  async generatePayroll(tenantId: string, dto: PayrollGenerateDto, opts: { autoGenerated?: boolean } = {}) {
    assertTenantId(tenantId);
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

      const rawEarningComponents: Array<{ label: string; amount: number }> =
        salaryCfg && Array.isArray(salaryCfg.components)
          ? salaryCfg.components
              .filter((c: any) => c.type === 'EARNING')
              .map((c: any) => ({ label: String(c.name || 'Allowance'), amount: Number(c.computedAmount || 0) }))
          : fullAllowances > 0
            ? [{ label: 'Allowances', amount: fullAllowances }]
            : [];

      const rawDeductionComponents: Array<{ label: string; amount: number }> =
        salaryCfg && Array.isArray(salaryCfg.components)
          ? salaryCfg.components
              .filter((c: any) => c.type === 'DEDUCTION')
              .map((c: any) => ({ label: String(c.name || 'Deduction'), amount: Number(c.computedAmount || 0) }))
          : fixedDeductions > 0
            ? [{ label: 'Standard Deductions', amount: fixedDeductions }]
            : [];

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

      const itemizedEarnings: Array<{ label: string; amount: number }> = [
        { label: 'Basic Pay', amount: proratedBasic },
      ];
      for (const comp of rawEarningComponents) {
        const amt = Math.round(comp.amount * eligibleRatio);
        if (amt > 0) itemizedEarnings.push({ label: comp.label, amount: amt });
      }
      if (itemizedEarnings.length === 1 && proratedAllowances > 0) {
        itemizedEarnings.push({ label: 'Allowances', amount: proratedAllowances });
      } else if (itemizedEarnings.length > 1) {
        const currentAllowanceSum = itemizedEarnings.slice(1).reduce((sum, e) => sum + e.amount, 0);
        const roundingDiff = proratedAllowances - currentAllowanceSum;
        if (roundingDiff !== 0 && Math.abs(roundingDiff) <= rawEarningComponents.length) {
          itemizedEarnings[itemizedEarnings.length - 1].amount = Math.max(
            0,
            itemizedEarnings[itemizedEarnings.length - 1].amount + roundingDiff,
          );
        }
      }

      const dedRatio = paidDays <= 0 ? 0 : Math.min(1, paidRatio);
      const itemizedDeductions: Array<{ label: string; amount: number }> = [];
      for (const comp of rawDeductionComponents) {
        const amt = Math.round(comp.amount * dedRatio);
        if (amt > 0) itemizedDeductions.push({ label: comp.label, amount: amt });
      }
      if (itemizedDeductions.length === 0 && adjustedFixedDeductions > 0) {
        itemizedDeductions.push({ label: 'Standard Deductions', amount: adjustedFixedDeductions });
      } else if (itemizedDeductions.length > 0) {
        const currentDedSum = itemizedDeductions.reduce((sum, d) => sum + d.amount, 0);
        const roundingDiff = adjustedFixedDeductions - currentDedSum;
        if (roundingDiff !== 0 && Math.abs(roundingDiff) <= rawDeductionComponents.length) {
          itemizedDeductions[itemizedDeductions.length - 1].amount = Math.max(
            0,
            itemizedDeductions[itemizedDeductions.length - 1].amount + roundingDiff,
          );
        }
      }
      if (lopDeduction > 0) {
        itemizedDeductions.push({ label: 'LOP Deduction', amount: lopDeduction });
      }

      const breakdown = {
        monthLabel: this.formatMonthLabel(dto.month),
        earnings: itemizedEarnings,
        deductions: itemizedDeductions,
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
    assertTenantId(tenantId);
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

  async processDueAutoPayrolls(nowDate?: Date, scopedTenantId?: string) {
    if (!(await this.ensureHrTables()) || !this.prisma.tenant?.findMany) {
      return { processedTenants: 0, results: [] };
    }
    const now = nowDate || this.clock.now();
    const tenants = await this.prisma.tenant.findMany({
      where: { status: 'ACTIVE', ...(scopedTenantId ? { id: scopedTenantId } : {}) },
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
    assertTenantId(tenantId);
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
    assertTenantId(tenantId);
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
    assertTenantId(tenantId);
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
    assertTenantId(tenantId);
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
    assertTenantId(tenantId);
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
    assertTenantId(tenantId);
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
    assertTenantId(tenantId);
    if (!(await this.ensureHrTables())) return;
    await this.prisma.$executeRawUnsafe(
      `DELETE FROM saas_salary_templates WHERE id = $1 AND tenant_id = $2`,
      templateId,
      tenantId,
    );
  }

  async assignSalaryTemplate(tenantId: string, templateId: string, dto: SalaryTemplateAssignDto) {
    assertTenantId(tenantId);
    const templates = await this.getSalaryTemplates(tenantId);
    const tpl = templates.find((t) => t.id === templateId);
    if (!tpl) {
      throw new DomainError('NOT_FOUND', 'Salary template not found');
    }
    const effectiveFrom = dto.effectiveFrom || new Date().toISOString().split('T')[0];
    const existingStaff = await this.prisma.saasStaff.findMany({ where: { tenantId } });
    const existingIds = new Set(existingStaff.map((s) => s.id));
    const targetIds = Array.from(new Set(dto.staffIds)).filter((id) => existingIds.has(id));

    await Promise.all(
      targetIds.map((staffId) =>
        this.updateStaff(tenantId, staffId, {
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
        }),
      ),
    );
    return { templateId: tpl.id, templateName: tpl.name, updatedCount: targetIds.length };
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
    assertTenantId(tenantId);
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
    assertTenantId(tenantId);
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
    assertTenantId(tenantId);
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
    assertTenantId(tenantId);
    if (!(await this.ensureHrTables())) return;
    await this.prisma.$executeRawUnsafe(
      `DELETE FROM saas_leave_templates WHERE id = $1 AND tenant_id = $2`,
      templateId,
      tenantId,
    );
  }

  async assignLeaveTemplate(tenantId: string, templateId: string, dto: LeaveTemplateAssignDto) {
    assertTenantId(tenantId);
    const templates = await this.getLeaveTemplates(tenantId);
    const tpl = templates.find((t) => t.id === templateId);
    if (!tpl) {
      throw new DomainError('NOT_FOUND', 'Leave template not found');
    }
    const existingStaff = await this.prisma.saasStaff.findMany({ where: { tenantId } });
    const existingIds = new Set(existingStaff.map((s) => s.id));
    const targetIds = Array.from(new Set(dto.staffIds)).filter((id) => existingIds.has(id));

    await Promise.all(
      targetIds.map((staffId) =>
        this.upsertExtendedProfile(tenantId, staffId, {
          leaveTemplateId: tpl.id,
          leaveTemplate: tpl.name,
          leaveConfig: tpl,
        }),
      ),
    );
    return { templateId: tpl.id, templateName: tpl.name, updatedCount: targetIds.length };
  }

  // ----------------------------------------------------
  // TEACHER SELF-SERVICE PROFILE, LEAVES & PAYROLL VAULT
  // ----------------------------------------------------

  private async resolveMyStaff(tenantId: string, userId: string) {
    assertTenantId(tenantId);
    let staff = await this.prisma.saasStaff.findFirst({
      where: { tenantId, userId },
    });
    if (!staff) {
      const user = await this.findUserByIdInTenant(tenantId, userId);
      if (user?.linkedStaffId) {
        staff = await this.prisma.saasStaff.findFirst({
          where: { id: user.linkedStaffId, tenantId },
        });
      }
      if (!staff && user?.email) {
        staff = await this.prisma.saasStaff.findFirst({
          where: { tenantId, email: user.email },
        });
      }
      if (!staff && user?.phone) {
        staff = await this.prisma.saasStaff.findFirst({
          where: { tenantId, phone: user.phone },
        });
      }
    }
    return staff;
  }

  private maskValue(val?: string | null, keepEnd = 4): string {
    const raw = String(val || '').trim();
    if (!raw) return '••••';
    if (raw.length <= keepEnd) return raw;
    return `${'•'.repeat(Math.max(4, raw.length - keepEnd))}${raw.slice(-keepEnd)}`;
  }

  private async buildLiveStaffClasses(tenantId: string, staff: any): Promise<string[]> {
    const rawAssignments = Array.isArray(staff?.assignments) ? (staff.assignments as any[]) : [];
    const labels: string[] = [];
    const seen = new Set<string>();
    const addLabel = (lbl: string) => {
      const clean = lbl.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        labels.push(clean);
      }
    };

    const classTeacherSections: any[] = this.prisma.classSection?.findMany
      ? await this.prisma.classSection
          .findMany({
            where: { tenantId, classTeacherId: staff.id },
            include: { class: { select: { id: true, name: true } } },
          })
          .catch(() =>
            this.prisma.classSection.findMany({
              where: { tenantId, classTeacherId: staff.id },
            }),
          )
      : [];

    let sectionSubjectRows: any[] = [];
    if (typeof this.prisma.$queryRawUnsafe === 'function') {
      try {
        sectionSubjectRows = await this.prisma.$queryRawUnsafe<any[]>(
          `SELECT section_id as "sectionId", subject_id as "subjectId"
           FROM saas_section_subject_mappings
           WHERE tenant_id = $1 AND teacher_id = $2`,
          tenantId,
          staff.id,
        );
      } catch {
        sectionSubjectRows = [];
      }
    }

    const neededClassIds = Array.from(
      new Set([
        ...rawAssignments.filter((a) => typeof a === 'object' && a?.classId && !a.className).map((a) => a.classId),
        ...classTeacherSections.filter((s) => s?.classId && !s?.class?.name).map((s) => s.classId),
      ]),
    );
    const neededSectionIds = Array.from(
      new Set([
        ...rawAssignments.filter((a) => typeof a === 'object' && a?.sectionId && !a.sectionName).map((a) => a.sectionId),
        ...sectionSubjectRows.map((r) => r.sectionId),
      ]),
    );
    const neededSubjectIds = Array.from(
      new Set([
        ...rawAssignments.filter((a) => typeof a === 'object' && a?.subjectId && !a.subjectName).map((a) => a.subjectId),
        ...sectionSubjectRows.map((r) => r.subjectId),
      ]),
    );

    const [extraClasses, extraSections, extraSubjects] = await Promise.all([
      neededClassIds.length > 0 && this.prisma.schoolClass?.findMany
        ? this.prisma.schoolClass.findMany({
            where: { tenantId, id: { in: neededClassIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
      neededSectionIds.length > 0 && this.prisma.classSection?.findMany
        ? this.prisma.classSection.findMany({
            where: { tenantId, id: { in: neededSectionIds } },
            select: { id: true, classId: true, name: true },
          })
        : Promise.resolve([]),
      neededSubjectIds.length > 0 && this.prisma.schoolSubject?.findMany
        ? this.prisma.schoolSubject.findMany({
            where: { tenantId, id: { in: neededSubjectIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
    ]);

    const sectionList = [...classTeacherSections, ...(extraSections as any[])];
    const missingClassIdsFromSections = Array.from(
      new Set(
        sectionList
          .map((s) => s?.classId)
          .filter((cid) => cid && !(extraClasses as any[]).some((c) => c.id === cid)),
      ),
    );
    const missingClasses: any[] =
      missingClassIdsFromSections.length > 0 && this.prisma.schoolClass?.findMany
        ? await this.prisma.schoolClass.findMany({
            where: { tenantId, id: { in: missingClassIdsFromSections } },
            select: { id: true, name: true },
          })
        : [];

    const classMap = new Map<string, string>([
      ...(extraClasses as any[]).map((c) => [c.id, c.name] as [string, string]),
      ...missingClasses.map((c) => [c.id, c.name] as [string, string]),
    ]);
    for (const s of classTeacherSections) {
      if (s?.class?.id && s?.class?.name) classMap.set(s.class.id, s.class.name);
    }
    const sectionMap = new Map<string, { name: string; classId?: string }>();
    for (const s of sectionList) {
      if (s?.id) sectionMap.set(s.id, { name: s.name || s.id, classId: s.classId });
    }
    const subjectMap = new Map<string, string>(
      (extraSubjects as any[]).map((sub) => [sub.id, sub.name]),
    );

    for (const a of rawAssignments) {
      if (typeof a === 'string') {
        addLabel(a);
        continue;
      }
      const cls = a.className || classMap.get(a.classId) || a.classId || '';
      const sec = a.sectionName || sectionMap.get(a.sectionId)?.name || a.sectionId || '';
      const subj = a.subjectName || (a.subjectId ? subjectMap.get(a.subjectId) : '') || a.subject || '';
      const role = a.isClassTeacher ? 'Class Teacher' : subj;
      addLabel(`${cls}${sec ? ` - ${sec}` : ''}${role ? ` (${role})` : ''}`);
    }

    for (const sec of classTeacherSections) {
      const clsName = sec.class?.name || classMap.get(sec.classId) || sec.classId || '';
      addLabel(`${clsName}${sec.name ? ` - ${sec.name}` : ''} (Class Teacher)`);
    }

    for (const row of sectionSubjectRows) {
      const secInfo = sectionMap.get(row.sectionId);
      const clsName = secInfo?.classId ? classMap.get(secInfo.classId) || secInfo.classId : '';
      const secName = secInfo?.name || row.sectionId || '';
      const subjName = subjectMap.get(row.subjectId) || row.subjectId || '';
      if (clsName || secName) {
        addLabel(`${clsName}${secName ? ` - ${secName}` : ''}${subjName ? ` (${subjName})` : ''}`);
      }
    }

    return labels;
  }

  async getMyProfile(tenantId: string, userId: string) {
    assertTenantId(tenantId);
    const [staff, user] = await Promise.all([
      this.resolveMyStaff(tenantId, userId),
      this.findUserByIdInTenant(tenantId, userId),
    ]);
    if (!staff) {
      return {
        id: userId,
        name: user?.name || '',
        empId: '',
        designation: user?.roleName || user?.roleKey || 'Staff',
        qualification: '',
        email: user?.email || '',
        phone: user?.phone || '',
        panMasked: 'Not configured',
        bankMasked: 'Not configured',
        uan: '',
        classes: [],
        leaveBalances: { casual: 0, sick: 0, earned: 0 },
      };
    }

    const { periodStart, periodEnd } = await this.resolveCurrentLeavePeriod(tenantId);
    const [approvedLeaves, ext, settings, classes] = await Promise.all([
      this.prisma.saasLeave?.findMany({
        where: {
          tenantId,
          staffId: staff.id,
          status: 'APPROVED',
          fromDate: { lte: periodEnd },
          toDate: { gte: periodStart },
        },
        select: { type: true, days: true, halfDay: true, fromDate: true, toDate: true },
      }) ?? Promise.resolve([]),
      this.getExtendedProfile(tenantId, staff.id),
      this.getStaffSettings(tenantId),
      this.buildLiveStaffClasses(tenantId, staff),
    ]);

    const leaveBalance = await this.buildStaffLeaveBalance(
      tenantId,
      ext,
      settings,
      approvedLeaves,
      periodStart,
      periodEnd,
    );

    const balMap = new Map<string, number>();
    for (const b of leaveBalance) {
      balMap.set(b.type, Math.max(0, Number(b.total || 0) - Number(b.used || 0)));
    }

    const panRaw = String(ext.panNumber || '').trim();
    const panMasked = panRaw
      ? (panRaw.length >= 6 ? `${panRaw.slice(0, 5)}****${panRaw.slice(-1)}` : panRaw)
      : 'Not configured';
    const bankName = String(ext.bankName || '').trim();
    const acctRaw = String(ext.bankAccountNumber || '').trim();
    const bankMasked = bankName || acctRaw
      ? `${bankName || 'Bank'} •••• ${acctRaw ? acctRaw.slice(-4) : '----'}`
      : 'Not configured';

    return {
      id: staff.id,
      name: staff.fullName,
      empId: staff.employeeCode || staff.id,
      designation: staff.designation || '',
      qualification: staff.qualification || '',
      email: staff.email || user?.email || '',
      phone: staff.phone || user?.phone || '',
      panMasked,
      bankMasked,
      uan: String(ext.uanNumber || ''),
      classes,
      leaveBalances: {
        casual: balMap.get('CASUAL') ?? 0,
        sick: balMap.get('SICK') ?? 0,
        earned: balMap.get('EARNED') ?? 0,
      },
    };
  }

  async updateMyProfile(
    tenantId: string,
    userId: string,
    body: { phone?: string; email?: string; qualification?: string; payrollPin?: string | null },
  ) {
    assertTenantId(tenantId);
    const staff = await this.resolveMyStaff(tenantId, userId);

    if (body.email) {
      const conflictUser = await this.prisma.user.findFirst({
        where: { tenantId, email: body.email },
      });
      if (conflictUser && conflictUser.id !== userId) {
        throw new DomainError('DUPLICATE_ENTRY', `Email '${body.email}' is already in use in this school`);
      }
    }

    if (staff) {
      await this.prisma.saasStaff.update({
        where: { id: staff.id },
        data: {
          ...(body.phone ? { phone: body.phone } : {}),
          ...(body.email ? { email: body.email } : {}),
          ...(body.qualification !== undefined ? { qualification: body.qualification || null } : {}),
        },
      });
      if (body.payrollPin !== undefined) {
        const pinPatch: Record<string, any> = {};
        this.applyPayrollPinPatch(tenantId, staff.id, pinPatch, body.payrollPin);
        if (Object.keys(pinPatch).length > 0) {
          await this.upsertExtendedProfile(tenantId, staff.id, pinPatch);
        }
      }
    }
    if (body.phone || body.email) {
      await this.prisma.user.update({
        where: { id: userId },
        data: {
          ...(body.phone ? { phone: body.phone } : {}),
          ...(body.email ? { email: body.email } : {}),
        },
      }).catch(() => {});
    }
    return this.getMyProfile(tenantId, userId);
  }

  async getMyLeaves(tenantId: string, userId: string) {
    assertTenantId(tenantId);
    const [staff, profile] = await Promise.all([
      this.resolveMyStaff(tenantId, userId),
      this.getMyProfile(tenantId, userId),
    ]);
    const targetStaffId = staff ? staff.id : `stf_${userId}`;
    const leaves = await this.prisma.saasLeave.findMany({
      where: { tenantId, staffId: targetStaffId },
      orderBy: { createdAt: 'desc' },
    });
    return {
      balances: profile.leaveBalances,
      items: leaves.map((l) => this.formatLeave(l)),
    };
  }

  async verifyMyPayrollPin(tenantId: string, userId: string, pin: string) {
    assertTenantId(tenantId);
    const trimmedPin = pin.trim();
    if (!/^\d{4}$/.test(trimmedPin)) {
      throw new DomainError('VALIDATION_ERROR', 'Enter a valid 4-digit HR Payroll PIN');
    }

    const rateKey = `${tenantId}:${userId}`;
    const now = Date.now();
    const existingRate = this.pinRateStore.get(rateKey);
    if (existingRate?.lockedUntil && existingRate.lockedUntil > now) {
      throw new DomainError('RATE_LIMITED', 'Too many failed HR Payroll PIN attempts. Try again in 15 minutes.');
    }

    const staff = await this.resolveMyStaff(tenantId, userId);
    const ext = staff ? await this.getExtendedProfile(tenantId, staff.id) : {};
    const configuredHash = String(ext?.payrollPinHash || '').trim();
    const configuredLegacyPin = String(ext?.payrollPin || '').trim();
    if (!staff || (!configuredHash && !configuredLegacyPin)) {
      throw new DomainError(
        'FORBIDDEN',
        'HR Payroll PIN is not configured for this profile. Ask your School Administrator to set a PIN.',
      );
    }

    let matches = false;
    if (configuredHash) {
      const computedHash = this.hashPayrollPin(tenantId, staff.id, trimmedPin);
      const expectedBuf = Buffer.from(configuredHash);
      const providedBuf = Buffer.from(computedHash);
      matches =
        expectedBuf.length === providedBuf.length &&
        crypto.timingSafeEqual(expectedBuf, providedBuf);
    } else if (configuredLegacyPin) {
      const expectedBuf = Buffer.from(configuredLegacyPin);
      const providedBuf = Buffer.from(trimmedPin);
      matches =
        expectedBuf.length === providedBuf.length &&
        crypto.timingSafeEqual(expectedBuf, providedBuf);
    }

    if (!matches) {
      if (this.pinRateStore.size >= 5000) {
        for (const [k, v] of this.pinRateStore.entries()) {
          if (v.expiresAt <= now) this.pinRateStore.delete(k);
        }
        while (this.pinRateStore.size >= 5000) {
          const oldest = this.pinRateStore.keys().next().value;
          if (!oldest) break;
          this.pinRateStore.delete(oldest);
        }
      }
      const nextCount = (existingRate && existingRate.expiresAt > now ? existingRate.count : 0) + 1;
      const ttlMs = 15 * 60 * 1000;
      this.pinRateStore.set(rateKey, {
        count: nextCount,
        lockedUntil: nextCount >= 5 ? now + ttlMs : undefined,
        expiresAt: now + ttlMs,
      });
      throw new DomainError('VALIDATION_ERROR', 'Invalid 4-digit HR Payroll PIN');
    }

    this.pinRateStore.delete(rateKey);
    return { verified: true };
  }

  private formatMonthLabel(month?: string | null): string {
    const raw = String(month || '').trim();
    const match = /^(\d{4})-(\d{2})$/.exec(raw);
    if (!match) return raw;
    const monthNames = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ];
    const moIdx = Number(match[2]) - 1;
    if (moIdx < 0 || moIdx > 11) return raw;
    return `${monthNames[moIdx]} ${match[1]}`;
  }

  private formatMyPayslipRun(r: any) {
    const bd = r.breakdown && typeof r.breakdown === 'object' ? r.breakdown : {};
    const rawEarnings = Array.isArray(bd.earnings) && bd.earnings.length > 0
      ? bd.earnings.map((e: any) => ({ label: String(e.label || 'Earning'), amount: Number(e.amount || 0) }))
      : [
          { label: 'Basic Pay', amount: Number(r.basic_salary || 0) },
          ...(Number(r.allowances || 0) > 0
            ? [{ label: 'Allowances', amount: Number(r.allowances || 0) }]
            : []),
        ];

    const storedLopDeduction = Number(bd.lopDeduction ?? 0);
    const totalDeductionsNum = Number(r.deductions || 0);
    const fixedDedNum = Number(
      bd.fixedDeductions ?? Math.max(0, totalDeductionsNum - storedLopDeduction),
    );

    const rawDeductions =
      Array.isArray(bd.deductions) && bd.deductions.length > 0
        ? bd.deductions.map((d: any) => ({ label: String(d.label || 'Deduction'), amount: Number(d.amount || 0) }))
        : storedLopDeduction > 0
          ? [
              ...(fixedDedNum > 0 ? [{ label: 'Standard Deductions', amount: fixedDedNum }] : []),
              { label: 'LOP Deduction', amount: storedLopDeduction },
            ]
          : totalDeductionsNum > 0
            ? [{ label: 'Deductions', amount: totalDeductionsNum }]
            : [];

    const workingDays = Number(r.working_days ?? bd.monthWorkingDays ?? 0);
    const presentDays = Number(r.present_days ?? bd.paidDays ?? 0);
    const leaveDays = Number(r.leave_days ?? 0);
    const lopDays = Number(r.lop_days ?? bd.lopDays ?? 0);
    const payDate =
      bd.payDate ||
      (r.paid_at
        ? r.paid_at instanceof Date
          ? r.paid_at.toISOString().slice(0, 10)
          : String(r.paid_at).slice(0, 10)
        : '');

    const monthLabel =
      bd.monthLabel && String(bd.monthLabel).trim() && String(bd.monthLabel) !== String(r.month)
        ? String(bd.monthLabel)
        : this.formatMonthLabel(r.month);

    return {
      id: r.id,
      month: r.month,
      monthLabel,
      payDate,
      status: r.status || 'GENERATED',
      workingDays,
      presentDays,
      leaveDays,
      lopDays,
      netPay: Number(r.net_salary || 0),
      grossPay: Number(r.gross_salary || 0),
      totalDeductions: totalDeductionsNum,
      earnings: rawEarnings,
      deductions: rawDeductions,
      breakdown: {
        monthWorkingDays: Number(bd.monthWorkingDays ?? workingDays),
        holidayDays: Number(bd.holidayDays ?? 0),
        weeklyOffDays: Number(bd.weeklyOffDays ?? 0),
        paidDays: Number(bd.paidDays ?? presentDays),
        paidLeaveDays: Number(bd.paidLeaveDays ?? 0),
        unpaidLeaveDays: Number(bd.unpaidLeaveDays ?? 0),
        quotaExcessLopDays: Number(bd.quotaExcessLopDays ?? 0),
        absentDays: Number(bd.absentDays ?? 0),
        halfDays: Number(bd.halfDays ?? 0),
        lateMarks: Number(bd.lateMarks ?? 0),
        latePenaltyDays: Number(bd.latePenaltyDays ?? 0),
        fixedDeductions: fixedDedNum,
        lopDeduction: storedLopDeduction,
        joiningDateProrated: Boolean(bd.joiningDateProrated ?? false),
        leaveTemplateName: bd.leaveTemplateName ?? null,
        payType: bd.payType ?? 'MONTHLY',
      },
    };
  }

  async getMyPayslips(tenantId: string, userId: string, query?: MyPayslipsQueryDto) {
    const safeTenantId = assertTenantId(tenantId);
    const profile = await this.getMyProfile(safeTenantId, userId);
    let runs: any[] = [];
    if (await this.ensureHrTables()) {
      try {
        runs = await this.prisma.$queryRawUnsafe<any[]>(
          `SELECT * FROM saas_payroll_runs WHERE tenant_id = $1 AND staff_id = $2 ORDER BY month DESC`,
          safeTenantId,
          profile.id,
        );
      } catch {
        runs = [];
      }
    }

    const allSlips = (runs || []).map((r) => this.formatMyPayslipRun(r));

    const yearSet = new Set<string>();
    for (const s of allSlips) {
      const yr = String(s.month || '').slice(0, 4);
      if (/^\d{4}$/.test(yr)) yearSet.add(yr);
    }
    const availableYears = Array.from(yearSet).sort((a, b) => b.localeCompare(a));

    const requestedYear = query?.year ? query.year.trim() : undefined;
    const rawMonth = query?.month ? query.month.trim() : undefined;

    let selectedMonth: string | null = null;
    let monthSuffixFilter: string | null = null;
    let selectedYear: string | null = requestedYear || null;

    if (rawMonth) {
      if (/^\d{4}-\d{2}$/.test(rawMonth)) {
        selectedMonth = rawMonth;
        if (!selectedYear) selectedYear = rawMonth.slice(0, 4);
      } else {
        const paddedMonth = rawMonth.padStart(2, '0');
        if (selectedYear) {
          selectedMonth = `${selectedYear}-${paddedMonth}`;
        } else {
          selectedMonth = paddedMonth;
          monthSuffixFilter = `-${paddedMonth}`;
        }
      }
    }

    const filteredSlips = allSlips.filter((s) => {
      const m = String(s.month || '');
      if (selectedYear && !m.startsWith(`${selectedYear}-`)) {
        return false;
      }
      if (selectedMonth && !monthSuffixFilter && m !== selectedMonth) {
        return false;
      }
      if (monthSuffixFilter && !m.endsWith(monthSuffixFilter)) {
        return false;
      }
      return true;
    });

    const ytdTargetYear = selectedYear || availableYears[0] || String(this.clock.now().getFullYear());
    const ytdNetPaid = allSlips
      .filter((s) => String(s.month || '').startsWith(`${ytdTargetYear}-`))
      .reduce((sum, s) => sum + Number(s.netPay || 0), 0);
    const filteredNetPaid = filteredSlips.reduce((sum, s) => sum + Number(s.netPay || 0), 0);

    return {
      staffId: profile.id,
      empId: profile.empId,
      panMasked: profile.panMasked,
      uan: profile.uan,
      bankMasked: profile.bankMasked,
      availableYears,
      selectedYear,
      selectedMonth,
      ytdNetPaid,
      filteredNetPaid,
      slipsCount: filteredSlips.length,
      items: filteredSlips,
    };
  }

  async downloadMyPayslipPdf(tenantId: string, userId: string, payrollId: string) {
    const safeTenantId = assertTenantId(tenantId);
    if (!(await this.ensureHrTables())) {
      throw new DomainError('NOT_FOUND', 'Payslip not found');
    }

    const staff = await this.resolveMyStaff(safeTenantId, userId);
    if (!staff) {
      throw new DomainError('NOT_FOUND', 'Payslip not found');
    }

    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT * FROM saas_payroll_runs WHERE id = $1 AND tenant_id = $2 AND staff_id = $3`,
      payrollId,
      safeTenantId,
      staff.id,
    );
    const run = rows?.[0];
    if (!run) {
      throw new DomainError('NOT_FOUND', 'Payslip not found');
    }

    const [profile, slip] = await Promise.all([
      this.getMyProfile(safeTenantId, userId),
      Promise.resolve(this.formatMyPayslipRun(run)),
    ]);

    const docsService = this.documentsService ?? new DocumentsService(this.prisma as any, this.idGen);
    return docsService.generatePayslipPdf(safeTenantId, {
      payrollId: slip.id,
      staffName: run.staff_name || staff.fullName || profile.name,
      empId: run.employee_code || profile.empId || staff.employeeCode || staff.id,
      designation: staff.designation || profile.designation || '',
      department: run.department || staff.department || '',
      panMasked: profile.panMasked,
      bankMasked: profile.bankMasked,
      uan: profile.uan,
      month: slip.month,
      monthLabel: slip.monthLabel,
      status: slip.status,
      payDate: slip.payDate,
      workingDays: slip.workingDays,
      presentDays: slip.presentDays,
      leaveDays: slip.leaveDays,
      lopDays: slip.lopDays,
      grossPay: slip.grossPay,
      totalDeductions: slip.totalDeductions,
      netPay: slip.netPay,
      earnings: slip.earnings,
      deductions: slip.deductions,
    });
  }

  private generateTemporaryPassword(length = 12): string {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghijkmnopqrstuvwxyz';
    const digits = '23456789';
    const symbols = '!@#$%&*';
    const all = upper + lower + digits + symbols;

    const chars = [
      upper[crypto.randomInt(upper.length)],
      lower[crypto.randomInt(lower.length)],
      digits[crypto.randomInt(digits.length)],
      symbols[crypto.randomInt(symbols.length)],
    ];

    for (let i = chars.length; i < length; i++) {
      chars.push(all[crypto.randomInt(all.length)]);
    }

    for (let i = chars.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }

    return chars.join('');
  }

  async resetStaffPassword(
    tenantId: string,
    actor: { userId?: string; roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean },
    staffId: string,
  ) {
    assertTenantId(tenantId);
    const canResetPassword = this.hasActorPermission(
      actor,
      ['users.manage'],
      ['PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'SCHOOL_ADMIN'],
    );

    if (!canResetPassword) {
      throw new DomainError('FORBIDDEN', 'Missing required permission to reset staff passwords');
    }

    const staff = await this.prisma.saasStaff.findFirst({
      where: { id: staffId, tenantId },
    });

    if (!staff) {
      throw new DomainError('NOT_FOUND', 'Staff member not found');
    }

    let user = await this.prisma.user.findFirst({
      where: {
        tenantId,
        OR: [
          ...(staff.userId ? [{ id: staff.userId }] : []),
          { linkedStaffId: staffId },
          ...(staff.email ? [{ email: staff.email }] : []),
        ],
      },
    });
    if (!user && staff.email) {
      user = await this.prisma.user.findFirst({
        where: {
          tenantId,
          email: { equals: staff.email, mode: 'insensitive' } as any,
        },
      }).catch(() => null);
    }

    const temporaryPassword = this.generateTemporaryPassword(12);
    const passwordHash = await argon2.hash(temporaryPassword, { type: argon2.argon2id });
    const staffName = [staff.firstName, staff.lastName].filter(Boolean).join(' ') || user?.name || 'Staff Member';

    if (!user) {
      if (!staff.email && !staff.phone) {
        throw new DomainError(
          'VALIDATION_ERROR',
          'Staff member has no email or phone number to create a portal login account',
        );
      }

      const resolvedRole = await this.resolveTenantRole(tenantId, staff.roleId);
      const newUserId = await this.idGen.nextId('USR', tenantId);
      const loginEmail = staff.email || `${staff.employeeCode.toLowerCase()}@staff.local`;

      user = await this.prisma.$transaction(async (tx) => {
        const createdUser = await tx.user.create({
          data: {
            id: newUserId,
            tenantId,
            name: staffName,
            email: loginEmail,
            phone: staff.phone,
            passwordHash,
            roleId: resolvedRole.id,
            roleKey: resolvedRole.key,
            roleName: resolvedRole.name,
            status: 'ACTIVE',
            mustChangePassword: true,
            lastLoginAt: null,
            linkedStaffId: staff.id,
          },
        });

        await tx.saasStaff.update({
          where: { id: staff.id },
          data: { userId: createdUser.id },
        });

        return createdUser;
      });
    } else {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: user!.id },
          data: {
            passwordHash,
            mustChangePassword: true,
            lastLoginAt: null,
            linkedStaffId: user!.linkedStaffId || staff.id,
            status: user!.status === 'INVITED' ? 'ACTIVE' : user!.status,
          },
        });

        if (!staff.userId) {
          await tx.saasStaff.update({
            where: { id: staff.id },
            data: { userId: user!.id },
          });
        }

        await tx.refreshToken.updateMany({
          where: { userId: user!.id, isRevoked: false },
          data: { isRevoked: true },
        });
      });
    }

    const targetEmail = staff.email || user.email || '';
    let emailSent = false;

    if (targetEmail && this.mailService) {
      try {
        const mailResult = await this.mailService.sendMailDetailed({
          tenantId,
          to: targetEmail,
          subject: 'Your School ERP Temporary Password',
          text: [
            `Hello ${staffName},`,
            '',
            'Your School ERP password has been reset by your School Administrator.',
            `Employee ID: ${staff.employeeCode}`,
            `Temporary Password: ${temporaryPassword}`,
            '',
            'Please sign in using this temporary password and change it within 48 hours of first login.',
          ].join('\n'),
          html: `
            <p>Hello ${String(staffName).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')},</p>
            <p>Your School ERP password has been reset by your School Administrator.</p>
            <p><strong>Employee ID:</strong> ${String(staff.employeeCode || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>
            <p><strong>Temporary Password:</strong> <code>${String(temporaryPassword).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></p>
            <p>Please sign in using this temporary password and change it within 48 hours of first login.</p>
          `,
        });
        emailSent = Boolean(mailResult?.sent);
      } catch (err: any) {
        this.logger.warn(`Failed to send staff password reset email for ${staffId}: ${err?.message || err}`);
      }
    }

    try {
      await this.prisma.auditLog.create({
        data: {
          id: `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`,
          tenantId,
          userId: actor.userId || 'SYSTEM',
          action: 'STAFF_PASSWORD_RESET',
          entityType: 'Staff',
          entityId: staff.id,
          changes: {
            staffId: staff.id,
            targetUserId: user.id,
            targetEmail: targetEmail || null,
            emailSent,
          },
        },
      });
    } catch (err: any) {
      this.logger.warn(`Failed to write audit log for staff password reset ${staffId}: ${err?.message || err}`);
    }

    return {
      reset: true,
      staffId: staff.id,
      emailSent,
      targetEmail: targetEmail || null,
      temporaryPassword,
      message: emailSent
        ? `Temporary password sent to ${targetEmail}`
        : 'Temporary password generated. Email delivery is not configured or failed; share the temporary password securely.',
    };
  }
}

