import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Res,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { FastifyReply } from 'fastify';
import { z } from 'zod';
import { DocumentsService } from './documents.service';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { RequirePermission, RequireRole } from '../../common/decorators/permissions.decorator';
import { sanitizeDownloadFileName } from '../../common/tenant-guard.util';
import { DomainError } from '../../common/domain.error';
import {
  DocumentTemplateCreateSchema,
  DocumentTemplateUpdateSchema,
  DocumentTypeEnum,
  DocumentTemplateCreateDto,
  DocumentTemplateUpdateDto,
} from './documents.dto';

const EmailRecipientSchema = z.string().trim().email().max(254);

function validate<T>(schema: any, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.errors.map((e: any) => ({
      field: e.path.join('.'),
      message: e.message,
    }));
    throw new DomainError('VALIDATION_ERROR', 'Validation failed', details);
  }
  return result.data as T;
}

function validateOptionalEmail(email?: string): string | undefined {
  if (!email) return undefined;
  return validate<string>(EmailRecipientSchema, email);
}

const isPortalRole = (roleKey?: string) => {
  const r = String(roleKey || '').toUpperCase();
  return r === 'PARENT' || r === 'STUDENT';
};

@Controller()
export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'ACCOUNTANT', 'RECEPTIONIST', 'TEACHER')
  @Get('/documents/templates')
  async getTemplates(
    @CurrentUser() user: CurrentUserPayload,
    @Query('docType') docType?: string,
  ) {
    const parsed = docType ? DocumentTypeEnum.safeParse(docType).data : undefined;
    return this.documentsService.getTemplates(user.tenantId, parsed);
  }

  @RequirePermission('settings.manage')
  @Post('/documents/templates')
  @HttpCode(HttpStatus.CREATED)
  async createTemplate(@CurrentUser() user: CurrentUserPayload, @Body() body: unknown) {
    const dto = validate<DocumentTemplateCreateDto>(DocumentTemplateCreateSchema, body);
    return this.documentsService.createTemplate(user.tenantId, dto);
  }

  @RequirePermission('settings.manage')
  @Put('/documents/templates/:templateId')
  async updateTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<DocumentTemplateUpdateDto>(DocumentTemplateUpdateSchema, body);
    return this.documentsService.updateTemplate(user.tenantId, templateId, dto);
  }

  @RequirePermission('settings.manage')
  @Post('/documents/templates/:templateId/activate')
  @HttpCode(HttpStatus.OK)
  async activateTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
  ) {
    return this.documentsService.activateTemplate(user.tenantId, templateId);
  }

  @RequirePermission('settings.manage')
  @Delete('/documents/templates/:templateId')
  async deleteTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
  ) {
    return this.documentsService.deleteTemplate(user.tenantId, templateId);
  }

  // ─── PDF DOWNLOAD ENDPOINTS ────────────────────────────────

  @RequirePermission('fees.view')
  @Get('/documents/pdf/fee-receipt/:studentId')
  async downloadFeeReceiptPdf(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Query('paymentId') paymentId: string | undefined,
    @Query('templateId') templateId: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    await this.documentsService.assertStudentAccess(user.tenantId, user, studentId);
    const { buffer, fileName } = await this.documentsService.generateFeeReceiptPdf(user.tenantId, studentId, {
      paymentId,
      templateId,
    });
    reply
      .header('Content-Type', 'application/pdf')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${sanitizeDownloadFileName(fileName)}"`)
      .send(buffer);
  }

  @RequirePermission('students.view')
  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'RECEPTIONIST')
  @Get('/documents/pdf/tc/:studentId')
  async downloadTcPdf(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Query('certType') certType: 'TC' | 'BONAFIDE' | undefined,
    @Query('reason') reason: string | undefined,
    @Query('tcNumber') tcNumber: string | undefined,
    @Query('templateId') templateId: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    const { buffer, fileName } = await this.documentsService.generateTcPdf(user.tenantId, studentId, {
      certType,
      reason,
      tcNumber,
      templateId,
    });
    reply
      .header('Content-Type', 'application/pdf')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${sanitizeDownloadFileName(fileName)}"`)
      .send(buffer);
  }

  @RequirePermission('exams.view')
  @Get('/documents/pdf/report-card/:studentId')
  async downloadReportCardPdf(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Query('examId') examId: string | undefined,
    @Query('templateId') templateId: string | undefined,
    @Query('math') math: string | undefined,
    @Query('science') science: string | undefined,
    @Query('english') english: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    await this.documentsService.assertStudentAccess(user.tenantId, user, studentId);
    // Never allow portal users to tamper grades via query parameters
    const adHocGrades =
      !isPortalRole(user.roleKey) && (math !== undefined || science !== undefined || english !== undefined)
        ? [
            { subject: 'Mathematics', maxMarks: 100, obtained: Number(math || 0), grade: Number(math || 0) >= 90 ? 'A' : Number(math || 0) >= 80 ? 'B' : 'C' },
            { subject: 'Science', maxMarks: 100, obtained: Number(science || 0), grade: Number(science || 0) >= 90 ? 'A' : Number(science || 0) >= 80 ? 'B' : 'C' },
            { subject: 'English', maxMarks: 100, obtained: Number(english || 0), grade: Number(english || 0) >= 90 ? 'A' : Number(english || 0) >= 80 ? 'B' : 'C' },
          ]
        : undefined;

    const { buffer, fileName } = await this.documentsService.generateReportCardPdf(user.tenantId, studentId, {
      examId,
      templateId,
      adHocGrades,
    });
    reply
      .header('Content-Type', 'application/pdf')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${sanitizeDownloadFileName(fileName)}"`)
      .send(buffer);
  }

  @RequirePermission('students.view')
  @Get('/documents/pdf/id-card/:studentId')
  async downloadIdCardPdf(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Query('templateId') templateId: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    await this.documentsService.assertStudentAccess(user.tenantId, user, studentId);
    const { buffer, fileName } = await this.documentsService.generateIdCardPdf(user.tenantId, studentId, {
      templateId,
    });
    reply
      .header('Content-Type', 'application/pdf')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${sanitizeDownloadFileName(fileName)}"`)
      .send(buffer);
  }

  @RequirePermission('staff.view')
  @Get('/documents/pdf/staff-id-card/:staffId')
  async downloadStaffIdCardPdf(
    @CurrentUser() user: CurrentUserPayload,
    @Param('staffId') staffId: string,
    @Query('templateId') templateId: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    const { buffer, fileName } = await this.documentsService.generateStaffIdCardPdf(user.tenantId, staffId, {
      templateId,
    });
    reply
      .header('Content-Type', 'application/pdf')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${sanitizeDownloadFileName(fileName)}"`)
      .send(buffer);
  }

  // ─── EMAIL DOCUMENT ENDPOINTS ──────────────────────────────

  @RequirePermission('fees.view')
  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'ACCOUNTANT', 'RECEPTIONIST')
  @Post('/documents/email/fee-receipt/:studentId')
  @HttpCode(HttpStatus.OK)
  async emailFeeReceiptPdf(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: { paymentId?: string; templateId?: string; toEmail?: string },
  ) {
    return this.documentsService.emailFeeReceiptPdf(user.tenantId, studentId, {
      paymentId: body.paymentId,
      templateId: body.templateId,
      toEmail: validateOptionalEmail(body.toEmail),
    });
  }

  @RequirePermission('students.view')
  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'RECEPTIONIST')
  @Post('/documents/email/tc/:studentId')
  @HttpCode(HttpStatus.OK)
  async emailTcPdf(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: { certType?: 'TC' | 'BONAFIDE'; reason?: string; tcNumber?: string; templateId?: string; toEmail?: string },
  ) {
    return this.documentsService.emailTcPdf(user.tenantId, studentId, {
      certType: body.certType,
      reason: body.reason,
      tcNumber: body.tcNumber,
      templateId: body.templateId,
      toEmail: validateOptionalEmail(body.toEmail),
    });
  }

  @RequirePermission('exams.view')
  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER')
  @Post('/documents/email/report-card/:studentId')
  @HttpCode(HttpStatus.OK)
  async emailReportCardPdf(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: { examId?: string; templateId?: string; toEmail?: string; math?: number; science?: number; english?: number },
  ) {
    const adHocGrades =
      body.math !== undefined || body.science !== undefined || body.english !== undefined
        ? [
            { subject: 'Mathematics', maxMarks: 100, obtained: Number(body.math || 0), grade: Number(body.math || 0) >= 90 ? 'A' : Number(body.math || 0) >= 80 ? 'B' : 'C' },
            { subject: 'Science', maxMarks: 100, obtained: Number(body.science || 0), grade: Number(body.science || 0) >= 90 ? 'A' : Number(body.science || 0) >= 80 ? 'B' : 'C' },
            { subject: 'English', maxMarks: 100, obtained: Number(body.english || 0), grade: Number(body.english || 0) >= 90 ? 'A' : Number(body.english || 0) >= 80 ? 'B' : 'C' },
          ]
        : undefined;

    return this.documentsService.emailReportCardPdf(user.tenantId, studentId, {
      examId: body.examId,
      templateId: body.templateId,
      toEmail: validateOptionalEmail(body.toEmail),
      adHocGrades,
    });
  }

  @RequirePermission('students.view')
  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'RECEPTIONIST')
  @Post('/documents/email/id-card/:studentId')
  @HttpCode(HttpStatus.OK)
  async emailIdCardPdf(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: { templateId?: string; toEmail?: string },
  ) {
    return this.documentsService.emailIdCardPdf(user.tenantId, studentId, {
      templateId: body.templateId,
      toEmail: validateOptionalEmail(body.toEmail),
    });
  }

  @RequirePermission('staff.view')
  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL')
  @Post('/documents/email/staff-id-card/:staffId')
  @HttpCode(HttpStatus.OK)
  async emailStaffIdCardPdf(
    @CurrentUser() user: CurrentUserPayload,
    @Param('staffId') staffId: string,
    @Body() body: { templateId?: string; toEmail?: string },
  ) {
    return this.documentsService.emailStaffIdCardPdf(user.tenantId, staffId, {
      templateId: body.templateId,
      toEmail: validateOptionalEmail(body.toEmail),
    });
  }
}
