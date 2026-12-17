import '../../config/env.config';
import { Injectable, Logger, Optional } from '@nestjs/common';
import nodemailer, { Transporter } from 'nodemailer';
import { PrismaService } from '../db/prisma.service';

export interface SendMailOptions {
  to: string;
  subject: string;
  text?: string;
  html?: string;
  tenantId?: string;
  attachments?: Array<{
    filename: string;
    content: Buffer;
    contentType?: string;
  }>;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private envTransporter: Transporter | null = null;
  private readonly envConfigured: boolean = false;
  private readonly envFromAddress: string;

  constructor(@Optional() private readonly prisma?: PrismaService) {
    const host = process.env.SMTP_HOST;
    const port = Number(process.env.SMTP_PORT) || 587;
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    this.envFromAddress = process.env.SMTP_FROM || `"EduTrio ERP" <no-reply@edutrio.com>`;

    if (host && user && pass) {
      try {
        const secureFlag =
          process.env.SMTP_SECURE !== undefined
            ? String(process.env.SMTP_SECURE).trim().toLowerCase() === 'true'
            : port === 465;
        this.envTransporter = nodemailer.createTransport({
          host,
          port,
          secure: secureFlag,
          auth: { user, pass },
        });
        this.envConfigured = true;
        this.logger.log(`📧 SMTP Transporter initialized via ${host}:${port}`);
      } catch (err: any) {
        this.logger.error(`Failed to initialize SMTP transporter: ${err.message}`);
      }
    } else {
      this.logger.warn(
        `Global SMTP env vars not configured (SMTP_HOST, SMTP_USER, SMTP_PASS). Will use per-tenant SMTP from System Settings if configured.`,
      );
    }
  }

  private async resolveTransporter(tenantId?: string): Promise<{
    transporter: Transporter | null;
    from: string;
    configured: boolean;
  }> {
    if (tenantId && this.prisma?.$queryRawUnsafe) {
      try {
        const rows = await this.prisma.$queryRawUnsafe<any[]>(
          `SELECT data FROM saas_tenant_preferences WHERE tenant_id = $1`,
          tenantId,
        );
        const pref = rows?.[0]?.data;
        if (pref?.smtpHost && pref?.smtpUser && pref?.smtpPass) {
          const port = Number(pref.smtpPort) || 587;
          const transporter = nodemailer.createTransport({
            host: String(pref.smtpHost).trim(),
            port,
            secure: typeof pref.smtpSecure === 'boolean' ? pref.smtpSecure : port === 465,
            auth: {
              user: String(pref.smtpUser).trim(),
              pass: String(pref.smtpPass),
            },
          });
          const from = pref.smtpFrom
            ? String(pref.smtpFrom).trim()
            : `"School ERP" <${String(pref.smtpUser).trim()}>`;
          return { transporter, from, configured: true };
        }
      } catch {
        // Ignore DB read issues and fall back to env transporter
      }
    }

    return {
      transporter: this.envTransporter,
      from: this.envFromAddress,
      configured: this.envConfigured,
    };
  }

  async sendMailDetailed(options: SendMailOptions): Promise<{ sent: boolean; error?: string }> {
    const { transporter, from, configured } = await this.resolveTransporter(options.tenantId);
    if (configured && transporter) {
      try {
        const info = await transporter.sendMail({
          from,
          to: options.to,
          subject: options.subject,
          text: options.text,
          html: options.html,
          attachments: options.attachments,
        });
        this.logger.log(`✅ Real email delivered to ${options.to}. MessageId: ${info.messageId}`);
        return { sent: true };
      } catch (err: any) {
        this.logger.error(`❌ Real email delivery to ${options.to} failed: ${err.message}`);
        return { sent: false, error: err.message };
      }
    }

    this.logger.warn(
      `[EMAIL NOT SENT - SMTP NOT CONFIGURED] To: ${options.to} | Subject: ${options.subject}`,
    );
    return {
      sent: false,
      error: 'SMTP server is not configured. Configure SMTP credentials in Settings → Messaging Channels.',
    };
  }

