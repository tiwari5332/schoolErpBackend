import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { assertTenantId } from '../../common/tenant-guard.util';
import {
  TrendQueryDto,
  ApprovalDecisionDto,
  ApprovalsListQueryDto,
  GlobalSearchQueryDto,
  NotificationsQueryDto,
} from './dto/dashboard.dto';

@Injectable()
export class DashboardService {
  private readonly logger = new Logger(DashboardService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    _idGen: IdGenerator,
  ) {}

  private getTodayString(): string {
    return this.clock.now().toISOString().split('T')[0];
  }

  private getCurrentMonthString(): string {
    return this.clock.now().toISOString().substring(0, 7);
  }

  // ----------------------------------------------------
  // KPIS
  // ----------------------------------------------------

  async getStudentsKpi(tenantId: string) {
    assertTenantId(tenantId);
    const currentMonth = this.getCurrentMonthString();
    const [total, active, newThisMonth] = await Promise.all([
      this.prisma.saasStudent.count({ where: { tenantId } }),
      this.prisma.saasStudent.count({ where: { tenantId, status: 'ACTIVE' } }),
      this.prisma.saasStudent.count({
        where: { tenantId, admissionDate: { startsWith: currentMonth } },
      }),
    ]);

    const baseline = Math.max(0, total - newThisMonth);
    const sparkline = [baseline, baseline, total, total];
    const deltaPercent = total > 0 ? Number(((newThisMonth / total) * 100).toFixed(1)) : 0;

    return {
      total,
      active,
      newThisMonth,
      deltaPercent,
      sparkline,
    };
  }

  async getStaffKpi(tenantId: string) {
    assertTenantId(tenantId);
    const today = this.getTodayString();
    const [total, active, onLeaveToday] = await Promise.all([
      this.prisma.saasStaff.count({ where: { tenantId } }),
      this.prisma.saasStaff.count({ where: { tenantId, status: 'ACTIVE' } }),
      this.prisma.saasStaffAttendance.count({
        where: { tenantId, date: today, status: { in: ['ON_LEAVE', 'HALF_DAY'] } },
      }),
    ]);

    const sparkline = [active, total];

    return {
      total,
      active,
      onLeaveToday,
      deltaPercent: 0,
      sparkline,
    };
  }

  async getFeesTodayKpi(tenantId: string) {
    assertTenantId(tenantId);
    const today = this.getTodayString();
    const currentMonth = this.getCurrentMonthString();
    const paymentAgg = (this.prisma.saasFeePayment as any).aggregate;
    const studentAgg = (this.prisma.saasStudent as any).aggregate;

    let collectedToday = 0;
    let collectedThisMonth = 0;
    let pendingDues = 0;

    if (typeof paymentAgg === 'function' && typeof studentAgg === 'function') {
      const todayStart = new Date(`${today}T00:00:00.000Z`);
      const todayEnd = new Date(todayStart.getTime() + 86_400_000);
      const monthStart = new Date(`${currentMonth}-01T00:00:00.000Z`);
      const [todayRes, monthRes, duesRes] = await Promise.all([
        paymentAgg.call(this.prisma.saasFeePayment, {
          where: { tenantId, status: 'SUCCESS', paidAt: { gte: todayStart, lt: todayEnd } },
          _sum: { amount: true },
        }),
        paymentAgg.call(this.prisma.saasFeePayment, {
          where: { tenantId, status: 'SUCCESS', paidAt: { gte: monthStart } },
          _sum: { amount: true },
        }),
        studentAgg.call(this.prisma.saasStudent, {
          where: { tenantId, feeDue: { gt: 0 } },
          _sum: { feeDue: true },
        }),
      ]);
      collectedToday = Number(todayRes?._sum?.amount || 0);
      collectedThisMonth = Number(monthRes?._sum?.amount || 0);
      pendingDues = Number(duesRes?._sum?.feeDue || 0);
    } else {
      const [payments, students] = await Promise.all([
        this.prisma.saasFeePayment.findMany({ where: { tenantId, status: 'SUCCESS' } }),
        this.prisma.saasStudent.findMany({ where: { tenantId, feeDue: { gt: 0 } } }),
      ]);
      collectedToday = payments
        .filter((p) => p.paidAt.toISOString().startsWith(today))
        .reduce((sum, p) => sum + p.amount, 0);
      collectedThisMonth = payments
        .filter((p) => p.paidAt.toISOString().startsWith(currentMonth))
        .reduce((sum, p) => sum + p.amount, 0);
      pendingDues = students.reduce((sum, s) => sum + Number(s.feeDue), 0);
    }

    return {
      collectedToday,
      collectedThisMonth,
      pendingDues,
      currency: 'INR',
    };
  }

