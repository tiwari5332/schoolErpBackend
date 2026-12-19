import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { Tenant, User, TenantRole } from '@prisma/client';

export type UserWithRole = User & {
  role: TenantRole;
  tenant?: Tenant | null;
  linkedStaffStatus?: string | null;
  latestSubscription?: { status: string; trialEndsAt: Date | null } | null;
};

export interface LoginContextBundle {
  requestedTenant: Tenant | null;
  candidates: UserWithRole[];
}

function toDateOrNull(v: any): Date | null {
  if (!v) return null;
  return v instanceof Date ? v : new Date(v);
}

function parseJsonValue<T>(v: any, fallback: T): T {
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
}

function mapTenantColumns(row: any, prefix: 'req_t_' | 't_'): Tenant | null {
  const id = row[`${prefix}id`];
  if (!id) return null;
  return {
    id,
    name: row[`${prefix}name`],
    slug: row[`${prefix}slug`],
    logoUrl: row[`${prefix}logo_url`] ?? null,
    brandColor: row[`${prefix}brand_color`] ?? '#4F46E5',
    board: row[`${prefix}board`] ?? 'CBSE',
    udiseCode: row[`${prefix}udise_code`] ?? null,
    address: parseJsonValue(row[`${prefix}address`], null),
    phone: row[`${prefix}phone`] ?? null,
    email: row[`${prefix}email`],
    timezone: row[`${prefix}timezone`] ?? 'Asia/Kolkata',
    currency: row[`${prefix}currency`] ?? 'INR',
    status: row[`${prefix}status`] ?? 'TRIAL',
    createdAt: toDateOrNull(row[`${prefix}created_at`]) || new Date(),
  } as unknown as Tenant;
}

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

  async findLoginContext(params: {
    identifier: string;
    rawTenantId?: string;
    rawTenantSlug?: string;
    tenantFromHeader?: boolean;
  }): Promise<LoginContextBundle | null> {
    if (typeof (this.prisma as any)?.queryFast !== 'function') {
      return null;
    }
    const clean = params.identifier.trim();
    const phoneVariants = this.buildPhoneVariants(clean);
    const tenantIdParam = params.rawTenantId?.trim() || null;
    const tenantSlugParam = params.rawTenantSlug?.trim() || null;
    const allowStaffCodeLookup = !clean.includes('@');

    const sql = `
      WITH requested_tenant AS (
        SELECT
          t.id, t.name, t.slug, t.logo_url, t.brand_color, t.board, t.udise_code,
          t.address, t.phone, t.email, t.timezone, t.currency, t.status, t.created_at
        FROM tenants t
        WHERE ($1::text IS NOT NULL AND (t.id = $1 OR t.slug = $1))
           OR ($2::text IS NOT NULL AND $2 <> COALESCE($1, '') AND (t.id = $2 OR t.slug = $2))
        ORDER BY CASE WHEN ($1::text IS NOT NULL AND (t.id = $1 OR t.slug = $1)) THEN 0 ELSE 1 END
        LIMIT 1
      ),
      direct_users AS (
        SELECT u.id AS user_id, u.linked_staff_id AS resolved_staff_id
        FROM users u
        WHERE (
          ($1::text IS NULL AND $2::text IS NULL)
          OR EXISTS (SELECT 1 FROM requested_tenant rt WHERE u.tenant_id = rt.id)
          OR ($3::boolean = true AND NOT EXISTS (SELECT 1 FROM requested_tenant))
        )
        AND (
          LOWER(u.email) = LOWER($4)
          OR u.phone = ANY($5::text[])
        )
      ),
      staff_code_users AS (
        SELECT u.id AS user_id, COALESCE(u.linked_staff_id, ss.id) AS resolved_staff_id
        FROM saas_staff ss
        JOIN users u ON u.tenant_id = ss.tenant_id
          AND (
            u.linked_staff_id = ss.id
            OR (ss.user_id IS NOT NULL AND u.id = ss.user_id)
            OR (ss.email IS NOT NULL AND LOWER(u.email) = LOWER(ss.email))
          )
        WHERE $6::boolean = true
          AND LOWER(ss.employee_code) = LOWER($4)
          AND (
            ($1::text IS NULL AND $2::text IS NULL)
            OR EXISTS (SELECT 1 FROM requested_tenant rt WHERE ss.tenant_id = rt.id)
            OR ($3::boolean = true AND NOT EXISTS (SELECT 1 FROM requested_tenant))
          )
          AND NOT EXISTS (SELECT 1 FROM direct_users du WHERE du.user_id = u.id)
      ),
      candidate_ids AS (
        SELECT user_id, resolved_staff_id FROM direct_users
        UNION ALL
        SELECT user_id, resolved_staff_id FROM staff_code_users
      )
      SELECT
        rt.id AS req_t_id,
        rt.name AS req_t_name,
        rt.slug AS req_t_slug,
        rt.logo_url AS req_t_logo_url,
        rt.brand_color AS req_t_brand_color,
        rt.board AS req_t_board,
        rt.udise_code AS req_t_udise_code,
        rt.address AS req_t_address,
        rt.phone AS req_t_phone,
        rt.email AS req_t_email,
        rt.timezone AS req_t_timezone,
        rt.currency AS req_t_currency,
        rt.status AS req_t_status,
        rt.created_at AS req_t_created_at,
        u.id AS u_id,
        u.tenant_id AS u_tenant_id,
        u.name AS u_name,
        u.email AS u_email,
        u.phone AS u_phone,
        u.password_hash AS u_password_hash,
        u.avatar_url AS u_avatar_url,
        u.role_id AS u_role_id,
        u.role_key AS u_role_key,
        u.role_name AS u_role_name,
        u.status AS u_status,
        u.must_change_password AS u_must_change_password,
        COALESCE(u.linked_staff_id, c.resolved_staff_id) AS u_linked_staff_id,
        u.linked_student_ids AS u_linked_student_ids,
        u.two_factor_enabled AS u_two_factor_enabled,
        u.two_factor_secret_encrypted AS u_two_factor_secret_encrypted,
        u.last_login_at AS u_last_login_at,
        u.created_at AS u_created_at,
        r.id AS r_id,
        r.key AS r_key,
        r.name AS r_name,
        r.permissions AS r_permissions,
        t.id AS t_id,
        t.name AS t_name,
        t.slug AS t_slug,
        t.logo_url AS t_logo_url,
        t.brand_color AS t_brand_color,
        t.board AS t_board,
        t.udise_code AS t_udise_code,
        t.address AS t_address,
        t.phone AS t_phone,
        t.email AS t_email,
        t.timezone AS t_timezone,
        t.currency AS t_currency,
        t.status AS t_status,
        t.created_at AS t_created_at,
        st.id AS st_id,
        st.status AS st_status,
        sub.status AS sub_status,
        sub.trial_ends_at AS sub_trial_ends_at
      FROM (SELECT 1) AS _seed
      LEFT JOIN requested_tenant rt ON true
      LEFT JOIN candidate_ids c ON true
      LEFT JOIN users u ON u.id = c.user_id
      LEFT JOIN tenant_roles r ON r.id = u.role_id
      LEFT JOIN tenants t ON t.id = u.tenant_id
      LEFT JOIN LATERAL (
        SELECT s.id, s.status
        FROM saas_staff s
        WHERE s.tenant_id = u.tenant_id
          AND (
            (COALESCE(u.linked_staff_id, c.resolved_staff_id) IS NOT NULL AND s.id = COALESCE(u.linked_staff_id, c.resolved_staff_id))
            OR s.user_id = u.id
          )
        LIMIT 1
      ) st ON (
        u.tenant_id IS NOT NULL
        AND (
          COALESCE(u.linked_staff_id, c.resolved_staff_id) IS NOT NULL
          OR UPPER(COALESCE(r.key, u.role_key, '')) NOT IN ('PARENT', 'STUDENT', 'PLATFORM_OWNER')
        )
      )
      LEFT JOIN LATERAL (
        SELECT sb.status, sb.trial_ends_at
        FROM subscriptions sb
        WHERE sb.tenant_id = u.tenant_id
        ORDER BY sb.created_at DESC
        LIMIT 1
      ) sub ON u.tenant_id IS NOT NULL
    `;

    const rows = await (this.prisma as any).queryFast(sql, [
      tenantIdParam,
      tenantSlugParam,
      Boolean(params.tenantFromHeader),
      clean,
      phoneVariants,
      allowStaffCodeLookup,
    ]);

    if (!Array.isArray(rows)) {
      return null;
    }

    const firstRow = rows[0];
    const requestedTenant = firstRow ? mapTenantColumns(firstRow, 'req_t_') : null;
    const candidatesById = new Map<string, UserWithRole>();

    for (const row of rows) {
      if (!row?.u_id || candidatesById.has(row.u_id)) continue;
      const tenantObj = mapTenantColumns(row, 't_') || requestedTenant;
      const userObj: UserWithRole = {
        id: row.u_id,
        tenantId: row.u_tenant_id ?? null,
        name: row.u_name,
        email: row.u_email,
        phone: row.u_phone ?? null,
        passwordHash: row.u_password_hash,
        avatarUrl: row.u_avatar_url ?? null,
        roleId: row.u_role_id,
        roleKey: row.u_role_key,
        roleName: row.u_role_name,
        status: row.u_status,
        mustChangePassword: Boolean(row.u_must_change_password),
        linkedStaffId: row.u_linked_staff_id ?? row.st_id ?? null,
        linkedStudentIds: parseJsonValue(row.u_linked_student_ids, []),
        twoFactorEnabled: Boolean(row.u_two_factor_enabled),
        twoFactorSecretEncrypted: row.u_two_factor_secret_encrypted ?? null,
        twoFactorPendingSecretEncrypted: null,
        lastTotpStep: null,
        twoFactorEnabledAt: null,
        lastLoginAt: toDateOrNull(row.u_last_login_at),
        createdAt: toDateOrNull(row.u_created_at) || new Date(),
        updatedAt: new Date(),
        role: {
          id: row.r_id || row.u_role_id,
          tenantId: row.u_tenant_id ?? null,
          key: row.r_key || row.u_role_key,
          name: row.r_name || row.u_role_name,
          description: null,
          isSystem: true,
          permissions: parseJsonValue(row.r_permissions, []),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        tenant: tenantObj,
        linkedStaffStatus: row.st_status ?? null,
        latestSubscription: row.sub_status
          ? { status: row.sub_status, trialEndsAt: toDateOrNull(row.sub_trial_ends_at) }
          : null,
      } as unknown as UserWithRole;
      candidatesById.set(row.u_id, userObj);
    }

    return {
      requestedTenant,
      candidates: Array.from(candidatesById.values()),
    };
  }

  async persistLoginSession(params: {
    userId: string;
    updateLastLogin: boolean;
    tokenId: string;
    tokenHash: string;
    familyId: string;
    expiresAt: Date;
  }): Promise<boolean> {
    if (typeof (this.prisma as any)?.queryFast !== 'function') {
      return false;
    }
    const now = new Date();
    const sql = `
      WITH upd AS (
        UPDATE users
        SET last_login_at = $2, updated_at = $2
        WHERE $1::boolean = true AND id = $3
        RETURNING id
      )
      INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, is_revoked, expires_at, created_at)
      VALUES ($4, $3, $5, $6, false, $7, $2)
    `;
    const res = await (this.prisma as any).queryFast(sql, [
      Boolean(params.updateLastLogin),
      now,
      params.userId,
      params.tokenId,
      params.tokenHash,
      params.familyId,
      params.expiresAt,
    ]);
    return res !== null;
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

