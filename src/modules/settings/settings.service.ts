import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { MailService } from '../../infra/mail/mail.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { createPaginationMeta } from '../../common/pagination.util';
import { assertTenantId } from '../../common/tenant-guard.util';
import {
  DEFAULT_GEOFENCE_RADIUS_METERS,
  ensureTenantPreferencesTable,
  isValidGeofenceRadius,
  mirrorTenantGeofenceColumns,
  readCampusGeofenceConfig,
  writeTenantPreferencesJson,
} from '../../common/geofence.util';
import {
  SchoolProfileUpdateDto,
  PreferencesUpdateDto,
  FileUploadDto,
  AuditLogsQueryDto,
} from './dto/settings.dto';

export const DEFAULT_PREFERENCES = {
  admissionNoFormat: '{SCHOOL}-{SEQ:4}',
  autoGenerateAdmissionNo: true,
  receiptNoFormat: 'RCPT-{YYYY}-{SEQ:5}',
  attendanceCutoffTime: '10:00',
  studentAttendancePolicy: {
    minRequired: 75,
    alertThreshold: 80,
    lateMarksHalfDay: 3,
  },
  lateFeeEnabled: true,
  feeDueDay: 10,
  blockAdmitCardOnDues: false,
  concessionApprovalThresholdPercent: 10,
  notifyParentOnAbsent: true,
  emailEnabled: true,
  smsEnabled: false,
  whatsappEnabled: false,
  defaultChannels: ['EMAIL'],
  workingDays: [1, 2, 3, 4, 5, 6],
  campusLat: null as number | null,
  campusLng: null as number | null,
  geofenceRadiusMeters: 50,
};

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    _clock: Clock,
    private readonly idGen: IdGenerator,
    @Optional() private readonly mailService?: MailService,
  ) {}

  private assertCoordinatePair(lat: number | null | undefined, lng: number | null | undefined) {
    const hasLat = typeof lat === 'number' && Number.isFinite(lat);
    const hasLng = typeof lng === 'number' && Number.isFinite(lng);
    if (hasLat !== hasLng) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Both campusLat and campusLng must be provided together (or both cleared to null).',
      );
    }
  }

  private formatTenantCreatedAt(createdAt: unknown): string {
    if (createdAt instanceof Date) return createdAt.toISOString();
    return typeof createdAt === 'string' && createdAt ? createdAt : new Date().toISOString();
  }

  // ----------------------------------------------------
  // SCHOOL PROFILE
  // ----------------------------------------------------

  async getSchoolProfile(tenantId: string) {
    assertTenantId(tenantId);
    const [tenant, geo] = await Promise.all([
      this.prisma.tenant.findFirst({ where: { id: tenantId } }),
      readCampusGeofenceConfig(this.prisma, tenantId),
    ]);
    if (!tenant) {
      throw new DomainError('NOT_FOUND', 'School tenant not found');
    }

    return {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      logoUrl: tenant.logoUrl,
      brandColor: tenant.brandColor,
      board: tenant.board,
      udiseCode: tenant.udiseCode ?? '',
      address: tenant.address ?? null,
      phone: tenant.phone ?? '',
      email: tenant.email,
      timezone: tenant.timezone,
      currency: tenant.currency,
      status: tenant.status,
      campusLat: geo.config.campusLat,
      campusLng: geo.config.campusLng,
      geofenceRadiusMeters: geo.config.geofenceRadiusMeters,
      createdAt: this.formatTenantCreatedAt(tenant.createdAt),
    };
  }

  async updateSchoolProfile(tenantId: string, dto: SchoolProfileUpdateDto) {
    assertTenantId(tenantId);
    const [tenant, geo] = await Promise.all([
      this.prisma.tenant.findFirst({ where: { id: tenantId } }),
      readCampusGeofenceConfig(this.prisma, tenantId),
    ]);
    if (!tenant) {
      throw new DomainError('NOT_FOUND', 'School tenant not found');
    }

    const nextLat = dto.campusLat !== undefined ? dto.campusLat : geo.config.campusLat;
    const nextLng = dto.campusLng !== undefined ? dto.campusLng : geo.config.campusLng;
    const nextRadius =
      dto.geofenceRadiusMeters !== undefined
        ? dto.geofenceRadiusMeters
        : geo.config.geofenceRadiusMeters;

    if (dto.campusLat !== undefined || dto.campusLng !== undefined) {
      this.assertCoordinatePair(nextLat, nextLng);
    }

    const updateData: any = {};
    if (dto.name) updateData.name = dto.name;
    if (dto.board) updateData.board = dto.board;
    if (dto.udiseCode) updateData.udiseCode = dto.udiseCode;
    if (dto.brandColor) updateData.brandColor = dto.brandColor;
    if (dto.address) updateData.address = dto.address;
    if (dto.phone) updateData.phone = dto.phone;
    if (dto.email) updateData.email = dto.email;

    const updated: any =
      Object.keys(updateData).length > 0
        ? await this.prisma.tenant.update({
            where: { id: tenantId },
            data: updateData,
          })
        : tenant;

    if (
      dto.campusLat !== undefined ||
      dto.campusLng !== undefined ||
      dto.geofenceRadiusMeters !== undefined
    ) {
      const nextGeofence = {
        campusLat: nextLat ?? null,
        campusLng: nextLng ?? null,
        geofenceRadiusMeters: isValidGeofenceRadius(nextRadius)
          ? Math.round(nextRadius)
          : DEFAULT_GEOFENCE_RADIUS_METERS,
      };
      await writeTenantPreferencesJson(this.prisma, tenantId, {
        ...DEFAULT_PREFERENCES,
        ...(geo.rawPrefs || {}),
        ...nextGeofence,
      });
      await mirrorTenantGeofenceColumns(this.prisma, tenantId, nextGeofence);
    }

    return {
      id: updated.id,
      name: updated.name,
      slug: updated.slug,
      logoUrl: updated.logoUrl,
      brandColor: updated.brandColor,
      board: updated.board,
      udiseCode: updated.udiseCode ?? '',
      address: updated.address ?? null,
      phone: updated.phone ?? '',
      email: updated.email,
      timezone: updated.timezone,
      currency: updated.currency,
      status: updated.status,
      campusLat: nextLat ?? null,
      campusLng: nextLng ?? null,
      geofenceRadiusMeters: nextRadius,
      createdAt: this.formatTenantCreatedAt(updated.createdAt),
    };
  }

  // ----------------------------------------------------
  // PREFERENCES
  // ----------------------------------------------------

  async getPreferences(tenantId: string) {
    assertTenantId(tenantId);
    await ensureTenantPreferencesTable(this.prisma);
    const { rawPrefs, config } = await readCampusGeofenceConfig(this.prisma, tenantId);
    const raw: any = {
      ...DEFAULT_PREFERENCES,
      ...(rawPrefs || {}),
      campusLat: config.campusLat,
      campusLng: config.campusLng,
      geofenceRadiusMeters: config.geofenceRadiusMeters,
    };

    const hasPassword = Boolean(raw.smtpPass);
    delete raw.smtpPass;
    return {
      ...raw,
      smtpConfigured:
        Boolean(raw.smtpHost && raw.smtpUser && hasPassword) ||
        Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS),
      smtpHasPassword: hasPassword,
    };
  }

  async updatePreferences(tenantId: string, dto: PreferencesUpdateDto) {
    assertTenantId(tenantId);
    await ensureTenantPreferencesTable(this.prisma);
    const { rawPrefs, config } = await readCampusGeofenceConfig(this.prisma, tenantId);

    const existingRaw: any = {
      ...DEFAULT_PREFERENCES,
      ...(rawPrefs || {}),
      campusLat: config.campusLat,
      campusLng: config.campusLng,
      geofenceRadiusMeters: config.geofenceRadiusMeters,
    };

    const merged: any = { ...existingRaw, ...dto };
    if (dto.campusLat !== undefined || dto.campusLng !== undefined) {
      this.assertCoordinatePair(merged.campusLat, merged.campusLng);
    }

    // Preserve stored password when form submits blank/masked smtpPass
    if (dto.smtpPass === undefined || dto.smtpPass === '' || dto.smtpPass === '********') {
      merged.smtpPass = existingRaw.smtpPass;
    }

    if (
      dto.emailEnabled !== undefined ||
      dto.smsEnabled !== undefined ||
      dto.whatsappEnabled !== undefined
    ) {
      const activeChannels: string[] = [];
      if (merged.emailEnabled) activeChannels.push('EMAIL');
      if (merged.smsEnabled) activeChannels.push('SMS');
      if (merged.whatsappEnabled) activeChannels.push('WHATSAPP');
      if (!dto.defaultChannels) {
        merged.defaultChannels = activeChannels.length > 0 ? activeChannels : ['EMAIL'];
      }
    }

    await writeTenantPreferencesJson(this.prisma, tenantId, merged);

    if (
      dto.campusLat !== undefined ||
      dto.campusLng !== undefined ||
      dto.geofenceRadiusMeters !== undefined
    ) {
      await mirrorTenantGeofenceColumns(this.prisma, tenantId, {
        campusLat: merged.campusLat ?? null,
        campusLng: merged.campusLng ?? null,
        geofenceRadiusMeters: isValidGeofenceRadius(merged.geofenceRadiusMeters)
          ? Math.round(merged.geofenceRadiusMeters)
          : DEFAULT_GEOFENCE_RADIUS_METERS,
      });
    }

    const sanitized = { ...merged };
    const hasPassword = Boolean(sanitized.smtpPass);
    delete sanitized.smtpPass;
    return {
      ...sanitized,
      smtpConfigured:
        Boolean(sanitized.smtpHost && sanitized.smtpUser && hasPassword) ||
        Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS),
      smtpHasPassword: hasPassword,
    };
  }

  async sendTestEmail(tenantId: string, toEmail?: string) {
    if (!this.mailService) {
      throw new DomainError('INTERNAL_ERROR', 'MailService unavailable');
    }
    const tenant = await this.prisma.tenant.findFirst({ where: { id: tenantId } });
    const target = (toEmail || tenant?.email || '').trim();
    if (!target || !target.includes('@')) {
      throw new DomainError('VALIDATION_ERROR', 'Provide a valid recipient email address for the test email.');
    }
    const res = await this.mailService.sendMailDetailed({
      tenantId,
      to: target,
      subject: `SMTP Test Email — ${tenant?.name || 'School ERP'}`,
      text: `Hello,\n\nThis is a live SMTP verification email from ${tenant?.name || 'School ERP'}.\nYour email channel is working properly!`,
      html: `<div style="font-family:Arial,sans-serif;padding:24px;border:1px solid #e5e7eb;border-radius:12px;max-width:540px;"><h2 style="color:#4F46E5;margin-top:0;">${tenant?.name || 'School ERP'} — SMTP Verified</h2><p style="color:#374151;">Your email delivery channel is working properly. Fee receipts, circulars, TCs, report cards, and ID cards will now be delivered via this SMTP server.</p></div>`,
    });
    return { sent: res.sent, to: target, error: res.error || null };
  }

  // ----------------------------------------------------
  // FILE UPLOAD
  // ----------------------------------------------------

  async uploadFile(_tenantId: string, _userId: string, dto: FileUploadDto) {
    const fileId = this.idGen.generate('fil');
    const name = dto.name || 'document.pdf';
    return {
      id: fileId,
      name,
      url: `/api/settings/files/${fileId}-${name}`,
      size: 20480,
      mimeType: name.endsWith('.png') ? 'image/png' : 'application/pdf',
    };
  }

  // ----------------------------------------------------
  // AUDIT LOGS
  // ----------------------------------------------------

  async getAuditLogs(tenantId: string, query: AuditLogsQueryDto) {
    const { page, pageSize, actorId, entity, action, from, to } = query;
    const skip = (page - 1) * pageSize;

    const where: any = { tenantId };
    if (actorId) where.userId = actorId;
    if (entity) where.entityType = entity;
    if (action) where.action = action;
    if (from) where.createdAt = { ...where.createdAt, gte: new Date(from) };
    if (to) where.createdAt = { ...where.createdAt, lte: new Date(to) };

    const [logs, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    if (logs.length === 0) {
      return {
        items: [],
        meta: createPaginationMeta(page, pageSize, total),
      };
    }

    return {
      items: logs.map((l) => ({
        id: l.id,
        actor: {
          id: l.userId ?? 'usr_system',
          name: l.userName ?? 'System',
          role: 'ADMIN',
        },
        action: l.action,
        entity: l.entityType,
        entityId: l.entityId ?? '',
        ip: l.ipAddress ?? '127.0.0.1',
        changes: l.changes ?? {},
        at: l.createdAt.toISOString(),
      })),
      meta: createPaginationMeta(page, pageSize, total),
    };
  }
}