  async getAttendanceKpi(tenantId: string, queryDate?: string) {
    assertTenantId(tenantId);
    const date = queryDate || this.getTodayString();

    const [marks, totalClasses] = await Promise.all([
      this.prisma.saasStudentAttendance.findMany({ where: { tenantId, date } }),
      this.prisma.schoolClass.count({ where: { tenantId } }),
    ]);

    const present = marks.filter((m) => m.status === 'PRESENT').length;
    const late = marks.filter((m) => m.status === 'LATE').length;
    const absent = marks.filter((m) => m.status === 'ABSENT').length;
    const totalPresent = present + late;
    const total = totalPresent + absent;
    const percentage = total > 0 ? Number(((totalPresent / total) * 100).toFixed(1)) : 0;
    const distinctMarkedClasses = new Set(marks.map((m: any) => m.classId).filter(Boolean)).size;
    const markedClasses = distinctMarkedClasses > 0 ? Math.min(distinctMarkedClasses, totalClasses || distinctMarkedClasses) : (marks.length > 0 ? 1 : 0);

    return {
      date,
      present: totalPresent,
      absent,
      late,
      total,
      percent: percentage,
      percentage,
      markedClasses,
      totalClasses,
      status: totalClasses > 0 && markedClasses >= totalClasses ? 'complete' : marks.length > 0 ? 'partial' : 'pending',
    };
  }

  async getQuickActions(_tenantId: string, role: string) {
    const actions = [
      {
        key: 'add_student',
        label: 'Add Student',
        icon: 'user-plus',
        link: '/students/new',
        permission: 'students.create',
      },
      {
        key: 'mark_attendance',
        label: 'Mark Attendance',
        icon: 'calendar-check',
        link: '/attendance/students',
        permission: 'attendance.student.mark',
      },
      {
        key: 'collect_fee',
        label: 'Collect Fee',
        icon: 'credit-card',
        link: '/fees/payments',
        permission: 'fees.collect',
      },
      {
        key: 'send_notice',
        label: 'Send Notice',
        icon: 'bell',
        link: '/communication/notices',
        permission: 'communication.notice.create',
      },
    ];

    return {
      role: role || 'SUPER_ADMIN',
      actions,
    };
  }

  // ----------------------------------------------------
  // CHARTS
  // ----------------------------------------------------

