import {
  Controller,
  Post,
  Get,
  Put,
  Body,
  Query,
  Param,
  Headers,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { TwoFactorService } from './two-factor.service';
import { Endpoint } from '../../contract/endpoint.decorator';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { RequireRole } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import {
  LoginSchema,
  RefreshTokenSchema,
  LogoutSchema,
  ForgotPasswordSchema,
  ResetPasswordSchema,
  ChangePasswordSchema,
  UpdateProfileSchema,
  TwoFactorVerifyOtpSchema,
  TwoFactorChallengeStartSchema,
  TwoFactorChallengeOtpSchema,
  TwoFactorChallengeRecoverySchema,
  TwoFactorDisableSchema,
  TwoFactorResetSchema,
  TwoFactorRecoveryRequestSchema,
  TwoFactorRecoveryDecisionSchema,
  LoginDto,
  RefreshTokenDto,
  LogoutDto,
  ForgotPasswordDto,
  ResetPasswordDto,
  ChangePasswordDto,
  UpdateProfileDto,
  TwoFactorVerifyOtpDto,
  TwoFactorChallengeStartDto,
  TwoFactorChallengeOtpDto,
  TwoFactorChallengeRecoveryDto,
  TwoFactorDisableDto,
  TwoFactorResetDto,
  TwoFactorRecoveryRequestDto,
  TwoFactorRecoveryDecisionDto,
} from './dto/auth.dto';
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
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly twoFactorService: TwoFactorService,
  ) {}

  @Public()
  @Get('/auth/tenants')
  async listAuthTenants(@Query('search') search?: string, @Query('q') q?: string) {
    return this.authService.listTenants(search || q);
  }

  @Public()
  @Get('/public/tenants')
  async listPublicTenants(@Query('search') search?: string, @Query('q') q?: string) {
    return this.authService.listTenants(search || q);
  }

  @Public()
  @Get('/tenants')
  async listTenants(@Query('search') search?: string, @Query('q') q?: string) {
    return this.authService.listTenants(search || q);
  }

  @Public()
  @Endpoint('AUTH_LOGIN')
  @Post('/auth/login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() body: unknown,
    @Headers('x-tenant-id') headerTenantId?: string,
    @Headers('x-tenant-slug') headerTenantSlug?: string,
  ) {
    const raw: any = typeof body === 'object' && body !== null ? { ...body } : {};
    const portalHint = String(raw.portal || raw.loginType || raw.role || '').trim().toUpperCase();
    const isParentOrStudentPortal = portalHint === 'PARENT' || portalHint === 'STUDENT';

    if (isParentOrStudentPortal) {
      delete raw.tenantId;
      delete raw.tenant_id;
      delete raw.schoolId;
      delete raw.id;
      delete raw.tenantSlug;
    } else {
      const hasBodyTenant = Boolean(raw.tenantId || raw.tenant_id || raw.schoolId || raw.id || raw.tenantSlug);
      if (!raw.tenantId && !raw.tenant_id && !raw.schoolId && !raw.id && headerTenantId) {
        raw.tenantId = headerTenantId;
      }
      if (!raw.tenantSlug && headerTenantSlug) {
        raw.tenantSlug = headerTenantSlug;
      }
      if (!hasBodyTenant && (headerTenantId || headerTenantSlug)) {
        raw.tenantFromHeader = true;
      }
    }
    const dto = validate<LoginDto>(LoginSchema, raw);
    return this.authService.login(dto);
  }

  @Public()
  @Post('/login')
  @HttpCode(HttpStatus.OK)
  async loginAlias(
    @Body() body: unknown,
    @Headers('x-tenant-id') headerTenantId?: string,
    @Headers('x-tenant-slug') headerTenantSlug?: string,
  ) {
    return this.login(body, headerTenantId, headerTenantSlug);
  }

  @Public()
  @Post('/auth/teacher/login')
  @HttpCode(HttpStatus.OK)
  async teacherLogin(
    @Body() body: unknown,
    @Headers('x-tenant-id') headerTenantId?: string,
    @Headers('x-tenant-slug') headerTenantSlug?: string,
  ) {
    const raw: any = typeof body === 'object' && body !== null ? { ...body } : {};
    const hasBodyTenant = Boolean(raw.tenantId || raw.tenant_id || raw.schoolId || raw.id || raw.tenantSlug);
    if (!raw.tenantId && !raw.tenant_id && !raw.schoolId && !raw.id && headerTenantId) {
      raw.tenantId = headerTenantId;
    }
    if (!raw.tenantSlug && headerTenantSlug) {
      raw.tenantSlug = headerTenantSlug;
    }
    if (!hasBodyTenant && (headerTenantId || headerTenantSlug)) {
      raw.tenantFromHeader = true;
    }
    const dto = validate<LoginDto>(LoginSchema, { ...raw, portal: 'TEACHER' });
    return this.authService.login(dto);
  }

  @Public()
  @Post('/teacher/login')
  @HttpCode(HttpStatus.OK)
  async teacherLoginAlias(
    @Body() body: unknown,
    @Headers('x-tenant-id') headerTenantId?: string,
    @Headers('x-tenant-slug') headerTenantSlug?: string,
  ) {
    return this.teacherLogin(body, headerTenantId, headerTenantSlug);
  }

  @Public()
  @Post('/auth/parent/login')
  @HttpCode(HttpStatus.OK)
  async parentLogin(@Body() body: unknown) {
    const raw: any = typeof body === 'object' && body !== null ? { ...body } : {};
    delete raw.tenantId;
    delete raw.tenant_id;
    delete raw.id;
    delete raw.tenantSlug;
    const dto = validate<LoginDto>(LoginSchema, { ...raw, portal: 'PARENT' });
    return this.authService.login(dto);
  }

  @Public()
  @Post('/parent/login')
  @HttpCode(HttpStatus.OK)
  async parentLoginAlias(@Body() body: unknown) {
    return this.parentLogin(body);
  }

  @Public()
  @Endpoint('AUTH_REFRESH')
  @Post('/auth/refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Body() body: unknown) {
    const dto = validate<RefreshTokenDto>(RefreshTokenSchema, body);
    return this.authService.refresh(dto);
  }

  @Endpoint('AUTH_LOGOUT')
  @Post('/auth/logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Body() body: unknown,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const dto = validate<LogoutDto>(LogoutSchema, body || {});
    await this.authService.logout(dto, user?.userId);
  }

  @Endpoint('AUTH_ME')
  @Get('/auth/me')
  async me(@CurrentUser() user: CurrentUserPayload) {
    return this.authService.me(user.userId, user.tenantId);
  }

  @Get('/me')
  async meAlias(@CurrentUser() user: CurrentUserPayload) {
    return this.authService.me(user.userId, user.tenantId);
  }

  @Public()
  @Endpoint('AUTH_FORGOT_PASSWORD')
  @Post('/auth/forgot-password')
  @HttpCode(HttpStatus.OK)
  async forgotPassword(@Body() body: unknown) {
    const dto = validate<ForgotPasswordDto>(ForgotPasswordSchema, body);
    return this.authService.forgotPassword(dto);
  }

  @Public()
  @Post('/forgot-password')
  @HttpCode(HttpStatus.OK)
  async forgotPasswordAlias(@Body() body: unknown) {
    const dto = validate<ForgotPasswordDto>(ForgotPasswordSchema, body);
    return this.authService.forgotPassword(dto);
  }

  @Public()
  @Endpoint('AUTH_RESET_PASSWORD')
  @Post('/auth/reset-password')
  @HttpCode(HttpStatus.OK)
  async resetPassword(@Body() body: unknown) {
    const dto = validate<ResetPasswordDto>(ResetPasswordSchema, body);
    return this.authService.resetPassword(dto);
  }

  @Public()
  @Post('/reset-password')
  @HttpCode(HttpStatus.OK)
  async resetPasswordAlias(@Body() body: unknown) {
    const dto = validate<ResetPasswordDto>(ResetPasswordSchema, body);
    return this.authService.resetPassword(dto);
  }

  @Endpoint('AUTH_CHANGE_PASSWORD')
  @Post('/auth/change-password')
  @HttpCode(HttpStatus.OK)
  async changePassword(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<ChangePasswordDto>(ChangePasswordSchema, body);
    return this.authService.changePassword(user.userId, dto);
  }

  @Endpoint('AUTH_UPDATE_PROFILE')
  @Put('/auth/profile')
  @HttpCode(HttpStatus.OK)
  async updateProfile(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<UpdateProfileDto>(UpdateProfileSchema, body);
    return this.authService.updateProfile(user.userId, dto);
  }

  // ----------------------------------------------------
  // ROLE-BASED GOOGLE AUTHENTICATOR 2FA ENDPOINTS
  // ----------------------------------------------------

  @Get('/auth/2fa/status')
  async getTwoFactorStatus(@CurrentUser() user: CurrentUserPayload) {
    return this.twoFactorService.getStatus(user.userId);
  }

  @Post('/auth/2fa/enroll/start')
  @HttpCode(HttpStatus.OK)
  async startTwoFactorEnrollment(@CurrentUser() user: CurrentUserPayload) {
    return this.twoFactorService.startEnrollment(user.userId);
  }

  @Post('/auth/2fa/enroll/verify')
  @HttpCode(HttpStatus.OK)
  async verifyTwoFactorEnrollment(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<TwoFactorVerifyOtpDto>(TwoFactorVerifyOtpSchema, body);
    return this.twoFactorService.verifyEnrollment(user.userId, dto.otp);
  }

  @Post('/auth/2fa/disable')
  @HttpCode(HttpStatus.OK)
  async disableTwoFactor(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<TwoFactorDisableDto>(TwoFactorDisableSchema, body);
    return this.twoFactorService.disableTwoFactor(user.userId, dto.password, dto.otp);
  }

  @Post('/auth/2fa/reset')
  @HttpCode(HttpStatus.OK)
  async resetStaffTwoFactor(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<TwoFactorResetDto>(TwoFactorResetSchema, body);
    return this.twoFactorService.resetStaffAuthenticator(user.userId, dto.password);
  }

  @Post('/auth/2fa/recovery-codes/regenerate')
  @HttpCode(HttpStatus.OK)
  async regenerateRecoveryCodes(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<TwoFactorDisableDto>(TwoFactorDisableSchema, body);
    return this.twoFactorService.regenerateRecoveryCodes(user.userId, dto.password, dto.otp);
  }

  @Public()
  @Post('/auth/2fa/challenge/enroll/start')
  @HttpCode(HttpStatus.OK)
  async startChallengeEnrollment(@Body() body: unknown) {
    const dto = validate<TwoFactorChallengeStartDto>(TwoFactorChallengeStartSchema, body);
    return this.twoFactorService.startEnrollmentFromChallenge(dto.challengeToken);
  }

  @Public()
  @Post('/auth/2fa/challenge/enroll/verify')
  @HttpCode(HttpStatus.OK)
  async verifyChallengeEnrollment(@Body() body: unknown) {
    const dto = validate<TwoFactorChallengeOtpDto>(TwoFactorChallengeOtpSchema, body);
    return this.twoFactorService.verifyEnrollmentFromChallenge(dto.challengeToken, dto.otp);
  }

  @Public()
  @Post('/auth/2fa/challenge/verify-otp')
  @HttpCode(HttpStatus.OK)
  async verifyChallengeOtp(@Body() body: unknown) {
    const dto = validate<TwoFactorChallengeOtpDto>(TwoFactorChallengeOtpSchema, body);
    return this.twoFactorService.verifyLoginOtp(dto.challengeToken, dto.otp);
  }

  @Public()
  @Post('/auth/2fa/challenge/verify-recovery')
  @HttpCode(HttpStatus.OK)
  async verifyChallengeRecoveryCode(@Body() body: unknown) {
    const dto = validate<TwoFactorChallengeRecoveryDto>(TwoFactorChallengeRecoverySchema, body);
    return this.twoFactorService.verifyLoginRecoveryCode(dto.challengeToken, dto.recoveryCode);
  }

  @Public()
  @Post('/auth/2fa/recovery-requests')
  @HttpCode(HttpStatus.CREATED)
  async submitRecoveryRequest(@Body() body: unknown) {
    const dto = validate<TwoFactorRecoveryRequestDto>(TwoFactorRecoveryRequestSchema, body);
    return this.twoFactorService.submitRecoveryRequest(dto);
  }

  @Get('/auth/2fa/recovery-requests')
  async listRecoveryRequests(@CurrentUser() user: CurrentUserPayload) {
    return this.twoFactorService.listRecoveryRequests(user);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'SCHOOL_ADMIN')
  @Post('/auth/2fa/recovery-requests/:id/decision')
  @HttpCode(HttpStatus.OK)
  async decideRecoveryRequest(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const dto = validate<TwoFactorRecoveryDecisionDto>(TwoFactorRecoveryDecisionSchema, body);
    return this.twoFactorService.decideRecoveryRequest(user, id, dto.decision, dto.reviewNote);
  }
}

