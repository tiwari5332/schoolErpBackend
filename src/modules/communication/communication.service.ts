import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { MailService } from '../../infra/mail/mail.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { createPaginationMeta } from '../../common/pagination.util';
import { assertTenantId } from '../../common/tenant-guard.util';
import {
  dispatchInAppNotifications,
  resolveLinkedStudentClassIds,
  resolveTargetUserIds,
  resolveTeacherAssignedClassIds,
} from '../../common/notification.util';

const ADMIN_ROLE_KEYS = new Set([
  'PLATFORM_OWNER',
  'SUPER_ADMIN',
  'ADMIN',
  'SCHOOL_ADMIN',
  'PRINCIPAL',
]);

export interface CommunicationActor {
  userId?: string;
  roleKey?: string;
  permissions?: string[];
  isPlatformOwner?: boolean;
}
import {
  NoticesQueryDto,
  NoticeCreateDto,
  NoticeRecipientCountDto,
  TemplateUpsertDto,
  ThreadCreateDto,
  MessageSendDto,
} from './dto/communication.dto';

export const DEFAULT_TEMPLATES = [
  {
    id: 'tmpl_fee_due',
    name: 'Fee Due Reminder',
    channel: 'EMAIL',
    content: 'Dear Guardian, fee of Rs. {{amount}} for {{student_name}} is due on {{due_date}}.',
    variables: ['amount', 'student_name', 'due_date'],
  },
  {
    id: 'tmpl_att_absent',
    name: 'Student Absent Alert',
    channel: 'EMAIL',
    content: 'Dear Parent, your child {{student_name}} was marked absent today ({{date}}).',
    variables: ['student_name', 'date'],
  },
  {
    id: 'tmpl_general_notice',
    name: 'General Notice Broadcast',
    channel: 'EMAIL',
    content: 'Notice: {{title}}\n\n{{body}}\n\nRegards,\n{{school_name}}',
    variables: ['title', 'body', 'school_name'],
  },
];

@Injectable()
export class CommunicationService {
  constructor(
    private readonly prisma: PrismaService,
    _clock: Clock,
    private readonly idGen: IdGenerator,
    @Optional() private readonly mailService?: MailService,
  ) {}

  // ----------------------------------------------------
  // NOTICES
  // ----------------------------------------------------

  async getNotices(tenantId: string, query: NoticesQueryDto, actor?: CommunicationActor) {
    const safeTenantId = assertTenantId(tenantId);
    const { page, pageSize, targetAudience } = query;
    const skip = (page - 1) * pageSize;

    const roleKey = String(actor?.roleKey || '').trim().toUpperCase();
    const isAdmin =
      !actor ||
      Boolean(actor.isPlatformOwner) ||
      ADMIN_ROLE_KEYS.has(roleKey);

    if (isAdmin) {
      const where: any = { tenantId: safeTenantId };
      if (targetAudience) where.targetAudience = targetAudience;

      const [notices, total] = await Promise.all([
        this.prisma.saasNotice.findMany({
          where,
          orderBy: { publishedAt: 'desc' },
          skip,
          take: pageSize,
        }),
        this.prisma.saasNotice.count({ where }),
      ]);

      return {
        items: notices.map((n) => ({
          id: n.id,
          title: n.title,
          body: n.body,
          targetAudience: n.targetAudience,
          targetClassIds: Array.isArray(n.targetClassIds) ? n.targetClassIds : [],
          channels: Array.isArray(n.channels) ? n.channels : [],
          recipientCount: n.recipientCount,
          publishedAt: n.publishedAt.toISOString(),
        })),
        meta: createPaginationMeta(page, pageSize, total),
      };
    }

    const isPortalUser = roleKey === 'PARENT' || roleKey === 'STUDENT';
    const [candidates, scopedClassIds] = await Promise.all([
      this.prisma.saasNotice.findMany({
        where: {
          tenantId: safeTenantId,
          ...(targetAudience ? { targetAudience } : {}),
        },
        orderBy: { publishedAt: 'desc' },
        take: 500,
      }),
      isPortalUser
        ? resolveLinkedStudentClassIds(this.prisma, safeTenantId, actor).then((ids) => new Set(ids))
        : resolveTeacherAssignedClassIds(this.prisma, safeTenantId, actor?.userId),
    ]);

    const visible = (candidates || []).filter((n: any) => {
      if (n.tenantId !== undefined && n.tenantId !== safeTenantId) return false;
      const status = String(n.status || 'PUBLISHED').trim().toUpperCase();
      if (status === 'DRAFT' && n.publishedBy !== actor?.userId) return false;

      const aud = String(n.targetAudience || 'ALL').trim().toUpperCase();
      if (targetAudience && aud !== String(targetAudience).trim().toUpperCase()) {
        return false;
      }

      if (isPortalUser) {
        if (['ALL', 'STUDENTS', 'PARENTS'].includes(aud)) return true;
        if (aud === 'CLASS') {
          const classIds = Array.isArray(n.targetClassIds) ? n.targetClassIds.map(String) : [];
          return classIds.some((cid: string) => scopedClassIds.has(cid));
        }
        return false;
      }

      // Non-admin staff / teacher visibility
      if (actor?.userId && n.publishedBy === actor.userId) return true;
      if (aud === 'ALL' || aud === 'STAFF') return true;
      if (aud === 'CLASS') {
        const classIds = Array.isArray(n.targetClassIds) ? n.targetClassIds.map(String) : [];
        return classIds.some((cid: string) => scopedClassIds.has(cid));
      }
      return false;
    });

    visible.sort((a: any, b: any) => {
      const ta = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
      const tb = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
      return tb - ta;
    });

    const paged = visible.slice(skip, skip + pageSize);
    return {
      items: paged.map((n: any) => ({
        id: n.id,
        title: n.title,
        body: n.body,
        targetAudience: n.targetAudience,
        targetClassIds: Array.isArray(n.targetClassIds) ? n.targetClassIds : [],
        channels: Array.isArray(n.channels) ? n.channels : [],
        recipientCount: n.recipientCount,
        publishedAt: (n.publishedAt instanceof Date ? n.publishedAt : new Date(n.publishedAt)).toISOString(),
      })),
      meta: createPaginationMeta(page, pageSize, visible.length),
    };
  }