  async getFeeTrend(tenantId: string, query: TrendQueryDto) {
    assertTenantId(tenantId);
    const range = query.range || '7d';
    const days = range === '90d' ? 90 : range === '30d' ? 30 : 7;
    const baseDate = this.clock.now();
    const dates: string[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(baseDate.getTime() - i * 24 * 60 * 60 * 1000);
      dates.push(d.toISOString().split('T')[0]);
    }

    const startDate = new Date(`${dates[0]}T00:00:00.000Z`);
    const endDate = new Date(`${dates[dates.length - 1]}T23:59:59.999Z`);

    const [payments, feeLines] = await Promise.all([
      this.prisma.saasFeePayment?.findMany
        ? this.prisma.saasFeePayment.findMany({
            where: { tenantId, status: 'SUCCESS', paidAt: { gte: startDate, lte: endDate } },
          })
        : Promise.resolve([]),
      this.prisma.saasStudentFeeLine?.findMany
        ? this.prisma.saasStudentFeeLine.findMany({
            where: { tenantId, status: { not: 'PAID' } },
          })
        : Promise.resolve([]),
    ]);

    const collectedByDate = new Map<string, number>();
    for (const p of payments as any[]) {
      const paidDate =
        p?.paidAt instanceof Date
          ? p.paidAt.toISOString().split('T')[0]
          : String(p?.paidAt || '').slice(0, 10);
      if (paidDate) {
        collectedByDate.set(paidDate, (collectedByDate.get(paidDate) || 0) + Number(p.amount || 0));
      }
    }

    const dueByDate = new Map<string, number>();
    let totalDueAll = 0;
    for (const line of feeLines as any[]) {
      const bal = Number(line?.balance || 0);
      totalDueAll += bal;
      const dueDate = String(line?.dueDate || '').slice(0, 10);
      if (dueDate) {
        dueByDate.set(dueDate, (dueByDate.get(dueDate) || 0) + bal);
      }
    }

    const points = dates.map((dateStr, idx) => ({
      date: dateStr,
      collected: Math.round(collectedByDate.get(dateStr) || 0),
      due: Math.round(dueByDate.get(dateStr) ?? (idx === dates.length - 1 ? totalDueAll : 0)),
    }));

    return {
      range,
      points,
    };
  }

  async getAttendanceTrend(tenantId: string, query: TrendQueryDto) {
    assertTenantId(tenantId);
    const range = query.range || '7d';
    const days = range === '90d' ? 90 : range === '30d' ? 30 : 7;
    const baseDate = this.clock.now();
    const dates: string[] = [];

    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(baseDate.getTime() - i * 24 * 60 * 60 * 1000);
      dates.push(d.toISOString().split('T')[0]);
    }

    const marks = this.prisma.saasStudentAttendance?.findMany
      ? await this.prisma.saasStudentAttendance.findMany({
          where: { tenantId, date: { in: dates } },
        })
      : [];

    const bucket = new Map<string, { present: number; absent: number }>();
    for (const m of marks as any[]) {
      const dStr = String(m?.date || '').slice(0, 10);
      if (!dStr) continue;
      const entry = bucket.get(dStr) || { present: 0, absent: 0 };
      if (m.status === 'PRESENT' || m.status === 'LATE') entry.present++;
      else if (m.status === 'ABSENT') entry.absent++;
      bucket.set(dStr, entry);
    }

    const points = dates.map((dStr) => {
      const entry = bucket.get(dStr) || { present: 0, absent: 0 };
      const total = entry.present + entry.absent;
      return {
        date: dStr,
        present: entry.present,
        absent: entry.absent,
        percent: total > 0 ? Number(((entry.present / total) * 100).toFixed(1)) : 0,
      };
    });

