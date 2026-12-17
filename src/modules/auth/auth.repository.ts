import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { Tenant, User, TenantRole } from '@prisma/client';

export type UserWithRole = User & { role: TenantRole; tenant?: Tenant | null };

@Injectable()
export class AuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findTenantBySlug(slug: string): Promise<Tenant | null> {
    return this.prisma.tenant.findUnique({ where: { slug } });
  }

  async findTenantById(id: string): Promise<Tenant | null> {
    return this.prisma.tenant.findUnique({ where: { id } });
  }

  async findTenantByIdOrSlug(idOrSlug: string): Promise<Tenant | null> {
    if (typeof (this.prisma.tenant as any)?.findFirst === 'function') {
      return (this.prisma.tenant as any).findFirst({
        where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
      });
    }
    const byId = await this.findTenantById(idOrSlug);
    if (byId) return byId;
    return this.findTenantBySlug(idOrSlug);
  }

  async listTenants(search?: string): Promise<Array<{ id: string; name: string; slug: string }>> {
    const where: any = {
      status: {
        not: 'ARCHIVED',
      },
    };

    if (search && search.trim()) {
      where.name = {
        contains: search.trim(),
        mode: 'insensitive',
      };
    }

    return this.prisma.tenant.findMany({
      where,
      select: {
        id: true,
        name: true,
        slug: true,
      },
      orderBy: {
        name: 'asc',
      },
    });
  }

  private buildPhoneVariants(clean: string): string[] {
    const digits = clean.replace(/\D/g, '');
    return digits.length >= 10
      ? Array.from(
          new Set([
            clean,
            digits,
            digits.slice(-10),
            `+91${digits.slice(-10)}`,
            `+91 ${digits.slice(-10)}`,
            `+91-${digits.slice(-10)}`,
          ]),
        )
      : [clean];
  }

  private async findUsersByStaffEmployeeCode(clean: string, tenantId?: string): Promise<UserWithRole[]> {
    if (!clean || clean.includes('@') || !this.prisma.saasStaff?.findMany) {
      return [];
    }
    const staffRows: any[] = await this.prisma.saasStaff.findMany({
      where: {
        employeeCode: { equals: clean, mode: 'insensitive' },
        ...(tenantId ? { tenantId } : {}),
      },
      select: { id: true, tenantId: true, userId: true, email: true },
    });
    if (!staffRows || staffRows.length === 0) {
      return [];
    }

    const userQueries = staffRows.map((s) => {
      const orConds: any[] = [{ linkedStaffId: s.id }];
      if (s.userId) orConds.push({ id: s.userId });
      if (s.email) orConds.push({ email: { equals: s.email, mode: 'insensitive' } });
      return this.prisma.user.findFirst({
        where: {
          tenantId: s.tenantId,
          OR: orConds,
        },
        include: {
          role: true,
          tenant: true,
        },
      });
    });

    const resolved = await Promise.all(userQueries);
    const results: UserWithRole[] = [];
    for (let i = 0; i < resolved.length; i++) {
      const u = resolved[i];
      if (u) {
        if (!u.linkedStaffId) {
          (u as any).linkedStaffId = staffRows[i].id;
        }
        results.push(u as UserWithRole);
      }
    }
    return results;
  }

  async findStaffLinkForUser(tenantId?: string | null, userId?: string, linkedStaffId?: string | null) {
    if (!tenantId || !this.prisma.saasStaff?.findFirst) return null;
    return this.prisma.saasStaff.findFirst({
      where: {
        tenantId,
        OR: [
          ...(linkedStaffId ? [{ id: linkedStaffId }] : []),
          ...(userId ? [{ userId }] : []),
        ],
      },
      select: { id: true, status: true, employeeCode: true },
    });
  }

  async findUserByIdentifier(identifier: string, tenantId?: string): Promise<UserWithRole | null> {
    const clean = identifier.trim();
    const phoneVariants = this.buildPhoneVariants(clean);
    const where: any = {
      OR: [
        { email: { equals: clean, mode: 'insensitive' } },
        { phone: { in: phoneVariants } },
      ],
    };
    if (tenantId) {
      where.tenantId = tenantId;
    }

    const direct = await this.prisma.user.findFirst({
      where,
      include: {
        role: true,
        tenant: true,
      },
    });
    if (direct) return direct;

    const viaStaff = await this.findUsersByStaffEmployeeCode(clean, tenantId);
    return viaStaff[0] || null;
  }

  async findUsersByIdentifier(identifier: string, tenantId?: string): Promise<UserWithRole[]> {
    const clean = identifier.trim();
    const phoneVariants = this.buildPhoneVariants(clean);
    const where: any = {
      OR: [
        { email: { equals: clean, mode: 'insensitive' } },
        { phone: { in: phoneVariants } },
      ],
    };
    if (tenantId) {
      where.tenantId = tenantId;
    }

    const shouldCheckStaffCode = !clean.includes('@');
    const [directUsers, staffUsers] = await Promise.all([
      this.prisma.user.findMany({
        where,
        include: {
          role: true,
          tenant: true,
        },
      }),
      shouldCheckStaffCode
        ? this.findUsersByStaffEmployeeCode(clean, tenantId)
        : Promise.resolve([]),
    ]);

    const byId = new Map<string, UserWithRole>();
    for (const u of directUsers) {
      byId.set(u.id, u);
    }
    for (const u of staffUsers) {
      if (!byId.has(u.id)) {
        byId.set(u.id, u);
      }
    }
    return Array.from(byId.values());
  }

  async findUserById(id: string): Promise<UserWithRole | null> {
    return this.prisma.user.findUnique({
      where: { id },
      include: {
        role: true,
        tenant: true,
      },
    });
  }

  async updateLastLogin(id: string): Promise<void> {
    await this.prisma.user.update({
      where: { id },
      data: { lastLoginAt: new Date() },
    });
  }

  async updateUserPassword(id: string, passwordHash: string): Promise<void> {
    await this.prisma.user.update({
      where: { id },
      data: { passwordHash, mustChangePassword: false },
    });
  }

  async updateUserProfile(id: string, data: { name?: string; phone?: string; avatarUrl?: string | null }): Promise<UserWithRole> {
    return this.prisma.user.update({
      where: { id },
      data,
      include: {
        role: true,
        tenant: true,
      },
    });
  }

  async createPasswordReset(id: string, userId: string, tokenHash: string, expiresAt: Date): Promise<void> {
    await this.prisma.passwordReset.create({
      data: {
        id,
        userId,
        tokenHash,
        expiresAt,
      },
    });
  }

  async findPasswordReset(tokenHash: string): Promise<any> {
    return this.prisma.passwordReset.findUnique({
      where: { tokenHash },
    });
  }

  async markPasswordResetUsed(id: string): Promise<void> {
    await this.prisma.passwordReset.update({
      where: { id },
      data: { usedAt: new Date() },
    });
  }

  async getActiveSession(tenantId: string): Promise<any> {
    const active = await this.prisma.saasAcademicSession.findFirst({
      where: {
        tenantId,
        isActive: true,
      },
    });
    if (active) return active;

    return this.prisma.saasAcademicSession.findFirst({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getLatestSubscription(tenantId: string): Promise<any> {
    return this.prisma.subscription.findFirst({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }
}

