import { z } from 'zod';

export const DocumentTypeEnum = z.enum(['FEE_RECEIPT', 'TRANSFER_CERTIFICATE', 'REPORT_CARD', 'ID_CARD']);
export type DocumentType = z.infer<typeof DocumentTypeEnum>;

export const TemplateStyleEnum = z.enum(['CLASSIC', 'MODERN', 'MINIMAL']);
export type TemplateStyle = z.infer<typeof TemplateStyleEnum>;

export const DocumentTemplateCreateSchema = z.object({
  docType: DocumentTypeEnum,
  name: z.string().min(2, 'Template name is required').max(80),
  layoutStyle: TemplateStyleEnum.default('CLASSIC'),
  accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#4F46E5'),
  headerTitle: z.string().max(120).optional(),
  headerSubtitle: z.string().max(180).optional(),
  footerNote: z.string().max(300).optional(),
  showWatermark: z.boolean().optional().default(true),
  showSignatures: z.boolean().optional().default(true),
  isDefault: z.boolean().optional().default(false),
});

export type DocumentTemplateCreateDto = z.infer<typeof DocumentTemplateCreateSchema>;

export const DocumentTemplateUpdateSchema = DocumentTemplateCreateSchema.partial();
export type DocumentTemplateUpdateDto = z.infer<typeof DocumentTemplateUpdateSchema>;

export interface DocumentTemplateRecord {
  id: string;
  tenantId: string;
  docType: DocumentType;
  name: string;
  layoutStyle: TemplateStyle;
  accentColor: string;
  headerTitle: string;
  headerSubtitle: string;
  footerNote: string;
  showWatermark: boolean;
  showSignatures: boolean;
  isDefault: boolean;
  isSystem: boolean;
  createdAt: string;
}

