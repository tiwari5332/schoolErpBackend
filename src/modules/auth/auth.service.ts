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
      tenantId: user.tenantId || null,
      schoolId: user.tenantId || null,
      roleId: user.roleId,
      roleKey: user.role?.key || user.roleKey,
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
    return tenants.map((t: any) => ({
      id: t.id,
      name: t.name,
      ...(t.slug ? { slug: t.slug } : {}),
    }));
  }

  async login(dto: LoginDto) {
    let tenantId: string | undefined;
    let tenant: any = null;

    const portalHint = String(dto.portal || dto.loginType || dto.role || '').trim().toUpperCase();
    const isParentOrStudentPortal =
      portalHint === 'PARENT' ||
      portalHint === 'STUDENT';

    const rawTenantId = (dto.tenantId || dto.tenant_id || dto.schoolId || dto.id || '').trim();
    const rawTenantSlug = (dto.tenantSlug || '').trim();

    let user: any = null;
    let fastContextUsed = false;

    const fastBundle =
      typeof (this.repo as any).findLoginContext === 'function'
        ? await (this.repo as any).findLoginContext({
            identifier: dto.identifier,
            ...(isParentOrStudentPortal
              ? {}
              : {
                  rawTenantId: rawTenantId || undefined,
                  rawTenantSlug: rawTenantSlug || undefined,
                  tenantFromHeader: dto.tenantFromHeader,
                }),
          })
        : null;

    if (fastBundle) {
      fastContextUsed = true;
      if (!isParentOrStudentPortal && (rawTenantId || rawTenantSlug)) {
        tenant = fastBundle.requestedTenant;
        if (!tenant && !dto.tenantFromHeader) {
          throw new DomainError(
            'UNAUTHENTICATED',
            rawTenantId
              ? `Tenant not found with provided ID '${rawTenantId}'`
              : 'Tenant not found with provided slug',
          );
        }
        if (tenant) {
          tenantId = tenant.id;
        }
      }

      const candidates = fastBundle.candidates || [];
      if (candidates.length === 0) {
        throw new DomainError('UNAUTHENTICATED', 'Invalid credentials');
      }
      user = await this.verifyLoginCandidates(candidates, dto.password);
    } else {
      if (!isParentOrStudentPortal) {
        if (rawTenantId) {
          tenant =
            typeof (this.repo as any).findTenantByIdOrSlug === 'function'
              ? await (this.repo as any).findTenantByIdOrSlug(rawTenantId)
              : (await this.repo.findTenantById(rawTenantId)) ||
                (await this.repo.findTenantBySlug(rawTenantId));
          if (!tenant && rawTenantSlug && rawTenantSlug !== rawTenantId) {
            tenant =
              typeof (this.repo as any).findTenantByIdOrSlug === 'function'
                ? await (this.repo as any).findTenantByIdOrSlug(rawTenantSlug)
                : await this.repo.findTenantBySlug(rawTenantSlug);
          }
          if (!tenant && !dto.tenantFromHeader) {
            throw new DomainError('UNAUTHENTICATED', `Tenant not found with provided ID '${rawTenantId}'`);
          }
          if (tenant) {
            tenantId = tenant.id;
          }
        } else if (rawTenantSlug) {
          tenant =
            typeof (this.repo as any).findTenantByIdOrSlug === 'function'
              ? await (this.repo as any).findTenantByIdOrSlug(rawTenantSlug)
              : (await this.repo.findTenantBySlug(rawTenantSlug)) ||
                (await this.repo.findTenantById(rawTenantSlug));
          if (!tenant && !dto.tenantFromHeader) {
            throw new DomainError('UNAUTHENTICATED', 'Tenant not found with provided slug');
          }
          if (tenant) {
            tenantId = tenant.id;
          }
        }
      }

      const candidates =
        typeof (this.repo as any).findUsersByIdentifier === 'function'
          ? await (this.repo as any).findUsersByIdentifier(dto.identifier, tenantId)
          : [];

      if (candidates.length > 0) {
        user = await this.verifyLoginCandidates(candidates, dto.password);
      } else {
        user = await this.repo.findUserByIdentifier(dto.identifier, tenantId);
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
      }
    }

    if (tenantId && user.tenantId && user.tenantId !== tenantId) {
      throw new DomainError('UNAUTHENTICATED', 'User does not belong to the specified tenant');
    }

    if (user.status === 'INACTIVE') {
      throw new DomainError('UNAUTHENTICATED', 'Account is deactivated');
    }

    if (!tenant && user.tenant) {
      tenant = user.tenant;
    }

    if (fastContextUsed) {
      if (user.linkedStaffStatus === 'RESIGNED' || user.linkedStaffStatus === 'TERMINATED') {
        throw new DomainError('UNAUTHENTICATED', 'Staff employment is no longer active');
      }
    } else {
      const roleUpper = String(user.role?.key || user.roleKey || '').toUpperCase();
      const shouldCheckStaffLink =
        typeof (this.repo as any).findStaffLinkForUser === 'function' &&
        Boolean(user.tenantId) &&
        (Boolean(user.linkedStaffId) ||
          (roleUpper !== 'PARENT' && roleUpper !== 'STUDENT' && roleUpper !== 'PLATFORM_OWNER'));

      const [linkedStaff, loadedTenant] = await Promise.all([
        shouldCheckStaffLink
          ? (this.repo as any).findStaffLinkForUser(user.tenantId, user.id, user.linkedStaffId)
          : Promise.resolve(null),
        !tenant && user.tenantId ? this.repo.findTenantById(user.tenantId) : Promise.resolve(null),
      ]);

      if (linkedStaff) {
        if (linkedStaff.status === 'RESIGNED' || linkedStaff.status === 'TERMINATED') {
          throw new DomainError('UNAUTHENTICATED', 'Staff employment is no longer active');
        }
        if (!user.linkedStaffId) {
          user.linkedStaffId = linkedStaff.id;
        }
      }
      if (!tenant && loadedTenant) {
        tenant = loadedTenant;
      }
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

    const TEMP_PASSWORD_WINDOW_MS = 48 * 60 * 60 * 1000;
    let passwordChangeDeadline: string | null = null;
    let tempPasswordHoursRemaining: number | null = null;
    let shouldUpdateFirstLogin = false;

    if (user.mustChangePassword) {
      if (user.lastLoginAt) {
        const firstLoginMs = new Date(user.lastLoginAt).getTime();
        const deadlineMs = firstLoginMs + TEMP_PASSWORD_WINDOW_MS;
        const remainingMs = deadlineMs - Date.now();
        if (remainingMs <= 0) {
          throw new DomainError(
            'FORBIDDEN',
            'Your temporary password has expired (must be changed within 48 hours of first login). Please use Forgot Password or contact your school administrator.',
          );
        }
        passwordChangeDeadline = new Date(deadlineMs).toISOString();
        tempPasswordHoursRemaining = Math.max(1, Math.ceil(remainingMs / (60 * 60 * 1000)));
      } else {
        // First login with dummy password: record timestamp to start the 48-hour change window
        const now = new Date();
        user.lastLoginAt = now;
        shouldUpdateFirstLogin = true;
        passwordChangeDeadline = new Date(now.getTime() + TEMP_PASSWORD_WINDOW_MS).toISOString();
        tempPasswordHoursRemaining = 48;
      }
    } else {
      shouldUpdateFirstLogin = true;
    }

    const permissions = Array.isArray(user.role?.permissions) ? (user.role.permissions as string[]) : [];
    const resolvedRoleKey = user.role?.key || user.roleKey;
    const resolvedRoleName = user.roleName || user.role?.name || 'User';

    const tokenUserContext = {
      id: user.id,
      tenantId: user.tenantId,
      schoolId: user.tenantId,
      roleId: user.roleId,
      roleKey: resolvedRoleKey,
      roleName: resolvedRoleName,
      linkedStaffId: user.linkedStaffId || null,
      permissions,
    };

    let tokens: { accessToken: string; refreshToken: string; expiresIn: number };
    let sub: any = fastContextUsed ? user.latestSubscription ?? null : null;

    const canCommitSingleRtt =
      fastContextUsed &&
      typeof (this.tokenService as any).mintTokenPair === 'function' &&
      typeof (this.repo as any).persistLoginSession === 'function';

    if (canCommitSingleRtt) {
      const minted = (this.tokenService as any).mintTokenPair(tokenUserContext, dto.rememberMe);
      tokens = minted.tokens;
      try {
        const persisted = await (this.repo as any).persistLoginSession({
          userId: user.id,
          updateLastLogin: shouldUpdateFirstLogin,
          tokenId: minted.tokenRecord.id,
          tokenHash: minted.tokenRecord.tokenHash,
          familyId: minted.tokenRecord.familyId,
          expiresAt: minted.tokenRecord.expiresAt,
        });
        if (!persisted) {
          await Promise.all([
            shouldUpdateFirstLogin ? this.repo.updateLastLogin(user.id) : Promise.resolve(),
            this.tokenService.createTokenPair(tokenUserContext, dto.rememberMe).then((t) => {
              tokens = t;
            }),
          ]);
        }
      } catch (err: any) {
        this.logger.warn(`Failed fast login session persist, falling back: ${err?.message || err}`);
      }
    } else {
      const [, createdTokens, fetchedSub] = await Promise.all([
        shouldUpdateFirstLogin ? this.repo.updateLastLogin(user.id) : Promise.resolve(),
        this.tokenService.createTokenPair(tokenUserContext, dto.rememberMe),
        !fastContextUsed && user.tenantId ? this.repo.getLatestSubscription(user.tenantId) : Promise.resolve(sub),
      ]);
      tokens = createdTokens;
      sub = fetchedSub;
    }

    let subscription: any = null;
    if (user.tenantId) {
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
      mustChangePassword: Boolean(user.mustChangePassword),
      ...(passwordChangeDeadline ? { passwordChangeDeadline, tempPasswordHoursRemaining } : {}),
    };
  }

  private async verifyLoginCandidates(candidates: any[], password: string) {
    let verifiedMatches: any[] = [];
    if (candidates.length === 1) {
      const ok = await argon2.verify(candidates[0].passwordHash, password).catch(() => false);
      if (ok) verifiedMatches.push(candidates[0]);
    } else {
      const checks = await Promise.all(
        candidates.map(async (candidate: any) => ({
          candidate,
          ok: await argon2.verify(candidate.passwordHash, password).catch(() => false),
        })),
      );
      verifiedMatches = checks.filter((c) => c.ok).map((c) => c.candidate);
    }
    if (verifiedMatches.length === 0) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid credentials');
    }
    if (verifiedMatches.length > 1) {
      const distinctTenants = new Set(verifiedMatches.map((m) => m.tenantId).filter(Boolean));
      if (distinctTenants.size > 1) {
        throw new DomainError(
          'VALIDATION_ERROR',
          'Multiple schools match these credentials. Please select your school or provide schoolId / tenantSlug.',
        );
      }
    }
    return verifiedMatches[0];
  }

  async refresh(dto: RefreshTokenDto) {
    return this.tokenService.rotateRefreshToken(dto.refreshToken);
  }

  async logout(dto: LogoutDto, userId?: string) {
    await this.tokenService.revokeRefreshToken(dto.refreshToken, userId);
  }

  async me(userId: string, tenantId?: string) {
    const user = await this.repo.findUserById(userId);
    if (!user || user.status === 'INACTIVE') {
      throw new DomainError('UNAUTHENTICATED', 'User not found');
    }
    if (tenantId && user.tenantId && user.tenantId !== tenantId) {
      throw new DomainError('UNAUTHENTICATED', 'User does not belong to the current tenant');
    }
    const roleUpper = String(user.role?.key || user.roleKey || '').toUpperCase();
    const shouldCheckStaff =
      typeof (this.repo as any).findStaffLinkForUser === 'function' &&
      Boolean(user.tenantId) &&
      (Boolean(user.linkedStaffId) ||
        (roleUpper !== 'PARENT' && roleUpper !== 'STUDENT' && roleUpper !== 'PLATFORM_OWNER'));

    const [linkedStaff, loadedTenant, loadedSession] = await Promise.all([
      shouldCheckStaff
        ? (this.repo as any).findStaffLinkForUser(user.tenantId, user.id, user.linkedStaffId)
        : Promise.resolve(null),
      !user.tenant && tenantId ? this.repo.findTenantById(tenantId) : Promise.resolve(null),
      user.tenantId
        ? this.repo.getActiveSession(user.tenantId).catch((err: any) => {
            this.logger.warn(`Failed to resolve active session for tenant ${user.tenantId}: ${err.message}`);
            return null;
          })
        : Promise.resolve(null),
    ]);

    if (linkedStaff) {
      if (linkedStaff.status === 'RESIGNED' || linkedStaff.status === 'TERMINATED') {
        throw new DomainError('UNAUTHENTICATED', 'Staff employment is no longer active');
      }
      if (!user.linkedStaffId) {
        user.linkedStaffId = linkedStaff.id;
      }
    }

    const tenant = user.tenant || loadedTenant;
    const permissions = Array.isArray(user.role?.permissions) ? (user.role.permissions as string[]) : [];

    let activeSession: any = null;
    if (loadedSession) {
      const formatStrOrDate = (val: any) => {
        if (!val) return '';
        if (typeof val === 'string') return val.slice(0, 10);
        if (val instanceof Date) return val.toISOString().slice(0, 10);
        return String(val);
      };

      activeSession = {
        id: loadedSession.id,
        name: loadedSession.name,
        startDate: formatStrOrDate(loadedSession.startDate),
        endDate: formatStrOrDate(loadedSession.endDate),
        status: loadedSession.status || (loadedSession.isActive ? 'current' : 'upcoming'),
        isCurrent: loadedSession.isActive ?? loadedSession.isCurrent ?? true,
      };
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
      // Generate cryptographically secure 6-digit numeric OTP
      const otpCode = crypto.randomInt(100000, 1000000).toString();
      const tokenHash = crypto.createHash('sha256').update(otpCode).digest('hex');
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

      await this.repo.createPasswordReset(
        `pwr_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`,
        user.id,
        tokenHash,
        expiresAt,
      );

      // Routing rule: if user enters phone number, route OTP to user's registered mail id for now
      const targetEmail = user.email || (rawIdentifier.includes('@') ? rawIdentifier : null);
      const isMobileInput = !rawIdentifier.includes('@');

      this.logger.log(
        `[AUTH OTP DISPATCH - FORGOT PASSWORD] User=${user.id} Channel=${isMobileInput ? 'MOBILE->EMAIL' : 'EMAIL'} Delivered=${Boolean(targetEmail && this.mailService)}`,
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
    await this.tokenService.revokeRefreshToken(undefined, resetRecord.userId);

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
    await this.tokenService.revokeRefreshToken(undefined, userId);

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

