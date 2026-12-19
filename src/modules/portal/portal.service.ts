import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { Clock } from '../../common/clock';
import { IdGenerator } from '../../common/id.generator';
import { DomainError } from '../../common/domain.error';
import { assertLinkedStudentAccess, assertTenantId } from '../../common/tenant-guard.util';
import { dispatchInAppNotifications, resolveStaffUserIds } from '../../common/notification.util';
import { syncStudentLeaveApproval } from '../../common/student-leave.util';
import { DEFAULT_PERIODS } from '../timetable/timetable.service';
import {
  PortalLeaveApplyDto,
  PortalAttendanceQueryDto,
  PortalCalendarQueryDto,
  PortalResultsQueryDto,
} from './dto/portal.dto';

const PORTAL_VISIBLE_AUDIENCES = new Set([
  'ALL',
  'PARENTS',
  'PARENT',
  'STUDENTS',
  'STUDENT',
  'CLASS',
  'SECTION',
]);

@Injectable()
export class PortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly idGen: IdGenerator,
  ) { }

  async assertStudentAccess(
    tenantId: string,
    actor: { userId?: string; roleKey?: string } | undefined,
    studentId: string,
  ) {
    return assertLinkedStudentAccess(this.prisma, tenantId, actor, studentId);
  }

  private getTodayString(): string {
    return this.clock.now().toISOString().split('T')[0];
  }

  private getCurrentMonthString(): string {
    return this.clock.now().toISOString().substring(0, 7);
  }

  private getMonthDateBounds(month: string): {
    monthStart: string;
    monthEnd: string;
    days: string[];
  } {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new DomainError('VALIDATION_ERROR', 'month must be YYYY-MM');
    }
    const [yearStr, monStr] = month.split('-');
    const yearNum = Number(yearStr);
    const monNum = Number(monStr);
    const lastDay = new Date(Date.UTC(yearNum, monNum, 0)).getUTCDate();
    const pad = (n: number) => String(n).padStart(2, '0');
    const monthStart = `${month}-01`;
    const monthEnd = `${month}-${pad(lastDay)}`;
    const days: string[] = [];
    for (let d = 1; d <= lastDay; d++) {
      days.push(`${month}-${pad(d)}`);
    }
    return { monthStart, monthEnd, days };
  }

  private isPortalVisibleCalendarEvent(evt: any): boolean {
    const aud = String(evt?.audience || 'ALL').trim().toUpperCase();
    return PORTAL_VISIBLE_AUDIENCES.has(aud);
  }

  private isCalendarHoliday(evt: any): boolean {
    return Boolean(evt?.isHoliday) || String(evt?.type || '').trim().toUpperCase() === 'HOLIDAY';
  }

  private formatCalendarEvent(e: any) {
    const isHoliday = this.isCalendarHoliday(e);
    return {
      id: e.id,
      title: e.title,
      type: e.type || (isHoliday ? 'HOLIDAY' : 'EVENT'),
      startDate: e.startDate,
      endDate: e.endDate || e.startDate,
      allDay: Boolean(e.allDay ?? true),
      startTime: e.startTime || null,
      endTime: e.endTime || null,
      description: e.description || '',
      audience: e.audience || 'ALL',
      isHoliday,
      color: e.color || (isHoliday ? '#EF4444' : '#6366F1'),
    };
  }

  private extractMonthHolidays(
    events: any[],
    tenantId: string,
    days: string[],
  ): { holidayDates: string[]; holidays: Record<string, string> } {
    const holidays: Record<string, string> = {};
    for (const evt of events || []) {
      if (evt?.tenantId && evt.tenantId !== tenantId) continue;
      if (!this.isPortalVisibleCalendarEvent(evt)) continue;
      if (!this.isCalendarHoliday(evt)) continue;
      const start = String(evt?.startDate || '').trim();
      const end = String(evt?.endDate || start).trim();
      if (!start) continue;
      const title = String(evt?.title || 'Holiday').trim() || 'Holiday';
      for (const d of days) {
        if (d >= start && d <= end && !holidays[d]) {
          holidays[d] = title;
        }
      }
    }
    return {
      holidayDates: Object.keys(holidays).sort(),
      holidays,
    };
  }

  private formatStudentAddress(address: unknown, custom: Record<string, any>): string {
    const raw = address ?? custom.permanentAddress ?? custom.address ?? null;
    if (typeof raw === 'string') {
      return raw.trim();
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const obj = raw as Record<string, any>;
      return [
        obj.line1,
        obj.line2,
        obj.street,
        obj.area,
        obj.city,
        obj.state,
        obj.pincode || obj.postalCode || obj.zip,
        obj.country,
      ]
        .map((v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : ''))
        .filter(Boolean)
        .join(', ');
    }
    return '';
  }

  private extractGuardians(
    rawGuardians: unknown,
    custom: Record<string, any>,
  ): Array<{ name: string; relation: string; phone: string; email: string }> {
    const list = Array.isArray(rawGuardians)
      ? rawGuardians
        .filter((g: any) => g && typeof g === 'object')
        .map((g: any) => ({
          name: String(g.name || '').trim(),
          relation: String(g.relation || 'GUARDIAN').trim(),
          phone: String(g.phone || '').trim(),
          email: String(g.email || '').trim(),
        }))
        .filter((g) => Boolean(g.name || g.phone || g.email))
      : [];

    if (list.length === 0) {
      if (custom.father && typeof custom.father === 'object') {
        const f = custom.father as Record<string, any>;
        if (f.name || f.phone || f.email) {
          list.push({
            name: String(f.name || '').trim(),
            relation: 'FATHER',
            phone: String(f.phone || '').trim(),
            email: String(f.email || '').trim(),
          });
        }
      }
      if (custom.mother && typeof custom.mother === 'object') {
        const m = custom.mother as Record<string, any>;
        if (m.name || m.phone || m.email) {
          list.push({
            name: String(m.name || '').trim(),
            relation: 'MOTHER',
            phone: String(m.phone || '').trim(),
            email: String(m.email || '').trim(),
          });
        }
      }
    }

    return list;
  }

  private extractEmergencyContact(
    custom: Record<string, any>,
    rawGuardians: unknown,
    mappedGuardians: Array<{ name: string; relation: string; phone: string; email: string }>,
  ): string {
    if (typeof custom.emergencyContact === 'string' && custom.emergencyContact.trim()) {
      return custom.emergencyContact.trim();
    }
    if (custom.emergencyContact && typeof custom.emergencyContact === 'object' && !Array.isArray(custom.emergencyContact)) {
      const ec = custom.emergencyContact as Record<string, any>;
      const formatted = [ec.name, ec.phone]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
        .join(' • ');
      if (formatted) return formatted;
    }

    const medical = custom.medical && typeof custom.medical === 'object' ? (custom.medical as Record<string, any>) : {};
    const medEmergency = [medical.emergencyContactName, medical.emergencyContactPhone]
      .map((v) => String(v || '').trim())
      .filter(Boolean)
      .join(' • ');
    if (medEmergency) return medEmergency;

    if (typeof custom.emergencyPhone === 'string' && custom.emergencyPhone.trim()) {
      return custom.emergencyPhone.trim();
    }

    const rawList = Array.isArray(rawGuardians) ? rawGuardians : [];
    const primaryRaw = rawList.find((g: any) => g?.isPrimary && g?.phone) || rawList.find((g: any) => g?.phone);
    if (primaryRaw?.phone) {
      return String(primaryRaw.phone).trim();
    }
    const firstMapped = mappedGuardians.find((g) => Boolean(g.phone));
    return firstMapped?.phone || '';
  }

  private extractMedicalNotes(custom: Record<string, any>): string {
    const parts: string[] = [];
    if (typeof custom.medicalNotes === 'string' && custom.medicalNotes.trim()) {
      parts.push(custom.medicalNotes.trim());
    }
    const m = custom.medical && typeof custom.medical === 'object' && !Array.isArray(custom.medical)
      ? (custom.medical as Record<string, any>)
      : null;
    if (m) {
      if (String(m.allergies || '').trim()) parts.push(`Allergies: ${String(m.allergies).trim()}`);
      if (String(m.chronicConditions || '').trim()) parts.push(`Conditions: ${String(m.chronicConditions).trim()}`);
      if (String(m.medications || '').trim()) parts.push(`Medications: ${String(m.medications).trim()}`);
      const doc = [m.doctorName, m.doctorPhone]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
        .join(' ');
      if (doc) parts.push(`Doctor: ${doc}`);
      if (m.heightCm != null && String(m.heightCm).trim()) {
        parts.push(`Height: ${String(m.heightCm).trim()} cm`);
      }
      if (m.weightKg != null && String(m.weightKg).trim()) {
        parts.push(`Weight: ${String(m.weightKg).trim()} kg`);
      }
    }
    return Array.from(new Set(parts)).join(' | ');
  }

  // ----------------------------------------------------
  // CHILDREN
  // ----------------------------------------------------

  private async resolveSectionTeacher(tenantId: string, sectionId?: string | null) {
    if (!sectionId || !this.prisma.classSection?.findFirst) return null;
    const sec = await this.prisma.classSection.findFirst({
      where: { id: sectionId, tenantId },
    }).catch(() => null);
    if (!sec?.classTeacherId || !this.prisma.saasStaff?.findFirst) return null;
    return this.prisma.saasStaff.findFirst({
      where: { id: sec.classTeacherId, tenantId },
    }).catch(() => null);
  }

  async getChildren(tenantId: string, parentUserId: string) {
    let linkedIds: string[] = [];
    let parentUser: any = null;
    if (this.prisma.user?.findUnique) {
      parentUser = await this.prisma.user.findUnique({ where: { id: parentUserId } }).catch(() => null);
      if (Array.isArray(parentUser?.linkedStudentIds) && parentUser.linkedStudentIds.length > 0) {
        linkedIds = parentUser.linkedStudentIds.map((id: any) => String(id));
      }
    }

    let students = await this.prisma.saasStudent.findMany({
      where: {
        tenantId,
        status: 'ACTIVE',
        ...(linkedIds.length > 0 ? { id: { in: linkedIds } } : {}),
      },
      take: 50,
    });

    // If a live parent user has no linkedStudentIds array, match via guardian email/phone instead of exposing all school students
    if (parentUser && linkedIds.length === 0 && String(parentUser.roleKey || '').toUpperCase() === 'PARENT') {
      const pEmail = String(parentUser.email || '').trim().toLowerCase();
      const pPhone = String(parentUser.phone || '').replace(/\D/g, '').slice(-10);
      students = students.filter((s) => {
        const gs = Array.isArray((s as any).guardians) ? ((s as any).guardians as any[]) : [];
        return gs.some((g) => {
          const ge = String(g?.email || '').trim().toLowerCase();
          const gp = String(g?.phone || '').replace(/\D/g, '').slice(-10);
          return (pEmail && ge && ge === pEmail) || (pPhone && gp && gp === pPhone);
        });
      });
    }

    const today = this.getTodayString();
    if (students.length === 0) {
      return { items: [] };
    }

    const studentIds = students.map((s) => s.id);
    const sectionIds = Array.from(
      new Set(students.map((s) => s.sectionId).filter((id): id is string => Boolean(id))),
    );
    const [sections, batchedAttRows] = await Promise.all([
      sectionIds.length > 0 && typeof this.prisma.classSection?.findMany === 'function'
        ? this.prisma.classSection
          .findMany({
            where: { tenantId, id: { in: sectionIds } },
          })
          .catch(() => [])
        : Promise.resolve([]),
      typeof this.prisma.saasStudentAttendance?.findMany === 'function'
        ? this.prisma.saasStudentAttendance
          .findMany({
            where: {
              tenantId,
              studentId: studentIds.length === 1 ? studentIds[0] : { in: studentIds },
            },
          })
          .catch(() => [])
        : Promise.resolve([]),
    ]);

    const attByStudent = new Map<string, any[]>();
    for (const att of batchedAttRows as any[]) {
      const arr = attByStudent.get(att.studentId);
      if (arr) arr.push(att);
      else attByStudent.set(att.studentId, [att]);
    }

    const teacherIds = Array.from(
      new Set(sections.map((sec: any) => sec.classTeacherId).filter((id): id is string => Boolean(id))),
    );
    const teachers =
      teacherIds.length > 0 && typeof this.prisma.saasStaff?.findMany === 'function'
        ? await this.prisma.saasStaff.findMany({
          where: { tenantId, id: { in: teacherIds } },
        }).catch(() => [])
        : [];
    const teacherById = new Map(teachers.map((t: any) => [t.id, t]));
    const sectionTeacherMap = new Map<string, any>();
    for (const sec of sections as any[]) {
      if (sec.classTeacherId && teacherById.has(sec.classTeacherId)) {
        sectionTeacherMap.set(sec.id, teacherById.get(sec.classTeacherId));
      }
    }

    const items = await Promise.all(students.map(async (s) => {
      const allAtt = attByStudent.get(s.id) || [];
      const teacher =
        s.sectionId && sectionTeacherMap.has(s.sectionId)
          ? sectionTeacherMap.get(s.sectionId)
          : sections.length === 0
            ? await this.resolveSectionTeacher(tenantId, s.sectionId)
            : null;
      const todayAtt = allAtt.find((a) => a.date === today) || null;

      const totalDays = allAtt.length;
      const presentDays = allAtt.filter((a) => a.status === 'PRESENT' || a.status === 'LATE').length;
      const absentDays = allAtt.filter((a) => a.status === 'ABSENT').length;
      const leaveDays = allAtt.filter((a) => a.status === 'HALF_DAY' || a.status === 'ON_LEAVE').length;
      const computedPct = totalDays > 0
        ? Number(((presentDays / totalDays) * 100).toFixed(1))
        : Number(s.attendancePercent || 0);

      const custom = (s as any).extendedProfile && typeof (s as any).extendedProfile === 'object' ? (s as any).extendedProfile : {};
      const todayStatus = todayAtt
        ? (todayAtt.status === 'ABSENT'
          ? 'Absent'
          : todayAtt.status === 'LATE'
            ? 'Late'
            : todayAtt.status === 'HALF_DAY'
              ? 'Half Day'
              : 'Present')
        : 'Not Marked';

      return {
        id: s.id,
        name: s.fullName,
        classId: s.classId,
        sectionId: s.sectionId,
        className: s.className,
        sectionName: s.sectionName,
        rollNo: s.rollNo || '',
        admissionNo: s.admissionNo,
        photoUrl: s.photoUrl ?? null,
        dob: s.dob || '',
        bloodGroup: s.bloodGroup || '',
        house: String(custom.house || ''),
        classTeacher: teacher?.fullName || String(custom.classTeacher || ''),
        teacherPhone: teacher?.phone || String(custom.teacherPhone || ''),
        busRoute: String(custom.busRoute || ''),
        busStatus: String(custom.busStatus || ''),
        checkInTime: String(custom.checkInTime || (todayAtt?.markedAt ? `Marked at ${todayAtt.markedAt.toISOString().slice(11, 16)}` : '')),
        todayStatus,
        attendancePct: computedPct,
        presentDays,
        totalDays,
        absentDays,
        leaveDays,
      };
    }));

    return { items };
  }

  // ----------------------------------------------------
  // OVERVIEW
  // ----------------------------------------------------

  async getOverview(tenantId: string, studentId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });

    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const today = this.getTodayString();
    assertTenantId(tenantId);
    const dayJs = this.clock.now().getDay();
    const dayOfWeek = dayJs === 0 ? 7 : dayJs;

    const [
      todayAtt,
      unpaidLines,
      publishedExams,
      periods,
      entries,
      generalNotices,
      classNotices,
    ] = await Promise.all([
      this.prisma.saasStudentAttendance.findFirst({
        where: { tenantId, studentId, date: today },
      }),
      this.prisma.saasStudentFeeLine.findMany({
        where: { tenantId, studentId, status: { not: 'PAID' } },
        orderBy: { dueDate: 'asc' },
      }),
      this.prisma.saasExam.findMany({
        where: { tenantId, status: 'PUBLISHED' },
        orderBy: { startDate: 'desc' },
        take: 5,
      }),
      this.prisma.saasPeriod?.findMany({ where: { tenantId }, orderBy: { order: 'asc' } }) ?? Promise.resolve([]),
      this.prisma.saasTimetableEntry?.findMany({
        where: { tenantId, classId: student.classId, sectionId: student.sectionId, dayOfWeek },
      }) ?? Promise.resolve([]),
      this.prisma.saasNotice.findMany({
        where: { tenantId, targetAudience: { in: ['ALL', 'STUDENTS', 'PARENTS'] } },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      student.classId
        ? this.prisma.saasNotice.findMany({
          where: { tenantId, targetAudience: 'CLASS' },
          orderBy: { createdAt: 'desc' },
          take: 25,
        })
        : Promise.resolve([]),
    ]);

    const nextDueDate = unpaidLines.length > 0 ? unpaidLines[0].dueDate : '';
    const nextDueAmount = unpaidLines.length > 0 ? Number(unpaidLines[0].amount) - Number(unpaidLines[0].paid) : 0;

    let latestResult: { examName: string; percentage: number } | null = null;
    if (publishedExams.length > 0) {
      if (typeof (this.prisma.saasExamMarks as any)?.findMany === 'function') {
        const examMarks = await (this.prisma.saasExamMarks as any).findMany({
          where: {
            tenantId,
            studentId,
            examId: { in: publishedExams.map((e) => e.id) },
            isAbsent: false,
          },
          orderBy: { createdAt: 'desc' },
        });
        const byExam = new Map<string, any>();
        for (const m of examMarks || []) {
          if (!byExam.has(m.examId)) byExam.set(m.examId, m);
        }
        for (const exam of publishedExams) {
          const hit = byExam.get(exam.id);
          if (hit) {
            latestResult = {
              examName: exam.name || 'Latest Exam',
              percentage: Number((hit as any).percentage ?? hit.marks ?? 0),
            };
            break;
          }
        }
      } else {
        const marksList = await Promise.all(
          publishedExams.map((exam) =>
            this.prisma.saasExamMarks.findFirst({
              where: { tenantId, studentId, examId: exam.id, isAbsent: false },
              orderBy: { createdAt: 'desc' },
            }),
          ),
        );
        const hitIdx = marksList.findIndex(Boolean);
        if (hitIdx !== -1) {
          const hit = marksList[hitIdx]!;
          latestResult = {
            examName: publishedExams[hitIdx].name || 'Latest Exam',
            percentage: Number((hit as any).percentage ?? hit.marks ?? 0),
          };
        }
      }
    }

    const periodMap = new Map((periods as any[]).map((p) => [p.id, p]));
    const timetableToday = (entries as any[]).map((e) => ({
      period: periodMap.get(e.periodId)?.name || e.periodId,
      subject: e.subjectName,
      teacher: e.teacherName,
    }));

    const noticeMap = new Map<string, any>();
    for (const n of generalNotices || []) {
      if (String((n as any).status || 'PUBLISHED').trim().toUpperCase() === 'DRAFT') continue;
      const aud = String(n.targetAudience || 'ALL').toUpperCase();
      if (['ALL', 'STUDENTS', 'PARENTS'].includes(aud)) {
        noticeMap.set(n.id, n);
      }
    }
    for (const n of classNotices || []) {
      if (String((n as any).status || 'PUBLISHED').trim().toUpperCase() === 'DRAFT') continue;
      const aud = String(n.targetAudience || '').toUpperCase();
      if (aud === 'CLASS') {
        const classIds = Array.isArray(n.targetClassIds) ? n.targetClassIds.map(String) : [];
        if (student.classId && classIds.includes(String(student.classId))) {
          noticeMap.set(n.id, n);
        }
      }
    }

    const noticesList = Array.from(noticeMap.values())
      .sort((a, b) => {
        const ta = new Date(a.publishedAt || a.createdAt || 0).getTime();
        const tb = new Date(b.publishedAt || b.createdAt || 0).getTime();
        return tb - ta;
      })
      .slice(0, 5);

    const notices = noticesList.map((n) => ({
      id: n.id,
      title: n.title,
      body: n.body,
      sentAt: n.publishedAt ? n.publishedAt.toISOString() : n.createdAt.toISOString(),
    }));

    return {
      student: {
        id: student.id,
        name: student.fullName,
        classId: student.classId,
        sectionId: student.sectionId,
        className: student.className,
        sectionName: student.sectionName,
      },
      attendance: {
        monthPercent: Number(student.attendancePercent || 0),
        todayStatus: todayAtt ? todayAtt.status : 'NOT_MARKED',
      },
      fees: {
        totalDue: Number(student.feeDue || 0),
        nextDueDate,
        nextDueAmount,
      },
      latestResult: latestResult || { examName: 'No published exam yet', percentage: 0 },
      timetableToday,
      notices,
    };
  }

  // ----------------------------------------------------
  // ATTENDANCE
  // ----------------------------------------------------

  async getAttendance(tenantId: string, studentId: string, query: PortalAttendanceQueryDto) {
    const safeTenantId = assertTenantId(tenantId);
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });

    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const month = query.month || this.getCurrentMonthString();
    const { monthStart, monthEnd, days } = this.getMonthDateBounds(month);

    const [records, calendarRows] = await Promise.all([
      this.prisma.saasStudentAttendance.findMany({
        where: {
          tenantId: safeTenantId,
          studentId,
          date: { startsWith: month },
        },
        orderBy: { date: 'asc' },
      }),
      typeof this.prisma.calendarEvent?.findMany === 'function'
        ? this.prisma.calendarEvent
          .findMany({
            where: {
              tenantId: safeTenantId,
              startDate: { lte: monthEnd },
              endDate: { gte: monthStart },
            },
            orderBy: { startDate: 'asc' },
            take: 200,
          })
          .catch(() => [])
        : Promise.resolve([]),
    ]);

    const marks: Record<string, string> = {};
    for (const rec of records) {
      marks[rec.date] = rec.status;
    }

    const totalMarked = records.length;
    const presentCount = records.filter((r) => r.status === 'PRESENT' || r.status === 'LATE' || r.status === 'HALF_DAY').length;
    const computedPercent =
      totalMarked > 0
        ? Math.round((presentCount / totalMarked) * 1000) / 10
        : Number(student.attendancePercent || 0);

    const { holidayDates, holidays } = this.extractMonthHolidays(
      calendarRows || [],
      safeTenantId,
      days,
    );

    return {
      month,
      marks,
      percent: computedPercent,
      holidayDates,
      holidays,
    };
  }

  async getCalendar(tenantId: string, query: Partial<PortalCalendarQueryDto> = {}) {
    const safeTenantId = assertTenantId(tenantId);
    const month = query.month || this.getCurrentMonthString();
    const daysCount = Math.min(180, Math.max(1, Number(query.days || 30)));
    const { monthStart, monthEnd, days } = this.getMonthDateBounds(month);

    const now = this.clock.now();
    const today = now.toISOString().split('T')[0];
    const maxUpcomingDate = new Date(now.getTime() + daysCount * 24 * 60 * 60 * 1000)
      .toISOString()
      .split('T')[0];

    const hasCalendar = typeof this.prisma.calendarEvent?.findMany === 'function';
    const [rawMonthEvents, rawUpcomingEvents] = await Promise.all([
      hasCalendar
        ? this.prisma.calendarEvent
          .findMany({
            where: {
              tenantId: safeTenantId,
              startDate: { lte: monthEnd },
              endDate: { gte: monthStart },
            },
            orderBy: { startDate: 'asc' },
            take: 200,
          })
          .catch(() => [])
        : Promise.resolve([]),
      hasCalendar
        ? this.prisma.calendarEvent
          .findMany({
            where: {
              tenantId: safeTenantId,
              startDate: { lte: maxUpcomingDate },
              endDate: { gte: today },
            },
            orderBy: { startDate: 'asc' },
            take: 200,
          })
          .catch(() => [])
        : Promise.resolve([]),
    ]);

    const filterAndSort = (rows: any[], rangeStart: string, rangeEnd: string) =>
      (rows || [])
        .filter((e: any) => {
          if (!e) return false;
          if (e.tenantId && e.tenantId !== safeTenantId) return false;
          if (!this.isPortalVisibleCalendarEvent(e)) return false;
          const start = String(e.startDate || '').trim();
          const end = String(e.endDate || start).trim();
          return Boolean(start && start <= rangeEnd && end >= rangeStart);
        })
        .sort((a: any, b: any) => {
          const cmpStart = String(a.startDate || '').localeCompare(String(b.startDate || ''));
          if (cmpStart !== 0) return cmpStart;
          const cmpEnd = String(a.endDate || '').localeCompare(String(b.endDate || ''));
          if (cmpEnd !== 0) return cmpEnd;
          return String(a.title || '').localeCompare(String(b.title || ''));
        });

    const monthEvents = filterAndSort(rawMonthEvents || [], monthStart, monthEnd);
    const upcomingEvents = filterAndSort(rawUpcomingEvents || [], today, maxUpcomingDate);
    const { holidayDates } = this.extractMonthHolidays(monthEvents, safeTenantId, days);

    return {
      month,
      holidays: holidayDates,
      events: monthEvents.map((e) => this.formatCalendarEvent(e)),
      upcoming: upcomingEvents.map((e) => this.formatCalendarEvent(e)),
    };
  }

  // ----------------------------------------------------
  // FEES
  // ----------------------------------------------------

  async getFees(tenantId: string, studentId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });

    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const lines = await this.prisma.saasStudentFeeLine.findMany({
      where: { tenantId, studentId },
      orderBy: { dueDate: 'asc' },
    });

    const payments = await this.prisma.saasFeePayment.findMany({
      where: { tenantId, studentId },
      orderBy: { paidAt: 'desc' },
    });

    const mappedLines = lines.map(l => ({
      id: l.id,
      title: l.categoryName,
      category: l.categoryName,
      amount: Number(l.amount),
      paidAmount: Number(l.paid),
      balance: Number(l.amount) - Number(l.paid),
      dueDate: l.dueDate,
      status: l.status,
    }));

    const mappedPayments = payments.map(p => ({
      id: p.id,
      receiptNo: p.receiptNo,
      amount: Number(p.amount),
      paymentMode: p.mode,
      paymentDate: p.paidAt.toISOString().split('T')[0],
      referenceNo: p.reference ?? '',
      status: p.status,
    }));

    return {
      totalDue: Number(student.feeDue || 0),
      lines: mappedLines,
      payments: mappedPayments,
    };
  }

  // ----------------------------------------------------
  // RESULTS
  // ----------------------------------------------------

  async getResults(tenantId: string, studentId: string, query?: PortalResultsQueryDto) {
    const safeTenantId = assertTenantId(tenantId);
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });

    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const publishedExams = await this.prisma.saasExam.findMany({
      where: { tenantId: safeTenantId, status: 'PUBLISHED' },
      orderBy: { startDate: 'desc' },
    });

    if (query?.examId && !publishedExams.some((e) => e.id === query.examId)) {
      throw new DomainError('NOT_FOUND', 'Published exam results not found');
    }

    const examMarksPairs: Array<{ exam: any; marks: any }> = [];
    if (publishedExams.length > 0) {
      if (typeof (this.prisma.saasExamMarks as any)?.findMany === 'function') {
        const allStudentMarks = await (this.prisma.saasExamMarks as any).findMany({
          where: {
            tenantId: safeTenantId,
            studentId,
            examId: { in: publishedExams.map((e) => e.id) },
          },
        });
        const markByExam = new Map<string, any>();
        for (const m of allStudentMarks || []) {
          if (!markByExam.has(m.examId)) {
            markByExam.set(m.examId, m);
          }
        }
        for (const exam of publishedExams) {
          examMarksPairs.push({ exam, marks: markByExam.get(exam.id) || null });
        }
      } else {
        const fetched = await Promise.all(
          publishedExams.map(async (exam) => ({
            exam,
            marks: await this.prisma.saasExamMarks.findFirst({
              where: { tenantId: safeTenantId, studentId, examId: exam.id },
            }),
          })),
        );
        examMarksPairs.push(...fetched);
      }
    }

    const items = examMarksPairs
      .filter((pair) => Boolean(pair.marks))
      .map(({ exam, marks }) => ({
        examId: exam.id,
        examName: exam.name,
        percentage: Number((marks as any).percentage ?? marks!.marks ?? 0),
        grade: marks!.grade || '',
        publishedAt: exam.updatedAt.toISOString(),
      }));

    let reportCard: any = null;
    const examsWithMarks = new Set(items.map((i) => i.examId));
    const targetExam = query?.examId
      ? publishedExams.find((e) => e.id === query.examId)
      : publishedExams.find((e) => examsWithMarks.has(e.id)) || publishedExams[0];

    if (targetExam) {
      const [papers, allMarks] = await Promise.all([
        this.prisma.saasExamPaper?.findMany?.({
          where: { tenantId: safeTenantId, examId: targetExam.id, classId: student.classId },
        }) ?? Promise.resolve([]),
        this.prisma.saasExamMarks?.findMany?.({
          where: { tenantId: safeTenantId, examId: targetExam.id, studentId },
        }) ?? Promise.resolve([]),
      ]);

      const subjects: Array<{ name: string; marks: number; max: number; grade: string }> = [];
      let totalMarks = 0;
      let maxTotal = 0;

      for (const m of allMarks) {
        const paper = (papers as any[]).find((p) => p.subjectId === m.subjectId);
        const max = paper ? Number(paper.maxMarks || 100) : 100;
        const val = m.isAbsent ? 0 : Number(m.marks ?? 0);
        const pct = max > 0 ? (val / max) * 100 : 0;
        const grade = m.isAbsent ? 'AB' : (m.grade || (pct >= 91 ? 'A1' : pct >= 81 ? 'A2' : pct >= 71 ? 'B1' : pct >= 61 ? 'B2' : 'C1'));
        subjects.push({
          name: paper?.subjectName || m.subjectId,
          marks: val,
          max,
          grade,
        });
        totalMarks += val;
        maxTotal += max;
      }

      const overallPct = maxTotal > 0 ? Number(((totalMarks / maxTotal) * 100).toFixed(1)) : 0;
      const overallGrade = maxTotal === 0
        ? '--'
        : overallPct >= 91
          ? 'A1'
          : overallPct >= 81
            ? 'A2'
            : overallPct >= 71
              ? 'B1'
              : 'B2';

      const remarkRows = this.prisma.$queryRawUnsafe
        ? await this.prisma.$queryRawUnsafe<any[]>(
          `SELECT remark FROM saas_student_remarks WHERE tenant_id = $1 AND student_id = $2 LIMIT 1`,
          safeTenantId,
          studentId,
        ).catch(() => [])
        : [];

      reportCard = subjects.length > 0
        ? {
          examId: targetExam.id,
          examName: targetExam.name,
          overallPct,
          overallGrade,
          rank: '',
          teacherRemark: String(remarkRows?.[0]?.remark || ''),
          subjects,
        }
        : null;
    }

    return { items, reportCard };
  }

  // ----------------------------------------------------
  // LEAVE APPLY & LIST
  // ----------------------------------------------------

  async getLeaves(tenantId: string, studentId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const [leaves, teacher] = await Promise.all([
      this.prisma.saasStudentLeave.findMany({
        where: { tenantId, studentId },
        orderBy: { createdAt: 'desc' },
      }),
      this.resolveSectionTeacher(tenantId, student.sectionId),
    ]);

    const custom = (student as any).extendedProfile && typeof (student as any).extendedProfile === 'object' ? (student as any).extendedProfile : {};
    const classTeacher = teacher?.fullName || String(custom.classTeacher || '');

    return {
      items: leaves.map((l) => {
        const parts = String(l.reason || '').split(' | ');
        const category = parts.length > 1 ? parts[0] : 'Leave Request';
        const note = parts.length > 1 ? parts.slice(1).join(' | ') : l.reason;
        const statusKey = String(l.status || 'PENDING').toUpperCase();
        const statusLabel = statusKey === 'APPROVED' && classTeacher ? `Approved by ${classTeacher}` : statusKey;
        return {
          id: l.id,
          studentId: l.studentId,
          childName: student.fullName,
          fromDate: l.fromDate,
          toDate: l.toDate,
          dates: l.fromDate === l.toDate ? l.fromDate : `${l.fromDate} to ${l.toDate}`,
          category,
          note,
          status: statusLabel,
          statusKey,
          statusLabel,
          decisionNote: l.decisionNote || null,
          createdAt: l.createdAt ? l.createdAt.toISOString() : undefined,
        };
      }),
    };
  }

  async getProfile(tenantId: string, studentId: string) {
    const safeTenantId = assertTenantId(tenantId);
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }
    const teacher = await this.resolveSectionTeacher(safeTenantId, student.sectionId);
    const custom =
      (student as any).extendedProfile && typeof (student as any).extendedProfile === 'object'
        ? ((student as any).extendedProfile as Record<string, any>)
        : {};
    const guardians = this.extractGuardians((student as any).guardians, custom);
    const address = this.formatStudentAddress((student as any).address, custom);
    const emergencyContact = this.extractEmergencyContact(
      custom,
      (student as any).guardians,
      guardians,
    );
    const medicalNotes = this.extractMedicalNotes(custom);

    return {
      id: student.id,
      name: student.fullName,
      gender: String((student as any).gender || ''),
      className: student.className,
      sectionName: student.sectionName,
      rollNo: student.rollNo || '',
      admissionNo: student.admissionNo,
      dob: student.dob || '',
      bloodGroup: student.bloodGroup || '',
      house: String(custom.house || ''),
      busRoute: String(custom.busRoute || ''),
      photoUrl: (student as any).photoUrl ?? null,
      address,
      emergencyContact,
      medicalNotes,
      guardians,
      classTeacher: teacher?.fullName || String(custom.classTeacher || ''),
      teacherPhone: teacher?.phone || String(custom.teacherPhone || ''),
    };
  }

  async applyLeave(
    tenantId: string,
    studentId: string,
    parentUserId: string,
    dto: PortalLeaveApplyDto,
  ) {
    const safeTenantId = assertTenantId(tenantId);
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });

    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const leaveId = await this.idGen.nextId('SLE', safeTenantId);
    const fullReason = dto.category ? `${dto.category} | ${dto.reason}` : dto.reason;

    const leave = await this.prisma.saasStudentLeave.create({
      data: {
        id: leaveId,
        tenantId: safeTenantId,
        studentId,
        appliedBy: parentUserId,
        fromDate: dto.fromDate,
        toDate: dto.toDate,
        reason: fullReason,
        status: 'PENDING',
      },
    });

    // Create a pending approval record as well
    const approvalId = await this.idGen.nextId('APR', safeTenantId);
    await this.prisma.saasApproval.create({
      data: {
        id: approvalId,
        tenantId: safeTenantId,
        type: 'STUDENT_LEAVE',
        referenceId: leave.id,
        title: `Student leave request: ${student.fullName}`,
        description: `${dto.fromDate} to ${dto.toDate}: ${fullReason}`,
        requesterId: parentUserId,
        requesterName: 'Parent Guardian',
        status: 'PENDING',
      },
    });

    // Notify section Class Teacher if assigned
    const teacher = await this.resolveSectionTeacher(safeTenantId, student.sectionId);
    if (teacher?.id) {
      const teacherUserIds = await resolveStaffUserIds(
        this.prisma,
        safeTenantId,
        teacher.id,
        teacher,
      ).catch(() => []);
      const targets = teacherUserIds.filter((uid) => uid !== parentUserId);
      if (targets.length > 0) {
        const classLabel = student.className
          ? ` (${student.className}${student.sectionName ? `-${student.sectionName}` : ''})`
          : '';
        await dispatchInAppNotifications(this.prisma, this.idGen, safeTenantId, {
          userIds: targets,
          title: `Student Leave Request: ${student.fullName}`,
          body: `Leave requested for ${student.fullName}${classLabel} (${dto.fromDate} to ${dto.toDate}): ${dto.reason}`,
          type: 'LEAVE',
          link: '/leaves',
        }).catch(() => { });
      }
    }

    return {
      id: leave.id,
      status: leave.status,
    };
  }

  async cancelLeave(
    tenantId: string,
    studentId: string,
    leaveId: string,
    actorUserId: string,
  ) {
    const safeTenantId = assertTenantId(tenantId);
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const existing = await this.prisma.saasStudentLeave.findFirst({
      where: { id: leaveId, tenantId: safeTenantId, studentId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Student leave request not found');
    }

    if (String(existing.status || '').toUpperCase() !== 'PENDING') {
      throw new DomainError('CONFLICT', 'Only pending leave requests can be cancelled');
    }

    const updated = await this.prisma.saasStudentLeave.update({
      where: { id: leaveId },
      data: {
        status: 'CANCELLED',
        decidedBy: actorUserId,
        decidedAt: new Date(),
        decisionNote: 'Cancelled by parent/student',
      },
    });

    await syncStudentLeaveApproval(
      this.prisma,
      safeTenantId,
      existing,
      'CANCELLED',
      actorUserId,
      'Cancelled by parent/student',
    );

    return {
      id: updated.id,
      status: updated.status,
      statusKey: updated.status,
    };
  }

  // ----------------------------------------------------
  // SCOPED TIMETABLE, EXAMS & TEACHERS DIRECTORY
  // ----------------------------------------------------

  async getTimetable(tenantId: string, studentId: string) {
    const safeTenantId = assertTenantId(tenantId);
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const today = this.getTodayString();
    const dayJs = this.clock.now().getDay();
    const todayDow = dayJs === 0 ? 7 : dayJs;

    const [rawPeriods, rawEntries, todaySubs] = await Promise.all([
      typeof this.prisma.saasPeriod?.findMany === 'function'
        ? this.prisma.saasPeriod
          .findMany({ where: { tenantId: safeTenantId }, orderBy: { order: 'asc' } })
          .catch(() => [])
        : Promise.resolve([]),
      student.classId && student.sectionId && typeof this.prisma.saasTimetableEntry?.findMany === 'function'
        ? this.prisma.saasTimetableEntry
          .findMany({
            where: {
              tenantId: safeTenantId,
              classId: student.classId,
              sectionId: student.sectionId,
            },
            orderBy: [{ dayOfWeek: 'asc' }, { periodId: 'asc' }],
          })
          .catch(() => [])
        : Promise.resolve([]),
      typeof this.prisma.saasTimetableSubstitution?.findMany === 'function'
        ? this.prisma.saasTimetableSubstitution
          .findMany({ where: { tenantId: safeTenantId, date: today } })
          .catch(() => [])
        : Promise.resolve([]),
    ]);

    const periods =
      (rawPeriods || []).length > 0
        ? (rawPeriods as any[]).map((p) => ({
          id: p.id,
          name: p.name,
          startTime: p.startTime,
          endTime: p.endTime,
          isBreak: Boolean(p.isBreak),
          order: Number(p.order || 0),
        }))
        : DEFAULT_PERIODS;

    const workingDays: number[] =
      (rawPeriods || []).length > 0 && Array.isArray((rawPeriods as any[])[0]?.workingDays)
        ? (rawPeriods as any[])[0].workingDays
        : [1, 2, 3, 4, 5, 6];

    const periodMap = new Map(periods.map((p) => [p.id, p]));
    const subByEntryId = new Map<string, any>();
    const entryIdSet = new Set((rawEntries || []).map((e: any) => String(e.id)));
    const subTeacherIds: string[] = [];
    for (const sub of todaySubs || []) {
      if (!sub?.entryId || !entryIdSet.has(String(sub.entryId))) continue;
      subByEntryId.set(String(sub.entryId), sub);
      if (sub.substituteTeacherId) subTeacherIds.push(String(sub.substituteTeacherId));
    }

    const subStaffRows =
      subTeacherIds.length > 0 && typeof this.prisma.saasStaff?.findMany === 'function'
        ? await this.prisma.saasStaff
          .findMany({
            where: { tenantId: safeTenantId, id: { in: Array.from(new Set(subTeacherIds)) } },
            select: { id: true, fullName: true },
          })
          .catch(() => [])
        : [];
    const subStaffMap = new Map((subStaffRows || []).map((s: any) => [String(s.id), String(s.fullName || '')]));

    const entries = (rawEntries || []).map((e: any) => {
      const period = periodMap.get(e.periodId);
      const sub = e.dayOfWeek === todayDow ? subByEntryId.get(String(e.id)) : undefined;
      return {
        id: e.id,
        classId: e.classId,
        sectionId: e.sectionId,
        dayOfWeek: e.dayOfWeek,
        periodId: e.periodId,
        periodName: period?.name || e.periodId,
        startTime: period?.startTime || null,
        endTime: period?.endTime || null,
        subjectId: e.subjectId,
        subjectName: e.subjectName,
        teacherId: e.teacherId,
        teacherName: e.teacherName,
        room: e.room || null,
        isSubstitutedToday: Boolean(sub),
        substituteTeacherId: sub?.substituteTeacherId || null,
        substituteTeacherName: sub?.substituteTeacherId
          ? subStaffMap.get(String(sub.substituteTeacherId)) || null
          : null,
        substitutionReason: sub?.reason || null,
      };
    });

    return {
      classId: student.classId,
      sectionId: student.sectionId,
      className: student.className,
      sectionName: student.sectionName,
      workingDays,
      periods,
      entries,
    };
  }

  async getExams(tenantId: string, studentId: string) {
    const safeTenantId = assertTenantId(tenantId);
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const [allExams, classPapers] = await Promise.all([
      typeof this.prisma.saasExam?.findMany === 'function'
        ? this.prisma.saasExam
          .findMany({ where: { tenantId: safeTenantId }, orderBy: { startDate: 'asc' } })
          .catch(() => [])
        : Promise.resolve([]),
      student.classId && typeof this.prisma.saasExamPaper?.findMany === 'function'
        ? this.prisma.saasExamPaper
          .findMany({
            where: { tenantId: safeTenantId, classId: student.classId },
            orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
          })
          .catch(() => [])
        : Promise.resolve([]),
    ]);

    const papersByExam = new Map<string, any[]>();
    for (const p of classPapers || []) {
      if (!p?.examId) continue;
      if (student.classId && p.classId && String(p.classId) !== String(student.classId)) continue;
      const arr = papersByExam.get(String(p.examId)) || [];
      arr.push(p);
      papersByExam.set(String(p.examId), arr);
    }

    const visibleExams = (allExams || []).filter((e: any) => {
      const st = String(e.status || '').toUpperCase();
      if (st === 'DRAFT' || st === 'CANCELLED') return false;
      const classIds = Array.isArray(e.classIds) ? e.classIds.map(String) : [];
      const matchesClass = Boolean(student.classId && classIds.includes(String(student.classId)));
      const hasPapers = papersByExam.has(String(e.id));
      return matchesClass || hasPapers;
    });

    const items = visibleExams.map((e: any) => {
      const papers = (papersByExam.get(String(e.id)) || []).map((p: any) => ({
        paperId: p.id,
        subjectId: p.subjectId,
        subjectName: p.subjectName,
        date: p.date,
        startTime: p.startTime,
        endTime: p.endTime,
        maxMarks: Number(p.maxMarks),
        passMarks: Number(p.passMarks),
        room: p.room || null,
      }));
      return {
        examId: e.id,
        examName: e.name,
        type: e.type,
        startDate: e.startDate,
        endDate: e.endDate,
        status: e.isPublished ? 'PUBLISHED' : e.status,
        papers,
      };
    });

    return { items };
  }

  async getTeachers(tenantId: string, studentId: string) {
    const safeTenantId = assertTenantId(tenantId);
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const [section, ttEntries, ssmRows, allStaff, allUsers, allSubjects] = await Promise.all([
      student.sectionId && typeof this.prisma.classSection?.findFirst === 'function'
        ? this.prisma.classSection
          .findFirst({ where: { id: student.sectionId, tenantId: safeTenantId } })
          .catch(() => null)
        : Promise.resolve(null),
      student.sectionId && typeof this.prisma.saasTimetableEntry?.findMany === 'function'
        ? this.prisma.saasTimetableEntry
          .findMany({
            where: {
              tenantId: safeTenantId,
              ...(student.classId ? { classId: student.classId } : {}),
              sectionId: student.sectionId,
            },
          })
          .catch(() => [])
        : Promise.resolve([]),
      student.sectionId && typeof this.prisma.$queryRawUnsafe === 'function'
        ? this.prisma
          .$queryRawUnsafe<any[]>(
            `SELECT m.teacher_id AS "teacherId", m.subject_id AS "subjectId", s.name AS "subjectName"
               FROM saas_section_subject_mappings m
               LEFT JOIN school_subjects s ON s.id = m.subject_id AND s.tenant_id = m.tenant_id
               WHERE m.tenant_id = $1 AND m.section_id = $2 AND m.teacher_id IS NOT NULL`,
            safeTenantId,
            student.sectionId,
          )
          .catch(() => [])
        : Promise.resolve([]),
      typeof this.prisma.saasStaff?.findMany === 'function'
        ? this.prisma.saasStaff
          .findMany({ where: { tenantId: safeTenantId } })
          .catch(() => [])
        : Promise.resolve([]),
      typeof this.prisma.user?.findMany === 'function'
        ? this.prisma.user
          .findMany({
            where: { tenantId: safeTenantId },
            select: {
              id: true,
              tenantId: true,
              roleKey: true,
              status: true,
              email: true,
              phone: true,
              linkedStaffId: true,
            },
          })
          .catch(() => [])
        : Promise.resolve([]),
      typeof this.prisma.schoolSubject?.findMany === 'function'
        ? this.prisma.schoolSubject
          .findMany({ where: { tenantId: safeTenantId }, select: { id: true, name: true } })
          .catch(() => [])
        : Promise.resolve([]),
    ]);

    const subjectNameById = new Map<string, string>(
      (allSubjects || []).map((s: any) => [String(s.id), String(s.name || s.id)]),
    );

    const teacherMeta = new Map<string, { isClassTeacher: boolean; subjects: Set<string> }>();
    const ensureEntry = (staffId: string) => {
      const existing = teacherMeta.get(staffId);
      if (existing) return existing;
      const created = { isClassTeacher: false, subjects: new Set<string>() };
      teacherMeta.set(staffId, created);
      return created;
    };

    if (section?.classTeacherId) {
      ensureEntry(String(section.classTeacherId)).isClassTeacher = true;
    }

    for (const tt of ttEntries || []) {
      if (!tt?.teacherId) continue;
      if (student.sectionId && tt.sectionId && String(tt.sectionId) !== String(student.sectionId)) continue;
      const meta = ensureEntry(String(tt.teacherId));
      const subjName = tt.subjectName || subjectNameById.get(String(tt.subjectId || ''));
      if (subjName) meta.subjects.add(String(subjName));
    }

    for (const ssm of ssmRows || []) {
      if (!ssm?.teacherId) continue;
      const meta = ensureEntry(String(ssm.teacherId));
      const subjName = ssm.subjectName || subjectNameById.get(String(ssm.subjectId || ''));
      if (subjName) meta.subjects.add(String(subjName));
    }

    for (const st of allStaff || []) {
      if (!st?.id) continue;
      if (st.tenantId && st.tenantId !== safeTenantId) continue;
      const assignments = Array.isArray(st.assignments) ? st.assignments : [];
      for (const a of assignments) {
        if (typeof a === 'string') {
          if (a === student.sectionId || (student.classId && a === student.classId)) {
            ensureEntry(String(st.id));
          }
        } else if (a && typeof a === 'object' && !Array.isArray(a)) {
          const obj = a as Record<string, any>;
          const sid = obj.sectionId ? String(obj.sectionId) : '';
          const cid = obj.classId ? String(obj.classId) : '';
          const matchesSection = sid
            ? sid === String(student.sectionId)
            : Boolean(student.classId && cid === String(student.classId));
          if (matchesSection) {
            const meta = ensureEntry(String(st.id));
            if (obj.isClassTeacher) meta.isClassTeacher = true;
            const subjName = obj.subjectName || subjectNameById.get(String(obj.subjectId || ''));
            if (subjName) meta.subjects.add(String(subjName));
          }
        }
      }
    }

    const portalRoles = new Set(['PARENT', 'STUDENT']);
    const activeUsersById = new Map<string, any>();
    const activeUsersByStaffId = new Map<string, any[]>();
    const nonPortalByEmail = new Map<string, any>();
    const nonPortalByPhone = new Map<string, any>();

    for (const u of allUsers || []) {
      if (!u?.id) continue;
      if (u.tenantId && u.tenantId !== safeTenantId) continue;
      const uStatus = String(u.status || 'ACTIVE').trim().toUpperCase();
      if (uStatus !== 'ACTIVE') continue;
      activeUsersById.set(String(u.id), u);
      if (u.linkedStaffId) {
        const list = activeUsersByStaffId.get(String(u.linkedStaffId)) || [];
        list.push(u);
        activeUsersByStaffId.set(String(u.linkedStaffId), list);
      }
      const roleKey = String(u.roleKey || '').trim().toUpperCase();
      if (!portalRoles.has(roleKey)) {
        const em = String(u.email || '').trim().toLowerCase();
        const ph = String(u.phone || '').replace(/\D/g, '').slice(-10);
        if (em && !nonPortalByEmail.has(em)) nonPortalByEmail.set(em, u);
        if (ph && !nonPortalByPhone.has(ph)) nonPortalByPhone.set(ph, u);
      }
    }

    const resolveStaffUserId = (st: any): string | null => {
      if (st.userId) {
        const u = activeUsersById.get(String(st.userId));
        if (u && !portalRoles.has(String(u.roleKey || '').toUpperCase())) return u.id;
        if (!allUsers?.length) return String(st.userId);
      }
      const linked = activeUsersByStaffId.get(String(st.id)) || [];
      const nonPortalLinked = linked.find((u) => !portalRoles.has(String(u.roleKey || '').toUpperCase()));
      if (nonPortalLinked) return nonPortalLinked.id;
      const em = String(st.email || '').trim().toLowerCase();
      if (em && nonPortalByEmail.has(em)) return nonPortalByEmail.get(em).id;
      const ph = String(st.phone || '').replace(/\D/g, '').slice(-10);
      if (ph && nonPortalByPhone.has(ph)) return nonPortalByPhone.get(ph).id;
      return null;
    };

    const staffById = new Map<string, any>();
    for (const st of allStaff || []) {
      if (!st?.id) continue;
      const stStatus = String(st.status || 'ACTIVE').trim().toUpperCase();
      if (stStatus !== 'ACTIVE') continue;
      staffById.set(String(st.id), st);
    }

    const items: Array<{
      staffId: string;
      userId: string | null;
      name: string;
      designation: string;
      subjects: string[];
      isClassTeacher: boolean;
    }> = [];

    for (const [staffId, meta] of teacherMeta.entries()) {
      const st = staffById.get(staffId);
      if (!st) continue;
      items.push({
        staffId: st.id,
        userId: resolveStaffUserId(st),
        name: st.fullName || `${st.firstName || ''} ${st.lastName || ''}`.trim() || 'Teacher',
        designation: st.designation || (meta.isClassTeacher ? 'Class Teacher' : 'Teacher'),
        subjects: Array.from(meta.subjects),
        isClassTeacher: meta.isClassTeacher,
      });
    }

    items.sort((a, b) => {
      if (a.isClassTeacher !== b.isClassTeacher) return a.isClassTeacher ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return { items };
  }
}
