import { z } from 'zod';

export const StaffQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  pageSize: z.coerce.number().int().positive().optional().default(20),
  q: z.string().optional(),
  department: z.string().optional(),
  status: z.string().optional(),
  roleId: z.string().optional(),
});

export type StaffQueryDto = z.infer<typeof StaffQuerySchema>;

export const StaffAssignmentSchema = z.object({
  classId: z.string().min(1),
  sectionId: z.string().min(1),
  subjectId: z.string().optional().default(''),
  className: z.string().optional(),
  sectionName: z.string().optional(),
  subjectName: z.string().optional(),
  isClassTeacher: z.boolean().optional().default(false),
});

export const SalaryComponentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.enum(['EARNING', 'DEDUCTION']),
  calcType: z.enum(['FIXED', 'PERCENT_OF_BASIC']).default('FIXED'),
  value: z.coerce.number().min(0),
});

export const StaffSalaryConfigSchema = z.object({
  templateId: z.string().nullable().optional(),
  templateName: z.string().nullable().optional(),
  payType: z.enum(['MONTHLY', 'CONTRACT', 'HOURLY']).default('MONTHLY'),
  effectiveFrom: z.string().optional(),
  baseAmount: z.coerce.number().min(0),
  components: z.array(SalaryComponentSchema).default([]),
  notes: z.string().optional(),
});

export const SalaryTemplateUpsertSchema = z.object({
  name: z.string().min(1, 'Template name is required'),
  description: z.string().optional(),
  payType: z.enum(['MONTHLY', 'CONTRACT', 'HOURLY']).default('MONTHLY'),
  baseAmount: z.coerce.number().min(0),
  components: z.array(SalaryComponentSchema).default([]),
});

export const SalaryTemplateAssignSchema = z.object({
  staffIds: z.array(z.string().min(1)).min(1, 'Select at least one staff member'),
  effectiveFrom: z.string().optional(),
});

export type SalaryTemplateUpsertDto = z.infer<typeof SalaryTemplateUpsertSchema>;
export type SalaryTemplateAssignDto = z.infer<typeof SalaryTemplateAssignSchema>;

export const LeaveTemplateQuotaItemSchema = z.object({
  type: z.enum(['CASUAL', 'SICK', 'EARNED', 'MATERNITY', 'UNPAID', 'OTHER']),
  label: z.string().optional(),
  daysPerYear: z.coerce.number().min(0).max(365),
  carryForward: z.boolean().optional().default(false),
});

export const LeaveTemplateUpsertSchema = z.object({
  name: z.string().min(1, 'Leave template name is required'),
  description: z.string().optional(),
  quotas: z.array(LeaveTemplateQuotaItemSchema).min(1, 'At least one leave quota rule is required'),
  convertExcessToLop: z.boolean().optional().default(true),
});

export const LeaveTemplateAssignSchema = z.object({
  staffIds: z.array(z.string().min(1)).min(1, 'Select at least one staff member'),
});

export type LeaveTemplateUpsertDto = z.infer<typeof LeaveTemplateUpsertSchema>;
export type LeaveTemplateAssignDto = z.infer<typeof LeaveTemplateAssignSchema>;

export const StaffExtendedFieldsSchema = z.object({
  employeeType: z.string().nullable().optional(),
  reportingManager: z.string().nullable().optional(),
  workLocation: z.string().nullable().optional(),
  experienceYears: z.union([z.coerce.number(), z.string()]).nullable().optional(),
  address: z.string().nullable().optional(),
  emergencyContact: z.string().nullable().optional(),
  bloodGroup: z.string().nullable().optional(),
  aadharNumber: z.string().nullable().optional(),
  panNumber: z.string().nullable().optional(),
  bankName: z.string().nullable().optional(),
  bankAccountNumber: z.string().nullable().optional(),
  ifscCode: z.string().nullable().optional(),
  esiNumber: z.string().nullable().optional(),
  pfNumber: z.string().nullable().optional(),
  uanNumber: z.string().nullable().optional(),
  startTime: z.string().nullable().optional(),
  endTime: z.string().nullable().optional(),
  salaryTemplate: z.string().nullable().optional(),
  salaryConfig: StaffSalaryConfigSchema.nullable().optional(),
  leaveTemplate: z.string().nullable().optional(),
  leaveTemplateId: z.string().nullable().optional(),
  photoUrl: z.string().nullable().optional(),
  signatureImage: z.string().nullable().optional(),
  achievements: z.array(z.string()).optional(),
  notes: z.string().nullable().optional(),
  payrollPin: z
    .union([z.string().trim().regex(/^\d{4}$/, 'payrollPin must be a 4-digit PIN'), z.literal('')])
    .nullable()
    .optional(),
});

export const StaffCreateSchema = StaffExtendedFieldsSchema.extend({
  employeeCode: z.string().min(1, 'employeeCode is required'),
  firstName: z.string().min(1, 'First name is required'),
  lastName: z.string().min(1, 'Last name is required'),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dob must be YYYY-MM-DD'),
  email: z.string().email().or(z.literal('')).nullable().optional(),
  phone: z.string().min(5, 'phone is required'),
  designation: z.string().min(1, 'designation is required'),
  department: z.string().min(1, 'department is required'),
  joiningDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'joiningDate must be YYYY-MM-DD'),
  qualification: z.string().nullable().optional(),
  salaryGrade: z.string().max(50, 'salaryGrade must be at most 50 characters').nullable().optional(),
  status: z.enum(['ACTIVE', 'ON_LEAVE', 'RESIGNED', 'TERMINATED']).optional(),
  roleId: z.string().optional().default(''),
  roleKey: z.string().optional(),
  roleName: z.string().optional(),
  createLogin: z.boolean().optional(),
  assignments: z.array(StaffAssignmentSchema).optional().default([]),
}).refine((data) => Boolean(String(data.roleId || '').trim() || String(data.roleKey || '').trim()), {
  message: 'roleId is required',
  path: ['roleId'],
});

