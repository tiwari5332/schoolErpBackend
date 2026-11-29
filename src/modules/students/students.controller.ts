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
import { StudentsService } from './students.service';
import { Endpoint } from '../../contract/endpoint.decorator';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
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
    return this.studentsService.getStudents(user.tenantId, queryDto);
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

  @Post('/students/bulk-status')
  @HttpCode(HttpStatus.OK)
  async bulkUpdateStatus(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<StudentBulkStatusDto>(StudentBulkStatusSchema, body);
    return this.studentsService.bulkUpdateStatus(user.tenantId, dto);
  }

  @Post('/students/auto-roll-numbers')
  @HttpCode(HttpStatus.OK)
  async autoAssignRollNumbers(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<StudentAutoRollDto>(StudentAutoRollSchema, body);
    return this.studentsService.autoAssignRollNumbers(user.tenantId, dto);
  }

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
      .header('Content-Disposition', `attachment; filename="${fileName}"`)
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

  @Get('/students/id-cards/:batchId')
  async downloadIdCardBatch(
    @CurrentUser() user: CurrentUserPayload,
    @Param('batchId') batchId: string,
    @Res() reply: FastifyReply,
  ) {
    const { buffer, fileName } = await this.studentsService.getIdCardBatchPdf(user.tenantId, batchId);
    reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="${fileName}"`)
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

  @Get('/students/:studentId/documents/:docId')
  async downloadDocument(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Param('docId') docId: string,
    @Query('inline') inline: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    const file = await this.studentsService.downloadStudentDocument(user.tenantId, studentId, docId);
    const disp = inline === '1' ? 'inline' : 'attachment';
    reply
      .header('Content-Type', file.mimeType)
      .header('Content-Disposition', `${disp}; filename="${file.fileName}"`)
      .send(file.buffer);
  }

  @Delete('/students/:studentId/documents/:docId')
  async deleteDocument(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Param('docId') docId: string,
  ) {
    return this.studentsService.deleteStudentDocument(user.tenantId, studentId, docId);
  }

  @Get('/students/:studentId/incidents')
  async getIncidents(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    return this.studentsService.getStudentIncidents(user.tenantId, studentId);
  }

  @Post('/students/:studentId/incidents')
  @HttpCode(HttpStatus.CREATED)
  async createIncident(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: any,
  ) {
    return this.studentsService.createStudentIncident(user.tenantId, studentId, user.userId || 'Admin', body);
  }

  @Delete('/students/:studentId/incidents/:incidentId')
  async deleteIncident(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Param('incidentId') incidentId: string,
  ) {
    return this.studentsService.deleteStudentIncident(user.tenantId, studentId, incidentId);
  }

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

  @Get('/students/:studentId/clearance')
  async getStudentClearance(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    return this.studentsService.getStudentClearance(user.tenantId, studentId);
  }

  // ----------------------------------------------------
  // ADMISSIONS ENQUIRY PIPELINE
  // ----------------------------------------------------

  @Get('/admissions/enquiries')
  async getAdmissionEnquiries(@CurrentUser() user: CurrentUserPayload) {
    return this.studentsService.getAdmissionEnquiries(user.tenantId);
  }

  @Post('/admissions/enquiries')
  @HttpCode(HttpStatus.CREATED)
  async createAdmissionEnquiry(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: any,
  ) {
    return this.studentsService.createAdmissionEnquiry(user.tenantId, body);
  }

  @Patch('/admissions/enquiries/:enquiryId')
  async updateAdmissionEnquiry(
    @CurrentUser() user: CurrentUserPayload,
    @Param('enquiryId') enquiryId: string,
    @Body() body: any,
  ) {
    return this.studentsService.updateAdmissionEnquiry(user.tenantId, enquiryId, body);
  }

  @Post('/admissions/enquiries/:enquiryId/convert')
  @HttpCode(HttpStatus.CREATED)
  async convertAdmissionEnquiry(
    @CurrentUser() user: CurrentUserPayload,
    @Param('enquiryId') enquiryId: string,
    @Body() body: any,
  ) {
    return this.studentsService.convertAdmissionEnquiry(user.tenantId, enquiryId, body || {});
  }
}

