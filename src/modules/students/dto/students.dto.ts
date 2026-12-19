import { z } from 'zod';

export const StudentsQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  pageSize: z.coerce.number().int().positive().optional().default(20),
  q: z.string().optional(),
  classId: z.string().optional(),
  sectionId: z.string().optional(),
  sessionId: z.string().optional(),
  status: z.string().optional(),
  isPromoted: z.coerce.boolean().optional(),
  gender: z.string().optional(),
  feeDue: z.coerce.boolean().optional(),
  assignedOnly: z.coerce.boolean().optional(),
  sortBy: z.string().optional().default('fullName'),
  sortOrder: z.enum(['asc', 'desc']).optional().default('asc'),
});

export type StudentsQueryDto = z.infer<typeof StudentsQuerySchema>;

export const GuardianInputSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1, 'Guardian name is required'),
  relation: z.enum(['FATHER', 'MOTHER', 'GUARDIAN', 'OTHER']).optional().default('FATHER'),
  phone: z.string().min(5, 'Phone number is required'),
  email: z.string().email().or(z.literal('')).optional(),
  occupation: z.string().optional(),
  isPrimary: z.boolean().optional().default(true),
  createLogin: z.boolean().optional(),
});

export const StudentMedicalProfileSchema = z
  .object({
    heightCm: z.union([z.number(), z.string()]).optional(),
    weightKg: z.union([z.number(), z.string()]).optional(),
    allergies: z.string().optional(),
    chronicConditions: z.string().optional(),
    medications: z.string().optional(),
    doctorName: z.string().optional(),
    doctorPhone: z.string().optional(),
    emergencyContactName: z.string().optional(),
    emergencyContactPhone: z.string().optional(),
  })
  .optional();

export const StudentExtendedProfileSchema = z
  .object({
    altEmail: z.string().optional(),
    studentPhone: z.string().optional(),
    secondLanguage: z.string().optional(),
    nationality: z.string().optional(),
    religion: z.string().optional(),
    caste: z.string().optional(),
    aadhaarNumber: z.string().optional(),
    signatureUrl: z.string().optional(),
    permanentAddress: z
      .object({
        line1: z.string().optional(),
        city: z.string().optional(),
        state: z.string().optional(),
        pincode: z.string().optional(),
      })
      .optional(),
    father: z
      .object({
        name: z.string().optional(),
        occupation: z.string().optional(),
        phone: z.string().optional(),
        email: z.string().optional(),
      })
      .optional(),
    mother: z
      .object({
        name: z.string().optional(),
        occupation: z.string().optional(),
        phone: z.string().optional(),
        email: z.string().optional(),
      })
      .optional(),
    previousSchool: z
      .object({
        schoolName: z.string().optional(),
        lastClassPassed: z.string().optional(),
        tcNumber: z.string().optional(),
      })
      .optional(),
    admissionMeta: z
      .object({
        formNumber: z.string().optional(),
        regNumber: z.string().optional(),
        tRegNo: z.string().optional(),
        entranceRegNo: z.string().optional(),
      })
      .optional(),
    medical: StudentMedicalProfileSchema,
    electiveSubjects: z.array(z.string()).optional(),
    siblingStudentIds: z.array(z.string()).optional(),
  })
  .passthrough()
  .optional();

export const StudentInitialDocumentSchema = z.object({
  name: z.string().min(1),
  type: z.string().min(1),
  mimeType: z.string().optional(),
  fileData: z.string().optional(),
  sizeBytes: z.coerce.number().int().nonnegative().optional(),
});

export const StudentCreateSchema = z.object({
  admissionNo: z.string().min(1, 'Admission number is required').optional(),
  rollNo: z.string().optional(),
  firstName: z.string().min(1, 'First name is required'),
  lastName: z.string().optional().default(''),
  email: z.string().email().or(z.literal('')).optional(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dob must be YYYY-MM-DD'),
  bloodGroup: z.string().optional(),
  classId: z.string().min(1, 'classId is required'),
  sectionId: z.string().min(1, 'sectionId is required'),
  sessionId: z.string().optional(),
  admissionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'admissionDate must be YYYY-MM-DD'),
  category: z.string().optional().default('GENERAL'),
  status: z.enum(['ACTIVE', 'INACTIVE', 'TRANSFERRED', 'ALUMNI', 'SUSPENDED']).optional(),
  photoUrl: z.string().nullable().optional(),
  photoFileId: z.string().nullable().optional(),
  address: z.object({
    line1: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    pincode: z.string().optional(),
  }).optional(),
  guardians: z.array(GuardianInputSchema).optional().default([]),
  extendedProfile: StudentExtendedProfileSchema,
  initialDocuments: z.array(StudentInitialDocumentSchema).optional(),
  createStudentLogin: z.boolean().optional(),
  createGuardianLogin: z.boolean().optional(),
  autoAssignFees: z.boolean().optional(),
});

