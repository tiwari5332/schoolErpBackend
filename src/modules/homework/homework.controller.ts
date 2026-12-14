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
import { HomeworkService } from './homework.service';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { DomainError } from '../../common/domain.error';
import { sanitizeDownloadFileName } from '../../common/tenant-guard.util';
import {
  ALLOWED_HOMEWORK_MIME_TYPES,
  HomeworkGradeSubmissionDto,
  HomeworkGradeSubmissionSchema,
  HomeworkListQueryDto,
  HomeworkListQuerySchema,
  HomeworkSubmissionsQueryDto,
  HomeworkSubmissionsQuerySchema,
  HomeworkUpdateDto,
  HomeworkUpdateSchema,
  HomeworkUpsertDto,
  HomeworkUpsertSchema,
  normalizeMimeType,
  PortalHomeworkSubmitDto,
  PortalHomeworkSubmitSchema,
  SAFE_INLINE_MIMES,
} from './dto/homework.dto';

const isPortalRole = (roleKey?: string): boolean => {
  const r = String(roleKey || '').toUpperCase();
  return r === 'PARENT' || r === 'STUDENT';
};

function assertAuthenticatedActor(user: CurrentUserPayload): void {
  if (!user?.userId || !user?.roleKey) {
    throw new DomainError('FORBIDDEN', 'Authenticated role context is required');
  }
}

function assertStaffPortalActor(user: CurrentUserPayload): void {
  if (!user?.userId || !user?.roleKey || isPortalRole(user.roleKey)) {
    throw new DomainError('FORBIDDEN', 'Staff or admin portal access required');
  }
}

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

function sendBinaryAttachment(
  reply: FastifyReply,
  file: { fileName: string; mimeType: string; buffer: Buffer },
  inline?: string,
) {
  const normalizedMime = normalizeMimeType(file.mimeType || 'application/octet-stream');
  const allowInline = inline === '1' && SAFE_INLINE_MIMES.has(normalizedMime);
  const disposition = allowInline ? 'inline' : 'attachment';
  const contentType = ALLOWED_HOMEWORK_MIME_TYPES.has(normalizedMime)
    ? normalizedMime
    : 'application/octet-stream';

  reply
    .header('Content-Type', contentType)
    .header('X-Content-Type-Options', 'nosniff')
    .header(
      'Content-Disposition',
      `${disposition}; filename="${sanitizeDownloadFileName(file.fileName, 'attachment')}"`,
    )
    .send(file.buffer);
}

@Controller()
export class HomeworkController {
  constructor(private readonly homeworkService: HomeworkService) {}

  @Get('/homework')
  async listTeacherHomeworks(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    assertStaffPortalActor(user);
    const queryDto = validate<HomeworkListQueryDto>(HomeworkListQuerySchema, query || {});
    return this.homeworkService.listTeacherHomeworks(user.tenantId, queryDto, user);
  }

  @Post('/homework')
  @HttpCode(HttpStatus.CREATED)
  async createHomework(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    assertStaffPortalActor(user);
    const dto = validate<HomeworkUpsertDto>(HomeworkUpsertSchema, body || {});
    return this.homeworkService.createHomework(user.tenantId, user.userId, dto);
  }

  @Get('/homework/:homeworkId/attachment')
  async downloadHomeworkAttachment(
    @CurrentUser() user: CurrentUserPayload,
    @Param('homeworkId') homeworkId: string,
    @Query('inline') inline: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    assertAuthenticatedActor(user);
    await this.homeworkService.assertHomeworkAttachmentAccess(user.tenantId, user, homeworkId);
    const file = await this.homeworkService.getHomeworkAttachment(user.tenantId, homeworkId);
    sendBinaryAttachment(reply, file, inline);
  }

  @Get('/homework/:homeworkId/submissions')
  async getHomeworkSubmissions(
    @CurrentUser() user: CurrentUserPayload,
    @Param('homeworkId') homeworkId: string,
    @Query() query: unknown,
  ) {
    assertStaffPortalActor(user);
    const queryDto = validate<HomeworkSubmissionsQueryDto>(HomeworkSubmissionsQuerySchema, query || {});
    return this.homeworkService.getHomeworkSubmissions(user.tenantId, homeworkId, queryDto.status);
  }

  @Get('/homework/:homeworkId/submissions/:studentId/attachment')
  async downloadSubmissionAttachment(
    @CurrentUser() user: CurrentUserPayload,
    @Param('homeworkId') homeworkId: string,
    @Param('studentId') studentId: string,
    @Query('inline') inline: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    assertAuthenticatedActor(user);
    await this.homeworkService.assertStudentAccess(user.tenantId, user, studentId);
    const file = await this.homeworkService.getSubmissionAttachment(user.tenantId, homeworkId, studentId);
    sendBinaryAttachment(reply, file, inline);
  }

  @Patch('/homework/:homeworkId/submissions/:studentId')
  @HttpCode(HttpStatus.OK)
  async gradeSubmission(
    @CurrentUser() user: CurrentUserPayload,
    @Param('homeworkId') homeworkId: string,
    @Param('studentId') studentId: string,
    @Body() body: unknown,
  ) {
    assertStaffPortalActor(user);
    const dto = validate<HomeworkGradeSubmissionDto>(HomeworkGradeSubmissionSchema, body || {});
    return this.homeworkService.gradeSubmission(
      user.tenantId,
      homeworkId,
      studentId,
      user.userId,
      dto,
    );
  }

  @Put('/homework/:homeworkId')
  async updateHomework(
    @CurrentUser() user: CurrentUserPayload,
    @Param('homeworkId') homeworkId: string,
    @Body() body: unknown,
  ) {
    assertStaffPortalActor(user);
    const dto = validate<HomeworkUpdateDto>(HomeworkUpdateSchema, body || {});
    return this.homeworkService.updateHomework(user.tenantId, homeworkId, dto, user);
  }

  @Delete('/homework/:homeworkId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteHomework(
    @CurrentUser() user: CurrentUserPayload,
    @Param('homeworkId') homeworkId: string,
  ) {
    assertStaffPortalActor(user);
    await this.homeworkService.deleteHomework(user.tenantId, homeworkId, user);
  }

  @Get('/portal/children/:studentId/homework')
  async getChildHomeworks(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Query('status') status?: string,
  ) {
    assertAuthenticatedActor(user);
    await this.homeworkService.assertStudentAccess(user.tenantId, user, studentId);
    return this.homeworkService.getChildHomeworks(user.tenantId, studentId, status);
  }

  @Post('/portal/children/:studentId/homework/:homeworkId/submit')
  @HttpCode(HttpStatus.OK)
  async submitChildHomework(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Param('homeworkId') homeworkId: string,
    @Body() body: unknown,
  ) {
    assertAuthenticatedActor(user);
    await this.homeworkService.assertStudentAccess(user.tenantId, user, studentId);
    const dto = validate<PortalHomeworkSubmitDto>(PortalHomeworkSubmitSchema, body || {});
    return this.homeworkService.submitChildHomework(
      user.tenantId,
      studentId,
      homeworkId,
      dto,
      user.userId,
    );
  }
}
