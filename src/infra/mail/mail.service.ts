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
        this.envTransporter = nodemailer.createTransport({
          host,
          port,
          secure: port === 465,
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
    const badgeHtml = options.badgeText
      ? `<span style="display:inline-block;padding:4px 10px;border-radius:999px;background:#EEF2FF;color:#4338CA;font-size:12px;font-weight:700;margin-bottom:12px;">${options.badgeText}</span>`
      : '';
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 28px; border: 1px solid #E5E7EB; border-radius: 12px; background: #FFFFFF;">
        ${badgeHtml}
        <h2 style="color: #111827; margin: 0 0 12px 0; font-size: 20px;">${options.heading}</h2>
        <p style="color: #374151; font-size: 14px; line-height: 22px; white-space: pre-line;">${options.body}</p>
        <hr style="border: none; border-top: 1px solid #E5E7EB; margin: 24px 0;" />
        <p style="color: #6B7280; font-size: 12px; margin: 0;">Sent in real time by ${schoolLabel}</p>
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
          `<tr><td style="padding:8px;border-bottom:1px solid #E5E7EB;">${l.categoryName}${l.period ? ` (${l.period})` : ''}</td><td style="padding:8px;border-bottom:1px solid #E5E7EB;text-align:right;font-weight:600;">₹${Number(l.amount).toLocaleString('en-IN')}</td></tr>`,
      )
      .join('');
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 28px; border: 1px solid #E5E7EB; border-radius: 12px;">
        <h2 style="color: #111827; margin-top: 0;">${schoolLabel}</h2>
        <p style="color: #059669; font-weight: 700; font-size: 14px;">Official Fee Payment Confirmation</p>
        <p style="color: #374151; font-size: 14px;">Receipt No: <strong>${options.receiptNo}</strong><br />Student: <strong>${options.studentName}</strong> (${options.className})<br />Mode: <strong>${options.mode}</strong> | Date: ${options.paidAt}</p>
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
    const subject = `Your Password Reset OTP - EduTrio ERP`;

    const textContent = `${greeting}\n\nYour 6-digit verification OTP for password reset is: ${otp}\n\nThis code will expire in 15 minutes.\n\nIf you did not request this, please ignore this email or contact your school administrator.`;

    const htmlContent = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 540px; margin: 0 auto; padding: 24px; border: 1px solid #E5E7EB; border-radius: 12px; background-color: #FFFFFF;">
        <div style="text-align: center; margin-bottom: 24px;">
          <h2 style="color: #4F46E5; margin: 0; font-size: 24px; font-weight: 700;">EduTrio School ERP</h2>
          <p style="color: #6B7280; font-size: 14px; margin-top: 4px;">Password Reset Verification</p>
        </div>

        <p style="color: #374151; font-size: 16px; line-height: 24px; margin-bottom: 16px;">${greeting}</p>
        <p style="color: #374151; font-size: 15px; line-height: 22px;">We received a request to reset your password. Use the verification code below to complete the reset:</p>

        <div style="background-color: #F3F4F6; border-radius: 8px; padding: 20px; text-align: center; margin: 24px 0;">
          <span style="font-family: monospace; font-size: 32px; font-weight: 700; letter-spacing: 8px; color: #1F2937;">${otp}</span>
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
    const studentLabel = options.studentName ? ` for ${options.studentName}` : '';
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 28px; border: 1px solid #E5E7EB; border-radius: 12px; background: #FFFFFF;">
        <h2 style="color: #111827; margin: 0 0 8px 0; font-size: 20px;">${schoolLabel}</h2>
        <p style="color: #374151; font-size: 14px; line-height: 22px; white-space: pre-line;">${options.bodyText}</p>
        <p style="color: #6B7280; font-size: 13px; margin: 16px 0 0 0;">Please find the attached PDF document${studentLabel}.</p>
        <hr style="border: none; border-top: 1px solid #E5E7EB; margin: 24px 0;" />
        <p style="color: #6B7280; font-size: 12px; margin: 0;">Official communication from ${schoolLabel}.</p>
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
    loginUrl: string;
    planName?: string;
  }): Promise<boolean> {
    const greeting = options.adminName ? `Hello ${options.adminName},` : 'Hello,';
    const subject = `Welcome to EduTrio School ERP - ${options.schoolName} is Ready!`;

    const textContent = `${greeting}

Congratulations! Your school "${options.schoolName}" has been successfully registered on EduTrio School ERP.

Here are your account details:
• School Name: ${options.schoolName}
• School Code / Slug: ${options.slug}
• Administrator Email: ${options.toEmail}
• Plan: ${options.planName || 'Growth Trial'}

You can log in to your administrative dashboard here:
${options.loginUrl}

If you have any questions or need assistance, our support team is here to help.

Best regards,
EduTrio Team`;

    const htmlContent = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; padding: 32px 24px; border: 1px solid #E5E7EB; border-radius: 12px; background-color: #FFFFFF;">
        <div style="text-align: center; margin-bottom: 28px;">
          <h2 style="color: #4F46E5; margin: 0; font-size: 26px; font-weight: 700;">EduTrio School ERP</h2>
          <p style="color: #10B981; font-size: 15px; font-weight: 600; margin-top: 6px;">🎉 School Onboarding Successful!</p>
        </div>

        <p style="color: #374151; font-size: 16px; line-height: 24px; margin-bottom: 16px;">${greeting}</p>
        <p style="color: #4B5563; font-size: 15px; line-height: 24px;">
          Welcome aboard! Your school <strong>${options.schoolName}</strong> has been successfully registered on EduTrio. Your administrative workspace is fully set up and ready to use.
        </p>

        <div style="background-color: #F9FAFB; border: 1px solid #E5E7EB; border-radius: 10px; padding: 20px; margin: 24px 0;">
          <h4 style="margin: 0 0 12px 0; color: #1F2937; font-size: 14px; text-transform: uppercase; letter-spacing: 0.5px;">Account Summary</h4>
          <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
            <tr>
              <td style="padding: 6px 0; color: #6B7280; width: 40%;">School Name:</td>
              <td style="padding: 6px 0; color: #111827; font-weight: 600;">${options.schoolName}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #6B7280;">School Code (Slug):</td>
              <td style="padding: 6px 0; color: #4F46E5; font-weight: 600; font-family: monospace;">${options.slug}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #6B7280;">Admin Email:</td>
              <td style="padding: 6px 0; color: #111827; font-weight: 500;">${options.toEmail}</td>
            </tr>
            <tr>
              <td style="padding: 6px 0; color: #6B7280;">Subscription Plan:</td>
              <td style="padding: 6px 0; color: #059669; font-weight: 600;">${options.planName || 'Growth Trial'}</td>
            </tr>
          </table>
        </div>

        <div style="text-align: center; margin: 32px 0;">
          <a href="${options.loginUrl}" style="background-color: #4F46E5; color: #FFFFFF; padding: 14px 32px; font-size: 16px; font-weight: 600; text-decoration: none; border-radius: 8px; display: inline-block; box-shadow: 0 4px 6px -1px rgba(79, 70, 229, 0.2);">
            Log In to Your Dashboard →
          </a>
        </div>

        <p style="color: #6B7280; font-size: 13px; line-height: 20px; text-align: center;">
          Or copy and paste this link into your browser:<br />
          <a href="${options.loginUrl}" style="color: #4F46E5; word-break: break-all;">${options.loginUrl}</a>
        </p>

        <hr style="border: none; border-top: 1px solid #E5E7EB; margin: 28px 0;" />

        <p style="color: #9CA3AF; font-size: 12px; text-align: center; margin: 0;">
          © ${new Date().getFullYear()} EduTrio School ERP System. All rights reserved.
        </p>
      </div>
    `;

    return this.sendMail({
      to: options.toEmail,
      subject,
      text: textContent,
      html: htmlContent,
    });
  }
}
