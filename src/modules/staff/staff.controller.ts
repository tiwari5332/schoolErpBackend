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
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { StaffService } from './staff.service';
import { Endpoint } from '../../contract/endpoint.decorator';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import {
  StaffQuerySchema,
  StaffCreateSchema,
  StaffUpdateSchema,
  StaffStatusSchema,
  LeaveApplySchema,
  LeavesListQuerySchema,
  LeaveDecideSchema,
  PayrollQuerySchema,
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

  @Get('/staff/settings')
  async getStaffSettings(@CurrentUser() user: CurrentUserPayload) {
    return this.staffService.getStaffSettings(user.tenantId);
  }

  @Put('/staff/settings')
  async saveStaffSettings(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<StaffSettingsDto>(StaffSettingsSchema, body);
    return this.staffService.saveStaffSettings(user.tenantId, dto);
  }

  @Get('/staff/payroll')
  async getPayrollRuns(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<PayrollQueryDto>(PayrollQuerySchema, query);
    return this.staffService.getPayrollRuns(user.tenantId, queryDto);
  }

  @Post('/staff/payroll/generate')
  @HttpCode(HttpStatus.CREATED)
  async generatePayroll(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<PayrollGenerateDto>(PayrollGenerateSchema, body);
    return this.staffService.generatePayroll(user.tenantId, dto);
  }

  @Patch('/staff/payroll/:payrollId/pay')
  async markPayrollPaid(
    @CurrentUser() user: CurrentUserPayload,
    @Param('payrollId') payrollId: string,
  ) {
    return this.staffService.markPayrollPaid(user.tenantId, payrollId);
  }

  @Get('/staff/payroll/schedule')
  async getPayrollSchedule(@CurrentUser() user: CurrentUserPayload) {
    return this.staffService.getPayrollSchedule(user.tenantId);
  }

  @Post('/staff/payroll/run-due')
  @HttpCode(HttpStatus.OK)
  async runDueAutoPayrolls() {
    return this.staffService.processDueAutoPayrolls();
  }

  @Get('/staff/leave-templates')
  async getLeaveTemplates(@CurrentUser() user: CurrentUserPayload) {
    return { items: await this.staffService.getLeaveTemplates(user.tenantId) };
  }

  @Post('/staff/leave-templates')
  @HttpCode(HttpStatus.CREATED)
  async createLeaveTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<LeaveTemplateUpsertDto>(LeaveTemplateUpsertSchema, body);
    return this.staffService.createLeaveTemplate(user.tenantId, dto);
  }

  @Put('/staff/leave-templates/:templateId')
  async updateLeaveTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<LeaveTemplateUpsertDto>(LeaveTemplateUpsertSchema, body);
    return this.staffService.updateLeaveTemplate(user.tenantId, templateId, dto);
  }

  @Delete('/staff/leave-templates/:templateId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteLeaveTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
  ) {
    await this.staffService.deleteLeaveTemplate(user.tenantId, templateId);
  }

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

  @Get('/staff/salary-templates')
  async getSalaryTemplates(@CurrentUser() user: CurrentUserPayload) {
    return { items: await this.staffService.getSalaryTemplates(user.tenantId) };
  }

  @Post('/staff/salary-templates')
  @HttpCode(HttpStatus.CREATED)
  async createSalaryTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<SalaryTemplateUpsertDto>(SalaryTemplateUpsertSchema, body);
    return this.staffService.createSalaryTemplate(user.tenantId, dto);
  }

  @Put('/staff/salary-templates/:templateId')
  async updateSalaryTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<SalaryTemplateUpsertDto>(SalaryTemplateUpsertSchema, body);
    return this.staffService.updateSalaryTemplate(user.tenantId, templateId, dto);
  }

  @Delete('/staff/salary-templates/:templateId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteSalaryTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('templateId') templateId: string,
  ) {
    await this.staffService.deleteSalaryTemplate(user.tenantId, templateId);
  }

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

  @Endpoint('LEAVE_APPLY')
  @Post('/leaves')
  @HttpCode(HttpStatus.CREATED)
  async applyLeave(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<LeaveApplyDto>(LeaveApplySchema, body);
    return this.staffService.applyLeave(user.tenantId, user.userId, dto);
  }

  @Endpoint('LEAVES_LIST')
  @Get('/leaves')
  async getLeaves(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<LeavesListQueryDto>(LeavesListQuerySchema, query);
    return this.staffService.getLeaves(user.tenantId, queryDto);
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
  @Post('/leaves/:leaveId/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancelLeave(
    @CurrentUser() user: CurrentUserPayload,
    @Param('leaveId') leaveId: string,
  ) {
    await this.staffService.cancelLeave(user.tenantId, leaveId);
  }
}
