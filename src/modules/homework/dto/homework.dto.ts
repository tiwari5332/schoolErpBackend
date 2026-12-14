import { z } from 'zod';
import { DomainError } from '../../../common/domain.error';

export const MAX_HOMEWORK_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_HOMEWORK_MIME_TYPES = new Set<string>([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

export const SAFE_INLINE_MIMES = new Set<string>([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

const EXT_TO_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  txt: 'text/plain',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const MIME_TO_EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'text/plain': 'txt',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};

export function normalizeMimeType(mime?: string | null): string {
  return String(mime || '').split(';')[0].trim().toLowerCase();
}

export function extensionFromMime(mime?: string | null): string {
  return MIME_TO_EXT[normalizeMimeType(mime)] || 'bin';
}

export function inferMimeFromFileName(fileName?: string | null): string | undefined {
  const name = String(fileName || '').trim();
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === name.length - 1) return undefined;
  const ext = name.slice(dotIdx + 1).toLowerCase();
  return EXT_TO_MIME[ext];
}

export interface DecodedHomeworkAttachment {
  buffer: Buffer;
  mimeType: string;
  sizeBytes: number;
  base64: string;
}

/**
 * Decodes and validates a base64 (or data-URI) attachment against MIME allowlist and 5 MB raw size cap.
 */
export function decodeAndValidateHomeworkAttachment(input: {
  attachmentData?: string | null;
  attachmentMimeType?: string | null;
  attachmentSizeBytes?: number | null;
  attachmentName?: string | null;
}): DecodedHomeworkAttachment {
  const raw = String(input.attachmentData || '').trim();
  if (!raw) {
    throw new DomainError('VALIDATION_ERROR', 'Attachment file payload is empty');
  }

  let dataUriMime: string | undefined;
  let base64Body = raw;
  const match = /^data:([^;]+);base64,(.+)$/s.exec(raw);
  if (match) {
    dataUriMime = normalizeMimeType(match[1]);
    base64Body = match[2];
  }

  const cleanedB64 = base64Body.replace(/\s+/g, '');
  if (!cleanedB64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanedB64)) {
    throw new DomainError('VALIDATION_ERROR', 'Invalid base64 attachment payload', [
      { field: 'attachmentData', message: 'Attachment must be valid base64 data' },
    ]);
  }

  // Fast reject oversized base64 before allocating full buffer
  const maxB64Len = Math.ceil((MAX_HOMEWORK_FILE_BYTES * 4) / 3) + 16;
  if (cleanedB64.length > maxB64Len) {
    throw new DomainError('VALIDATION_ERROR', 'Attachment exceeds maximum 5 MB file size limit', [
      { field: 'attachmentData', message: 'Attachment size must not exceed 5 MB' },
    ]);
  }

  const buffer = Buffer.from(cleanedB64, 'base64');
  if (buffer.length === 0) {
    throw new DomainError('VALIDATION_ERROR', 'Attachment file payload is empty', [
      { field: 'attachmentData', message: 'Decoded attachment cannot be empty' },
    ]);
  }

  if (buffer.length > MAX_HOMEWORK_FILE_BYTES) {
    throw new DomainError('VALIDATION_ERROR', 'Attachment exceeds maximum 5 MB file size limit', [
      { field: 'attachmentData', message: 'Attachment size must not exceed 5 MB' },
    ]);
  }

  if (
    input.attachmentSizeBytes !== undefined &&
    input.attachmentSizeBytes !== null &&
    Number(input.attachmentSizeBytes) > MAX_HOMEWORK_FILE_BYTES
  ) {
    throw new DomainError('VALIDATION_ERROR', 'Attachment exceeds maximum 5 MB file size limit', [
      { field: 'attachmentSizeBytes', message: 'Attachment size must not exceed 5 MB' },
    ]);
  }

  const declaredMime = input.attachmentMimeType ? normalizeMimeType(input.attachmentMimeType) : undefined;
  if (declaredMime && !ALLOWED_HOMEWORK_MIME_TYPES.has(declaredMime)) {
    throw new DomainError('VALIDATION_ERROR', `Unsupported attachment MIME type '${declaredMime}'`, [
      { field: 'attachmentMimeType', message: `Unsupported MIME type '${declaredMime}'` },
    ]);
  }

  if (dataUriMime && !ALLOWED_HOMEWORK_MIME_TYPES.has(dataUriMime)) {
    throw new DomainError('VALIDATION_ERROR', `Unsupported attachment MIME type '${dataUriMime}'`, [
      { field: 'attachmentData', message: `Unsupported MIME type '${dataUriMime}'` },
    ]);
  }

  const inferredMime = inferMimeFromFileName(input.attachmentName);
  const resolvedMime = declaredMime || dataUriMime || inferredMime;
  if (!resolvedMime || !ALLOWED_HOMEWORK_MIME_TYPES.has(resolvedMime)) {
    throw new DomainError('VALIDATION_ERROR', 'A valid allowlisted attachment MIME type is required', [
      {
        field: 'attachmentMimeType',
        message: 'Allowed formats: PDF, PNG, JPG, WEBP, TXT, DOC, DOCX, PPT, PPTX',
      },
    ]);
  }

  return {
    buffer,
    mimeType: resolvedMime,
    sizeBytes: buffer.length,
    base64: buffer.toString('base64'),
  };
}

const optionalTrimmedString = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : typeof v === 'string' ? v.trim() : v),
  z.string().min(1).optional(),
);

const nullableTrimmedString = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : typeof v === 'string' ? v.trim() : v),
  z.string().min(1).nullable().optional(),
);

const optionalQueryBoolean = z.preprocess((val) => {
  if (val === undefined || val === null || val === '') return undefined;
  if (typeof val === 'boolean') return val;
  const s = String(val).trim().toLowerCase();
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return val;
}, z.boolean().optional());

