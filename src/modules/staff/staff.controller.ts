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
import { StaffService } from './staff.service';
import { Endpoint } from '../../contract/endpoint.decorator';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { assertTenantId, sanitizeDownloadFileName } from '../../common/tenant-guard.util';
import { z } from 'zod';
import {
  StaffQuerySchema,
  StaffCreateSchema,
  StaffUpdateSchema,
  StaffStatusSchema,
  LeaveApplySchema,
  LeavesListQuerySchema,
  LeaveDecideSchema,
  PayrollQuerySchema,
  MyPayslipsQuerySchema,
  PayrollGenerateSchema,
  StaffSettingsSchema,
  SalaryTemplateUpsertSchema,
  SalaryTemplateAssignSchema,
  LeaveTemplateUpsertSchema,
  LeaveTemplateAssignSchema,
  StaffQueryDto,
  StaffCreateDto,
  StaffUpdateDto,
  StaffStatusDto,
  LeaveApplyDto,
  LeavesListQueryDto,
  LeaveDecideDto,
  PayrollQueryDto,
  MyPayslipsQueryDto,
  PayrollGenerateDto,
  StaffSettingsDto,
  SalaryTemplateUpsertDto,
  SalaryTemplateAssignDto,
  LeaveTemplateUpsertDto,
  LeaveTemplateAssignDto,
} from './dto/staff.dto';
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

const StaffSelfProfileUpdateSchema = z.object({
  phone: z.string().trim().min(6).max(30).optional(),
  email: z.string().trim().email().optional(),
  qualification: z.string().trim().max(200).optional(),
  payrollPin: z
    .union([z.string().trim().regex(/^\d{4}$/, 'Enter a valid 4-digit HR Payroll PIN'), z.literal('')])
    .nullable()
    .optional(),
});

const PayrollPinVerifySchema = z.object({
  pin: z.string().trim().regex(/^\d{4}$/, 'Enter a valid 4-digit HR Payroll PIN'),
});

function assertStaffPortalUser(user: CurrentUserPayload) {
  const roleKey = String(user?.roleKey || '').toUpperCase();
  if (!user?.userId || !roleKey || roleKey === 'PARENT' || roleKey === 'STUDENT') {
    throw new DomainError('FORBIDDEN', 'Staff self-service portal access required');
  }
}

@Controller()
export class StaffController {
  constructor(private readonly staffService: StaffService) {}

  @Endpoint('STAFF_LIST')
  @Get('/staff')
  async getStaff(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<StaffQueryDto>(StaffQuerySchema, query);
    return this.staffService.getStaff(user.tenantId, queryDto);
  }

  @Endpoint('STAFF_CREATE')
  @Post('/staff')
  @HttpCode(HttpStatus.CREATED)
  async createStaff(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<StaffCreateDto>(StaffCreateSchema, body);
    return this.staffService.createStaff(user.tenantId, dto);
  }

  @Get('/staff/me/profile')
  async getMyProfile(@CurrentUser() user: CurrentUserPayload) {
    assertStaffPortalUser(user);
    return this.staffService.getMyProfile(user.tenantId, user.userId);
  }

  @Put('/staff/me/profile')
  async updateMyProfile(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    assertStaffPortalUser(user);
    const dto = validate<z.infer<typeof StaffSelfProfileUpdateSchema>>(StaffSelfProfileUpdateSchema, body || {});
    return this.staffService.updateMyProfile(user.tenantId, user.userId, dto);
  }

  @Get('/staff/me/leaves')
  async getMyLeaves(@CurrentUser() user: CurrentUserPayload) {
    assertStaffPortalUser(user);
    return this.staffService.getMyLeaves(user.tenantId, user.userId);
  }

  @Get('/staff/me/payslips')
  async getMyPayslips(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    assertStaffPortalUser(user);
    const queryDto = validate<MyPayslipsQueryDto>(MyPayslipsQuerySchema, query || {});
    return this.staffService.getMyPayslips(user.tenantId, user.userId, queryDto);
  }

  @Get('/staff/me/payslips/:payrollId/pdf')
  async downloadMyPayslipPdf(
    @CurrentUser() user: CurrentUserPayload,
    @Param('payrollId') payrollId: string,
    @Res() reply: FastifyReply,
  ) {
    assertStaffPortalUser(user);
    const { buffer, fileName } = await this.staffService.downloadMyPayslipPdf(
      user.tenantId,
      user.userId,
      payrollId,
    );
    reply
      .header('Content-Type', 'application/pdf')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${sanitizeDownloadFileName(fileName)}"`)
      .send(buffer);
  }