export type StudentCreateDto = z.infer<typeof StudentCreateSchema>;

export const StudentUpdateSchema = z.object({
  admissionNo: z.string().optional(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  email: z.string().email().or(z.literal('')).nullable().optional(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional(),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  bloodGroup: z.string().optional(),
  classId: z.string().optional(),
  sectionId: z.string().optional(),
  sessionId: z.string().optional(),
  admissionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  category: z.string().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'TRANSFERRED', 'ALUMNI', 'SUSPENDED']).optional(),
  photoUrl: z.string().nullable().optional(),
  photoFileId: z.string().nullable().optional(),
  rollNo: z.string().optional(),
  address: z.object({
    line1: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    pincode: z.string().optional(),
  }).optional(),
  guardians: z.array(GuardianInputSchema).optional(),
  extendedProfile: StudentExtendedProfileSchema,
  initialDocuments: z.array(StudentInitialDocumentSchema).optional(),
  createStudentLogin: z.boolean().optional(),
  createGuardianLogin: z.boolean().optional(),
});

export type StudentUpdateDto = z.infer<typeof StudentUpdateSchema>;

export const StudentStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'INACTIVE', 'TRANSFERRED', 'ALUMNI', 'SUSPENDED']),
  reason: z.string().optional(),
  effectiveDate: z.string().optional(),
});

export type StudentStatusDto = z.infer<typeof StudentStatusSchema>;

export const StudentBulkStatusSchema = z.object({
  studentIds: z.array(z.string()).min(1, 'At least one student is required'),
  status: z.enum(['ACTIVE', 'INACTIVE', 'TRANSFERRED', 'ALUMNI', 'SUSPENDED']),
  reason: z.string().optional(),
  effectiveDate: z.string().optional(),
});

export type StudentBulkStatusDto = z.infer<typeof StudentBulkStatusSchema>;

export const StudentDocumentUploadSchema = z.object({
  name: z.string().min(1, 'Document name is required'),
  type: z.string().min(1, 'Document type is required'),
  mimeType: z.string().optional(),
  sizeBytes: z.coerce.number().int().nonnegative().optional(),
  fileData: z.string().optional(),
  file: z.any().optional(),
});

export type StudentDocumentUploadDto = z.infer<typeof StudentDocumentUploadSchema>;

export const StudentPromoteSchema = z.object({
  fromSessionId: z.string().optional(),
  toSessionId: z.string().min(1),
  fromClassId: z.string().min(1),
  fromSectionId: z.string().optional(),
  toClassId: z.string().min(1),
  toSectionId: z.string().optional(),
  studentIds: z.array(z.string()).min(1),
  action: z.enum(['PROMOTE', 'RETAIN', 'GRADUATE']).optional().default('PROMOTE'),
  allotSameSection: z.boolean().optional().default(true),
  allotSameRoll: z.boolean().optional().default(true),
  carryForwardDues: z.boolean().optional(),
});

export type StudentPromoteDto = z.infer<typeof StudentPromoteSchema>;

export const StudentAutoRollSchema = z.object({
  classId: z.string().min(1),
  sectionId: z.string().optional(),
  sortBy: z.enum(['NAME', 'ADMISSION_NO']).optional().default('NAME'),
  prefix: z.string().optional().default(''),
  startFrom: z.coerce.number().int().positive().optional().default(1),
  padDigits: z.coerce.number().int().min(1).max(6).optional().default(2),
});

export type StudentAutoRollDto = z.infer<typeof StudentAutoRollSchema>;

export const StudentLeaveDecisionSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED']),
  decisionNote: z.string().optional(),
});

export type StudentLeaveDecisionDto = z.infer<typeof StudentLeaveDecisionSchema>;

export const StudentTcGenerateSchema = z.object({
  leavingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().min(1, 'Reason is required'),
  conduct: z.string().optional().default('GOOD'),
  overrideDues: z.boolean().optional().default(false),
});

export type StudentTcGenerateDto = z.infer<typeof StudentTcGenerateSchema>;

export const StudentIdCardsSchema = z.object({
  studentIds: z.array(z.string()).min(1),
  template: z.string().optional().default('DEFAULT'),
});

export type StudentIdCardsDto = z.infer<typeof StudentIdCardsSchema>;