export type StaffCreateDto = z.infer<typeof StaffCreateSchema>;

export const StaffUpdateSchema = StaffExtendedFieldsSchema.extend({
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional(),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dob must be YYYY-MM-DD').optional(),
  email: z.string().email().or(z.literal('')).nullable().optional(),
  designation: z.string().optional(),
  department: z.string().optional(),
  joiningDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'joiningDate must be YYYY-MM-DD').optional(),
  qualification: z.string().nullable().optional(),
  phone: z.string().optional(),
  salaryGrade: z.string().max(50, 'salaryGrade must be at most 50 characters').nullable().optional(),
  status: z.enum(['ACTIVE', 'ON_LEAVE', 'RESIGNED', 'TERMINATED']).optional(),
  roleId: z.string().optional(),
  roleKey: z.string().optional(),
  roleName: z.string().optional(),
  assignments: z.array(StaffAssignmentSchema).optional(),
});

export type StaffUpdateDto = z.infer<typeof StaffUpdateSchema>;

export const StaffStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'ON_LEAVE', 'RESIGNED', 'TERMINATED']),
  reason: z.string().optional(),
  effectiveDate: z.string().optional(),
});

export type StaffStatusDto = z.infer<typeof StaffStatusSchema>;

export const LeaveApplySchema = z.object({
  staffId: z.string().optional(),
  type: z.enum(['CASUAL', 'SICK', 'EARNED', 'UNPAID', 'MATERNITY', 'OTHER']),
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'fromDate must be YYYY-MM-DD'),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'toDate must be YYYY-MM-DD'),
  reason: z.string().min(1, 'reason is required'),
  halfDay: z.boolean().optional().default(false),
});

export type LeaveApplyDto = z.infer<typeof LeaveApplySchema>;

export const LeavesListQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  pageSize: z.coerce.number().int().positive().optional().default(20),
  status: z.string().optional(),
  staffId: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});

export type LeavesListQueryDto = z.infer<typeof LeavesListQuerySchema>;

export const LeaveDecideSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: z.string().optional(),
});

export type LeaveDecideDto = z.infer<typeof LeaveDecideSchema>;

export const PayrollQuerySchema = z.object({
  month: z.string().optional(),
  staffId: z.string().optional(),
  status: z.string().optional(),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(200).optional(),
});

export type PayrollQueryDto = z.infer<typeof PayrollQuerySchema>;

const emptyToUndefined = (v: unknown) =>
  typeof v === 'string' && v.trim() === '' ? undefined : typeof v === 'string' ? v.trim() : v;

export const MyPayslipsQuerySchema = z.object({
  year: z.preprocess(
    emptyToUndefined,
    z.string().regex(/^\d{4}$/, 'year must be YYYY').optional(),
  ),
  month: z.preprocess(
    emptyToUndefined,
    z
      .union([
        z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must be YYYY-MM or 1..12'),
        z.string().regex(/^(0?[1-9]|1[0-2])$/, 'month must be YYYY-MM or 1..12'),
      ])
      .optional(),
  ),
});

export type MyPayslipsQueryDto = z.infer<typeof MyPayslipsQuerySchema>;

export const PayrollGenerateSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, 'month must be YYYY-MM'),
  staffId: z.string().optional(),
  includeUnconfigured: z.boolean().optional(),
  notes: z.string().optional(),
});

export type PayrollGenerateDto = z.infer<typeof PayrollGenerateSchema>;

export const PayrollConfigSchema = z.object({
  autoGenerateEnabled: z.boolean().optional().default(true),
  scheduleMode: z.enum(['MONTH_END', 'FIXED_DAY']).optional().default('MONTH_END'),
  generationDay: z.coerce.number().int().min(1).max(31).optional().default(28),
  generationTime: z.string().regex(/^\d{2}:\d{2}$/, 'generationTime must be HH:MM').optional().default('22:00'),
  targetMonthMode: z.enum(['CURRENT_MONTH', 'PREVIOUS_MONTH']).optional().default('CURRENT_MONTH'),
  deductHalfDay: z.boolean().optional().default(true),
  lateMarksPerHalfDay: z.coerce.number().int().min(0).max(30).optional().default(3),
  includeUnconfiguredDefault: z.boolean().optional().default(false),
});

export type PayrollConfigDto = z.infer<typeof PayrollConfigSchema>;

export const StaffSettingsSchema = z.object({
  designations: z.array(z.string()).optional(),
  employeeTypes: z.array(z.string()).optional(),
  leaveTypes: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        daysPerYear: z.coerce.number().min(0),
        carryForward: z.boolean(),
      }),
    )
    .optional(),
  workingHours: z
    .object({
      start: z.string(),
      end: z.string(),
      gracePeriodMins: z.coerce.number().min(0),
    })
    .optional(),
  payrollConfig: PayrollConfigSchema.optional(),
});

export type StaffSettingsDto = z.infer<typeof StaffSettingsSchema>;

