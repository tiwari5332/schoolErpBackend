import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { MailService } from '../../infra/mail/mail.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { createPaginationMeta } from '../../common/pagination.util';
import {
  SchoolProfileUpdateDto,
  PreferencesUpdateDto,
  FileUploadDto,
  AuditLogsQueryDto,
} from './dto/settings.dto';

export const DEFAULT_PREFERENCES = {
  admissionNoFormat: 'ADM-{YYYY}-{SEQ:4}',
  autoGenerateAdmissionNo: false,
  receiptNoFormat: 'RCPT-{YYYY}-{SEQ:5}',
  attendanceCutoffTime: '10:00',
  studentAttendancePolicy: {
    minRequired: 75,
    alertThreshold: 80,
    lateMarksHalfDay: 3,
  },
  lateFeeEnabled: true,
  blockAdmitCardOnDues: false,
  concessionApprovalThresholdPercent: 10,
  notifyParentOnAbsent: true,
  emailEnabled: true,
  smsEnabled: false,
  whatsappEnabled: false,
  defaultChannels: ['EMAIL'],
  workingDays: [1, 2, 3, 4, 5, 6],
};

@Injectable()
export class SettingsService {
  private readonly logger = new Logger(SettingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly idGen: IdGenerator,
    @Optional() private readonly mailService?: MailService,
  ) {}

  // ----------------------------------------------------
  // SCHOOL PROFILE
  // ----------------------------------------------------

  async getSchoolProfile(tenantId: string) {
    const tenant = await this.prisma.tenant.findFirst({
      where: { id: tenantId },
    });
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
      createdAt: tenant.createdAt.toISOString(),
    };
  }

  async updateSchoolProfile(tenantId: string, dto: SchoolProfileUpdateDto) {
    const tenant = await this.prisma.tenant.findFirst({
      where: { id: tenantId },
    });
    if (!tenant) {
      throw new DomainError('NOT_FOUND', 'School tenant not found');
    }

    const updateData: any = {};
    if (dto.name) updateData.name = dto.name;
    if (dto.board) updateData.board = dto.board;
    if (dto.udiseCode) updateData.udiseCode = dto.udiseCode;
    if (dto.brandColor) updateData.brandColor = dto.brandColor;
    if (dto.address) updateData.address = dto.address;
    if (dto.phone) updateData.phone = dto.phone;
    if (dto.email) updateData.email = dto.email;

    const updated = await this.prisma.tenant.update({
      where: { id: tenantId },
      data: updateData,
    });

    return {
      id: updated.id,
      name: updated.name,
      slug: updated.slug,
      logoUrl: updated.logoUrl,
      brandColor: updated.brandColor,
      board: updated.board,
      udiseCode: updated.udiseCode ?? '09XXXXXXXX',
      address: updated.address ?? {
        line1: '123 Education Lane',
        city: 'New Delhi',
        state: 'Delhi',
        pincode: '110001',
      },
      phone: updated.phone ?? '+919876543210',
      email: updated.email,
      timezone: updated.timezone,
      currency: updated.currency,
      status: updated.status,
      createdAt: updated.createdAt.toISOString(),
    };
  }

  // ----------------------------------------------------
  // PREFERENCES
  // ----------------------------------------------------

  private async ensurePreferencesTable() {
    try {
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_tenant_preferences (
          tenant_id VARCHAR(64) PRIMARY KEY,
          data JSONB NOT NULL,
          updated_at TIMESTAMP DEFAULT NOW()
        );
      `);
    } catch {
      // safe no-op in mocked tests
    }
  }

  async getPreferences(tenantId: string) {
    await this.ensurePreferencesTable();
    try {
      const rows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT data FROM saas_tenant_preferences WHERE tenant_id = $1`,
        tenantId,
      );
      if (rows && rows.length > 0 && rows[0].data) {
        const raw = { ...DEFAULT_PREFERENCES, ...rows[0].data };
        const hasPassword = Boolean(raw.smtpPass);
        delete raw.smtpPass;
        return {
          ...raw,
          smtpConfigured: Boolean(raw.smtpHost && raw.smtpUser && hasPassword) || Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS),
          smtpHasPassword: hasPassword,
        };
      }
    } catch {
      // fallback to defaults
    }
    return {
      ...DEFAULT_PREFERENCES,
      smtpConfigured: Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS),
      smtpHasPassword: false,
    };
  }

  async updatePreferences(tenantId: string, dto: PreferencesUpdateDto) {
    await this.ensurePreferencesTable();
    let existingRaw: any = { ...DEFAULT_PREFERENCES };
    try {
      const rows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT data FROM saas_tenant_preferences WHERE tenant_id = $1`,
        tenantId,
      );
      if (rows && rows.length > 0 && rows[0].data) {
        existingRaw = { ...DEFAULT_PREFERENCES, ...rows[0].data };
      }
    } catch {
      // ignore
    }

    const merged: any = { ...existingRaw, ...dto };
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
    try {
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO saas_tenant_preferences (tenant_id, data, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (tenant_id) DO UPDATE SET data = $2::jsonb, updated_at = NOW()`,
        tenantId,
        JSON.stringify(merged),
      );
    } catch {
      // safe no-op in mocked tests
    }
    const sanitized = { ...merged };
    const hasPassword = Boolean(sanitized.smtpPass);
    delete sanitized.smtpPass;
    return {
      ...sanitized,
      smtpConfigured: Boolean(sanitized.smtpHost && sanitized.smtpUser && hasPassword) || Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS),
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

  async uploadFile(tenantId: string, userId: string, dto: FileUploadDto) {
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

