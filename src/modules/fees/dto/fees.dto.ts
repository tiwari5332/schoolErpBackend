import { z } from 'zod';

export const FeeCategoryCreateSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  code: z.string().min(1, 'Code is required'),
  description: z.string().optional(),
  categoryType: z.enum(['FIXED', 'PERCENTAGE', 'OPTIONAL']).optional().default('FIXED'),
  defaultAmount: z.coerce.number().min(0).optional().default(0),
  isOptional: z.boolean().optional().default(false),
  isRefundable: z.boolean().optional().default(false),
});

export type FeeCategoryCreateDto = z.infer<typeof FeeCategoryCreateSchema>;

export const FeeCategoryUpdateSchema = FeeCategoryCreateSchema.partial();

export type FeeCategoryUpdateDto = z.infer<typeof FeeCategoryUpdateSchema>;

export const FeeHeadInputSchema = z.object({
  categoryId: z.string().min(1, 'categoryId is required'),
  categoryName: z.string().optional(),
  calculationType: z.enum(['FIXED', 'PERCENT_OF_BASE', 'OPTIONAL']).optional().default('FIXED'),
  amount: z.coerce.number().min(0, 'amount must be non-negative'),
  percentage: z.coerce.number().min(0).max(100).optional(),
  isOptional: z.boolean().optional().default(false),
  isDiscountable: z.boolean().optional().default(true),
});

export const FeeStructureCreateSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  classId: z.string().optional().default('ALL'),
  applicableClassIds: z.array(z.string()).optional(),
  frequency: z.enum(['MONTHLY', 'QUARTERLY', 'ANNUALLY', 'ONE_TIME']).optional().default('MONTHLY'),
  description: z.string().optional(),
  heads: z.array(FeeHeadInputSchema).min(1, 'At least one fee head is required'),
  dueDate: z.string().optional(),
  lateFeePerDay: z.coerce.number().min(0).optional().default(0),
  autoGenerateOnAdmission: z.boolean().optional().default(true),
  isDefault: z.boolean().optional().default(false),
  generateInvoicesNow: z.boolean().optional().default(true),
});

export type FeeStructureCreateDto = z.infer<typeof FeeStructureCreateSchema>;

export const FeeStructureUpdateSchema = z.object({
  name: z.string().optional(),
  classId: z.string().optional(),
  applicableClassIds: z.array(z.string()).optional(),
  frequency: z.enum(['MONTHLY', 'QUARTERLY', 'ANNUALLY', 'ONE_TIME']).optional(),
  description: z.string().optional(),
  heads: z.array(FeeHeadInputSchema).optional(),
  dueDate: z.string().optional(),
  lateFeePerDay: z.coerce.number().min(0).optional(),
  autoGenerateOnAdmission: z.boolean().optional(),
  isDefault: z.boolean().optional(),
});

export type FeeStructureUpdateDto = z.infer<typeof FeeStructureUpdateSchema>;

export const FeeAssignStudentSchema = z.object({
  categoryId: z.string().min(1, 'categoryId is required'),
  amount: z.coerce.number().positive('amount must be positive'),
  period: z.string().min(1, 'period is required'),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dueDate must be YYYY-MM-DD').optional(),
});

export type FeeAssignStudentDto = z.infer<typeof FeeAssignStudentSchema>;

export const FeeLineAllocationInputSchema = z.object({
  lineId: z.string().min(1, 'lineId is required'),
  amount: z.coerce.number().positive('amount must be positive'),
});

export const FeeCollectSchema = z.object({
  studentId: z.string().min(1, 'studentId is required'),
  amount: z.coerce.number().min(0, 'amount must be non-negative'),
  discountAmount: z.coerce.number().min(0).optional().default(0),
  discountReason: z.string().optional(),
  lateFee: z.coerce.number().min(0).optional().default(0),
  mode: z.enum(['CASH', 'UPI', 'CARD', 'NET_BANKING', 'CHEQUE']).optional().default('CASH'),
  reference: z.string().optional(),
  lineAllocations: z.array(FeeLineAllocationInputSchema).optional(),
});

export type FeeCollectDto = z.infer<typeof FeeCollectSchema>;

export const StudentFeeTemplateAssignSchema = z.object({
  templateId: z.string().optional().nullable(),
  templateName: z.string().optional(),
  frequency: z.enum(['MONTHLY', 'QUARTERLY', 'ANNUALLY', 'ONE_TIME']).optional().default('MONTHLY'),
  dueDate: z.string().optional(),
  heads: z.array(FeeHeadInputSchema).min(1, 'At least one fee head is required'),
  discountType: z.enum(['NONE', 'PERCENT', 'FIXED']).optional().default('NONE'),
  discountValue: z.coerce.number().min(0).optional().default(0),
  discountReason: z.string().optional(),
});

export type StudentFeeTemplateAssignDto = z.infer<typeof StudentFeeTemplateAssignSchema>;

export const StudentGenerateFeeFromTemplateSchema = z.object({
  period: z.string().min(1, 'period is required'),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dueDate must be YYYY-MM-DD').optional(),
  templateId: z.string().optional(),
});

export type StudentGenerateFeeFromTemplateDto = z.infer<typeof StudentGenerateFeeFromTemplateSchema>;

export const FeePaymentsQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  pageSize: z.coerce.number().int().positive().optional().default(20),
  mode: z.string().optional(),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  studentId: z.string().optional(),
});

export type FeePaymentsQueryDto = z.infer<typeof FeePaymentsQuerySchema>;

export const FeePaymentRefundSchema = z.object({
  reason: z.string().min(1, 'reason is required'),
  amount: z.coerce.number().positive().optional(),
});

export type FeePaymentRefundDto = z.infer<typeof FeePaymentRefundSchema>;

export const FeeConcessionSchema = z.object({
  studentId: z.string().min(1, 'studentId is required'),
  lineId: z.string().optional(),
  amount: z.coerce.number().positive('amount must be positive'),
  reason: z.string().min(1, 'reason is required'),
});

export type FeeConcessionDto = z.infer<typeof FeeConcessionSchema>;

export const FeeDuesQuerySchema = z.object({
  classId: z.string().optional(),
  sectionId: z.string().optional(),
  page: z.coerce.number().int().positive().optional().default(1),
  pageSize: z.coerce.number().int().positive().optional().default(20),
});

export type FeeDuesQueryDto = z.infer<typeof FeeDuesQuerySchema>;

export const FeeRemindersSendSchema = z.object({
  studentIds: z.array(z.string()).optional(),
  classId: z.string().optional(),
  channel: z.enum(['SMS', 'WHATSAPP', 'EMAIL']).optional().default('SMS'),
});

export type FeeRemindersSendDto = z.infer<typeof FeeRemindersSendSchema>;

export const FeeOnlineInitiateSchema = z.object({
  studentId: z.string().min(1, 'studentId is required'),
  lineIds: z.array(z.string()).min(1, 'At least one line is required'),
  amount: z.coerce.number().positive('amount must be positive'),
});

export type FeeOnlineInitiateDto = z.infer<typeof FeeOnlineInitiateSchema>;

export const FeeOnlineConfirmSchema = z.object({
  orderId: z.string().min(1, 'orderId is required'),
  paymentId: z.string().min(1, 'paymentId is required'),
  signature: z.string().optional(),
  mode: z.enum(['UPI', 'CARD', 'NET_BANKING']).optional(),
  studentId: z.string().min(1, 'studentId is required'),
  amount: z.coerce.number().positive('amount must be positive'),
  lineIds: z.array(z.string()).optional(),
});

export type FeeOnlineConfirmDto = z.infer<typeof FeeOnlineConfirmSchema>;