  private async resolveAudienceEmails(
    tenantId: string,
    targetAudience: string,
    targetClassIds?: string[],
  ): Promise<string[]> {
    const emails = new Set<string>();
    const collectGuardianEmails = (students: any[]) => {
      for (const s of students) {
        const guardians = Array.isArray(s.guardians) ? s.guardians : [];
        for (const g of guardians) {
          if (g?.email && typeof g.email === 'string' && g.email.includes('@')) {
            emails.add(g.email.trim());
          }
        }
      }
    };

    const includeStaff = targetAudience === 'STAFF' || targetAudience === 'ALL';
    const includeStudents =
      targetAudience === 'ALL' ||
      targetAudience === 'STUDENTS' ||
      targetAudience === 'PARENTS' ||
      targetAudience === 'CLASS';

    if (includeStaff && this.prisma.saasStaff?.findMany) {
      const staffList = await this.prisma.saasStaff.findMany({
        where: { tenantId, status: 'ACTIVE' },
      });
      for (const st of staffList) {
        if (st.email && typeof st.email === 'string' && st.email.includes('@')) {
          emails.add(st.email.trim());
        }
      }
    }

    if (includeStudents && this.prisma.saasStudent?.findMany) {
      const where: any = { tenantId, status: 'ACTIVE' };
      if (targetAudience === 'CLASS' && targetClassIds && targetClassIds.length > 0) {
        where.classId = { in: targetClassIds };
      }
      const students = await this.prisma.saasStudent.findMany({ where });
      collectGuardianEmails(students);
    }

    return Array.from(emails);
  }

  private async getChannelPreferences(tenantId: string): Promise<{
    emailEnabled: boolean;
    smsEnabled: boolean;
    whatsappEnabled: boolean;
  }> {
    try {
      const rows: any[] = await this.prisma.$queryRawUnsafe?.(
        `SELECT data FROM saas_tenant_preferences WHERE tenant_id = $1`,
        tenantId,
      );
      if (rows && rows.length > 0 && rows[0]?.data) {
        const d = rows[0].data;
        return {
          emailEnabled: d.emailEnabled !== undefined ? Boolean(d.emailEnabled) : true,
          smsEnabled: d.smsEnabled !== undefined ? Boolean(d.smsEnabled) : false,
          whatsappEnabled: d.whatsappEnabled !== undefined ? Boolean(d.whatsappEnabled) : false,
        };
      }
    } catch {
      // default when preferences table is absent or mocked
    }
    return { emailEnabled: true, smsEnabled: false, whatsappEnabled: false };
  }

