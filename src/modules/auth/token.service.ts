import { Injectable, Logger } from '@nestjs/common';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env.config';
import { PrismaService } from '../../infra/db/prisma.service';
import { IdGenerator } from '../../common/id.generator';
import { DomainError } from '../../common/domain.error';

export interface TokenUserContext {
  id: string;
  tenantId?: string | null;
  schoolId?: string | null;
  roleId?: string | null;
  roleKey: string;
  roleName?: string | null;
  linkedStaffId?: string | null;
  permissions: string[];
  twoFactorVerified?: boolean;
}

export interface GeneratedTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly idGen: IdGenerator,
  ) { }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  generateAccessToken(user: TokenUserContext): string {
    const tenantId = user.tenantId || user.schoolId || undefined;
    return jwt.sign(
      {
        sub: user.id,
        tenantId,
        schoolId: user.schoolId || tenantId,
        ...(user.roleId ? { roleId: user.roleId } : {}),
        roleKey: user.roleKey,
        ...(user.roleName ? { roleName: user.roleName } : {}),
        ...(user.linkedStaffId ? { linkedStaffId: user.linkedStaffId } : {}),
        permissions: user.permissions,
        isPlatformOwner: user.roleKey === 'PLATFORM_OWNER',
        twoFactorVerified: user.twoFactorVerified ?? true,
      },
      env.JWT_SECRET,
      { expiresIn: '60m' },
    );
  }

  /**
   * Synchronously mints an access JWT + refresh token record without touching the DB.
   * Used both by createTokenPair() and AuthService's single-round-trip login commit.
   */
  mintTokenPair(user: TokenUserContext, rememberMe = false): {
    tokens: GeneratedTokens;
    tokenRecord: {
      id: string;
      userId: string;
      tokenHash: string;
      familyId: string;
      expiresAt: Date;
    };
  } {
    const accessToken = this.generateAccessToken(user);
    const rawRefreshToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(rawRefreshToken);
    // Use CSPRNG opaque IDs instead of synchronized DB sequence counters to avoid 2-4 sequential RTTs on login/2FA
    const familyId = this.idGen.generate('RTF');
    const tokenId = this.idGen.generate('RT');
    const expiresInDays = rememberMe ? 30 : 7;
    const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);

    return {
      tokens: {
        accessToken,
        refreshToken: rawRefreshToken,
        expiresIn: 900, // 15 min in seconds
      },
      tokenRecord: {
        id: tokenId,
        userId: user.id,
        tokenHash,
        familyId,
        expiresAt,
      },
    };
  }

  async createTokenPair(user: TokenUserContext, rememberMe = false): Promise<GeneratedTokens> {
    const { tokens, tokenRecord } = this.mintTokenPair(user, rememberMe);

    try {
      await this.prisma.refreshToken.create({
        data: {
          ...tokenRecord,
          isRevoked: false,
        },
      });
    } catch (err: any) {
      this.logger.warn(`Failed to store refresh token in DB: ${err.message}`);
    }

    return tokens;
  }

  async rotateRefreshToken(rawRefreshToken: string): Promise<GeneratedTokens> {
    const tokenHash = this.hashToken(rawRefreshToken);

    const tokenRecord = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          include: {
            role: true,
          },
        },
      },
    });

    if (!tokenRecord) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid refresh token');
    }

    // Reuse detection
    if (tokenRecord.isRevoked) {
      this.logger.warn(`Refresh token reuse detected for family ${tokenRecord.familyId}. Revoking all tokens.`);
      await this.prisma.refreshToken.updateMany({
        where: { familyId: tokenRecord.familyId },
        data: { isRevoked: true },
      });
      throw new DomainError('UNAUTHENTICATED', 'Refresh token reuse detected. Please log in again.');
    }

    if (tokenRecord.expiresAt < new Date()) {
      await this.prisma.refreshToken.update({
        where: { id: tokenRecord.id },
        data: { isRevoked: true },
      });
      throw new DomainError('TOKEN_EXPIRED', 'Refresh token has expired');
    }

    const user = tokenRecord.user;
    if (!user || user.status === 'INACTIVE') {
      throw new DomainError('UNAUTHENTICATED', 'Account is deactivated');
    }
    if (user.tenantId && this.prisma.saasStaff?.findFirst) {
      const linkedStaff = await this.prisma.saasStaff.findFirst({
        where: {
          tenantId: user.tenantId,
          OR: [
            ...((user as any).linkedStaffId ? [{ id: (user as any).linkedStaffId }] : []),
            { userId: user.id },
          ],
        },
        select: { id: true, status: true },
      });
      if (linkedStaff && (linkedStaff.status === 'RESIGNED' || linkedStaff.status === 'TERMINATED')) {
        throw new DomainError('UNAUTHENTICATED', 'Staff employment is no longer active');
      }
    }

    // Create next token in family
    const nextRawToken = crypto.randomBytes(32).toString('hex');
    const nextTokenHash = this.hashToken(nextRawToken);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const nextTokenId = this.idGen.generate('RT');

    // Revoke current token & insert next rotated token in parallel (distinct rows)
    await Promise.all([
      this.prisma.refreshToken.update({
        where: { id: tokenRecord.id },
        data: { isRevoked: true },
      }),
      this.prisma.refreshToken.create({
        data: {
          id: nextTokenId,
          userId: tokenRecord.userId,
          tokenHash: nextTokenHash,
          familyId: tokenRecord.familyId,
          expiresAt,
          isRevoked: false,
        },
      }),
    ]);

    const permissions = Array.isArray(user.role?.permissions) ? (user.role.permissions as string[]) : [];
    const roleKey = (user.role as any)?.key || user.roleKey;
    const roleName = user.roleName || (user.role as any)?.name || undefined;
    const accessToken = this.generateAccessToken({
      id: user.id,
      tenantId: user.tenantId,
      schoolId: user.tenantId,
      roleId: user.roleId,
      roleKey,
      roleName,
      linkedStaffId: (user as any).linkedStaffId || null,
      permissions,
      twoFactorVerified: true,
    });

    return {
      accessToken,
      refreshToken: nextRawToken,
      expiresIn: 900,
    };
  }

  async revokeRefreshToken(rawRefreshToken?: string, userId?: string): Promise<void> {
    if (rawRefreshToken) {
      const tokenHash = this.hashToken(rawRefreshToken);
      await this.prisma.refreshToken.updateMany({
        where: { tokenHash },
        data: { isRevoked: true },
      });
    } else if (userId) {
      await this.prisma.refreshToken.updateMany({
        where: { userId },
        data: { isRevoked: true },
      });
    }
  }
}

