import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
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
import { StudentsService } from './students.service';
import { Endpoint } from '../../contract/endpoint.decorator';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { RequirePermission, RequireRole } from '../../common/decorators/permissions.decorator';
import { sanitizeDownloadFileName } from '../../common/tenant-guard.util';
import {
  StudentsQuerySchema,
  StudentCreateSchema,
  StudentUpdateSchema,
  StudentStatusSchema,
  StudentBulkStatusSchema,
  StudentDocumentUploadSchema,
  StudentPromoteSchema,
  StudentTcGenerateSchema,
  StudentIdCardsSchema,
  StudentAutoRollSchema,
  StudentLeaveDecisionSchema,
  StudentsQueryDto,
  StudentCreateDto,
  StudentUpdateDto,
  StudentStatusDto,
  StudentBulkStatusDto,
  StudentDocumentUploadDto,
  StudentPromoteDto,
  StudentTcGenerateDto,
  StudentIdCardsDto,
  StudentAutoRollDto,
  StudentLeaveDecisionDto,
} from './dto/students.dto';
import { DomainError } from '../../common/domain.error';

const SAFE_INLINE_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

const StudentIncidentCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  type: z.enum(['Merit', 'Demerit']).optional(),
  points: z.coerce.number().int().min(0).max(1000).optional(),
  reportedBy: z.string().trim().max(150).optional(),
  date: z.string().trim().max(30).optional(),
});

const AdmissionEnquiryCreateSchema = z.object({
  studentName: z.string().trim().min(1).max(150),
  parentName: z.string().trim().min(1).max(150),
  phone: z.string().trim().min(6).max(30),
  email: z.string().trim().email().optional().or(z.literal('')),
  targetClassId: z.string().trim().min(1),
  targetClassName: z.string().trim().max(120).optional(),
  stage: z.enum(['ENQUIRY', 'VISIT', 'TEST', 'OFFERED', 'ENROLLED', 'LOST']).optional(),
  testScore: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
});

const AdmissionEnquiryUpdateSchema = z.object({
  stage: z.enum(['ENQUIRY', 'VISIT', 'TEST', 'OFFERED', 'ENROLLED', 'LOST']).optional(),
  testScore: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
});

const AdmissionEnquiryConvertSchema = z.object({
  sectionId: z.string().trim().min(1).optional(),
});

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

@Controller()
export class StudentsController {
  constructor(private readonly studentsService: StudentsService) {}

  @Endpoint('STUDENTS_LIST')
  @Get('/students')
  async getStudents(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<StudentsQueryDto>(StudentsQuerySchema, query);
    return this.studentsService.getStudents(user.tenantId, queryDto, user);
  }

  @Endpoint('STUDENT_CREATE')
  @Post('/students')
  @HttpCode(HttpStatus.CREATED)
  async createStudent(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<StudentCreateDto>(StudentCreateSchema, body);
    return this.studentsService.createStudent(user.tenantId, dto);
  }

  @Endpoint('STUDENT_NEXT_ADMISSION_NO')
  @Get('/students/next-admission-no')
  async getNextAdmissionNo(@CurrentUser() user: CurrentUserPayload) {
    return this.studentsService.getNextAdmissionNo(user.tenantId);
  }

  @Endpoint('STUDENT_PROMOTE')
  @Post('/students/promotions')
  @HttpCode(HttpStatus.OK)
  async promoteStudents(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<StudentPromoteDto>(StudentPromoteSchema, body);
    return this.studentsService.promoteStudents(user.tenantId, dto);
  }

  @RequirePermission('students.update')
  @Post('/students/bulk-status')
  @HttpCode(HttpStatus.OK)
  async bulkUpdateStatus(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<StudentBulkStatusDto>(StudentBulkStatusSchema, body);
    return this.studentsService.bulkUpdateStatus(user.tenantId, dto);
  }

  @RequirePermission('students.update')
  @Post('/students/auto-roll-numbers')
  @HttpCode(HttpStatus.OK)
  async autoAssignRollNumbers(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<StudentAutoRollDto>(StudentAutoRollSchema, body);
    return this.studentsService.autoAssignRollNumbers(user.tenantId, dto);
  }