  async createNotice(tenantId: string, userId: string, dto: NoticeCreateDto) {
    const safeTenantId = assertTenantId(tenantId);
    const targetAudience = dto.targetAudience || 'ALL';
    const recipientCount = await this.calculateRecipientCount(safeTenantId, {
      targetAudience,
      targetClassIds: dto.targetClassIds,
    });

    const prefs = await this.getChannelPreferences(safeTenantId);
    const requested = Array.isArray(dto.channels) && dto.channels.length > 0 ? dto.channels : ['EMAIL'];
    const isChannelEnabled = (ch: string) => {
      const up = String(ch).toUpperCase();
      if (up === 'EMAIL') return prefs.emailEnabled;
      if (up === 'SMS') return prefs.smsEnabled;
      if (up === 'WHATSAPP') return prefs.whatsappEnabled;
      return true; // IN_APP
    };

    const enabledRequested = requested.filter(isChannelEnabled);
    // If user explicitly picked only SMS/WHATSAPP while disabled, reject with clear System Settings guidance
    const onlyExternalDisabled =
      requested.every((c) => ['SMS', 'WHATSAPP', 'EMAIL'].includes(String(c).toUpperCase())) &&
      enabledRequested.length === 0;
    if (onlyExternalDisabled) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Selected channel(s) (${requested.join(', ')}) are disabled in System Settings. Enable them under System Settings → Messaging & Channels.`,
      );
    }

    const channels = enabledRequested.length > 0 ? Array.from(new Set(enabledRequested)) : prefs.emailEnabled ? ['EMAIL'] : [];

    const ntcId = await this.idGen.nextId('NTC', safeTenantId);
    const notice = await this.prisma.saasNotice.create({
      data: {
        id: ntcId,
        tenantId: safeTenantId,
        title: dto.title,
        body: dto.body,
        targetAudience,
        targetClassIds: dto.targetClassIds || [],
        channels,
        attachments: dto.attachments || [],
        publishedBy: userId,
        recipientCount: recipientCount.count,
        publishedAt: new Date(),
      },
    });

    // Always fan out in-app SaasNotification rows to all targeted active users
    const inAppDispatchPromise = resolveTargetUserIds(this.prisma, safeTenantId, {
      targetAudience,
      targetClassIds: dto.targetClassIds,
    })
      .then((userIds) =>
        dispatchInAppNotifications(this.prisma, this.idGen, safeTenantId, {
          userIds,
          title: dto.title,
          body: dto.body,
          type: 'NOTICE',
          link: '/notices',
        }),
      )
      .catch(() => ({ count: 0 }));

    let emailsAttempted = 0;
    let emailsDelivered = 0;
    const emailDispatchPromise = (async () => {
      if (this.mailService && prefs.emailEnabled && channels.includes('EMAIL')) {
        const [tenant, recipientEmails] = await Promise.all([
          this.prisma.tenant?.findFirst({ where: { id: safeTenantId }, select: { name: true } }) ?? Promise.resolve(null),
          this.resolveAudienceEmails(safeTenantId, targetAudience, dto.targetClassIds),
        ]);
        emailsAttempted = recipientEmails.length;
        if (recipientEmails.length > 0) {
          const results = await Promise.allSettled(
            recipientEmails.map((to) =>
              this.mailService!.sendNotificationEmail({
                tenantId: safeTenantId,
                to,
                subject: dto.title,
                schoolName: tenant?.name,
                badgeText: `School Circular • ${targetAudience}`,
                heading: dto.title,
                body: dto.body,
              }),
            ),
          );
          emailsDelivered = results.filter((r) => r.status === 'fulfilled' && r.value).length;
        }
      }
    })();

    await Promise.all([inAppDispatchPromise, emailDispatchPromise]);

    return {
      id: notice.id,
      title: notice.title,
      body: notice.body,
      targetAudience: notice.targetAudience,
      channels,
      recipientCount: notice.recipientCount,
      emailsAttempted,
      emailsDelivered,
      publishedAt: notice.publishedAt.toISOString(),
    };
  }

  async getNoticeById(tenantId: string, noticeId: string) {
    const notice = await this.prisma.saasNotice.findFirst({
      where: { id: noticeId, tenantId },
    });
    if (!notice) {
      throw new DomainError('NOT_FOUND', 'Notice not found');
    }

    return {
      id: notice.id,
      title: notice.title,
      body: notice.body,
      targetAudience: notice.targetAudience,
      targetClassIds: Array.isArray(notice.targetClassIds) ? notice.targetClassIds : [],
      channels: Array.isArray(notice.channels) ? notice.channels : [],
      attachments: Array.isArray(notice.attachments) ? notice.attachments : [],
      recipientCount: notice.recipientCount,
      publishedAt: notice.publishedAt.toISOString(),
    };
  }

  async deleteNotice(tenantId: string, noticeId: string) {
    const notice = await this.prisma.saasNotice.findFirst({
      where: { id: noticeId, tenantId },
    });
    if (!notice) {
      throw new DomainError('NOT_FOUND', 'Notice not found');
    }

    await this.prisma.saasNotice.delete({
      where: { id: noticeId },
    });
  }

  async calculateRecipientCount(tenantId: string, dto: NoticeRecipientCountDto) {
    const { targetAudience, targetClassIds } = dto;

    let count = 0;
    if (targetAudience === 'STAFF') {
      count = await this.prisma.saasStaff.count({
        where: { tenantId, status: 'ACTIVE' },
      });
    } else if (targetAudience === 'CLASS' && targetClassIds && targetClassIds.length > 0) {
      count = await this.prisma.saasStudent.count({
        where: { tenantId, classId: { in: targetClassIds }, status: 'ACTIVE' },
      });
    } else if (targetAudience === 'STUDENTS' || targetAudience === 'PARENTS') {
      count = await this.prisma.saasStudent.count({
        where: { tenantId, status: 'ACTIVE' },
      });
    } else {
      // ALL
      const [stu, stf] = await Promise.all([
        this.prisma.saasStudent.count({ where: { tenantId, status: 'ACTIVE' } }),
        this.prisma.saasStaff.count({ where: { tenantId, status: 'ACTIVE' } }),
      ]);
      count = stu + stf;
    }

    return { count };
  }

  // ----------------------------------------------------
  // TEMPLATES
  // ----------------------------------------------------

  async getTemplates(tenantId: string, channel?: string) {
    const where: any = { tenantId };
    if (channel) where.channel = channel;

    const list = await this.prisma.saasMessageTemplate.findMany({
      where,
      orderBy: { name: 'asc' },
    });

    if (list.length === 0) {
      return {
        items: channel ? DEFAULT_TEMPLATES.filter((t) => t.channel === channel) : DEFAULT_TEMPLATES,
      };
    }

    return {
      items: list.map((t) => ({
        id: t.id,
        name: t.name,
        channel: t.channel,
        content: t.content,
        variables: Array.isArray(t.variables) ? t.variables : [],
      })),
    };
  }

  async upsertTemplate(tenantId: string, templateId: string, dto: TemplateUpsertDto) {
    const existing = await this.prisma.saasMessageTemplate.findFirst({
      where: { id: templateId, tenantId },
    });

    const effectiveChannel = dto.channel || 'EMAIL';
    let res;
    if (existing) {
      res = await this.prisma.saasMessageTemplate.update({
        where: { id: templateId },
        data: {
          name: dto.name,
          channel: effectiveChannel,
          content: dto.content,
          variables: dto.variables || [],
        },
      });
    } else {
      res = await this.prisma.saasMessageTemplate.create({
        data: {
          id: templateId,
          tenantId,
          name: dto.name,
          channel: effectiveChannel,
          content: dto.content,
          variables: dto.variables || [],
        },
      });
    }

    return {
      id: res.id,
      name: res.name,
      channel: res.channel,
      content: res.content,
      variables: Array.isArray(res.variables) ? res.variables : [],
    };
  }

  // ----------------------------------------------------
  // THREADS & MESSAGES
  // ----------------------------------------------------

  private assertParticipant(thread: any, userId?: string) {
    if (!userId) return;
    const participants = Array.isArray(thread?.participantIds)
      ? thread.participantIds.map((p: unknown) => String(p))
      : [];
    if (!participants.includes(userId)) {
      throw new DomainError('FORBIDDEN', 'You are not a participant of this conversation thread');
    }
  }

  async getThreads(tenantId: string, userId: string) {
    const safeTenantId = assertTenantId(tenantId);
    const allThreads = await this.prisma.saasChatThread.findMany({
      where: { tenantId: safeTenantId },
      orderBy: { lastMessageAt: 'desc' },
    });

    const threads = allThreads.filter((t) => {
      const participants = Array.isArray(t.participantIds) ? t.participantIds.map(String) : [];
      return participants.includes(userId);
    });

    if (threads.length === 0) {
      return { items: [] };
    }

    const threadIds = threads.map((t) => t.id);
    // Batch load messages if findMany supports threadId filtering, else fall back cleanly per thread
    const allMessages = await this.prisma.saasChatMessage
      .findMany({
        where: { tenantId: safeTenantId },
        orderBy: { sentAt: 'desc' },
      })
      .catch(() => []);

    const lastMsgMap = new Map<string, any>();
    const unreadMap = new Map<string, number>();
    const threadSet = new Set(threadIds);
    for (const m of allMessages) {
      if (!threadSet.has(m.threadId)) continue;
      if (!lastMsgMap.has(m.threadId)) {
        lastMsgMap.set(m.threadId, m);
      }
      if (!m.isRead && m.senderId !== userId) {
        unreadMap.set(m.threadId, (unreadMap.get(m.threadId) || 0) + 1);
      }
    }

    const items = await Promise.all(
      threads.map(async (t) => {
        let lastMsg = lastMsgMap.get(t.id);
        let unreadCount = unreadMap.get(t.id) ?? 0;
        if (!lastMsg && this.prisma.saasChatMessage.findFirst) {
          lastMsg = await this.prisma.saasChatMessage.findFirst({
            where: { threadId: t.id },
            orderBy: { sentAt: 'desc' },
          });
          unreadCount = await this.prisma.saasChatMessage.count({
            where: { threadId: t.id, isRead: false, senderId: { not: userId } },
          });
        }

        return {
          id: t.id,
          subject: t.subject || 'Direct Message',
          studentId: t.studentId || null,
          participantIds: Array.isArray(t.participantIds) ? t.participantIds : [],
          lastMessage: lastMsg
            ? {
                content: lastMsg.content,
                sentAt: lastMsg.sentAt.toISOString(),
                senderName: lastMsg.senderName,
              }
            : null,
          unreadCount,
        };
      }),
    );

    return { items };
  }

  async createThread(tenantId: string, userId: string, dto: ThreadCreateDto) {
    const threadId = await this.idGen.nextId('THR', tenantId);

    const participants = Array.from(new Set([userId, ...dto.participantIds]));

    const thread = await this.prisma.saasChatThread.create({
      data: {
        id: threadId,
        tenantId,
        subject: dto.subject || null,
        studentId: dto.studentId || null,
        participantIds: participants,
        lastMessageAt: new Date(),
      },
    });

    // Resolve sender name
    let senderName = 'User';
    const user = await this.prisma.user.findFirst({
      where: { id: userId, tenantId },
    });
    if (user) senderName = user.name;

    const msgId = await this.idGen.nextId('MSG', tenantId);
    await this.prisma.saasChatMessage.create({
      data: {
        id: msgId,
        tenantId,
        threadId,
        senderId: userId,
        senderName,
        content: dto.initialMessage,
        isRead: false,
        sentAt: new Date(),
      },
    });

    return {
      id: thread.id,
      subject: thread.subject,
      studentId: thread.studentId,
      participantIds: participants,
    };
  }

  async getThreadMessages(tenantId: string, threadId: string, userId?: string) {
    const safeTenantId = assertTenantId(tenantId);
    const thread = await this.prisma.saasChatThread.findFirst({
      where: { id: threadId, tenantId: safeTenantId },
    });
    if (!thread) {
      throw new DomainError('NOT_FOUND', 'Thread not found');
    }
    this.assertParticipant(thread, userId);

    const messages = await this.prisma.saasChatMessage.findMany({
      where: { threadId, tenantId: safeTenantId },
      orderBy: { sentAt: 'asc' },
    });

    return {
      items: messages.map((m) => ({
        id: m.id,
        senderId: m.senderId,
        senderName: m.senderName,
        content: m.content,
        attachments: Array.isArray(m.attachments) ? m.attachments : [],
        isRead: m.isRead,
        sentAt: m.sentAt.toISOString(),
      })),
    };
  }

  async sendMessage(tenantId: string, threadId: string, userId: string, dto: MessageSendDto) {
    const safeTenantId = assertTenantId(tenantId);
    const thread = await this.prisma.saasChatThread.findFirst({
      where: { id: threadId, tenantId: safeTenantId },
    });
    if (!thread) {
      throw new DomainError('NOT_FOUND', 'Thread not found');
    }
    this.assertParticipant(thread, userId);

    let senderName = 'User';
    const user = await this.prisma.user.findFirst({
      where: { id: userId, tenantId },
    });
    if (user) senderName = user.name;

    const msgId = await this.idGen.nextId('MSG', tenantId);
    const message = await this.prisma.saasChatMessage.create({
      data: {
        id: msgId,
        tenantId,
        threadId,
        senderId: userId,
        senderName,
        content: dto.content,
        attachments: dto.attachments || [],
        isRead: false,
        sentAt: new Date(),
      },
    });

    await this.prisma.saasChatThread.update({
      where: { id: threadId },
      data: { lastMessageAt: new Date() },
    });

    return {
      id: message.id,
      senderId: message.senderId,
      senderName: message.senderName,
      content: message.content,
      attachments: Array.isArray(message.attachments) ? message.attachments : [],
      sentAt: message.sentAt.toISOString(),
    };
  }

  async markThreadRead(tenantId: string, threadId: string, userId: string) {
    const safeTenantId = assertTenantId(tenantId);
    const thread = await this.prisma.saasChatThread.findFirst({
      where: { id: threadId, tenantId: safeTenantId },
    });
    if (!thread) {
      throw new DomainError('NOT_FOUND', 'Thread not found');
    }
    this.assertParticipant(thread, userId);

    await this.prisma.saasChatMessage.updateMany({
      where: {
        threadId,
        tenantId: safeTenantId,
        senderId: { not: userId },
      },
      data: { isRead: true },
    });

    return { success: true };
  }

  async getPortalNotices(tenantId: string, actor?: CommunicationActor) {
    const safeTenantId = assertTenantId(tenantId);
    const linkedClassIds = actor?.userId
      ? await resolveLinkedStudentClassIds(this.prisma, safeTenantId, actor)
      : [];
    const linkedClassSet = new Set(linkedClassIds);

    const [generalNotices, classNotices] = await Promise.all([
      this.prisma.saasNotice.findMany({
        where: {
          tenantId: safeTenantId,
          targetAudience: { in: ['ALL', 'STUDENTS', 'PARENTS'] },
        },
        orderBy: { publishedAt: 'desc' },
        take: 20,
      }),
      linkedClassSet.size > 0
        ? this.prisma.saasNotice.findMany({
            where: {
              tenantId: safeTenantId,
              targetAudience: 'CLASS',
            },
            orderBy: { publishedAt: 'desc' },
            take: 100,
          })
        : Promise.resolve([]),
    ]);

    const byId = new Map<string, any>();
    for (const n of generalNotices || []) {
      if (n.tenantId !== undefined && n.tenantId !== safeTenantId) continue;
      if (String((n as any).status || 'PUBLISHED').trim().toUpperCase() === 'DRAFT') continue;
      const aud = String(n.targetAudience || 'ALL').trim().toUpperCase();
      if (!['ALL', 'STUDENTS', 'PARENTS'].includes(aud)) continue;
      byId.set(n.id, n);
    }
    for (const n of classNotices || []) {
      if (n.tenantId !== undefined && n.tenantId !== safeTenantId) continue;
      if (String((n as any).status || 'PUBLISHED').trim().toUpperCase() === 'DRAFT') continue;
      if (String(n.targetAudience || '').trim().toUpperCase() !== 'CLASS') continue;
      const targetClassIds = Array.isArray(n.targetClassIds) ? n.targetClassIds.map(String) : [];
      if (targetClassIds.some((cid: string) => linkedClassSet.has(cid))) {
        byId.set(n.id, n);
      }
    }

    const merged = Array.from(byId.values())
      .sort((a, b) => {
        const ta = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
        const tb = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
        return tb - ta;
      })
      .slice(0, 20);

    return {
      items: merged.map((n) => ({
        id: n.id,
        title: n.title,
        body: n.body,
        targetAudience: n.targetAudience || 'ALL',
        targetClassIds: Array.isArray(n.targetClassIds) ? n.targetClassIds : [],
        publishedAt: (n.publishedAt instanceof Date ? n.publishedAt : new Date(n.publishedAt)).toISOString(),
        attachments: Array.isArray(n.attachments) ? n.attachments : [],
      })),
    };
  }
}

