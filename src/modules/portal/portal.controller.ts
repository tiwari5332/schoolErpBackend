import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { PortalService } from './portal.service';
import { Endpoint } from '../../contract/endpoint.decorator';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { RequireRole } from '../../common/decorators/permissions.decorator';
import {
  PortalLeaveApplySchema,
  PortalAttendanceQuerySchema,
  PortalCalendarQuerySchema,
  PortalResultsQuerySchema,
  PortalLeaveApplyDto,
  PortalAttendanceQueryDto,
  PortalCalendarQueryDto,
  PortalResultsQueryDto,
} from './dto/portal.dto';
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
export class PortalController {
  constructor(private readonly portalService: PortalService) {}

  @Endpoint('PORTAL_CHILDREN')
  @Get('/portal/children')
  async getChildren(@CurrentUser() user: CurrentUserPayload) {
    return this.portalService.getChildren(user.tenantId, user.userId);
  }

  @Endpoint('PORTAL_OVERVIEW')
  @Get('/portal/children/:studentId/overview')
  async getOverview(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    await this.portalService.assertStudentAccess(user.tenantId, user, studentId);
    return this.portalService.getOverview(user.tenantId, studentId);
  }

  @Endpoint('PORTAL_ATTENDANCE')
  @Get('/portal/children/:studentId/attendance')
  async getAttendance(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Query() query: unknown,
  ) {
    await this.portalService.assertStudentAccess(user.tenantId, user, studentId);
    const queryDto = validate<PortalAttendanceQueryDto>(PortalAttendanceQuerySchema, query);
    return this.portalService.getAttendance(user.tenantId, studentId, queryDto);
  }

  @Endpoint('PORTAL_FEES')
  @Get('/portal/children/:studentId/fees')
  async getFees(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    await this.portalService.assertStudentAccess(user.tenantId, user, studentId);
    return this.portalService.getFees(user.tenantId, studentId);
  }

  @Endpoint('PORTAL_RESULTS')
  @Get('/portal/children/:studentId/results')
  async getResults(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Query() query: unknown,
  ) {
    await this.portalService.assertStudentAccess(user.tenantId, user, studentId);
    const queryDto = validate<PortalResultsQueryDto>(PortalResultsQuerySchema, query || {});
    return this.portalService.getResults(user.tenantId, studentId, queryDto);
  }

  @Endpoint('PORTAL_LEAVE_APPLY')
  @Post('/portal/children/:studentId/leave')
  @HttpCode(HttpStatus.CREATED)
  async applyLeave(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: unknown,
  ) {
    await this.portalService.assertStudentAccess(user.tenantId, user, studentId);
    const dto = validate<PortalLeaveApplyDto>(PortalLeaveApplySchema, body);
    return this.portalService.applyLeave(user.tenantId, studentId, user.userId, dto);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PARENT', 'STUDENT')
  @Get('/portal/children/:studentId/leaves')
  async getLeaves(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    await this.portalService.assertStudentAccess(user.tenantId, user, studentId);
    return this.portalService.getLeaves(user.tenantId, studentId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PARENT', 'STUDENT')
  @Post('/portal/children/:studentId/leaves/:leaveId/cancel')
  @HttpCode(HttpStatus.OK)
  async cancelLeave(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Param('leaveId') leaveId: string,
  ) {
    await this.portalService.assertStudentAccess(user.tenantId, user, studentId);
    return this.portalService.cancelLeave(user.tenantId, studentId, leaveId, user.userId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PARENT', 'STUDENT')
  @Get('/portal/children/:studentId/profile')
  async getProfile(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    await this.portalService.assertStudentAccess(user.tenantId, user, studentId);
    return this.portalService.getProfile(user.tenantId, studentId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'PARENT', 'STUDENT')
  @Get('/portal/children/:studentId/timetable')
  async getTimetable(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    await this.portalService.assertStudentAccess(user.tenantId, user, studentId);
    return this.portalService.getTimetable(user.tenantId, studentId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'PARENT', 'STUDENT')
  @Get('/portal/children/:studentId/exams')
  async getExams(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    await this.portalService.assertStudentAccess(user.tenantId, user, studentId);
    return this.portalService.getExams(user.tenantId, studentId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'PARENT', 'STUDENT')
  @Get('/portal/calendar')
  async getCalendar(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<PortalCalendarQueryDto>(PortalCalendarQuerySchema, query || {});
    return this.portalService.getCalendar(user.tenantId, queryDto);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'PARENT', 'STUDENT')
  @Get('/portal/children/:studentId/teachers')
  async getTeachers(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    await this.portalService.assertStudentAccess(user.tenantId, user, studentId);
    return this.portalService.getTeachers(user.tenantId, studentId);
  }
}

