import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { z } from 'zod';
import { PtmService } from './ptm.service';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { RequireRole } from '../../common/decorators/permissions.decorator';
import { DomainError } from '../../common/domain.error';

const RemarkNotifySchema = z.object({
  remark: z.string().trim().min(1).max(2000),
  notifyParent: z.boolean().optional(),
});

const PtmBookSchema = z.object({
  slotLabel: z.string().trim().min(1).max(120),
  teacherName: z.string().trim().max(120).optional(),
  meetingMode: z.enum(['IN_PERSON', 'VIDEO']).optional().default('IN_PERSON'),
  topicNote: z.string().trim().max(500).optional(),
});

@Controller()
export class PtmController {
  constructor(private readonly ptmService: PtmService) {}

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER')
  @Get('/teacher/remarks')
  async getTeacherRemarks(@CurrentUser() user: CurrentUserPayload) {
    return this.ptmService.getTeacherRemarks(user.tenantId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER')
  @Post('/teacher/remarks/:studentId/notify')
  @HttpCode(HttpStatus.OK)
  async saveAndNotifyRemark(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: unknown,
  ) {
    const parsed = RemarkNotifySchema.safeParse(body || {});
    if (!parsed.success) {
      throw new DomainError('VALIDATION_ERROR', 'Valid remark text is required');
    }
    return this.ptmService.saveAndNotifyRemark(user.tenantId, user.userId, studentId, parsed.data);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'PARENT', 'STUDENT')
  @Get('/portal/children/:studentId/remarks')
  async getChildRemarks(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    await this.ptmService.assertStudentAccess(user.tenantId, user, studentId);
    return this.ptmService.getChildRemarks(user.tenantId, studentId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'PARENT', 'STUDENT')
  @Get('/portal/children/:studentId/ptm')
  async getChildPtm(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    await this.ptmService.assertStudentAccess(user.tenantId, user, studentId);
    return this.ptmService.getChildPtm(user.tenantId, studentId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'PARENT', 'STUDENT')
  @Post('/portal/children/:studentId/ptm/book')
  @HttpCode(HttpStatus.OK)
  async bookChildPtm(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: unknown,
  ) {
    const parsed = PtmBookSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new DomainError('VALIDATION_ERROR', 'Valid slotLabel is required');
    }
    await this.ptmService.assertStudentAccess(user.tenantId, user, studentId);
    return this.ptmService.bookChildPtm(user.tenantId, studentId, parsed.data);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'PARENT', 'STUDENT')
  @Post('/portal/children/:studentId/ptm/cancel')
  @HttpCode(HttpStatus.OK)
  async cancelChildPtm(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    await this.ptmService.assertStudentAccess(user.tenantId, user, studentId);
    return this.ptmService.cancelChildPtm(user.tenantId, studentId);
  }
}