  @RequirePermission('students.view')
  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'RECEPTIONIST')
  @Post('/students/id-cards/pdf')
  async downloadBatchIdCardsPdf(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
    @Res() reply: FastifyReply,
  ) {
    const dto = validate<StudentIdCardsDto>(StudentIdCardsSchema, body);
    const { buffer, fileName } = await this.studentsService.generateBatchIdCardsPdf(user.tenantId, dto);
    reply
      .header('Content-Type', 'application/pdf')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${sanitizeDownloadFileName(fileName)}"`)
      .send(buffer);
  }

  @Endpoint('STUDENT_ID_CARDS')
  @Post('/students/id-cards')
  @HttpCode(HttpStatus.OK)
  async generateIdCards(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<StudentIdCardsDto>(StudentIdCardsSchema, body);
    return this.studentsService.generateIdCards(user.tenantId, dto);
  }

  @RequirePermission('students.view')
  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'RECEPTIONIST')
  @Get('/students/id-cards/:batchId')
  async downloadIdCardBatch(
    @CurrentUser() user: CurrentUserPayload,
    @Param('batchId') batchId: string,
    @Res() reply: FastifyReply,
  ) {
    const { buffer, fileName } = await this.studentsService.getIdCardBatchPdf(user.tenantId, batchId);
    reply
      .header('Content-Type', 'application/pdf')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${sanitizeDownloadFileName(fileName)}"`)
      .send(buffer);
  }

  @Endpoint('STUDENT_GET')
  @Get('/students/:studentId')
  async getStudent(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    return this.studentsService.getStudentById(user.tenantId, studentId);
  }

  @Endpoint('STUDENT_UPDATE')
  @Put('/students/:studentId')
  async updateStudent(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<StudentUpdateDto>(StudentUpdateSchema, body);
    return this.studentsService.updateStudent(user.tenantId, studentId, dto);
  }

  @Endpoint('STUDENT_STATUS')
  @Patch('/students/:studentId/status')
  async updateStatus(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<StudentStatusDto>(StudentStatusSchema, body);
    return this.studentsService.updateStatus(user.tenantId, studentId, dto);
  }

  @Endpoint('STUDENT_DELETE')
  @Delete('/students/:studentId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteStudent(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Query('permanent') permanent?: string,
  ) {
    const isPermanent = permanent === undefined ? true : permanent === 'true';
    await this.studentsService.deleteStudent(user.tenantId, studentId, isPermanent);
  }

  @Endpoint('STUDENT_DOCUMENT_UPLOAD')
  @Post('/students/:studentId/documents')
  @HttpCode(HttpStatus.CREATED)
  async uploadDocument(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<StudentDocumentUploadDto>(StudentDocumentUploadSchema, body);
    return this.studentsService.uploadDocument(user.tenantId, studentId, dto);
  }

  @RequirePermission('students.view')
  @Get('/students/:studentId/documents/:docId')
  async downloadDocument(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Param('docId') docId: string,
    @Query('inline') inline: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    await this.studentsService.assertStudentAccess(user.tenantId, user, studentId);
    const file = await this.studentsService.downloadStudentDocument(user.tenantId, studentId, docId);
    const normalizedMime = String(file.mimeType || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const allowInline = inline === '1' && SAFE_INLINE_MIMES.has(normalizedMime);
    const disp = allowInline ? 'inline' : 'attachment';
    const contentType = SAFE_INLINE_MIMES.has(normalizedMime)
      ? normalizedMime
      : 'application/octet-stream';
    reply
      .header('Content-Type', contentType)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `${disp}; filename="${sanitizeDownloadFileName(file.fileName, 'document')}"`)
      .send(file.buffer);
  }

  @RequirePermission('students.update')
  @Delete('/students/:studentId/documents/:docId')
  async deleteDocument(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Param('docId') docId: string,
  ) {
    return this.studentsService.deleteStudentDocument(user.tenantId, studentId, docId);
  }

  @RequirePermission('students.view')
  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER')
  @Get('/students/:studentId/incidents')
  async getIncidents(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    return this.studentsService.getStudentIncidents(user.tenantId, studentId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER')
  @Post('/students/:studentId/incidents')
  @HttpCode(HttpStatus.CREATED)
  async createIncident(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: unknown,
  ) {
    const dto = validate(StudentIncidentCreateSchema, body || {});
    return this.studentsService.createStudentIncident(user.tenantId, studentId, user.userId || 'Admin', dto);
  }

  @RequirePermission('students.update')
  @Delete('/students/:studentId/incidents/:incidentId')
  async deleteIncident(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Param('incidentId') incidentId: string,
  ) {
    return this.studentsService.deleteStudentIncident(user.tenantId, studentId, incidentId);
  }

  @RequirePermission('leave.approve')
  @Patch('/students/:studentId/leaves/:leaveId')
  async decideLeave(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Param('leaveId') leaveId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<StudentLeaveDecisionDto>(StudentLeaveDecisionSchema, body);
    return this.studentsService.decideStudentLeave(user.tenantId, studentId, leaveId, user.userId || 'Admin', dto);
  }

  @Endpoint('STUDENT_TC_GENERATE')
  @Post('/students/:studentId/transfer-certificate')
  @HttpCode(HttpStatus.CREATED)
  async generateTc(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<StudentTcGenerateDto>(StudentTcGenerateSchema, body);
    return this.studentsService.generateTc(user.tenantId, studentId, dto);
  }

  @RequirePermission('students.view')
  @Get('/students/:studentId/clearance')
  async getStudentClearance(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    await this.studentsService.assertStudentAccess(user.tenantId, user, studentId);
    return this.studentsService.getStudentClearance(user.tenantId, studentId);
  }

  // ----------------------------------------------------
  // ADMISSIONS ENQUIRY PIPELINE
  // ----------------------------------------------------

  @RequirePermission('students.view')
  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'RECEPTIONIST')
  @Get('/admissions/enquiries')
  async getAdmissionEnquiries(@CurrentUser() user: CurrentUserPayload) {
    return this.studentsService.getAdmissionEnquiries(user.tenantId);
  }

  @RequirePermission('students.create')
  @Post('/admissions/enquiries')
  @HttpCode(HttpStatus.CREATED)
  async createAdmissionEnquiry(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate(AdmissionEnquiryCreateSchema, body || {});
    return this.studentsService.createAdmissionEnquiry(user.tenantId, dto);
  }

  @RequirePermission('students.create')
  @Patch('/admissions/enquiries/:enquiryId')
  async updateAdmissionEnquiry(
    @CurrentUser() user: CurrentUserPayload,
    @Param('enquiryId') enquiryId: string,
    @Body() body: unknown,
  ) {
    const dto = validate(AdmissionEnquiryUpdateSchema, body || {});
    return this.studentsService.updateAdmissionEnquiry(user.tenantId, enquiryId, dto);
  }

  @RequirePermission('students.create')
  @Post('/admissions/enquiries/:enquiryId/convert')
  @HttpCode(HttpStatus.CREATED)
  async convertAdmissionEnquiry(
    @CurrentUser() user: CurrentUserPayload,
    @Param('enquiryId') enquiryId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<z.infer<typeof AdmissionEnquiryConvertSchema>>(AdmissionEnquiryConvertSchema, body || {});
    return this.studentsService.convertAdmissionEnquiry(user.tenantId, enquiryId, dto);
  }
}

