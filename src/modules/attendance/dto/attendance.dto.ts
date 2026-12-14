import { z } from 'zod';

const optionalTrimmedString = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : typeof v === 'string' ? v.trim() : v),
  z.string().min(1).optional(),
);

const optionalMonthString = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : typeof v === 'string' ? v.trim() : v),
  z.string().regex(/^\d{4}-\d{2}$/, 'month must be YYYY-MM').optional(),
);

const optionalQueryNumber = (schema: z.ZodNumber) =>
  z.preprocess((v) => (v === '' || v === null ? undefined : v), schema);

export const StudentAttendanceGetQuerySchema = z.object({
  classId: z.string().min(1, 'classId is required'),
  sectionId: z.string().min(1, 'sectionId is required'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
});

export type StudentAttendanceGetQueryDto = z.infer<typeof StudentAttendanceGetQuerySchema>;

export const StudentAttendanceRecordInputSchema = z.object({
  studentId: z.string().min(1, 'studentId is required'),
  status: z.enum(['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY']),
  remark: z.string().nullable().optional(),
});

export const NotifyParentsModeSchema = z.enum(['NONE', 'ABSENT_ONLY', 'EXCEPTIONS', 'ALL']);
export type NotifyParentsMode = z.infer<typeof NotifyParentsModeSchema>;

export const StudentAttendanceMarkSchema = z.object({
  classId: z.string().min(1, 'classId is required'),
  sectionId: z.string().min(1, 'sectionId is required'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
  records: z.array(StudentAttendanceRecordInputSchema),
  notifyParentsOfAbsent: z.boolean().optional().default(false),
  notifyParentsMode: NotifyParentsModeSchema.optional(),
  notifyTeachers: z.boolean().optional().default(true),
});

export type StudentAttendanceMarkDto = z.infer<typeof StudentAttendanceMarkSchema>;
export type StudentAttendanceMarkInput = z.input<typeof StudentAttendanceMarkSchema>;

export const StudentAttendanceSummaryQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD').optional(),
});

export type StudentAttendanceSummaryQueryDto = z.infer<typeof StudentAttendanceSummaryQuerySchema>;

export const StudentAttendanceMonthlyQuerySchema = z.object({
  classId: z.string().min(1, 'classId is required'),
  sectionId: z.string().min(1, 'sectionId is required'),
  month: z.string().regex(/^\d{4}-\d{2}$/, 'month must be YYYY-MM'),
});

export type StudentAttendanceMonthlyQueryDto = z.infer<typeof StudentAttendanceMonthlyQuerySchema>;

export const StaffAttendanceGetQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD').optional(),
});

export type StaffAttendanceGetQueryDto = z.infer<typeof StaffAttendanceGetQuerySchema>;

export const StaffAttendanceRecordInputSchema = z.object({
  staffId: z.string().min(1, 'staffId is required'),
  status: z.enum(['PRESENT', 'ABSENT', 'HALF_DAY', 'ON_LEAVE']),
  checkIn: z.string().nullable().optional(),
  checkOut: z.string().nullable().optional(),
  remark: z.string().nullable().optional(),
  source: z.string().trim().max(50).nullable().optional(),
});

export const StaffAttendanceMarkSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
  records: z.array(StaffAttendanceRecordInputSchema),
  notifyStaff: z.boolean().optional().default(true),
});

export type StaffAttendanceMarkDto = z.infer<typeof StaffAttendanceMarkSchema>;
export type StaffAttendanceMarkInput = z.input<typeof StaffAttendanceMarkSchema>;

export const StaffAttendanceCheckInSchema = z.object({
  action: z.enum(['CHECK_IN', 'CHECK_OUT']),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  distanceMeters: z.number().optional(),
  inCampus: z.boolean().optional(),
  mode: z.string().optional(),
});

export type StaffAttendanceCheckInDto = z.infer<typeof StaffAttendanceCheckInSchema>;

export const StaffAttendanceMonthlyQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, 'month must be YYYY-MM'),
});

export type StaffAttendanceMonthlyQueryDto = z.infer<typeof StaffAttendanceMonthlyQuerySchema>;

export const LowAttendanceQuerySchema = z.object({
  threshold: optionalQueryNumber(z.coerce.number().min(1).max(100)).optional().default(75),
  classId: optionalTrimmedString,
  sectionId: optionalTrimmedString,
  month: optionalMonthString,
  page: optionalQueryNumber(z.coerce.number().int().min(1)).optional().default(1),
  pageSize: optionalQueryNumber(z.coerce.number().int().min(1).max(200)).optional().default(50),
});

export type LowAttendanceQueryDto = z.infer<typeof LowAttendanceQuerySchema>;
export type LowAttendanceQueryInput = Partial<LowAttendanceQueryDto>;

export const LowAttendanceNotifySchema = z.object({
  studentIds: z.array(z.string().trim().min(1)).min(1, 'At least one studentId is required').max(200),
  threshold: z.number().min(1).max(100).optional().default(75),
  customMessage: z.string().trim().max(500).optional(),
  notifyParents: z.boolean().optional().default(true),
  notifyClassTeacher: z.boolean().optional().default(true),
});

export type LowAttendanceNotifyDto = z.infer<typeof LowAttendanceNotifySchema>;
export type LowAttendanceNotifyInput = z.input<typeof LowAttendanceNotifySchema>;

