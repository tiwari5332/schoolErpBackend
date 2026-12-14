import { z } from 'zod';

const optionalNullableCoordinate = (min: number, max: number) =>
  z.preprocess((val) => {
    if (val === undefined || val === null) return val;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed === '') return null;
      const num = Number(trimmed);
      return Number.isNaN(num) ? val : num;
    }
    return val;
  }, z.number().finite().min(min).max(max).nullable().optional());

export const SchoolProfileUpdateSchema = z.object({
  name: z.string().optional(),
  board: z.string().optional(),
  udiseCode: z.string().optional(),
  logoFileId: z.string().optional(),
  brandColor: z.string().optional(),
  address: z.any().optional(),
  phone: z.string().optional(),
  email: z.string().email().optional(),
  website: z.string().optional(),
  campusLat: optionalNullableCoordinate(-90, 90),
  campusLng: optionalNullableCoordinate(-180, 180),
  geofenceRadiusMeters: z.coerce.number().int().min(10).max(5000).optional(),
});

export type SchoolProfileUpdateDto = z.infer<typeof SchoolProfileUpdateSchema>;

export const PreferencesUpdateSchema = z.object({
  admissionNoFormat: z.string().optional(),
  autoGenerateAdmissionNo: z.boolean().optional(),
  receiptNoFormat: z.string().optional(),
  attendanceCutoffTime: z.string().optional(),
  studentAttendancePolicy: z
    .object({
      minRequired: z.coerce.number().min(0).max(100),
      alertThreshold: z.coerce.number().min(0).max(100),
      lateMarksHalfDay: z.coerce.number().min(1).max(30),
    })
    .optional(),
  lateFeeEnabled: z.boolean().optional(),
  feeDueDay: z.coerce.number().int().min(1).max(28).optional(),
  blockAdmitCardOnDues: z.boolean().optional(),
  concessionApprovalThresholdPercent: z.number().optional(),
  notifyParentOnAbsent: z.boolean().optional(),
  emailEnabled: z.boolean().optional(),
  smsEnabled: z.boolean().optional(),
  whatsappEnabled: z.boolean().optional(),
  smtpHost: z.string().optional(),
  smtpPort: z.coerce.number().int().positive().optional(),
  smtpSecure: z.boolean().optional(),
  smtpUser: z.string().optional(),
  smtpPass: z.string().optional(),
  smtpFrom: z.string().optional(),
  defaultChannels: z.array(z.string()).optional(),
  workingDays: z.array(z.number()).optional(),
  campusLat: optionalNullableCoordinate(-90, 90),
  campusLng: optionalNullableCoordinate(-180, 180),
  geofenceRadiusMeters: z.coerce.number().int().min(10).max(5000).optional(),
});

export type PreferencesUpdateDto = z.infer<typeof PreferencesUpdateSchema>;

export const FileUploadSchema = z.object({
  purpose: z.string().optional().default('GENERAL'),
  file: z.any().optional(),
  name: z.string().optional(),
});

export type FileUploadDto = z.infer<typeof FileUploadSchema>;

export const AuditLogsQuerySchema = z.object({
  actorId: z.string().optional(),
  entity: z.string().optional(),
  action: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  page: z.coerce.number().int().positive().optional().default(1),
  pageSize: z.coerce.number().int().positive().optional().default(20),
});

export type AuditLogsQueryDto = z.infer<typeof AuditLogsQuerySchema>;