  @Post('/staff/me/payroll/verify-pin')
  @HttpCode(HttpStatus.OK)
  async verifyMyPayrollPin(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    assertStaffPortalUser(user);
    const dto = validate<z.infer<typeof PayrollPinVerifySchema>>(PayrollPinVerifySchema, body || {});
    return this.staffService.verifyMyPayrollPin(user.tenantId, user.userId, dto.pin);
  }

  @RequirePermission('hr.settings.manage', 'payroll.view', 'staff.view')
  @Get('/staff/settings')
  async getStaffSettings(@CurrentUser() user: CurrentUserPayload) {
    return this.staffService.getStaffSettings(user.tenantId);
  }

  @RequirePermission('hr.settings.manage')
  @Put('/staff/settings')
  async saveStaffSettings(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<StaffSettingsDto>(StaffSettingsSchema, body);
    return this.staffService.saveStaffSettings(user.tenantId, dto);
  }

  @RequirePermission('payroll.view')
  @Get('/staff/payroll')
  async getPayrollRuns(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<PayrollQueryDto>(PayrollQuerySchema, query);
    return this.staffService.getPayrollRuns(user.tenantId, queryDto);
  }

  @RequirePermission('payroll.generate')
  @Post('/staff/payroll/generate')
  @HttpCode(HttpStatus.CREATED)
  async generatePayroll(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<PayrollGenerateDto>(PayrollGenerateSchema, body);
    return this.staffService.generatePayroll(user.tenantId, dto);
  }

  @RequirePermission('payroll.pay')
  @Patch('/staff/payroll/:payrollId/pay')
  async markPayrollPaid(
    @CurrentUser() user: CurrentUserPayload,
    @Param('payrollId') payrollId: string,
  ) {
    return this.staffService.markPayrollPaid(user.tenantId, payrollId);
  }

  @RequirePermission('payroll.view', 'hr.settings.manage')
  @Get('/staff/payroll/schedule')
  async getPayrollSchedule(@CurrentUser() user: CurrentUserPayload) {
    return this.staffService.getPayrollSchedule(user.tenantId);
  }

  @RequirePermission('payroll.generate')
  @Post('/staff/payroll/run-due')
  @HttpCode(HttpStatus.OK)
  async runDueAutoPayrolls(@CurrentUser() user: CurrentUserPayload) {
    const isPlatformOwner = Boolean(user.isPlatformOwner || user.roleKey === 'PLATFORM_OWNER');
    const scopeTenant = isPlatformOwner ? undefined : assertTenantId(user.tenantId);
    return this.staffService.processDueAutoPayrolls(undefined, scopeTenant);
  }

  @RequirePermission('hr.settings.manage', 'leave.approve', 'staff.view')
  @Get('/staff/leave-templates')
  async getLeaveTemplates(@CurrentUser() user: CurrentUserPayload) {
    return { items: await this.staffService.getLeaveTemplates(user.tenantId) };
  }