  async sendMail(options: SendMailOptions): Promise<boolean> {
    const res = await this.sendMailDetailed(options);
    return res.sent;
  }

  private escapeHtml(value: unknown): string {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private safeHref(url: unknown): string {
    const raw = String(url ?? '').trim();
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return this.escapeHtml(raw);
      }
    } catch {
      // fall through
    }
    return '#';
  }

  async sendNotificationEmail(options: {
    to: string;
    subject: string;
    schoolName?: string;
    heading: string;
    body: string;
    badgeText?: string;
    tenantId?: string;
  }): Promise<boolean> {
    const schoolLabel = options.schoolName || 'School Administration';
    const escSchool = this.escapeHtml(schoolLabel);
    const escHeading = this.escapeHtml(options.heading);
    const escBody = this.escapeHtml(options.body);
    const badgeHtml = options.badgeText
      ? `<span style="display:inline-block;padding:4px 10px;border-radius:999px;background:#EEF2FF;color:#4338CA;font-size:12px;font-weight:700;margin-bottom:12px;">${this.escapeHtml(options.badgeText)}</span>`
      : '';
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 28px; border: 1px solid #E5E7EB; border-radius: 12px; background: #FFFFFF;">
        ${badgeHtml}
        <h2 style="color: #111827; margin: 0 0 12px 0; font-size: 20px;">${escHeading}</h2>
        <p style="color: #374151; font-size: 14px; line-height: 22px; white-space: pre-line;">${escBody}</p>
        <hr style="border: none; border-top: 1px solid #E5E7EB; margin: 24px 0;" />
        <p style="color: #6B7280; font-size: 12px; margin: 0;">Sent in real time by ${escSchool}</p>
      </div>
    `;
    const text = `${options.heading}\n\n${options.body}\n\n--\n${schoolLabel}`;
    return this.sendMail({ to: options.to, subject: options.subject, text, html, tenantId: options.tenantId });
  }

  async sendFeeReceiptEmail(options: {
    to: string;
    schoolName?: string;
    studentName: string;
    className: string;
    receiptNo: string;
    amount: number;
    mode: string;
    paidAt: string;
    lines: Array<{ categoryName: string; period?: string; amount: number }>;
    tenantId?: string;
  }): Promise<boolean> {
    const schoolLabel = options.schoolName || 'School Administration';
    const subject = `Fee Payment Receipt #${options.receiptNo} - ${options.studentName}`;
    const lineRowsHtml = options.lines
      .map(
        (l) =>
          `<tr><td style="padding:8px;border-bottom:1px solid #E5E7EB;">${this.escapeHtml(l.categoryName)}${l.period ? ` (${this.escapeHtml(l.period)})` : ''}</td><td style="padding:8px;border-bottom:1px solid #E5E7EB;text-align:right;font-weight:600;">₹${Number(l.amount).toLocaleString('en-IN')}</td></tr>`,
      )
      .join('');
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 28px; border: 1px solid #E5E7EB; border-radius: 12px;">
        <h2 style="color: #111827; margin-top: 0;">${this.escapeHtml(schoolLabel)}</h2>
        <p style="color: #059669; font-weight: 700; font-size: 14px;">Official Fee Payment Confirmation</p>
        <p style="color: #374151; font-size: 14px;">Receipt No: <strong>${this.escapeHtml(options.receiptNo)}</strong><br />Student: <strong>${this.escapeHtml(options.studentName)}</strong> (${this.escapeHtml(options.className)})<br />Mode: <strong>${this.escapeHtml(options.mode)}</strong> | Date: ${this.escapeHtml(options.paidAt)}</p>
        <table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:13px;">
          <thead><tr style="background:#F9FAFB;"><th style="padding:8px;text-align:left;">Fee Head</th><th style="padding:8px;text-align:right;">Amount</th></tr></thead>
          <tbody>${lineRowsHtml}</tbody>
          <tfoot><tr><td style="padding:10px 8px;font-weight:700;">Total Paid</td><td style="padding:10px 8px;text-align:right;font-weight:700;color:#4F46E5;">₹${Number(options.amount).toLocaleString('en-IN')}</td></tr></tfoot>
        </table>
      </div>
    `;
    const text = `${schoolLabel} - Fee Receipt #${options.receiptNo}\nStudent: ${options.studentName} (${options.className})\nPaid: Rs. ${options.amount} via ${options.mode} on ${options.paidAt}`;
    return this.sendMail({ to: options.to, subject, text, html, tenantId: options.tenantId });
  }

  async sendFeeReminderEmail(options: {
    to: string;
    schoolName?: string;
    studentName: string;
    className: string;
    feeDue: number;
    oldestDueDate?: string | null;
    tenantId?: string;
  }): Promise<boolean> {
    const dueNote = options.oldestDueDate ? ` (earliest due date: ${options.oldestDueDate})` : '';
    return this.sendNotificationEmail({
      to: options.to,
      schoolName: options.schoolName,
      badgeText: 'Fee Due Reminder',
      subject: `Fee Due Reminder: ₹${Number(options.feeDue).toLocaleString('en-IN')} pending for ${options.studentName}`,
      heading: `Pending Fee Reminder for ${options.studentName}`,
      body: `Dear Parent / Guardian,\n\nA fee balance of ₹${Number(options.feeDue).toLocaleString('en-IN')} is currently pending for ${options.studentName} (${options.className})${dueNote}.\n\nPlease clear the dues at the earliest via the Parent Portal or School Accounts Office.`,
      tenantId: options.tenantId,
    });
  }

  async sendPasswordResetOtp(toEmail: string, otp: string, userName?: string): Promise<boolean> {
    const greeting = userName ? `Hello ${userName},` : 'Hello,';
    const escGreeting = userName ? `Hello ${this.escapeHtml(userName)},` : 'Hello,';
    const escOtp = this.escapeHtml(otp);
    const subject = `Your Password Reset OTP - EduTrio ERP`;

    const textContent = `${greeting}\n\nYour 6-digit verification OTP for password reset is: ${otp}\n\nThis code will expire in 15 minutes.\n\nIf you did not request this, please ignore this email or contact your school administrator.`;

    const htmlContent = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 540px; margin: 0 auto; padding: 24px; border: 1px solid #E5E7EB; border-radius: 12px; background-color: #FFFFFF;">
        <div style="text-align: center; margin-bottom: 24px;">
          <h2 style="color: #4F46E5; margin: 0; font-size: 24px; font-weight: 700;">EduTrio School ERP</h2>
          <p style="color: #6B7280; font-size: 14px; margin-top: 4px;">Password Reset Verification</p>
        </div>

        <p style="color: #374151; font-size: 16px; line-height: 24px; margin-bottom: 16px;">${escGreeting}</p>
        <p style="color: #374151; font-size: 15px; line-height: 22px;">We received a request to reset your password. Use the verification code below to complete the reset:</p>

        <div style="background-color: #F3F4F6; border-radius: 8px; padding: 20px; text-align: center; margin: 24px 0;">
          <span style="font-family: monospace; font-size: 32px; font-weight: 700; letter-spacing: 8px; color: #1F2937;">${escOtp}</span>
          <p style="color: #6B7280; font-size: 13px; margin: 8px 0 0 0;">Valid for 15 minutes</p>
        </div>

        <p style="color: #6B7280; font-size: 13px; line-height: 20px;">
          If you did not request this code, no further action is required. Your account remains secure.
        </p>

        <hr style="border: none; border-top: 1px solid #E5E7EB; margin: 24px 0;" />

        <p style="color: #9CA3AF; font-size: 12px; text-align: center; margin: 0;">
          © ${new Date().getFullYear()} EduTrio School ERP System. All rights reserved.
        </p>
      </div>
    `;

    return this.sendMail({
      to: toEmail,
      subject,
      text: textContent,
      html: htmlContent,
    });
  }

  /**
   * Send any document (Fee Receipt, TC, Report Card, ID Card) as a PDF email attachment.
   */
  async sendDocumentEmail(options: {
    to: string;
    subject: string;
    schoolName?: string;
    studentName?: string;
    bodyText: string;
    attachmentBuffer: Buffer;
    attachmentFileName: string;
    tenantId?: string;
  }): Promise<{ sent: boolean; to: string; error?: string }> {
    const schoolLabel = options.schoolName || 'School Administration';
    const studentLabel = options.studentName ? ` for ${this.escapeHtml(options.studentName)}` : '';
    const escSchool = this.escapeHtml(schoolLabel);
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 28px; border: 1px solid #E5E7EB; border-radius: 12px; background: #FFFFFF;">
        <h2 style="color: #111827; margin: 0 0 8px 0; font-size: 20px;">${escSchool}</h2>
        <p style="color: #374151; font-size: 14px; line-height: 22px; white-space: pre-line;">${this.escapeHtml(options.bodyText)}</p>
        <p style="color: #6B7280; font-size: 13px; margin: 16px 0 0 0;">Please find the attached PDF document${studentLabel}.</p>
        <hr style="border: none; border-top: 1px solid #E5E7EB; margin: 24px 0;" />
        <p style="color: #6B7280; font-size: 12px; margin: 0;">Official communication from ${escSchool}.</p>
      </div>
    `;
    const text = `${options.bodyText}\n\nAttached: ${options.attachmentFileName}\n--\n${schoolLabel}`;

    const res = await this.sendMailDetailed({
      to: options.to,
      subject: options.subject,
      text,
      html,
      tenantId: options.tenantId,
      attachments: [
        {
          filename: options.attachmentFileName,
          content: options.attachmentBuffer,
          contentType: 'application/pdf',
        },
      ],
    });

    return {
      sent: res.sent,
      to: options.to,
      error: res.error,
    };
  }

  async sendOnboardingWelcomeEmail(options: {
    toEmail: string;
    adminName: string;
    schoolName: string;
    slug: string;
    schoolCode?: string;
    portalUrl?: string;
    loginUrl: string;
    planName?: string;
    platformName?: string;
    supportEmail?: string;
  }): Promise<boolean> {
    const platformName = options.platformName || 'EduTrio School ERP';
    const schoolCode = options.schoolCode || options.slug;
    const portalUrl = options.portalUrl || options.loginUrl;
    const dashboardUrl = options.loginUrl;
    const supportEmail =
      options.supportEmail || process.env.SUPPORT_EMAIL || process.env.SMTP_USER || 'support@edutrio.com';
    const currentYear = String(new Date().getFullYear());

    const subject = `Welcome aboard, ${options.schoolName}! - ${platformName}`;

    const textContent = `Hello ${options.adminName || options.schoolName},

Registration Complete!
Welcome aboard, ${options.schoolName}!

Congratulations! Your institution has been successfully registered and verified on ${platformName}. Your digital campus workspace is now live and ready for setup.

Account Details:
• School ID: ${schoolCode}
• Admin Email: ${options.toEmail}
• Portal URL: ${portalUrl}

Recommended Next Steps:
• Configure academic sessions, classes, and sections.
• Bulk upload or invite your teaching staff and students.
• Customize fee structures and institutional branding.

Go to Admin Dashboard: ${dashboardUrl}

Need help getting started? Reply to this email or contact ${supportEmail}.
© ${currentYear} ${platformName}. All rights reserved.`;

    const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>School Onboarding Complete</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f4f7f9; font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #334155;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f4f7f9; padding: 40px 20px;">
    <tr>
      <td align="center">
        <!-- Main Container -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 600px; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);">
          
          <!-- Header -->
          <tr>
            <td style="background-color: #2563eb; padding: 32px 40px; text-align: center;">
              <h1 style="margin: 0; color: #ffffff; font-size: 24px; font-weight: 700; letter-spacing: -0.5px;">${this.escapeHtml(platformName)}</h1>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding: 40px;">
              <div style="display: inline-block; background-color: #dcfce7; color: #166534; font-size: 12px; font-weight: 700; padding: 6px 12px; border-radius: 20px; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 16px;">
                ✓ Registration Complete
              </div>
              <h2 style="margin: 0 0 16px 0; color: #0f172a; font-size: 22px; font-weight: 700;">Welcome aboard, ${this.escapeHtml(options.schoolName)}!</h2>
              <p style="margin: 0 0 24px 0; font-size: 15px; line-height: 1.6; color: #475569;">
                Congratulations! Your institution has been successfully registered and verified on <strong>${this.escapeHtml(platformName)}</strong>. Your digital campus workspace is now live and ready for setup.
              </p>

              <!-- Details Card -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 28px;">
                <tr>
                  <td style="padding: 20px;">
                    <p style="margin: 0 0 8px 0; font-size: 13px; color: #64748b;"><strong>School ID:</strong> <span style="color: #0f172a;">${this.escapeHtml(schoolCode)}</span></p>
                    <p style="margin: 0 0 8px 0; font-size: 13px; color: #64748b;"><strong>Admin Email:</strong> <span style="color: #0f172a;">${this.escapeHtml(options.toEmail)}</span></p>
                    <p style="margin: 0; font-size: 13px; color: #64748b;"><strong>Portal URL:</strong> <a href="${this.safeHref(portalUrl)}" style="color: #2563eb; text-decoration: none;">${this.escapeHtml(portalUrl)}</a></p>
                  </td>
                </tr>
              </table>

              <!-- Next Steps -->
              <p style="margin: 0 0 12px 0; font-size: 14px; font-weight: 600; color: #0f172a;">Recommended Next Steps:</p>
              <ul style="margin: 0 0 32px 0; padding-left: 20px; font-size: 14px; line-height: 1.7; color: #475569;">
                <li>Configure academic sessions, classes, and sections.</li>
                <li>Bulk upload or invite your teaching staff and students.</li>
                <li>Customize fee structures and institutional branding.</li>
              </ul>

              <!-- CTA Button -->
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">
                <tr>
                  <td align="center">
                    <a href="${this.safeHref(dashboardUrl)}" style="display: inline-block; background-color: #2563eb; color: #ffffff; font-size: 15px; font-weight: 600; text-decoration: none; padding: 14px 32px; border-radius: 8px;">Go to Admin Dashboard →</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #f8fafc; padding: 24px 40px; text-align: center; border-top: 1px solid #e2e8f0;">
              <p style="margin: 0 0 8px 0; font-size: 12px; color: #64748b;">Need help getting started? Reply to this email or contact <a href="mailto:${this.escapeHtml(supportEmail)}" style="color: #2563eb; text-decoration: none;">${this.escapeHtml(supportEmail)}</a>.</p>
              <p style="margin: 0; font-size: 12px; color: #94a3b8;">© ${currentYear} ${this.escapeHtml(platformName)}. All rights reserved.</p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    return this.sendMail({
      to: options.toEmail,
      subject,
      text: textContent,
      html: htmlContent,
      tenantId: options.schoolCode,
    });
  }

  async sendPortalInvitationEmail(options: {
    toEmail: string;
    userName: string;
    schoolName: string;
    roleName: string;
    roleIdLabel?: string;
    userId: string;
    tempPassword: string;
    loginUrl: string;
    platformName?: string;
    tenantId?: string;
    mobileNo?: string | null;
    schoolCode?: string;
  }): Promise<boolean> {
    const platformName = options.platformName || 'EduTrio School ERP';
    const roleIdLabel = options.roleIdLabel || 'Employee ID';
    const subject = `Your ${options.roleName} Portal Account is Ready - ${options.schoolName}`;
    const mobileLineText = options.mobileNo ? `\n• Login Mobile Number: ${options.mobileNo}` : '';
    const schoolCodeLineText = options.schoolCode ? `\n• School Code: ${options.schoolCode}` : '';
    const mobileLineHtml = options.mobileNo
      ? `<p style="margin: 0 0 8px 0; font-size: 13px; color: #3730a3;"><strong>Login Mobile Number:</strong> ${this.escapeHtml(options.mobileNo)}</p>`
      : '';
    const schoolCodeLineHtml = options.schoolCode
      ? `<p style="margin: 0 0 8px 0; font-size: 13px; color: #3730a3;"><strong>School Code:</strong> ${this.escapeHtml(options.schoolCode)}</p>`
      : '';

    const textContent = `Hi ${options.userName},

${options.schoolName} has onboarded you as a ${options.roleName} on ${platformName}. Use the credentials below to activate your account and access your classes, schedules, and updates.

Account Credentials:
• ${roleIdLabel}: ${options.userId}${schoolCodeLineText}
• Login Email / Username: ${options.toEmail}${mobileLineText}
• Temporary Password: ${options.tempPassword}

*For security purposes, you must change this temporary password within 48 hours of your first login.

Activate Account & Login: ${options.loginUrl}

Sent on behalf of ${options.schoolName} via ${platformName}.
If you believe this was sent in error, please contact your school administrator.`;

    const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Account Invitation</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f4f7f9; font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #334155;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f4f7f9; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 600px; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);">
          
          <!-- Top Accent Bar -->
          <tr>
            <td style="background-color: #4f46e5; height: 6px;"></td>
          </tr>

          <!-- Header -->
          <tr>
            <td style="padding: 32px 40px 16px 40px;">
              <p style="margin: 0; font-size: 13px; font-weight: 700; color: #4f46e5; text-transform: uppercase; letter-spacing: 0.8px;">${this.escapeHtml(options.schoolName)}</p>
              <h1 style="margin: 8px 0 0 0; color: #0f172a; font-size: 22px; font-weight: 700;">Your ${this.escapeHtml(options.roleName)} Portal Account is Ready</h1>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding: 16px 40px 40px 40px;">
              <p style="margin: 0 0 20px 0; font-size: 15px; line-height: 1.6; color: #475569;">
                Hi <strong>${this.escapeHtml(options.userName)}</strong>,
              </p>
              <p style="margin: 0 0 24px 0; font-size: 15px; line-height: 1.6; color: #475569;">
                <strong>${this.escapeHtml(options.schoolName)}</strong> has onboarded you as a <strong>${this.escapeHtml(options.roleName)}</strong> on ${this.escapeHtml(platformName)}. Use the credentials below to activate your account and access your classes, schedules, and updates.
              </p>

              <!-- Credentials Box -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #eef2ff; border-left: 4px solid #4f46e5; border-radius: 6px; margin-bottom: 28px;">
                <tr>
                  <td style="padding: 20px;">
                    <p style="margin: 0 0 8px 0; font-size: 13px; color: #3730a3;"><strong>${this.escapeHtml(roleIdLabel)}:</strong> ${this.escapeHtml(options.userId)}</p>
                    ${schoolCodeLineHtml}
                    <p style="margin: 0 0 8px 0; font-size: 13px; color: #3730a3;"><strong>Login Email / Username:</strong> ${this.escapeHtml(options.toEmail)}</p>
                    ${mobileLineHtml}
                    <p style="margin: 0 0 8px 0; font-size: 13px; color: #3730a3;"><strong>Temporary Password:</strong> <code style="background-color: #ffffff; padding: 2px 6px; border-radius: 4px; font-family: monospace; font-size: 14px;">${this.escapeHtml(options.tempPassword)}</code></p>
                  </td>
                </tr>
              </table>

              <p style="margin: 0 0 28px 0; font-size: 13px; color: #64748b;">
                *For security purposes, you must change this temporary password within 48 hours of your first login.
              </p>

              <!-- CTA Button -->
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">
                <tr>
                  <td align="center">
                    <a href="${this.safeHref(options.loginUrl)}" style="display: inline-block; background-color: #4f46e5; color: #ffffff; font-size: 15px; font-weight: 600; text-decoration: none; padding: 14px 32px; border-radius: 8px;">Activate Account & Login</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #f8fafc; padding: 24px 40px; text-align: center; border-top: 1px solid #e2e8f0;">
              <p style="margin: 0 0 6px 0; font-size: 12px; color: #64748b;">Sent on behalf of <strong>${this.escapeHtml(options.schoolName)}</strong> via ${this.escapeHtml(platformName)}.</p>
              <p style="margin: 0; font-size: 12px; color: #94a3b8;">If you believe this was sent in error, please contact your school administrator.</p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    return this.sendMail({
      to: options.toEmail,
      subject,
      text: textContent,
      html: htmlContent,
      tenantId: options.tenantId,
    });
  }
}
