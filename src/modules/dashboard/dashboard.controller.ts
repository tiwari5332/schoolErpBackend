import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { DashboardService } from './dashboard.service';
import { Endpoint } from '../../contract/endpoint.decorator';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import {
  TrendQuerySchema,
  ApprovalDecisionSchema,
  ApprovalsListQuerySchema,
  GlobalSearchQuerySchema,
  NotificationsQuerySchema,
  TrendQueryDto,
  ApprovalDecisionDto,
  ApprovalsListQueryDto,
  GlobalSearchQueryDto,
  NotificationsQueryDto,
} from './dto/dashboard.dto';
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
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) { }

  @Endpoint('DASH_KPI_STUDENTS')
  async getStudentsKpi(@CurrentUser() user: CurrentUserPayload) {
    return this.dashboardService.getStudentsKpi(user.tenantId);
  }

  @RequirePermission('dashboard.view')
  @Get('/dashboard/kpis/students')
  async getStudentsKpiPluralAlias(@CurrentUser() user: CurrentUserPayload) {
    return this.dashboardService.getStudentsKpi(user.tenantId);
  }

  @Endpoint('DASH_KPI_STAFF')
  async getStaffKpi(@CurrentUser() user: CurrentUserPayload) {
    return this.dashboardService.getStaffKpi(user.tenantId);
  }

  @RequirePermission('dashboard.view')
  @Get('/dashboard/kpis/staff')
  async getStaffKpiPluralAlias(@CurrentUser() user: CurrentUserPayload) {
    return this.dashboardService.getStaffKpi(user.tenantId);
  }

  @Endpoint('DASH_KPI_FEES_TODAY')
  async getFeesTodayKpi(@CurrentUser() user: CurrentUserPayload) {
    return this.dashboardService.getFeesTodayKpi(user.tenantId);
  }

  @RequirePermission('dashboard.view')
  @Get('/dashboard/kpis/fees-today')
  async getFeesTodayKpiPluralAlias(@CurrentUser() user: CurrentUserPayload) {
    return this.dashboardService.getFeesTodayKpi(user.tenantId);
  }

  @Endpoint('DASH_KPI_ATTENDANCE')
  async getAttendanceKpi(
    @CurrentUser() user: CurrentUserPayload,
    @Query('date') date?: string,
  ) {
    return this.dashboardService.getAttendanceKpi(user.tenantId, date);
  }

  @RequirePermission('dashboard.view')
  @Get('/dashboard/kpis/attendance')
  async getAttendanceKpiPluralAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Query('date') date?: string,
  ) {
    return this.dashboardService.getAttendanceKpi(user.tenantId, date);
  }

  @RequirePermission('dashboard.view')
  @Get('/dashboard/attendance')
  async getAttendanceKpiShortAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Query('date') date?: string,
  ) {
    return this.dashboardService.getAttendanceKpi(user.tenantId, date);
  }

  @RequirePermission('dashboard.view')
  @Get('/dashboard/communication-balance')
  async getCommunicationBalance(@CurrentUser() user: CurrentUserPayload) {
    return this.dashboardService.getCommunicationBalance(user.tenantId);
  }

  @RequirePermission('dashboard.view')
  @Get('/dashboard/staff-attendance')
  async getStaffAttendance(
    @CurrentUser() user: CurrentUserPayload,
    @Query('date') date?: string,
    @Query('limit') limit?: string,
  ) {
    return this.dashboardService.getStaffAttendance(user.tenantId, date, limit);
  }

  @RequirePermission('dashboard.view')
  @Get('/dashboard/pending-actions')
  async getPendingActions(@CurrentUser() user: CurrentUserPayload) {
    return this.dashboardService.getPendingActions(user.tenantId);
  }

  @RequirePermission('dashboard.view')
  @Get('/dashboard/summary')
  async getDashboardSummary(@CurrentUser() user: CurrentUserPayload) {
    const [students, staff, fees, attendance] = await Promise.all([
      this.dashboardService.getStudentsKpi(user.tenantId),
      this.dashboardService.getStaffKpi(user.tenantId),
      this.dashboardService.getFeesTodayKpi(user.tenantId),
      this.dashboardService.getAttendanceKpi(user.tenantId),
    ]);
    return { students, staff, fees, attendance };
  }

  @Endpoint('DASH_QUICK_ACTIONS')
  @Get('/dashboard/quick-actions')
  async getQuickActions(@CurrentUser() user: CurrentUserPayload) {
    return this.dashboardService.getQuickActions(user.tenantId, user.roleKey || 'SUPER_ADMIN');
  }

  @RequirePermission('dashboard.view')
  @Get('/me/quick-actions')
  async getMeQuickActions(@CurrentUser() user: CurrentUserPayload) {
    return this.dashboardService.getQuickActions(user.tenantId, user.roleKey || 'SUPER_ADMIN');
  }

  @Endpoint('DASH_FEE_TREND')
  @Get('/dashboard/charts/fee-trend')
  async getFeeTrend(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<TrendQueryDto>(TrendQuerySchema, query);
    return this.dashboardService.getFeeTrend(user.tenantId, queryDto);
  }

  // @RequirePermission('dashboard.view')
  // @Get('/dashboard/fee-trend')
  // async getFeeTrendAlias(
  //   @CurrentUser() user: CurrentUserPayload,
  //   @Query() query: unknown,
  // ) {
  //   const queryDto = validate<TrendQueryDto>(TrendQuerySchema, query);
  //   return this.dashboardService.getFeeTrend(user.tenantId, queryDto);
  // }

  @Endpoint('DASH_ATTENDANCE_TREND')
  @Get('/dashboard/charts/attendance-trend')
  async getAttendanceTrend(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<TrendQueryDto>(TrendQuerySchema, query);
    return this.dashboardService.getAttendanceTrend(user.tenantId, queryDto);
  }

  @Endpoint('DASH_PENDING_APPROVALS')
  @Get('/dashboard/pending-approvals')
  async getPendingApprovals(@CurrentUser() user: CurrentUserPayload) {
    return this.dashboardService.getPendingApprovals(user.tenantId);
  }

  @RequirePermission('dashboard.view')
  @Get('/dashboard/morning-operations')
  async getMorningOperations(@CurrentUser() user: CurrentUserPayload) {
    return this.dashboardService.getMorningOperations(user.tenantId);
  }

  @Endpoint('APPROVALS_LIST')
  @Get('/approvals')
  async getApprovalsList(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<ApprovalsListQueryDto>(ApprovalsListQuerySchema, query);
    return this.dashboardService.getApprovalsList(user.tenantId, queryDto);
  }

  @Endpoint('APPROVAL_DECIDE')
  @Post('/approvals/:approvalId/decision')
  @HttpCode(HttpStatus.OK)
  async decideApproval(
    @CurrentUser() user: CurrentUserPayload,
    @Param('approvalId') approvalId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<ApprovalDecisionDto>(ApprovalDecisionSchema, body);
    return this.dashboardService.decideApproval(user.tenantId, approvalId, user.userId, dto);
  }

  @Endpoint('GLOBAL_SEARCH')
  @Get('/search')
  async globalSearch(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<GlobalSearchQueryDto>(GlobalSearchQuerySchema, query);
    return this.dashboardService.globalSearch(user.tenantId, queryDto);
  }

  @Endpoint('NOTIFICATIONS_LIST')
  @Get('/notifications')
  async getNotifications(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<NotificationsQueryDto>(NotificationsQuerySchema, query);
    return this.dashboardService.getNotifications(user.tenantId, user.userId, queryDto);
  }

  @Endpoint('NOTIFICATION_READ')
  @Patch('/notifications/:notificationId/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  async markNotificationRead(
    @CurrentUser() user: CurrentUserPayload,
    @Param('notificationId') notificationId: string,
  ) {
    await this.dashboardService.markNotificationRead(user.tenantId, user.userId, notificationId);
  }

  @Endpoint('NOTIFICATIONS_READ_ALL')
  @Post('/notifications/read-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  async markAllNotificationsRead(@CurrentUser() user: CurrentUserPayload) {
    await this.dashboardService.markAllNotificationsRead(user.tenantId, user.userId);
  }
}