  @RequirePermission('hr.settings.manage')
  @Post('/staff/leave-templates')
  @HttpCode(HttpStatus.CREATED)
  async createLeaveTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<LeaveTemplateUpsertDto>(LeaveTemplateUpsertSchema, body);
    return this.staffService.createLeaveTemplate(user.tenantId, dto);
  }

  @RequirePermission('hr.settings.manage')
  @Put('/staff/leave-templates/:templateId')
  async updateLeaveTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<LeaveTemplateUpsertDto>(LeaveTemplateUpsertSchema, body);
    return this.staffService.updateLeaveTemplate(user.tenantId, templateId, dto);
  }

  @RequirePermission('hr.settings.manage')
  @Delete('/staff/leave-templates/:templateId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteLeaveTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
  ) {
    await this.staffService.deleteLeaveTemplate(user.tenantId, templateId);
  }

  @RequirePermission('hr.settings.manage', 'staff.update')
  @Post('/staff/leave-templates/:templateId/assign')
  @HttpCode(HttpStatus.OK)
  async assignLeaveTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<LeaveTemplateAssignDto>(LeaveTemplateAssignSchema, body);
    return this.staffService.assignLeaveTemplate(user.tenantId, templateId, dto);
  }

  @RequirePermission('payroll.view', 'hr.settings.manage')
  @Get('/staff/salary-templates')
  async getSalaryTemplates(@CurrentUser() user: CurrentUserPayload) {
    return { items: await this.staffService.getSalaryTemplates(user.tenantId) };
  }

  @RequirePermission('hr.settings.manage')
  @Post('/staff/salary-templates')
  @HttpCode(HttpStatus.CREATED)
  async createSalaryTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<SalaryTemplateUpsertDto>(SalaryTemplateUpsertSchema, body);
    return this.staffService.createSalaryTemplate(user.tenantId, dto);
  }

  @RequirePermission('hr.settings.manage')
  @Put('/staff/salary-templates/:templateId')
  async updateSalaryTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<SalaryTemplateUpsertDto>(SalaryTemplateUpsertSchema, body);
    return this.staffService.updateSalaryTemplate(user.tenantId, templateId, dto);
  }

  @RequirePermission('hr.settings.manage')
  @Delete('/staff/salary-templates/:templateId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteSalaryTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
  ) {
    await this.staffService.deleteSalaryTemplate(user.tenantId, templateId);
  }

  @RequirePermission('hr.settings.manage')
  @Post('/staff/salary-templates/:templateId/assign')
  @HttpCode(HttpStatus.OK)
  async assignSalaryTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<SalaryTemplateAssignDto>(SalaryTemplateAssignSchema, body);
    return this.staffService.assignSalaryTemplate(user.tenantId, templateId, dto);
  }

  @Endpoint('STAFF_GET')
  @Get('/staff/:staffId')
  async getStaffById(
    @CurrentUser() user: CurrentUserPayload,
    @Param('staffId') staffId: string,
  ) {
    return this.staffService.getStaffById(user.tenantId, staffId);
  }

  @Endpoint('STAFF_UPDATE')
  @Put('/staff/:staffId')
  async updateStaff(
    @CurrentUser() user: CurrentUserPayload,
    @Param('staffId') staffId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<StaffUpdateDto>(StaffUpdateSchema, body);
    return this.staffService.updateStaff(user.tenantId, staffId, dto);
  }

  @Endpoint('STAFF_STATUS')
  @Patch('/staff/:staffId/status')
  async updateStatus(
    @CurrentUser() user: CurrentUserPayload,
    @Param('staffId') staffId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<StaffStatusDto>(StaffStatusSchema, body);
    return this.staffService.updateStatus(user.tenantId, staffId, dto);
  }

  @Endpoint('STAFF_DELETE')
  @Delete('/staff/:staffId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteStaff(
    @CurrentUser() user: CurrentUserPayload,
    @Param('staffId') staffId: string,
  ) {
    await this.staffService.deleteStaff(user.tenantId, staffId);
  }

  @RequirePermission('users.manage')
  @Post('/staff/:staffId/reset-password')
  @HttpCode(HttpStatus.OK)
  async resetStaffPassword(
    @CurrentUser() user: CurrentUserPayload,
    @Param('staffId') staffId: string,
  ) {
    return this.staffService.resetStaffPassword(user.tenantId, user, staffId);
  }

  @Endpoint('LEAVE_APPLY')
  @RequirePermission('leave.apply', 'leave.approve')
  @Post('/leaves')
  @HttpCode(HttpStatus.CREATED)
  async applyLeave(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<LeaveApplyDto>(LeaveApplySchema, body);
    return this.staffService.applyLeave(user.tenantId, user.userId, dto, user);
  }

  @Endpoint('LEAVES_LIST')
  @RequirePermission('leave.apply', 'leave.approve', 'leave.view', 'staff.view')
  @Get('/leaves')
  async getLeaves(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<LeavesListQueryDto>(LeavesListQuerySchema, query);
    return this.staffService.getLeaves(user.tenantId, queryDto, user);
  }

  @Endpoint('LEAVE_DECIDE')
  @Post('/leaves/:leaveId/decision')
  @HttpCode(HttpStatus.OK)
  async decideLeave(
    @CurrentUser() user: CurrentUserPayload,
    @Param('leaveId') leaveId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<LeaveDecideDto>(LeaveDecideSchema, body);
    return this.staffService.decideLeave(user.tenantId, leaveId, user.userId, dto);
  }

  @Endpoint('LEAVE_CANCEL')
  @RequirePermission('leave.apply', 'leave.approve')
  @Post('/leaves/:leaveId/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancelLeave(
    @CurrentUser() user: CurrentUserPayload,
    @Param('leaveId') leaveId: string,
  ) {
    await this.staffService.cancelLeave(user.tenantId, leaveId, user);
  }
}
