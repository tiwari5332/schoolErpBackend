import { Injectable, Logger, Optional } from '@nestjs/common';
import argon2 from 'argon2';
import crypto from 'crypto';
import { AuthRepository } from './auth.repository';
import { TokenService } from './token.service';
import { TwoFactorService } from './two-factor.service';
import { MailService } from '../../infra/mail/mail.service';
import { Clock } from '../../common/clock';
import { IdGenerator } from '../../common/id.generator';
import { DomainError } from '../../common/domain.error';
import {
  LoginDto,
  RefreshTokenDto,
  LogoutDto,
  ForgotPasswordDto,
  ResetPasswordDto,
  ChangePasswordDto,
  UpdateProfileDto,
} from './dto/auth.dto';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly repo: AuthRepository,
    private readonly tokenService: TokenService,
    private readonly clock: Clock,
    private readonly idGen: IdGenerator,
    @Optional() private readonly mailService?: MailService,
    @Optional() private readonly twoFactorService?: TwoFactorService,
  ) { }

  private sanitizeUser(user: any) {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone || null,
      avatarUrl: user.avatarUrl || null,
      roleId: user.roleId,
      roleKey: user.roleKey,
      roleName: user.roleName || user.role?.name || 'User',
      status: user.status,
      linkedStaffId: user.linkedStaffId || null,
      linkedStudentIds: Array.isArray(user.linkedStudentIds) ? user.linkedStudentIds : [],
      twoFactorEnabled: Boolean(user.twoFactorEnabled),
      twoFactorPolicy: 'OPTIONAL',
      lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
      createdAt: user.createdAt.toISOString(),
    };
  }

  private sanitizeTenant(tenant: any) {
    if (!tenant) return null;
    return {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      logoUrl: tenant.logoUrl || null,
      brandColor: tenant.brandColor || '#4F46E5',
      board: tenant.board || 'CBSE',
      udiseCode: tenant.udiseCode || null,
      address: tenant.address || null,
      phone: tenant.phone || null,
      email: tenant.email,
      timezone: tenant.timezone || 'Asia/Kolkata',
      currency: tenant.currency || 'INR',
      status: tenant.status || 'ACTIVE',
      createdAt: tenant.createdAt.toISOString(),
    };
  }

  async listTenants(search?: string) {
    const tenants = await this.repo.listTenants(search);
    return tenants.map((t) => ({
      id: t.id,
      name: t.name,
    }));
  }

  async login(dto: LoginDto) {
    let tenantId: string | undefined;
    let tenant: any = null;

    const targetTenantId = dto.tenantId || dto.tenant_id || dto.id;

    if (targetTenantId) {
      tenant = await this.repo.findTenantById(targetTenantId);
      if (!tenant) {
        // Fallback in case a slug was passed in tenantId field
        tenant = await this.repo.findTenantBySlug(targetTenantId);
      }
      if (!tenant) {
        throw new DomainError('UNAUTHENTICATED', `Tenant not found with provided ID '${targetTenantId}'`);
      }
      tenantId = tenant.id;
    } else if (dto.tenantSlug) {
      tenant = await this.repo.findTenantBySlug(dto.tenantSlug);
      if (!tenant) {
        tenant = await this.repo.findTenantById(dto.tenantSlug);
      }
      if (!tenant) {
        throw new DomainError('UNAUTHENTICATED', 'Tenant not found with provided slug');
      }
      tenantId = tenant.id;
    }

    const user = await this.repo.findUserByIdentifier(dto.identifier, tenantId);
    if (!user) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid credentials');
    }

    if (tenantId && user.tenantId && user.tenantId !== tenantId) {
      throw new DomainError('UNAUTHENTICATED', 'User does not belong to the specified tenant');
    }

    const isPasswordValid = await argon2.verify(user.passwordHash, dto.password);
    if (!isPasswordValid) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid credentials');
    }

    if (user.status === 'INACTIVE') {
      throw new DomainError('UNAUTHENTICATED', 'Account is deactivated');
    }

    if (!tenant && user.tenantId) {
      tenant = await this.repo.findTenantById(user.tenantId);
    }

    if (tenant && tenant.status === 'SUSPENDED') {
      throw new DomainError('SUBSCRIPTION_EXPIRED', 'Tenant subscription is suspended');
    }

    // 2FA enforcement BEFORE issuing any access/refresh tokens (when enabled on the account)
    if (this.twoFactorService) {
      const has2FAEnabled = Boolean(user.twoFactorEnabled && user.twoFactorSecretEncrypted);

      if (has2FAEnabled) {
        const challenge = await this.twoFactorService.createLoginChallenge(
          user,
          'LOGIN_OTP',
          Boolean(dto.rememberMe),
        );
        return {
          requiresTwoFactor: true,
          requiresTwoFactorSetup: false,
          challengeToken: challenge.challengeToken,
          expiresIn: challenge.expiresIn,
          twoFactorPolicy: 'OPTIONAL',
          user: this.sanitizeUser(user),
          tenant: this.sanitizeTenant(tenant),
        };
      }
    }

    await this.repo.updateLastLogin(user.id);

    const permissions = Array.isArray(user.role.permissions) ? (user.role.permissions as string[]) : [];

    const tokens = await this.tokenService.createTokenPair(
      {
        id: user.id,
        tenantId: user.tenantId,
        roleKey: user.roleKey,
        permissions,
      },
      dto.rememberMe,
    );

    let subscription: any = null;
    if (user.tenantId) {
      const sub = await this.repo.getLatestSubscription(user.tenantId);
      if (sub) {
        subscription = {
          status: sub.status,
          trialEndsAt: sub.trialEndsAt ? sub.trialEndsAt.toISOString().slice(0, 10) : null,
        };
      } else {
        subscription = {
          status: tenant?.status || 'TRIAL',
          trialEndsAt: null,
        };
      }
    }

    return {
      token: tokens.accessToken,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
      user: this.sanitizeUser(user),
      tenant: this.sanitizeTenant(tenant),
      permissions,
      subscription,
      mustChangePassword: user.mustChangePassword,
    };
  }

  async refresh(dto: RefreshTokenDto) {
    return this.tokenService.rotateRefreshToken(dto.refreshToken);
  }

  async logout(dto: LogoutDto, userId?: string) {
    await this.tokenService.revokeRefreshToken(dto.refreshToken, userId);
  }

  async me(userId: string, tenantId?: string) {
    const user = await this.repo.findUserById(userId);
    if (!user) {
      throw new DomainError('UNAUTHENTICATED', 'User not found');
    }

    let tenant = user.tenant;
    if (!tenant && tenantId) {
      tenant = await this.repo.findTenantById(tenantId);
    }

    const permissions = Array.isArray(user.role?.permissions) ? (user.role.permissions as string[]) : [];

    let activeSession: any = null;
    if (user.tenantId) {
      try {
        const session = await this.repo.getActiveSession(user.tenantId);
        if (session) {
          const formatStrOrDate = (val: any) => {
            if (!val) return '';
            if (typeof val === 'string') return val.slice(0, 10);
            if (val instanceof Date) return val.toISOString().slice(0, 10);
            return String(val);
          };

          activeSession = {
            id: session.id,
            name: session.name,
            startDate: formatStrOrDate(session.startDate),
            endDate: formatStrOrDate(session.endDate),
            status: session.status || (session.isActive ? 'current' : 'upcoming'),
            isCurrent: session.isActive ?? session.isCurrent ?? true,
          };
        }
      } catch (err: any) {
        this.logger.warn(`Failed to resolve active session for tenant ${user.tenantId}: ${err.message}`);
      }
    }

    return {
      user: this.sanitizeUser(user),
      tenant: this.sanitizeTenant(tenant),
      permissions,
      activeSession,
      serverDate: this.clock.today('Asia/Kolkata'),
      serverDateTime: this.clock.nowIso(),
    };
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const rawIdentifier = dto.identifier || dto.email || dto.mobileNo || dto.phone || '';
    const user = await this.repo.findUserByIdentifier(rawIdentifier);

    if (user) {
      // Generate 6-digit numeric OTP
      const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
      const tokenHash = crypto.createHash('sha256').update(otpCode).digest('hex');
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

      await this.repo.createPasswordReset(
        this.idGen.generate('PWR'),
        user.id,
        tokenHash,
        expiresAt,
      );

      // Routing rule: if user enters phone number, route OTP to user's registered mail id for now
      const targetEmail = user.email || (rawIdentifier.includes('@') ? rawIdentifier : null);
      const isMobileInput = !rawIdentifier.includes('@');

      this.logger.log(
        `\n============================================================\n` +
        `🔐 [AUTH OTP DISPATCH - FORGOT PASSWORD]\n` +
        `User ID:      ${user.id} (${user.name})\n` +
        `Identifier:   ${rawIdentifier} (${isMobileInput ? 'Mobile Number' : 'Email Address'})\n` +
        `Target Mail:  ${targetEmail || 'No email registered'}\n` +
        `Routing Mode: EMAIL ONLY (per current policy)\n` +
        `OTP Code:     ${otpCode}\n` +
        `Valid For:    15 minutes\n` +
        `============================================================`
      );

      // Deliver real-time email if mail service is available and email exists
      if (targetEmail && this.mailService) {
        await this.mailService.sendPasswordResetOtp(targetEmail, otpCode, user.name);
      }

      const maskedTarget = targetEmail
        ? targetEmail.replace(/^(.)(.*)(@.*)$/, (_, a, _b, c) => `${a}***${c}`)
        : 'registered email';

      return {
        message: `OTP has been sent to your registered email address (${maskedTarget}).`,
        channel: 'EMAIL',
        target: maskedTarget,
      };
    }

    return {
      message: 'If the account exists, an OTP has been sent to the registered email address.',
    };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const rawToken = String(dto.token || dto.otp || dto.otpCode || '').trim();
    if (!rawToken) {
      throw new DomainError('VALIDATION_ERROR', 'Reset token or OTP is required');
    }

    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const resetRecord = await this.repo.findPasswordReset(tokenHash);

    if (!resetRecord || resetRecord.usedAt || resetRecord.expiresAt < new Date()) {
      throw new DomainError('TOKEN_EXPIRED', 'Invalid or expired OTP');
    }

    const passwordHash = await argon2.hash(dto.newPassword, { type: argon2.argon2id });
    await this.repo.updateUserPassword(resetRecord.userId, passwordHash);
    await this.repo.markPasswordResetUsed(resetRecord.id);

    return {
      message: 'Password updated',
    };
  }

  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.repo.findUserById(userId);
    if (!user) {
      throw new DomainError('UNAUTHENTICATED', 'User not found');
    }

    const isCurrentValid = await argon2.verify(user.passwordHash, dto.currentPassword);
    if (!isCurrentValid) {
      throw new DomainError('VALIDATION_ERROR', 'Current password is incorrect');
    }

    const passwordHash = await argon2.hash(dto.newPassword, { type: argon2.argon2id });
    await this.repo.updateUserPassword(userId, passwordHash);

    return {
      message: 'Password changed',
    };
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    const updatedUser = await this.repo.updateUserProfile(userId, dto);
    return {
      user: this.sanitizeUser(updatedUser),
    };
  }
}

