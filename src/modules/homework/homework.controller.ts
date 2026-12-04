import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { HomeworkService } from './homework.service';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { RequireRole } from '../../common/decorators/permissions.decorator';

@Controller()
export class HomeworkController {
  constructor(private readonly homeworkService: HomeworkService) {}

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER')
  @Get('/homework')
  async listTeacherHomeworks(@CurrentUser() user: CurrentUserPayload) {
    return this.homeworkService.listTeacherHomeworks(user.tenantId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER')
  @Post('/homework')
  @HttpCode(HttpStatus.CREATED)
  async createHomework(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: any,
  ) {
    return this.homeworkService.createHomework(user.tenantId, user.userId, body || {});
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER')
  @Delete('/homework/:homeworkId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteHomework(
    @CurrentUser() user: CurrentUserPayload,
    @Param('homeworkId') homeworkId: string,
  ) {
    await this.homeworkService.deleteHomework(user.tenantId, homeworkId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'PARENT', 'STUDENT')
  @Get('/portal/children/:studentId/homework')
  async getChildHomeworks(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Query('status') status?: string,
  ) {
    await this.homeworkService.assertStudentAccess(user.tenantId, user, studentId);
    return this.homeworkService.getChildHomeworks(user.tenantId, studentId, status);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'PARENT', 'STUDENT')
  @Post('/portal/children/:studentId/homework/:homeworkId/submit')
  @HttpCode(HttpStatus.OK)
  async submitChildHomework(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Param('homeworkId') homeworkId: string,
    @Body() body: any,
  ) {
    await this.homeworkService.assertStudentAccess(user.tenantId, user, studentId);
    return this.homeworkService.submitChildHomework(user.tenantId, studentId, homeworkId, body || {});
  }
}