export const HomeworkSubmissionTypeEnum = z.enum([
  'FILE_OR_NOTE',
  'FILE_ONLY',
  'IN_CLASS',
  'NO_SUBMISSION',
]);

export const HomeworkListQuerySchema = z.object({
  classId: optionalTrimmedString,
  sectionId: optionalTrimmedString,
  subject: optionalTrimmedString,
  status: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.enum(['ALL', 'ACTIVE', 'OVERDUE', 'COMPLETED']).optional(),
  ),
  assignedOnly: optionalQueryBoolean,
  page: z.coerce.number().int().positive().optional().default(1),
  pageSize: z.coerce.number().int().positive().max(200).optional().default(100),
});

export type HomeworkListQueryDto = z.infer<typeof HomeworkListQuerySchema>;

export const HomeworkSubmissionsQuerySchema = z.object({
  status: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.enum(['ALL', 'PENDING', 'SUBMITTED', 'GRADED', 'RETURNED']).optional(),
  ),
});

export type HomeworkSubmissionsQueryDto = z.infer<typeof HomeworkSubmissionsQuerySchema>;

function validateAttachmentFields(
  data: {
    attachment?: string | null;
    attachmentName?: string | null;
    attachmentMimeType?: string | null;
    attachmentSizeBytes?: number | null;
    attachmentData?: string | null;
  },
  ctx: z.RefinementCtx,
) {
  if (data.attachmentMimeType) {
    const normalized = normalizeMimeType(data.attachmentMimeType);
    if (!ALLOWED_HOMEWORK_MIME_TYPES.has(normalized)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['attachmentMimeType'],
        message: `Unsupported attachment MIME type '${normalized}'`,
      });
    }
  }

  if (data.attachmentData) {
    try {
      decodeAndValidateHomeworkAttachment({
        attachmentData: data.attachmentData,
        attachmentMimeType: data.attachmentMimeType,
        attachmentSizeBytes: data.attachmentSizeBytes,
        attachmentName: data.attachmentName || data.attachment,
      });
    } catch (err: any) {
      const detail = err?.details?.[0];
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [detail?.field || 'attachmentData'],
        message: detail?.message || err?.message || 'Invalid attachment',
      });
    }
  }
}

const HomeworkBaseSchema = z.object({
  classId: z.string().trim().min(1, 'classId is required'),
  sectionId: nullableTrimmedString,
  className: z.string().trim().max(120).optional(),
  subject: z.string().trim().min(1, 'subject is required').max(120),
  title: z.string().trim().min(1, 'title is required').max(200),
  description: z.string().trim().max(4000).optional(),
  dueDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'dueDate must be YYYY-MM-DD'),
  submissionType: HomeworkSubmissionTypeEnum.optional(),
  maxMarks: z.preprocess(
    (v) => (v === '' || v === null ? null : v),
    z.coerce.number().int().min(1).max(1000).nullable().optional(),
  ),
  allowLate: z.boolean().optional(),
  attachment: z.string().trim().max(255).nullable().optional(),
  attachmentName: z.string().trim().max(255).nullable().optional(),
  attachmentUrl: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z
      .string()
      .trim()
      .url('attachmentUrl must be a valid URL')
      .refine((u) => /^https?:\/\//i.test(u), 'attachmentUrl must use http:// or https://')
      .nullable()
      .optional(),
  ),
  attachmentMimeType: z.string().trim().max(120).nullable().optional(),
  attachmentSizeBytes: z.preprocess(
    (v) => (v === '' || v === null ? null : v),
    z.coerce.number().int().min(0).max(MAX_HOMEWORK_FILE_BYTES).nullable().optional(),
  ),
  attachmentData: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().nullable().optional(),
  ),
  notifyParents: z.boolean().optional(),
});

export const HomeworkUpsertSchema = HomeworkBaseSchema.extend({
  description: z.string().trim().max(4000).optional().default(''),
  submissionType: HomeworkSubmissionTypeEnum.optional().default('FILE_OR_NOTE'),
  allowLate: z.boolean().optional().default(true),
  notifyParents: z.boolean().optional().default(true),
}).superRefine(validateAttachmentFields);

export type HomeworkUpsertDto = z.infer<typeof HomeworkUpsertSchema>;

export const HomeworkUpdateSchema = HomeworkBaseSchema.partial()
  .extend({
    removeAttachment: z.boolean().optional(),
  })
  .superRefine(validateAttachmentFields);

export type HomeworkUpdateDto = z.infer<typeof HomeworkUpdateSchema>;

export const HomeworkGradeSubmissionSchema = z.object({
  status: z.enum(['GRADED', 'RETURNED', 'SUBMITTED']).optional().default('GRADED'),
  grade: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().max(30).nullable().optional(),
  ),
  score: z.preprocess(
    (v) => (v === '' || v === null ? null : v),
    z.coerce.number().min(0).max(1000).nullable().optional(),
  ),
  teacherFeedback: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().max(2000).nullable().optional(),
  ),
  notifyParent: z.boolean().optional().default(true),
});

export type HomeworkGradeSubmissionDto = z.infer<typeof HomeworkGradeSubmissionSchema>;

export const PortalHomeworkSubmitSchema = z
  .object({
    note: z.string().trim().max(2000).optional(),
    attachmentName: z.string().trim().max(255).optional(),
    attachmentMimeType: z.string().trim().max(120).optional(),
    attachmentSizeBytes: z.coerce.number().int().min(0).max(MAX_HOMEWORK_FILE_BYTES).optional(),
    attachmentData: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.string().optional(),
    ),
  })
  .superRefine(validateAttachmentFields);

export type PortalHomeworkSubmitDto = z.infer<typeof PortalHomeworkSubmitSchema>;
