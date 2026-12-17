import { Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import * as argon2 from 'argon2';
import { PrismaService } from '../infra/db/prisma.service';
import { MailService } from '../infra/mail/mail.service';
import { IdGenerator } from './id.generator';

export interface ProvisionPortalAccountParams {
  tenantId: string;
  studentId: string;
  studentName: string;
  admissionNo?: string;
  email: string;
  name: string;
  phone?: string | null;
  rolePreference: 'PARENT' | 'STUDENT';
  schoolName?: string | null;
  schoolSlug?: string | null;
}

export interface ProvisionPortalAccountResult {
  userId: string;
  email: string;
  created: boolean;
  emailSent: boolean;
}

export async function provisionPortalUserAccount(
  deps: {
    prisma: PrismaService | any;
    idGen: IdGenerator;
    mailService?: MailService;
    logger?: Logger;
  },
  opts: ProvisionPortalAccountParams,
): Promise<ProvisionPortalAccountResult | null> {
  const { prisma, idGen, mailService, logger } = deps;
  const cleanEmail = String(opts.email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return null;

  const cleanPhone = opts.phone ? String(opts.phone).trim() : null;
  const tenantId = opts.tenantId;
  const schoolName = opts.schoolName || 'School Administration';
  const roleLabel = opts.rolePreference === 'PARENT' ? 'Parent / Guardian' : 'Student';
  const frontendUrl =
    process.env.FRONTEND_URL || process.env.APP_URL || 'http://localhost:5173';
  const slugParam = opts.schoolSlug ? `slug=${encodeURIComponent(opts.schoolSlug)}&` : '';
  const loginUrl = `${frontendUrl}/login?${slugParam}email=${encodeURIComponent(cleanEmail)}`;

  try {
    let existingUser = await prisma.user?.findFirst({
      where: { email: cleanEmail, tenantId },
    });
    if (!existingUser && String(opts.email || '').trim() !== cleanEmail && typeof prisma.user?.findFirst === 'function') {
      existingUser = await prisma.user.findFirst({
        where: { email: String(opts.email).trim(), tenantId },
      });
    }

    const sendCredentialsEmail = async (userId: string, tempPassword: string): Promise<boolean> => {
      if (!mailService) return false;
      try {
        if (typeof (mailService as any).sendPortalInvitationEmail === 'function') {
          const sent = await (mailService as any).sendPortalInvitationEmail({
            toEmail: cleanEmail,
            userName: opts.name,
            schoolName,
            roleName: roleLabel,
            roleIdLabel: 'Student ID',
            userId: opts.admissionNo || opts.studentId || userId,
            tempPassword,
            loginUrl,
            tenantId,
            mobileNo: cleanPhone,
            schoolCode: opts.schoolSlug || tenantId,
          });
          if (!sent) {
            logger?.warn(
              `[PORTAL CREDENTIAL MAIL NOT SENT] Tenant=${tenantId} To=${cleanEmail} Role=${opts.rolePreference} — check SMTP configuration.`,
            );
          }
          return Boolean(sent);
        }
        if (typeof (mailService as any).sendNotificationEmail === 'function') {
          return Boolean(
            await (mailService as any).sendNotificationEmail({
              tenantId,
              to: cleanEmail,
              schoolName,
              badgeText: `${opts.rolePreference === 'PARENT' ? 'Parent' : 'Student'} Portal Access`,
              subject: `Portal Login Created — ${opts.studentName}`,
              heading: `Your ${schoolName} Portal Account`,
              body: `Hello ${opts.name},\n\nA portal account has been created for ${opts.studentName}.\n\nStudent ID: ${opts.admissionNo || opts.studentId}\nLogin Email: ${cleanEmail}${cleanPhone ? `\nLogin Mobile: ${cleanPhone}` : ''}\nTemporary Password: ${tempPassword}\nLogin URL: ${loginUrl}\n\nPlease sign in and change your password on first login.`,
            }),
          );
        }
      } catch (mailErr: any) {
        logger?.error(
          `[PORTAL CREDENTIAL MAIL FAILED] Tenant=${tenantId} To=${cleanEmail}: ${mailErr?.message || mailErr}`,
        );
      }
      return false;
    };

    if (existingUser) {
      const existingLinked = Array.isArray(existingUser.linkedStudentIds)
        ? (existingUser.linkedStudentIds as string[])
        : [];
      const nextLinked = existingLinked.includes(opts.studentId)
        ? existingLinked
        : [...existingLinked, opts.studentId];

      const updateData: Record<string, any> = {};
      if (nextLinked.length !== existingLinked.length) {
        updateData.linkedStudentIds = nextLinked;
      }
      if (!existingUser.phone && cleanPhone) {
        updateData.phone = cleanPhone;
      }

      let refreshedTempPassword: string | null = null;
      // If the user has never signed in yet (mustChangePassword=true), rotate tempPassword so retrying onboarding or adding a student always sends usable credentials
      if (existingUser.mustChangePassword) {
        refreshedTempPassword = `Edu${crypto.randomBytes(4).toString('hex')}!`;
        updateData.passwordHash = await argon2.hash(refreshedTempPassword, { type: argon2.argon2id });
      }

      if (Object.keys(updateData).length > 0 && typeof prisma.user?.update === 'function') {
        await prisma.user.update({
          where: { id: existingUser.id },
          data: updateData,
        });
      }

      let emailSent = false;
      if (refreshedTempPassword) {
        emailSent = await sendCredentialsEmail(existingUser.id, refreshedTempPassword);
      } else if (mailService && typeof (mailService as any).sendNotificationEmail === 'function') {
        try {
          emailSent = Boolean(
            await (mailService as any).sendNotificationEmail({
              tenantId,
              to: cleanEmail,
              schoolName,
              badgeText: `${opts.rolePreference === 'PARENT' ? 'Parent' : 'Student'} Portal Linked`,
              subject: `Student Linked to Your Portal Account — ${opts.studentName}`,
              heading: `${opts.studentName} Added to Your ${schoolName} Account`,
              body: `Hello ${opts.name},\n\n${opts.studentName} (Student ID: ${opts.admissionNo || opts.studentId}) has been linked to your existing ${roleLabel} portal account.\n\nLogin Email: ${cleanEmail}${cleanPhone || existingUser.phone ? `\nLogin Mobile: ${cleanPhone || existingUser.phone}` : ''}\nPortal Login URL: ${loginUrl}\n\nSign in with your existing password (or use Forgot Password on the login page if you need a new password).`,
            }),
          );
        } catch (mailErr: any) {
          logger?.warn(
            `[PORTAL LINK MAIL FAILED] Tenant=${tenantId} To=${cleanEmail}: ${mailErr?.message || mailErr}`,
          );
        }
      }

      return { userId: existingUser.id, email: cleanEmail, created: false, emailSent };
    }

    const roleCandidates =
      opts.rolePreference === 'PARENT' ? ['PARENT', 'GUARDIAN', 'USER'] : ['STUDENT', 'USER'];
    let matchedRole: { id: string; key: string; name: string } | null = null;

    for (const rk of roleCandidates) {
      matchedRole =
        (await prisma.tenantRole?.findFirst({
          where: { key: rk, tenantId },
          select: { id: true, key: true, name: true },
        })) ?? null;
      if (matchedRole) break;
    }
    if (!matchedRole) {
      for (const rk of roleCandidates) {
        matchedRole =
          (await prisma.tenantRole?.findFirst({
            where: { key: rk, OR: [{ tenantId }, { tenantId: null }] },
            select: { id: true, key: true, name: true },
          })) ?? null;
        if (matchedRole) break;
      }
    }
    if (!matchedRole) {
      matchedRole =
        (await prisma.tenantRole?.findFirst({
          where: { OR: [{ tenantId }, { tenantId: null }] },
          select: { id: true, key: true, name: true },
        })) ?? null;
    }
    if (!matchedRole && typeof prisma.tenantRole?.create === 'function') {
      const roleId = await idGen.nextId('ROL', tenantId);
      const roleKey = opts.rolePreference === 'PARENT' ? 'PARENT' : 'STUDENT';
      const defaultName = opts.rolePreference === 'PARENT' ? 'Parent / Guardian' : 'Student';
      const permissions =
        opts.rolePreference === 'PARENT'
          ? [
              'students.view',
              'attendance.student.view',
              'exams.view',
              'fees.view',
              'communication.view',
              'leave.apply',
            ]
          : ['attendance.student.view', 'timetable.view', 'exams.view', 'fees.view', 'communication.view'];
      matchedRole = await prisma.tenantRole.create({
        data: {
          id: roleId,
          tenantId,
          key: roleKey,
          name: defaultName,
          description: `Auto-provisioned ${defaultName} portal role`,
          isSystem: true,
          permissions,
        },
        select: { id: true, key: true, name: true },
      });
    }
    if (!matchedRole) {
      logger?.warn(
        `[PORTAL PROVISION SKIPPED] No ${opts.rolePreference} TenantRole found for tenant=${tenantId}, email=${cleanEmail}`,
      );
      return null;
    }

    const tempPassword = `Edu${crypto.randomBytes(4).toString('hex')}!`;
    const passwordHash = await argon2.hash(tempPassword, { type: argon2.argon2id });
    const userId = await idGen.nextId('USR', tenantId);

    await prisma.user.create({
      data: {
        id: userId,
        tenantId,
        name: opts.name,
        email: cleanEmail,
        phone: cleanPhone || null,
        passwordHash,
        roleId: matchedRole.id,
        roleKey: matchedRole.key,
        roleName: matchedRole.name,
        status: 'ACTIVE',
        mustChangePassword: true,
        linkedStudentIds: [opts.studentId],
      },
    });

    const emailSent = await sendCredentialsEmail(userId, tempPassword);
    return { userId, email: cleanEmail, created: true, emailSent };
  } catch (err: any) {
    logger?.error(
      `[PORTAL PROVISION FAILED] Tenant=${tenantId} Student=${opts.studentId} Email=${cleanEmail}: ${err?.message || err}`,
    );
    return null;
  }
}