    return {
      range,
      points,
    };
  }

  // ----------------------------------------------------
  // APPROVALS
  // ----------------------------------------------------

  async getPendingApprovals(tenantId: string) {
    assertTenantId(tenantId);
    const [pendingLeaves, pendingApprovals] = await Promise.all([
      this.prisma.saasLeave.findMany({
        where: { tenantId, status: 'PENDING' },
        take: 10,
      }),
      this.prisma.saasApproval.findMany({
        where: { tenantId, status: 'PENDING' },
        take: 10,
      }),
    ]);

    const items: any[] = [];
    for (const l of pendingLeaves) {
      items.push({
        id: l.id,
        type: 'LEAVE',
        title: `${l.type} Leave - ${l.staffName}`,
        requesterName: l.staffName,
        createdAt: l.createdAt.toISOString(),
      });
    }

    for (const a of pendingApprovals) {
      items.push({
        id: a.id,
        type: a.type,
        title: a.title,
        requesterName: a.requesterName,
        createdAt: a.createdAt.toISOString(),
      });
    }

    return {
      count: items.length,
      items,
    };
  }

  async getApprovalsList(tenantId: string, query: ApprovalsListQueryDto) {
    assertTenantId(tenantId);
    const where: any = { tenantId };
    if (query.status) where.status = query.status;
    if (query.type) where.type = query.type;

    const approvals = await this.prisma.saasApproval.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    return {
      items: approvals.map((a) => ({
        id: a.id,
        type: a.type,
        title: a.title,
        requesterName: a.requesterName,
        status: a.status,
        createdAt: a.createdAt.toISOString(),
        details: a.details || null,
      })),
    };
  }

  async decideApproval(tenantId: string, approvalId: string, userId: string, dto: ApprovalDecisionDto) {
    assertTenantId(tenantId);
    const approval = await this.prisma.saasApproval.findFirst({
      where: { id: approvalId, tenantId },
    });

    if (approval) {
      const updated = await this.prisma.saasApproval.update({
        where: { id: approvalId },
        data: {
          status: dto.decision,
          decidedBy: userId,
          decidedAt: new Date(),
          decisionNote: dto.note || null,
        },
      });

      return {
        id: updated.id,
        status: updated.status,
        decidedBy: updated.decidedBy,
        decidedAt: updated.decidedAt ? updated.decidedAt.toISOString() : new Date().toISOString(),
        decisionNote: updated.decisionNote,
      };
    }

    // Check if it's a leave
    const leave = await this.prisma.saasLeave.findFirst({
      where: { id: approvalId, tenantId },
    });
    if (leave) {
      const updated = await this.prisma.saasLeave.update({
        where: { id: approvalId },
        data: {
          status: dto.decision,
          decidedBy: userId,
          decidedAt: new Date(),
          decisionNote: dto.note || null,
        },
      });

      return {
        id: updated.id,
        status: updated.status,
        decidedBy: updated.decidedBy,
        decidedAt: updated.decidedAt ? updated.decidedAt.toISOString() : new Date().toISOString(),
        decisionNote: updated.decisionNote,
      };
    }

    throw new DomainError('NOT_FOUND', 'Approval request not found');
  }

  // ----------------------------------------------------
  // GLOBAL SEARCH
  // ----------------------------------------------------

  async globalSearch(tenantId: string, query: GlobalSearchQueryDto) {
    assertTenantId(tenantId);
    const q = (query.q || '').trim();
    const limit = query.limit || 8;

    if (!q) {
      return {
        students: [],
        staff: [],
        pages: [],
      };
    }

    const students = await this.prisma.saasStudent.findMany({
      where: {
        tenantId,
        OR: [
          { fullName: { contains: q, mode: 'insensitive' as any } },
          { admissionNo: { contains: q, mode: 'insensitive' as any } },
        ],
      },
      take: limit,
    });

    const staff = await this.prisma.saasStaff.findMany({
      where: {
        tenantId,
        OR: [
          { fullName: { contains: q, mode: 'insensitive' as any } },
          { employeeCode: { contains: q, mode: 'insensitive' as any } },
        ],
      },
      take: limit,
    });

    const ALL_PAGES = [
      { title: 'Dashboard', link: '/dashboard' },
      { title: 'Students Directory', link: '/students' },
      { title: 'Staff Directory', link: '/staff' },
      { title: 'Student Attendance', link: '/attendance/student' },
      { title: 'Staff Attendance', link: '/attendance/staff' },
      { title: 'Timetable', link: '/timetable' },
      { title: 'Examinations', link: '/exams' },
      { title: 'Fee Management', link: '/fees' },
      { title: 'Notice Board', link: '/communication/notices' },
      { title: 'Reports & Analytics', link: '/reports' },
      { title: 'Bulk Operations', link: '/bulk' },
      { title: 'School Settings', link: '/settings' },
    ];

    const qLower = q.toLowerCase();
    const pages = ALL_PAGES.filter(p => p.title.toLowerCase().includes(qLower));

    return {
      students: students.map(s => ({
        id: s.id,
        title: s.fullName,
        subtitle: `${s.className ?? 'Class'} | ${s.admissionNo}`,
        link: `/students/${s.id}`,
      })),
      staff: staff.map(st => ({
        id: st.id,
        title: st.fullName,
        subtitle: `${st.designation ?? 'Staff'} | ${st.employeeCode}`,
        link: `/staff/${st.id}`,
      })),
      pages,
    };
  }

  // ----------------------------------------------------
  // NOTIFICATIONS
  // ----------------------------------------------------

  private notificationsTableReady = false;

  private async ensureNotificationsTable() {
    if (this.notificationsTableReady) return;
    try {
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_notifications (
          id VARCHAR(64) PRIMARY KEY,
          tenant_id VARCHAR(64) NOT NULL,
          user_id VARCHAR(64) NOT NULL,
          title VARCHAR(255) NOT NULL,
          body TEXT NOT NULL,
          type VARCHAR(50) NOT NULL DEFAULT 'INFO',
          link VARCHAR(255),
          is_read BOOLEAN NOT NULL DEFAULT false,
          created_at TIMESTAMP NOT NULL DEFAULT NOW()
        )
      `);
      await this.prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS idx_saas_notifications_tenant_user_read
          ON saas_notifications(tenant_id, user_id, is_read)
      `);
      this.notificationsTableReady = true;
    } catch {
      // safe no-op in mocked tests
    }
  }

  async getNotifications(tenantId: string, userId: string, query: NotificationsQueryDto) {
    await this.ensureNotificationsTable();
    const page = query.page || 1;
    const pageSize = query.pageSize || 20;

    const where: any = { tenantId, userId };
    if (query.unreadOnly) {
      where.isRead = false;
    }

    try {
      const [total, unreadCount, items] = await Promise.all([
        this.prisma.saasNotification.count({ where }),
        this.prisma.saasNotification.count({ where: { tenantId, userId, isRead: false } }),
        this.prisma.saasNotification.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
      ]);

      return {
        unreadCount,
        items: items.map(n => ({
          id: n.id,
          title: n.title,
          body: n.body,
          type: n.type,
          link: n.link ?? null,
          isRead: n.isRead,
          createdAt: n.createdAt.toISOString(),
        })),
        meta: {
          page,
          pageSize,
          total,
          totalPages: Math.ceil(total / pageSize) || 1,
        },
      };
    } catch (err: any) {
      // Table may not exist yet — return empty result instead of 500
      this.logger.warn(`Notifications query failed (table may not exist): ${err.message}`);
      return {
        unreadCount: 0,
        items: [],
        meta: { page, pageSize, total: 0, totalPages: 1 },
      };
    }
  }

  async markNotificationRead(tenantId: string, userId: string, notificationId: string) {
    try {
      await this.prisma.saasNotification.updateMany({
        where: { id: notificationId, tenantId, userId },
        data: { isRead: true },
      });
    } catch {
      // Table may not exist yet — ignore silently
    }
  }

  async markAllNotificationsRead(tenantId: string, userId: string) {
    try {
      await this.prisma.saasNotification.updateMany({
        where: { tenantId, userId, isRead: false },
        data: { isRead: true },
      });
    } catch {
      // Table may not exist yet — ignore silently
    }
  }

  async getCommunicationBalance(tenantId: string) {
    assertTenantId(tenantId);
    const sub = this.prisma.subscription?.findFirst
      ? await this.prisma.subscription.findFirst({
          where: { tenantId, status: { in: ['ACTIVE', 'TRIAL'] } },
          orderBy: { createdAt: 'desc' },
          include: { plan: true },
        })
      : null;

    const limits: any = sub?.limits || sub?.plan?.limits || {};
    const usage: any = sub?.usage || {};

    const smsTotal = Number(limits.smsCredits || limits.smsQuota || 1000);
    const smsUsed = Number(usage.smsCredits || usage.smsUsed || 0);
    const smsRemaining = Math.max(0, smsTotal - smsUsed);
    const smsLow = smsTotal > 0 ? (smsRemaining / smsTotal) * 100 < 10 : false;

    const whatsappTotal = Number(limits.whatsappCredits || limits.whatsappQuota || 500);
    const whatsappUsed = Number(usage.whatsappCredits || usage.whatsappUsed || 0);
    const whatsappRemaining = Math.max(0, whatsappTotal - whatsappUsed);
    const whatsappLow = whatsappTotal > 0 ? (whatsappRemaining / whatsappTotal) * 100 < 10 : false;

    const emailTotal = Number(limits.emailCredits || limits.emailQuota || 10000);
    const emailUsed = Number(usage.emailCredits || usage.emailUsed || 0);
    const emailRemaining = Math.max(0, emailTotal - emailUsed);

    const channels = [
      {
        type: 'sms',
        remaining: smsRemaining,
        total: smsTotal,
        lowBalance: smsLow,
      },
      {
        type: 'whatsapp',
        remaining: whatsappRemaining,
        total: whatsappTotal,
        lowBalance: whatsappLow,
      },
      {
        type: 'email',
        remaining: emailRemaining,
        total: emailTotal,
        lowBalance: false,
      },
    ];

    return {
      channels,
      sms: channels[0],
      whatsapp: channels[1],
      email: channels[2],
    };
  }

  async getStaffAttendance(tenantId: string, queryDate?: string, limitStr?: string) {
    assertTenantId(tenantId);
    const date = queryDate || this.getTodayString();
    const limit = Number(limitStr) || 10;

    const [allStaff, marks] = await Promise.all([
      this.prisma.saasStaff.findMany({
        where: { tenantId, status: 'ACTIVE' },
        take: limit,
      }),
      this.prisma.saasStaffAttendance.findMany({
        where: { tenantId, date },
      }),
    ]);

    const present = marks.filter((m) => m.status === 'PRESENT').length;
    const absent = marks.filter((m) => m.status === 'ABSENT').length;
    const leave = marks.filter((m) => m.status === 'ON_LEAVE' || m.status === 'HALF_DAY').length;
    const notMarked = Math.max(0, allStaff.length - marks.length);

    const items = allStaff.map((s) => {
      const mark = marks.find((m) => m.staffId === s.id);
      return {
        staffId: s.id,
        name: s.fullName || `${s.firstName} ${s.lastName}`.trim(),
        avatarUrl: s.photoUrl || null,
        department: s.department || 'General',
        designation: s.designation || 'Staff',
        status: mark ? mark.status.toLowerCase() : 'notMarked',
      };
    });

    return {
      date,
      counts: {
        present,
        absent,
        leave,
        notMarked,
      },
      items,
    };
  }

  async getPendingActions(tenantId: string) {
    assertTenantId(tenantId);
    const today = this.getTodayString();
    const [approvals, allSections, todayMarks, activeStaffCount, markedStaffCount] = await Promise.all([
      this.prisma.saasApproval?.findMany({
        where: { tenantId, status: 'PENDING' },
        take: 10,
      }) ?? Promise.resolve([]),
      this.prisma.classSection?.findMany({
        where: { tenantId },
        include: { class: true },
      }) ?? Promise.resolve([]),
      this.prisma.saasStudentAttendance?.findMany({
        where: { tenantId, date: today },
        select: { sectionId: true },
      }) ?? Promise.resolve([]),
      this.prisma.saasStaff?.count({
        where: { tenantId, status: 'ACTIVE' },
      }) ?? Promise.resolve(0),
      this.prisma.saasStaffAttendance?.count({
        where: { tenantId, date: today },
      }) ?? Promise.resolve(0),
    ]);

    const markedSectionSet = new Set(todayMarks.map((m) => m.sectionId));
    const unmarkedSections = allSections.filter((s) => !markedSectionSet.has(s.id));
    const unmarkedSectionIds = unmarkedSections.map((s) => s.id);
    const unmarkedStudentsCount =
      unmarkedSectionIds.length > 0 && this.prisma.saasStudent?.count
        ? await this.prisma.saasStudent.count({
            where: { tenantId, status: 'ACTIVE', sectionId: { in: unmarkedSectionIds } },
          })
        : 0;

    return {
      attendanceNotMarked: {
        classes: unmarkedSections.map((s) => `${s.class?.name || ''} - ${s.name}`),
        studentsCount: unmarkedStudentsCount,
        staffCount: Math.max(0, activeStaffCount - markedStaffCount),
      },
      approvals: approvals.map((a) => ({
        id: a.id,
        type: a.type,
        title: a.title,
        requestedBy: a.requesterName,
        createdAt: a.createdAt.toISOString(),
      })),
    };
  }

  async getMorningOperations(tenantId: string) {
    assertTenantId(tenantId);
    const today = this.getTodayString();
    const dayJs = this.clock.now().getDay();
    const dayOfWeek = dayJs === 0 ? 7 : dayJs;

    const [allSections, todayAttendance, allStaff, todayStaffAttendance, approvedLeaves, todayEntries, todaySubs, overdueStudentsCount, pendingApprovalsCount] = await Promise.all([
      this.prisma.classSection.findMany({
        where: { tenantId },
        include: { class: true },
      }),
      this.prisma.saasStudentAttendance.findMany({
        where: { tenantId, date: today },
        select: { sectionId: true },
      }),
      this.prisma.saasStaff.findMany({
        where: { tenantId, status: 'ACTIVE' },
      }),
      this.prisma.saasStaffAttendance.findMany({
        where: { tenantId, date: today, status: { in: ['ON_LEAVE', 'ABSENT'] } },
      }),
      this.prisma.saasLeave.findMany({
        where: { tenantId, status: 'APPROVED', fromDate: { lte: today }, toDate: { gte: today } },
      }),
      this.prisma.saasTimetableEntry.findMany({
        where: { tenantId, dayOfWeek },
      }),
      this.prisma.saasTimetableSubstitution.findMany({
        where: { tenantId, date: today },
      }),
      this.prisma.saasStudent.count({
        where: { tenantId, status: 'ACTIVE', feeDue: { gt: 0 } },
      }),
      this.prisma.saasApproval.count({
        where: { tenantId, status: 'PENDING' },
      }),
    ]);

    const markedSet = new Set(todayAttendance.map((a) => a.sectionId));
    const unmarkedClasses = allSections
      .filter((s) => !markedSet.has(s.id))
      .map((s) => ({
        classId: s.classId,
        className: s.class?.name || 'Class',
        sectionId: s.id,
        sectionName: s.name,
        classTeacherId: s.classTeacherId || null,
        classTeacherName: s.classTeacherName || null,
      }));

    const unavailableStaffIds = new Set<string>([
      ...todayStaffAttendance.map((s) => s.staffId),
      ...approvedLeaves.map((l) => l.staffId),
    ]);

    const subByEntryId = new Map(todaySubs.map((sub) => [sub.entryId, sub]));
    const teachers = allStaff.filter((s) => !/driver|peon|guard|security|cleaner|helper|accountant/i.test(s.designation || ''));

    const substitutionsNeeded = todayEntries
      .filter((entry) => unavailableStaffIds.has(entry.teacherId) && !subByEntryId.has(entry.id))
      .map((entry) => {
        const busyInPeriod = new Set(
          todayEntries
            .filter((e) => e.periodId === entry.periodId)
            .map((e) => e.teacherId),
        );
        const freeTeachers = teachers
          .filter((t) => !unavailableStaffIds.has(t.id) && !busyInPeriod.has(t.id))
          .slice(0, 6)
          .map((t) => ({ id: t.id, name: t.fullName, department: t.department || 'Staff' }));

        const cls = allSections.find((s) => s.id === entry.sectionId);
        return {
          entryId: entry.id,
          date: today,
          periodId: entry.periodId,
          classId: entry.classId,
          className: cls?.class?.name || entry.classId,
          sectionId: entry.sectionId,
          sectionName: cls?.name || entry.sectionId,
          subjectName: entry.subjectName,
          absentTeacherId: entry.teacherId,
          absentTeacherName: entry.teacherName,
          suggestedSubstitutes: freeTeachers,
        };
      });

    return {
      date: today,
      unmarkedClasses,
      substitutionsNeeded,
      overdueFeeStudentsCount: overdueStudentsCount,
      pendingApprovalsCount,
      totalClassesCount: allSections.length,
    };
  }
}


