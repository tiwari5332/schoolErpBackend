import { Injectable, Logger, Optional } from '@nestjs/common';
import crypto from 'crypto';
import { PrismaService } from '../../infra/db/prisma.service';
import { MailService } from '../../infra/mail/mail.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { assertTenantId } from '../../common/tenant-guard.util';
import {
  dispatchInAppNotificationBatch,
  dispatchInAppNotifications,
  NotificationBatchItem,
  resolveParentUserIdsByStudent,
  resolveSectionTeacherUserIds,
  resolveStaffUserIdsByStaff,
} from '../../common/notification.util';
import {
  DEFAULT_GEOFENCE_RADIUS_METERS,
  readCampusGeofenceConfig,
} from '../../common/geofence.util';
import {
  StudentAttendanceGetQueryDto,
  StudentAttendanceMarkDto,
  StudentAttendanceMarkInput,
  StudentAttendanceSummaryQueryDto,
  StudentAttendanceMonthlyQueryDto,
  StaffAttendanceGetQueryDto,
  StaffAttendanceMarkDto,
  StaffAttendanceMarkInput,
  StaffAttendanceCheckInDto,
  StaffAttendanceMonthlyQueryDto,
  LowAttendanceQueryDto,
  LowAttendanceQueryInput,
  LowAttendanceNotifyDto,
  LowAttendanceNotifyInput,
  NotifyParentsMode,
} from './dto/attendance.dto';

const ADMIN_ROLE_KEYS = new Set([
  'PLATFORM_OWNER',
  'SUPER_ADMIN',
  'ADMIN',
  'SCHOOL_ADMIN',
  'PRINCIPAL',
]);

@Injectable()
export class AttendanceService {
  private readonly logger = new Logger(AttendanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly idGen: IdGenerator,
    @Optional() private readonly mailService?: MailService,
  ) {}

  private getTodayString(): string {
    const d = this.clock.now();
    return d.toISOString().split('T')[0];
  }

  private getCurrentTimeString(): string {
    const d = this.clock.now();
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
  }

  private async resolveStaffForUser(tenantId: string, userId: string) {
    let staff = await this.prisma.saasStaff.findFirst({
      where: { tenantId, userId },
    });
    if (!staff && this.prisma.user) {
      let user: any = null;
      if (typeof this.prisma.user.findUnique === 'function') {
        const found = await this.prisma.user.findUnique({ where: { id: userId } }).catch(() => null);
        if (found && (!found.tenantId || found.tenantId === tenantId)) {
          user = found;
        }
      } else if (typeof this.prisma.user.findFirst === 'function') {
        user = await this.prisma.user.findFirst({ where: { id: userId, tenantId } }).catch(() => null);
      }
      if (user?.linkedStaffId) {
        staff = await this.prisma.saasStaff.findFirst({ where: { id: user.linkedStaffId, tenantId } });
      }
      if (!staff && user?.email) {
        staff = await this.prisma.saasStaff.findFirst({ where: { tenantId, email: user.email } });
      }
      if (!staff && user?.phone) {
        staff = await this.prisma.saasStaff.findFirst({ where: { tenantId, phone: user.phone } });
      }
    }
    return staff;
  }

  private buildMonthDays(month: string): string[] {
    const [yearStr, monthStr] = month.split('-');
    const year = parseInt(yearStr, 10);
    const mIndex = parseInt(monthStr, 10) - 1;
    const daysInMonth = new Date(year, mIndex + 1, 0).getDate();
    const days: string[] = [];
    for (let day = 1; day <= daysInMonth; day++) {
      days.push(`${month}-${String(day).padStart(2, '0')}`);
    }
    return days;
  }

  private async checkIsHoliday(tenantId: string, date: string): Promise<boolean> {
    if (typeof this.prisma.calendarEvent?.findMany === 'function') {
      const rows = await this.prisma.calendarEvent
        .findMany({
          where: {
            tenantId,
            startDate: { lte: date },
            endDate: { gte: date },
            OR: [{ type: 'HOLIDAY' }, { isHoliday: true }],
          },
          select: {
            id: true,
            tenantId: true,
            startDate: true,
            endDate: true,
            type: true,
            isHoliday: true,
          },
        })
        .catch(() => []);
      return (rows || []).some(
        (e: any) =>
          (!e.tenantId || e.tenantId === tenantId) &&
          (e.type === 'HOLIDAY' || Boolean(e.isHoliday)) &&
          (!e.startDate || e.startDate <= date) &&
          (!e.endDate || e.endDate >= date),
      );
    }

    if (typeof this.prisma.calendarEvent?.findFirst === 'function') {
      const holiday = await this.prisma.calendarEvent
        .findFirst({
          where: {
            tenantId,
            startDate: { lte: date },
            endDate: { gte: date },
            OR: [{ type: 'HOLIDAY' }, { isHoliday: true }],
          },
        })
        .catch(() => null);
      if (
        holiday &&
        (!holiday.tenantId || holiday.tenantId === tenantId) &&
        (holiday.type === 'HOLIDAY' || Boolean(holiday.isHoliday)) &&
        (!holiday.startDate || holiday.startDate <= date) &&
        (!holiday.endDate || holiday.endDate >= date)
      ) {
        return true;
      }
    }

    return false;
  }

  private async getHolidayDatesForMonth(tenantId: string, days: string[]): Promise<string[]> {
    if (days.length === 0 || typeof this.prisma.calendarEvent?.findMany !== 'function') {
      return [];
    }
    const monthStart = days[0];
    const monthEnd = days[days.length - 1];
    const events = await this.prisma.calendarEvent
      .findMany({
        where: {
          tenantId,
          startDate: { lte: monthEnd },
          endDate: { gte: monthStart },
          OR: [{ type: 'HOLIDAY' }, { isHoliday: true }],
        },
        select: {
          tenantId: true,
          startDate: true,
          endDate: true,
          type: true,
          isHoliday: true,
        },
      })
      .catch(() => []);

    const holidaySet = new Set<string>();
    for (const evt of events || []) {
      if (evt?.tenantId && evt.tenantId !== tenantId) continue;
      if (evt?.type !== 'HOLIDAY' && !evt?.isHoliday) continue;
      const start = String(evt?.startDate || '');
      const end = String(evt?.endDate || start);
      if (!start) continue;
      for (const d of days) {
        if (d >= start && d <= end) {
          holidaySet.add(d);
        }
      }
    }
    return Array.from(holidaySet).sort();
  }

  // ----------------------------------------------------
  // STUDENT ATTENDANCE
  // ----------------------------------------------------

  async getStudentAttendance(tenantId: string, query: StudentAttendanceGetQueryDto) {
    assertTenantId(tenantId);
    const { classId, sectionId, date } = query;

    const [isHoliday, marks] = await Promise.all([
      this.checkIsHoliday(tenantId, date),
      this.prisma.saasStudentAttendance.findMany({
        where: { tenantId, classId, sectionId, date },
        orderBy: { rollNo: 'asc' },
      }),
    ]);

    if (marks.length > 0) {
      return {
        date,
        isHoliday,
        isMarked: true,
        records: marks.map((m) => ({
          studentId: m.studentId,
          rollNo: m.rollNo || '',
          name: m.name,
          status: m.status,
          remark: m.remark || null,
          markedBy: m.markedBy,
          markedAt: m.markedAt.toISOString(),
        })),
      };
    }

    // Default roster: active students
    const students = await this.prisma.saasStudent.findMany({
      where: { tenantId, classId, sectionId, status: 'ACTIVE' },
      orderBy: { rollNo: 'asc' },
    });

    return {
      date,
      isHoliday,
      isMarked: false,
      records: students.map((s) => ({
        studentId: s.id,
        rollNo: s.rollNo || '',
        name: s.fullName,
        status: 'PRESENT',
        remark: null,
        markedBy: null,
        markedAt: null,
      })),
    };
  }

  async markStudentAttendance(
    tenantId: string,
    userId: string,
    dto: StudentAttendanceMarkDto | StudentAttendanceMarkInput,
  ) {
    assertTenantId(tenantId);
    const { classId, sectionId, date, records, notifyParentsOfAbsent } = dto;

    let present = 0;
    let absent = 0;
    let late = 0;
    let halfDay = 0;

    const recordIds = Array.from(new Set(records.map((r) => r.studentId)));
    const [studentsList, existingDateMarks] =
      recordIds.length > 0
        ? await Promise.all([
            this.prisma.saasStudent
              .findMany({ where: { tenantId, id: { in: recordIds } } })
              .catch(() => []),
            this.prisma.saasStudentAttendance
              .findMany({ where: { tenantId, date, studentId: { in: recordIds } } })
              .catch(() => []),
          ])
        : [[], []];

    const studentMap = new Map(
      (studentsList || [])
        .filter((s: any) => !s?.tenantId || s.tenantId === tenantId)
        .map((s: any) => [s.id, s]),
    );
    const recordIdSet = new Set(recordIds);
    const existingMap = new Map(
      (existingDateMarks || [])
        .filter((m: any) => (!m?.tenantId || m.tenantId === tenantId) && recordIdSet.has(m.studentId))
        .map((m: any) => [m.studentId, m]),
    );

    const markedAt = new Date();
    const writes: Promise<any>[] = [];

    for (const rec of records) {
      if (rec.status === 'PRESENT') present++;
      else if (rec.status === 'ABSENT') absent++;
      else if (rec.status === 'LATE') late++;
      else if (rec.status === 'HALF_DAY') halfDay++;

      const student = studentMap.get(rec.studentId);
      if (!student && typeof this.prisma.saasStudent?.findMany === 'function') {
        throw new DomainError('NOT_FOUND', `Student '${rec.studentId}' not found in this school`);
      }
      const name = student ? student.fullName : 'Student';
      const rollNo: string | null = student ? student.rollNo : null;
      const existing = existingMap.get(rec.studentId);

      if (existing) {
        writes.push(
          this.prisma.saasStudentAttendance.update({
            where: { id: existing.id },
            data: {
              status: rec.status,
              remark: rec.remark !== undefined ? (rec.remark || null) : existing.remark,
              markedBy: userId,
              markedAt,
            },
          }),
        );
      } else {
        writes.push(
          this.idGen.nextId('ATT', tenantId).then((attId) =>
            this.prisma.saasStudentAttendance.create({
              data: {
                id: attId,
                tenantId,
                date,
                classId,
                sectionId,
                studentId: rec.studentId,
                rollNo,
                name,
                status: rec.status,
                remark: rec.remark || null,
                markedBy: userId,
                markedAt,
              },
            }),
          ),
        );
      }
    }

    await Promise.all(writes);

    // Batch-sync attendancePercent for all marked students instead of N+1 per-student loops
    if (recordIds.length > 0 && this.prisma.saasStudentAttendance?.findMany && this.prisma.saasStudent?.update) {
      const allClassAtt = await this.prisma.saasStudentAttendance
        .findMany({
          where: { tenantId, classId, sectionId },
          select: { tenantId: true, studentId: true, status: true },
        })
        .catch(() => []);
      const statsByStudent = new Map<string, { ok: number; total: number }>();
      for (const a of allClassAtt || []) {
        if (a?.tenantId && a.tenantId !== tenantId) continue;
        if (!recordIdSet.has(a.studentId)) continue;
        const cur = statsByStudent.get(a.studentId) || { ok: 0, total: 0 };
        cur.total += 1;
        if (a.status === 'PRESENT' || a.status === 'LATE') cur.ok += 1;
        else if (a.status === 'HALF_DAY') cur.ok += 0.5;
        statsByStudent.set(a.studentId, cur);
      }
      await Promise.all(
        Array.from(statsByStudent.entries()).map(([sid, st]) => {
          const pct = st.total > 0 ? Number(((st.ok / st.total) * 100).toFixed(1)) : 0;
          return this.prisma.saasStudent
            .update({ where: { id: sid }, data: { attendancePercent: pct } })
            .catch(() => {});
        }),
      );
    }

    const effectiveParentMode: NotifyParentsMode =
      dto.notifyParentsMode ?? (notifyParentsOfAbsent ? 'ABSENT_ONLY' : 'NONE');
    const shouldNotifyParents = effectiveParentMode !== 'NONE' && records.length > 0;

    const parentTargetRecords = shouldNotifyParents
      ? records.filter((rec) => {
          if (effectiveParentMode === 'ABSENT_ONLY') return rec.status === 'ABSENT';
          if (effectiveParentMode === 'EXCEPTIONS') {
            return rec.status === 'ABSENT' || rec.status === 'LATE' || rec.status === 'HALF_DAY';
          }
          return true; // 'ALL'
        })
      : [];

    const absentIds = shouldNotifyParents
      ? records.filter((r) => r.status === 'ABSENT').map((r) => r.studentId)
      : [];

    let emailsDelivered = 0;

    const parentInAppPromise =
      parentTargetRecords.length > 0
        ? (async () => {
            const targetStudents = parentTargetRecords.map(
              (r) =>
                studentMap.get(r.studentId) || {
                  id: r.studentId,
                  tenantId,
                  fullName: 'Student',
                  className: '',
                  sectionName: '',
                  guardians: [],
                },
            );
            const parentIdsByStudent = await resolveParentUserIdsByStudent(
              this.prisma,
              tenantId,
              targetStudents,
            );
            const notifItems: NotificationBatchItem[] = [];
            for (const rec of parentTargetRecords) {
              const stu =
                studentMap.get(rec.studentId) || {
                  id: rec.studentId,
                  fullName: 'Student',
                  className: '',
                  sectionName: '',
                };
              const parentIds = parentIdsByStudent.get(rec.studentId) || [];
              if (parentIds.length === 0) continue;
              const classLabel = stu.className
                ? ` (${stu.className}${stu.sectionName ? `-${stu.sectionName}` : ''})`
                : '';
              const trimmedRemark = rec.remark ? String(rec.remark).trim() : '';
              const remarkSuffix = trimmedRemark ? ` (${trimmedRemark})` : '';

              let title: string;
              let body: string;
              if (rec.status === 'ABSENT') {
                title = `Absence Alert: ${stu.fullName}`;
                body = `Your ward ${stu.fullName}${classLabel} was marked ABSENT on ${date}${remarkSuffix}.`;
              } else if (rec.status === 'LATE') {
                title = `Late Arrival Alert: ${stu.fullName}`;
                body = `Your ward ${stu.fullName}${classLabel} was marked LATE on ${date}${remarkSuffix}.`;
              } else if (rec.status === 'HALF_DAY') {
                title = `Half-Day Attendance: ${stu.fullName}`;
                body = `Your ward ${stu.fullName}${classLabel} was marked HALF DAY on ${date}${remarkSuffix}.`;
              } else {
                title = `Attendance Marked: ${stu.fullName}`;
                body = `Your ward ${stu.fullName}${classLabel} was marked PRESENT on ${date}.`;
              }

              for (const uid of parentIds) {
                notifItems.push({
                  userId: uid,
                  title,
                  body,
                  type: 'PARENT_ATTENDANCE',
                  link: '/attendance',
                });
              }
            }
            return dispatchInAppNotificationBatch(this.prisma, this.idGen, tenantId, notifItems);
          })().catch(() => ({ count: 0 }))
        : Promise.resolve({ count: 0 });

    const emailPromise = (async () => {
      if (this.mailService && absentIds.length > 0) {
        const tenant = await (
          this.prisma.tenant
            ?.findFirst?.({ where: { id: tenantId }, select: { name: true } })
            .catch(() => null) ?? Promise.resolve(null)
        );
        const mailPromises: Promise<boolean>[] = [];
        for (const sid of absentIds) {
          const stu = studentMap.get(sid);
          if (!stu) continue;
          const guardians = Array.isArray(stu.guardians) ? (stu.guardians as any[]) : [];
          const emails = Array.from(
            new Set(guardians.map((g) => g?.email).filter((e) => typeof e === 'string' && e.includes('@'))),
          );
          for (const to of emails) {
            mailPromises.push(
              this.mailService.sendNotificationEmail({
                tenantId,
                to,
                schoolName: tenant?.name,
                badgeText: 'Attendance Alert',
                subject: `Absence Alert: ${stu.fullName} (${date})`,
                heading: `Attendance Notification for ${stu.fullName}`,
                body: `Dear Parent / Guardian,\n\nPlease be informed that your ward ${stu.fullName} (${stu.className}-${stu.sectionName}) was marked ABSENT on ${date}.\n\nIf you have already submitted a leave application, please ignore this message.`,
              }),
            );
          }
        }
        const results = await Promise.all(mailPromises);
        emailsDelivered = results.filter(Boolean).length;
      }
    })();

    const shouldNotifyTeachers = dto.notifyTeachers !== false && records.length > 0;
    const teacherNotifyPromise = shouldNotifyTeachers
      ? (async () => {
          const { userIds: teacherUserIds, actorName } = await resolveSectionTeacherUserIds(
            this.prisma,
            tenantId,
            {
              classId,
              sectionId,
              excludeUserId: userId,
            },
          );
          if (teacherUserIds.length === 0) {
            return { count: 0 };
          }

          let className = '';
          let sectionName = '';
          for (const stu of studentMap.values()) {
            if (stu?.classId === classId && stu?.className && !className) {
              className = String(stu.className);
            }
            if (stu?.sectionId === sectionId && stu?.sectionName && !sectionName) {
              sectionName = String(stu.sectionName);
            }
          }
          if (!className && typeof this.prisma.schoolClass?.findMany === 'function') {
            const clsRows = await this.prisma.schoolClass
              .findMany({ where: { tenantId, id: classId }, select: { id: true, name: true } })
              .catch(() => []);
            const matchedCls = (clsRows || []).find((c: any) => c.id === classId);
            if (matchedCls?.name) className = String(matchedCls.name);
          }
          if (!sectionName && typeof this.prisma.classSection?.findMany === 'function') {
            const secRows = await this.prisma.classSection
              .findMany({ where: { tenantId, id: sectionId }, select: { id: true, name: true } })
              .catch(() => []);
            const matchedSec = (secRows || []).find((s: any) => s.id === sectionId);
            if (matchedSec?.name) sectionName = String(matchedSec.name);
          }

          const sectionLabel =
            className && sectionName
              ? `${className} - ${sectionName}`
              : className || sectionName || 'Class';
          const halfDayPart = halfDay > 0 ? `, ${halfDay} Half Day` : '';
          const recordedBy = actorName || 'Staff';

          return dispatchInAppNotifications(this.prisma, this.idGen, tenantId, {
            userIds: teacherUserIds,
            title: `Attendance Recorded: ${sectionLabel}`,
            body: `Attendance for ${sectionLabel} (${date}) recorded by ${recordedBy}: ${present} Present, ${absent} Absent, ${late} Late${halfDayPart}.`,
            type: 'ATTENDANCE',
            link: '/attendance',
          });
        })().catch(() => ({ count: 0 }))
      : Promise.resolve({ count: 0 });

    const [, , teacherDispatch] = await Promise.all([
      parentInAppPromise,
      emailPromise,
      teacherNotifyPromise,
    ]);

    if (absentIds.length > 0) {
      this.logger.log(
        `[Email Notification] Dispatched absent alerts for ${absentIds.length} students (${emailsDelivered} emails delivered) on ${date}`,
      );
    }

    return {
      date,
      present,
      absent,
      late,
      halfDay,
      notified: parentTargetRecords.length,
      teachersNotified: teacherDispatch.count,
      emailsDelivered,
    };
  }

  async getStudentAttendanceSummary(tenantId: string, query: StudentAttendanceSummaryQueryDto) {
    assertTenantId(tenantId);
    const date = query.date || this.getTodayString();

    const [classes, allSections, activeStudents, dateMarks, isHoliday] = await Promise.all([
      this.prisma.schoolClass.findMany({ where: { tenantId }, orderBy: { displayOrder: 'asc' } }),
      this.prisma.classSection.findMany({ where: { tenantId }, orderBy: { name: 'asc' } }),
      this.prisma.saasStudent.findMany({
        where: { tenantId, status: 'ACTIVE' },
        select: { classId: true, sectionId: true },
      }),
      this.prisma.saasStudentAttendance.findMany({ where: { tenantId, date } }),
      this.checkIsHoliday(tenantId, date),
    ]);

    const markedByIds = Array.from(
      new Set(
        (dateMarks || [])
          .map((m: any) => m?.markedBy)
          .filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0),
      ),
    );
    const markerUsers =
      markedByIds.length > 0 && typeof this.prisma.user?.findMany === 'function'
        ? await this.prisma.user
            .findMany({
              where: { tenantId, id: { in: markedByIds } },
              select: { id: true, tenantId: true, name: true },
            })
            .catch(() => [])
        : [];
    const userNameById = new Map<string, string>();
    for (const u of markerUsers || []) {
      if (u?.id && u?.name && (!u.tenantId || u.tenantId === tenantId)) {
        userNameById.set(u.id, String(u.name));
      }
    }

    const sectionsByClass = new Map<string, any[]>();
    for (const sec of allSections || []) {
      const list = sectionsByClass.get(sec.classId) || [];
      list.push(sec);
      sectionsByClass.set(sec.classId, list);
    }

    const studentCountBySec = new Map<string, number>();
    for (const st of activeStudents || []) {
      const key = `${st.classId}:${st.sectionId}`;
      studentCountBySec.set(key, (studentCountBySec.get(key) || 0) + 1);
    }

    const marksBySec = new Map<string, any[]>();
    for (const m of dateMarks || []) {
      const key = `${m.classId}:${m.sectionId}`;
      const list = marksBySec.get(key) || [];
      list.push(m);
      marksBySec.set(key, list);
    }

    const summaryItems: any[] = [];
    for (const cls of classes || []) {
      const sections = sectionsByClass.get(cls.id) || [];
      for (const sec of sections) {
        const key = `${cls.id}:${sec.id}`;
        const total = studentCountBySec.get(key) || 0;
        const marks = marksBySec.get(key) || [];

        let present = 0;
        let late = 0;
        let halfDay = 0;
        let absent = 0;
        let markedBy: string | null = null;
        let latestMarkedAt: Date | null = null;

        for (const m of marks) {
          if (m.status === 'PRESENT') present++;
          else if (m.status === 'LATE') late++;
          else if (m.status === 'HALF_DAY') halfDay++;
          else if (m.status === 'ABSENT') absent++;

          const mAt =
            m.markedAt instanceof Date
              ? m.markedAt
              : m.markedAt
                ? new Date(m.markedAt)
                : null;
          if (mAt && !Number.isNaN(mAt.getTime()) && (!latestMarkedAt || mAt.getTime() >= latestMarkedAt.getTime())) {
            latestMarkedAt = mAt;
            if (m.markedBy) markedBy = String(m.markedBy);
          } else if (!markedBy && m.markedBy) {
            markedBy = String(m.markedBy);
          }
        }

        const markedCount = marks.length;
        const isMarked = markedCount > 0;
        const unmarked = Math.max(0, total - markedCount);
        const effectivePresent = present + late + 0.5 * halfDay;
        const percent =
          markedCount > 0
            ? Number(Math.min(100, (effectivePresent / markedCount) * 100).toFixed(1))
            : 0;
        const markedByName = markedBy ? userNameById.get(markedBy) || null : null;
        const markedAt = isMarked && latestMarkedAt ? latestMarkedAt.toISOString() : null;

        summaryItems.push({
          classId: cls.id,
          sectionId: sec.id,
          className: cls.name,
          sectionName: sec.name,
          label: `${cls.name}-${sec.name}`,
          total,
          present,
          late,
          halfDay,
          absent,
          unmarked,
          percent,
          isMarked,
          markedBy,
          markedByName,
          markedAt,
        });
      }
    }

    return {
      date,
      isHoliday,
      classes: summaryItems,
    };
  }

  async getStudentMonthlyAttendance(tenantId: string, query: StudentAttendanceMonthlyQueryDto) {
    assertTenantId(tenantId);
    const { classId, sectionId, month } = query;
    const days = this.buildMonthDays(month);

    const [students, marks, holidayDates] = await Promise.all([
      this.prisma.saasStudent.findMany({
        where: { tenantId, classId, sectionId, status: 'ACTIVE' },
        orderBy: { rollNo: 'asc' },
      }),
      this.prisma.saasStudentAttendance.findMany({
        where: {
          tenantId,
          classId,
          sectionId,
          date: { startsWith: month },
        },
      }),
      this.getHolidayDatesForMonth(tenantId, days),
    ]);

    const marksByStudent = new Map<string, any[]>();
    for (const m of marks || []) {
      const list = marksByStudent.get(m.studentId) || [];
      list.push(m);
      marksByStudent.set(m.studentId, list);
    }

    const studentRows = (students || []).map((s) => {
      const studentMarks = marksByStudent.get(s.id) || [];
      const markMap: Record<string, string> = {};
      let presentCount = 0;
      let absentCount = 0;
      let lateCount = 0;
      let halfDayCount = 0;

      for (const m of studentMarks) {
        markMap[m.date] = m.status;
        if (m.status === 'PRESENT') presentCount++;
        else if (m.status === 'ABSENT') absentCount++;
        else if (m.status === 'LATE') lateCount++;
        else if (m.status === 'HALF_DAY') halfDayCount++;
      }

      const totalMarked = presentCount + absentCount + lateCount + halfDayCount;
      const effectivePresent = presentCount + lateCount + 0.5 * halfDayCount;
      const percent =
        totalMarked > 0 ? Number(((effectivePresent / totalMarked) * 100).toFixed(1)) : 0;

      return {
        studentId: s.id,
        rollNo: s.rollNo || '',
        admissionNo: s.admissionNo || '',
        name: s.fullName,
        marks: markMap,
        presentCount,
        absentCount,
        lateCount,
        halfDayCount,
        totalMarked,
        percent,
      };
    });

    return {
      month,
      days,
      holidayDates,
      students: studentRows,
    };
  }

  // ----------------------------------------------------
  // STAFF ATTENDANCE
  // ----------------------------------------------------

  async getStaffAttendance(tenantId: string, query: StaffAttendanceGetQueryDto) {
    assertTenantId(tenantId);
    const date = query.date || this.getTodayString();

    const [marks, staffList, isHoliday] = await Promise.all([
      this.prisma.saasStaffAttendance.findMany({
        where: { tenantId, date },
      }),
      this.prisma.saasStaff.findMany({
        where: { tenantId },
      }),
      this.checkIsHoliday(tenantId, date),
    ]);

    const staffById = new Map(
      (staffList || [])
        .filter((s: any) => !s?.tenantId || s.tenantId === tenantId)
        .map((s: any) => [s.id, s]),
    );

    if (marks.length > 0) {
      return {
        date,
        isHoliday,
        isMarked: true,
        records: marks.map((m) => {
          const st = staffById.get(m.staffId);
          const markedAt =
            m.markedAt instanceof Date
              ? m.markedAt.toISOString()
              : m.markedAt
                ? new Date(m.markedAt).toISOString()
                : null;
          return {
            staffId: m.staffId,
            employeeCode: st?.employeeCode || '',
            name: m.name || st?.fullName || 'Staff',
            department: st?.department || '',
            designation: st?.designation || '',
            status: m.status,
            checkIn: m.checkIn || null,
            checkOut: m.checkOut || null,
            remark: m.remark || null,
            source: m.source || 'MANUAL',
            markedBy: m.markedBy || null,
            markedAt,
          };
        }),
      };
    }

    const activeStaff = (staffList || []).filter(
      (s: any) => (!s?.tenantId || s.tenantId === tenantId) && (!s?.status || s.status === 'ACTIVE'),
    );

    return {
      date,
      isHoliday,
      isMarked: false,
      records: activeStaff.map((s) => ({
        staffId: s.id,
        employeeCode: s.employeeCode || '',
        name: s.fullName,
        department: s.department || '',
        designation: s.designation || '',
        status: 'PRESENT',
        checkIn: null,
        checkOut: null,
        remark: null,
        source: null,
        markedBy: null,
        markedAt: null,
      })),
    };
  }

  async markStaffAttendance(
    tenantId: string,
    userId: string,
    dto: StaffAttendanceMarkDto | StaffAttendanceMarkInput,
  ) {
    assertTenantId(tenantId);
    const { date, records } = dto;

    let present = 0;
    let absent = 0;
    let leave = 0;

    const [staffList, existingMarks] = await Promise.all([
      this.prisma.saasStaff.findMany({ where: { tenantId } }).catch(() => []),
      this.prisma.saasStaffAttendance.findMany({ where: { tenantId, date } }).catch(() => []),
    ]);
    const staffMap = new Map(
      (staffList || [])
        .filter((s: any) => !s?.tenantId || s.tenantId === tenantId)
        .map((s: any) => [s.id, s]),
    );
    const existingMap = new Map(
      (existingMarks || [])
        .filter((m: any) => !m?.tenantId || m.tenantId === tenantId)
        .map((m: any) => [m.staffId, m]),
    );
    const markedAt = new Date();

    const writes: Promise<any>[] = [];
    const savedByStaffId = new Map<
      string,
      { status: string; checkIn: string | null; checkOut: string | null; remark: string | null }
    >();

    for (const rec of records) {
      if (rec.status === 'PRESENT') present++;
      else if (rec.status === 'ABSENT') absent++;
      else if (rec.status === 'ON_LEAVE' || rec.status === 'HALF_DAY') leave++;

      const staff = staffMap.get(rec.staffId);
      const name = staff ? staff.fullName : 'Staff';
      const existing = existingMap.get(rec.staffId);

      const resolvedCheckIn = rec.checkIn || existing?.checkIn || null;
      const resolvedCheckOut = rec.checkOut || existing?.checkOut || null;
      const resolvedRemark =
        rec.remark !== undefined ? (rec.remark || null) : (existing?.remark ?? null);
      const resolvedSource =
        rec.source !== undefined
          ? (rec.source || existing?.source || 'MANUAL')
          : (existing?.source || 'MANUAL');

      savedByStaffId.set(rec.staffId, {
        status: rec.status,
        checkIn: resolvedCheckIn,
        checkOut: resolvedCheckOut,
        remark: resolvedRemark,
      });

      if (existing) {
        writes.push(
          this.prisma.saasStaffAttendance.update({
            where: { id: existing.id },
            data: {
              status: rec.status,
              checkIn: resolvedCheckIn,
              checkOut: resolvedCheckOut,
              remark: resolvedRemark,
              source: resolvedSource,
              markedBy: userId,
              markedAt,
            },
          }),
        );
      } else {
        writes.push(
          this.prisma.saasStaffAttendance.create({
            data: {
              id: `att_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`,
              tenantId,
              date,
              staffId: rec.staffId,
              name,
              status: rec.status,
              checkIn: resolvedCheckIn,
              checkOut: resolvedCheckOut,
              remark: resolvedRemark,
              source: resolvedSource,
              markedBy: userId,
              markedAt,
            },
          }),
        );
      }
    }

    await Promise.all(writes);

    let notified = 0;
    if (dto.notifyStaff !== false && records.length > 0) {
      const recordStaffIds = Array.from(new Set(records.map((r) => r.staffId)));
      const { userIdsByStaff, actorName } = await resolveStaffUserIdsByStaff(
        this.prisma,
        tenantId,
        recordStaffIds,
        {
          prefetchedStaff: staffList || [],
          allowOnLeave: true,
          actorUserId: userId,
        },
      ).catch(() => ({ userIdsByStaff: new Map<string, string[]>(), actorName: null }));

      const notifItems: NotificationBatchItem[] = [];
      const markedByLabel = actorName || 'Administrator';
      for (const rec of records) {
        const targetUsers = userIdsByStaff.get(rec.staffId) || [];
        if (targetUsers.length === 0) continue;
        const saved = savedByStaffId.get(rec.staffId);
        const statusLabel = rec.status.replace(/_/g, ' ');
        const checkInPart = saved?.checkIn ? ` (In: ${saved.checkIn})` : '';
        const checkOutPart = saved?.checkOut ? ` (Out: ${saved.checkOut})` : '';
        const remarkPart = saved?.remark ? ` — ${saved.remark}` : '';

        for (const uid of targetUsers) {
          notifItems.push({
            userId: uid,
            title: `Attendance Marked (${date})`,
            body: `Your attendance for ${date} was marked ${statusLabel} by ${markedByLabel}${checkInPart}${checkOutPart}${remarkPart}.`,
            type: 'STAFF_ATTENDANCE',
            link: '/attendance',
          });
        }
      }

      if (notifItems.length > 0) {
        const res = await dispatchInAppNotificationBatch(
          this.prisma,
          this.idGen,
          tenantId,
          notifItems,
        ).catch(() => ({ count: 0 }));
        notified = res.count;
      }
    }

    return {
      present,
      absent,
      leave,
      notified,
    };
  }

  private calculateHaversineMeters(
    lat1: number,
    lng1: number,
    lat2: number,
    lng2: number,
  ): number {
    const EARTH_RADIUS_METERS = 6_371_000;
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return EARTH_RADIUS_METERS * c;
  }

  private async loadCampusGeofence(tenantId: string): Promise<{
    name: string;
    lat: number | null;
    lng: number | null;
    radiusMeters: number;
  }> {
    const [tenant, geo] = await Promise.all([
      this.prisma.tenant
        ?.findFirst?.({ where: { id: tenantId }, select: { id: true, name: true } })
        .catch(() => null) ?? Promise.resolve(null),
      readCampusGeofenceConfig(this.prisma, tenantId).catch(() => ({
        rawPrefs: null,
        config: {
          campusLat: null,
          campusLng: null,
          geofenceRadiusMeters: DEFAULT_GEOFENCE_RADIUS_METERS,
        },
      })),
    ]);

    return {
      name: tenant?.name || 'School Campus',
      lat: geo.config.campusLat,
      lng: geo.config.campusLng,
      radiusMeters: geo.config.geofenceRadiusMeters,
    };
  }

  async staffSelfCheckIn(
    tenantId: string,
    userId: string,
    dto: StaffAttendanceCheckInDto,
    actorOrRoleKey?: string | { roleKey?: string; isPlatformOwner?: boolean },
  ) {
    assertTenantId(tenantId);

    const hasLat = dto.lat !== undefined && dto.lat !== null;
    const hasLng = dto.lng !== undefined && dto.lng !== null;
    if (hasLat !== hasLng) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Both lat and lng GPS coordinates must be provided together.',
      );
    }
    if (
      hasLat &&
      (!Number.isFinite(dto.lat) ||
        dto.lat! < -90 ||
        dto.lat! > 90 ||
        !Number.isFinite(dto.lng) ||
        dto.lng! < -180 ||
        dto.lng! > 180)
    ) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Invalid GPS coordinates: lat must be between -90 and 90, lng between -180 and 180.',
      );
    }

    const [staff, geofence] = await Promise.all([
      this.resolveStaffForUser(tenantId, userId),
      this.loadCampusGeofence(tenantId),
    ]);

    const campusConfigured = geofence.lat !== null && geofence.lng !== null;
    let modeNote: string;

    if (campusConfigured) {
      if (!hasLat || !hasLng) {
        throw new DomainError(
          'VALIDATION_ERROR',
          'GPS coordinates (lat, lng) are required for campus geofence attendance check-in/out.',
        );
      }
      const serverDistanceMeters = this.calculateHaversineMeters(
        dto.lat!,
        dto.lng!,
        geofence.lat!,
        geofence.lng!,
      );
      const roundedDist = Math.round(serverDistanceMeters);
      if (serverDistanceMeters > geofence.radiusMeters) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `Blocked: You are ${roundedDist}m away from campus. Move inside the ${geofence.radiusMeters}m school campus perimeter to punch!`,
        );
      }
      modeNote = `GPS Geofence (${roundedDist}m)`;
    } else {
      const distance =
        typeof dto.distanceMeters === 'number' ? Math.round(dto.distanceMeters) : null;
      modeNote =
        dto.mode ||
        (hasLat
          ? `GPS Verified (${dto.lat!.toFixed(4)}, ${dto.lng!.toFixed(4)})`
          : distance !== null
          ? `GPS Geofence (${distance}m)`
          : 'Check-in');
    }

    const date = this.getTodayString();
    const timeNow = this.getCurrentTimeString();
    const staffId = staff ? staff.id : `stf_${userId}`;
    const name = staff ? staff.fullName : 'Staff Member';

    const [existingRow, approvedLeave] = await Promise.all([
      this.prisma.saasStaffAttendance.findFirst({
        where: { tenantId, staffId, date },
      }),
      this.prisma.saasLeave?.findFirst
        ? this.prisma.saasLeave
            .findFirst({
              where: {
                tenantId,
                staffId,
                status: 'APPROVED',
                fromDate: { lte: date },
                toDate: { gte: date },
              },
            })
            .catch(() => null)
        : Promise.resolve(null),
    ]);

    const actorRole = String(
      typeof actorOrRoleKey === 'string'
        ? actorOrRoleKey
        : actorOrRoleKey?.roleKey || '',
    ).toUpperCase();
    const isAdmin =
      (typeof actorOrRoleKey === 'object' && Boolean(actorOrRoleKey?.isPlatformOwner)) ||
      ADMIN_ROLE_KEYS.has(actorRole);

    if (!isAdmin) {
      if (existingRow && (existingRow.markedBy != null || existingRow.source === 'MANUAL')) {
        throw new DomainError(
          'FORBIDDEN',
          'Attendance for today has already been marked by an administrator and cannot be overwritten.',
        );
      }
      if (approvedLeave) {
        throw new DomainError(
          'CONFLICT',
          'Cannot check in or out on a date covered by an approved leave request.',
        );
      }
    }

    let existing = existingRow;

    if (dto.action === 'CHECK_IN') {
      if (existing) {
        existing = await this.prisma.saasStaffAttendance.update({
          where: { id: existing.id },
          data: {
            checkIn: timeNow,
            checkOut: null,
            status: 'PRESENT',
            remark: modeNote,
            source: hasLat ? 'MOBILE_GPS' : 'WEB',
          },
        });
      } else {
        const attId = await this.idGen.nextId('ATT', tenantId);
        existing = await this.prisma.saasStaffAttendance.create({
          data: {
            id: attId,
            tenantId,
            date,
            staffId,
            name,
            status: 'PRESENT',
            checkIn: timeNow,
            remark: modeNote,
            source: hasLat ? 'MOBILE_GPS' : 'WEB',
          },
        });
      }
    } else {
      // CHECK_OUT
      if (existing) {
        existing = await this.prisma.saasStaffAttendance.update({
          where: { id: existing.id },
          data: {
            checkOut: timeNow,
            remark: existing.remark || modeNote,
          },
        });
      } else {
        const attId = await this.idGen.nextId('ATT', tenantId);
        existing = await this.prisma.saasStaffAttendance.create({
          data: {
            id: attId,
            tenantId,
            date,
            staffId,
            name,
            status: 'PRESENT',
            checkOut: timeNow,
            remark: modeNote,
            source: hasLat ? 'MOBILE_GPS' : 'WEB',
          },
        });
      }
    }

    return {
      status: existing.status,
      checkIn: existing.checkIn || null,
      checkOut: existing.checkOut || null,
      mode: existing.remark || modeNote,
      date,
    };
  }

  private computeDurationLabel(checkIn?: string | null, checkOut?: string | null, status?: string): string {
    if (status === 'ON_LEAVE' || status === 'ABSENT') return '0h 00m';
    if (!checkIn) return '--';
    if (!checkOut) return 'In Campus';
    const [inH, inM] = checkIn.split(':').map(Number);
    const [outH, outM] = checkOut.split(':').map(Number);
    if (Number.isNaN(inH) || Number.isNaN(inM) || Number.isNaN(outH) || Number.isNaN(outM)) {
      return '7h 45m';
    }
    const totalMins = Math.max(0, (outH * 60 + outM) - (inH * 60 + inM));
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  }

  async getMyStaffAttendance(tenantId: string, userId: string, monthParam?: string) {
    assertTenantId(tenantId);
    const today = this.getTodayString();
    const month = monthParam && /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : today.slice(0, 7);

    const staff = await this.resolveStaffForUser(tenantId, userId);

    const staffId = staff ? staff.id : `stf_${userId}`;
    const [records, todayRec, geofence] = await Promise.all([
      this.prisma.saasStaffAttendance.findMany({
        where: {
          tenantId,
          staffId,
          date: { startsWith: month },
        },
        orderBy: { date: 'desc' },
      }),
      this.prisma.saasStaffAttendance.findFirst({
        where: { tenantId, staffId, date: today },
      }),
      this.loadCampusGeofence(tenantId),
    ]);

    const presentDays = records.filter((r) => r.status === 'PRESENT' || r.status === 'HALF_DAY').length;
    const leavesTaken = records.filter((r) => r.status === 'ON_LEAVE').length;

    let totalMinutes = 0;
    let durationCount = 0;
    for (const r of records) {
      if (r.checkIn && r.checkOut) {
        const [inH, inM] = r.checkIn.split(':').map(Number);
        const [outH, outM] = r.checkOut.split(':').map(Number);
        if (!Number.isNaN(inH) && !Number.isNaN(inM) && !Number.isNaN(outH) && !Number.isNaN(outM)) {
          totalMinutes += Math.max(0, (outH * 60 + outM) - (inH * 60 + inM));
          durationCount++;
        }
      }
    }
    const avgMins = durationCount > 0 ? Math.round(totalMinutes / durationCount) : 0;
    const avgHours = durationCount > 0
      ? `${Math.floor(avgMins / 60)}h ${String(avgMins % 60).padStart(2, '0')}m`
      : '--';
    const onTimeRate = records.length > 0
      ? Math.round((presentDays / records.length) * 100)
      : 0;

    return {
      staffId,
      month,
      presentDays,
      leavesTaken,
      avgHours,
      onTimeRate,
      campusGeofence: {
        name: geofence.name,
        lat: geofence.lat,
        lng: geofence.lng,
        radiusMeters: geofence.radiusMeters,
      },
      today: {
        date: today,
        punchedIn: Boolean(todayRec?.checkIn),
        punchInTime: todayRec?.checkIn || null,
        punchOutTime: todayRec?.checkOut || null,
        status: todayRec?.status || 'NOT_MARKED',
      },
      logs: records.map((r) => ({
        date: r.date,
        inTime: r.checkIn || '--:--',
        outTime: r.checkOut || (r.checkIn ? 'Active Shift' : '--:--'),
        hours: this.computeDurationLabel(r.checkIn, r.checkOut, r.status),
        mode: r.remark || r.source || '',
        status: r.status === 'ON_LEAVE' ? 'Leave' : r.status === 'ABSENT' ? 'Absent' : 'Present',
      })),
    };
  }

  async getStaffMonthlyAttendance(tenantId: string, query: StaffAttendanceMonthlyQueryDto) {
    assertTenantId(tenantId);
    const { month } = query;
    const days = this.buildMonthDays(month);

    const [staffList, marks, holidayDates] = await Promise.all([
      this.prisma.saasStaff.findMany({
        where: { tenantId, status: 'ACTIVE' },
      }),
      this.prisma.saasStaffAttendance.findMany({
        where: {
          tenantId,
          date: { startsWith: month },
        },
      }),
      this.getHolidayDatesForMonth(tenantId, days),
    ]);

    const marksByStaff = new Map<string, any[]>();
    for (const m of marks || []) {
      const list = marksByStaff.get(m.staffId) || [];
      list.push(m);
      marksByStaff.set(m.staffId, list);
    }

    const staffRows = (staffList || []).map((s) => {
      const staffMarks = marksByStaff.get(s.id) || [];
      const markMap: Record<string, string> = {};
      let presentCount = 0;
      let absentCount = 0;
      let leaveCount = 0;
      let halfDayCount = 0;

      for (const m of staffMarks) {
        markMap[m.date] = m.status;
        if (m.status === 'PRESENT') presentCount++;
        else if (m.status === 'ABSENT') absentCount++;
        else if (m.status === 'ON_LEAVE') leaveCount++;
        else if (m.status === 'HALF_DAY') halfDayCount++;
      }

      const totalMarked = presentCount + absentCount + leaveCount + halfDayCount;
      const effectivePresent = presentCount + 0.5 * halfDayCount;
      const percent =
        totalMarked > 0 ? Number(((effectivePresent / totalMarked) * 100).toFixed(1)) : 0;

      return {
        staffId: s.id,
        employeeCode: s.employeeCode || '',
        name: s.fullName,
        department: s.department || '',
        designation: s.designation || '',
        marks: markMap,
        presentCount,
        absentCount,
        leaveCount,
        halfDayCount,
        totalMarked,
        percent,
      };
    });

    return {
      month,
      days,
      holidayDates,
      staff: staffRows,
    };
  }

  // ----------------------------------------------------
  // LOW-ATTENDANCE WATCHLIST & NOTIFICATIONS
  // ----------------------------------------------------

  async getStudentLowAttendance(
    tenantId: string,
    query: LowAttendanceQueryDto | LowAttendanceQueryInput = {},
  ) {
    const safeTenantId = assertTenantId(tenantId);
    const threshold = query.threshold ?? 75;
    const classId = query.classId?.trim() || undefined;
    const sectionId = query.sectionId?.trim() || undefined;
    const month = query.month?.trim() || undefined;
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, query.pageSize ?? 50));

    const studentWhere: any = { tenantId: safeTenantId, status: 'ACTIVE' };
    if (classId) studentWhere.classId = classId;
    if (sectionId) studentWhere.sectionId = sectionId;

    const attWhere: any = { tenantId: safeTenantId };
    if (classId) attWhere.classId = classId;
    if (sectionId) attWhere.sectionId = sectionId;
    if (month) attWhere.date = { startsWith: month };

    const [students, marks] = await Promise.all([
      this.prisma.saasStudent.findMany({
        where: studentWhere,
        orderBy: [{ className: 'asc' }, { rollNo: 'asc' }, { fullName: 'asc' }],
      }),
      this.prisma.saasStudentAttendance.findMany({
        where: attWhere,
        select: { tenantId: true, studentId: true, classId: true, sectionId: true, date: true, status: true },
      }),
    ]);

    const statsByStudent = new Map<
      string,
      { presentDays: number; absentDays: number; lateDays: number; halfDays: number; totalMarked: number }
    >();
    for (const m of marks || []) {
      if (m?.tenantId && m.tenantId !== safeTenantId) continue;
      if (classId && m?.classId && m.classId !== classId) continue;
      if (sectionId && m?.sectionId && m.sectionId !== sectionId) continue;
      if (month && m?.date && !String(m.date).startsWith(month)) continue;
      if (!m?.studentId) continue;

      const st = statsByStudent.get(m.studentId) || {
        presentDays: 0,
        absentDays: 0,
        lateDays: 0,
        halfDays: 0,
        totalMarked: 0,
      };
      st.totalMarked += 1;
      if (m.status === 'PRESENT') st.presentDays += 1;
      else if (m.status === 'ABSENT') st.absentDays += 1;
      else if (m.status === 'LATE') st.lateDays += 1;
      else if (m.status === 'HALF_DAY') st.halfDays += 1;
      statsByStudent.set(m.studentId, st);
    }

    const atRiskItems: Array<{
      studentId: string;
      admissionNo: string;
      rollNo: string;
      name: string;
      classId: string;
      className: string;
      sectionId: string;
      sectionName: string;
      guardianPhone: string | null;
      guardianEmail: string | null;
      presentDays: number;
      absentDays: number;
      lateDays: number;
      halfDays: number;
      totalMarked: number;
      percent: number;
    }> = [];

    for (const s of students || []) {
      if (s?.tenantId && s.tenantId !== safeTenantId) continue;
      if (s?.status && s.status !== 'ACTIVE') continue;
      if (classId && s.classId !== classId) continue;
      if (sectionId && s.sectionId !== sectionId) continue;

      const st = statsByStudent.get(s.id);
      if (!st || st.totalMarked <= 0) continue;

      const effectivePresent = st.presentDays + st.lateDays + 0.5 * st.halfDays;
      const percent = Number(((effectivePresent / st.totalMarked) * 100).toFixed(1));
      if (percent >= threshold) continue;

      const guardians = Array.isArray(s.guardians) ? (s.guardians as any[]) : [];
      const primaryGuardian = guardians.find((g) => g?.isPrimary) || guardians[0] || null;
      const guardianPhone =
        (primaryGuardian?.phone ? String(primaryGuardian.phone) : null) ||
        (guardians.find((g) => g?.phone)?.phone ? String(guardians.find((g) => g?.phone).phone) : null);
      const guardianEmail =
        (primaryGuardian?.email ? String(primaryGuardian.email) : null) ||
        (guardians.find((g) => g?.email)?.email ? String(guardians.find((g) => g?.email).email) : null);

      atRiskItems.push({
        studentId: s.id,
        admissionNo: s.admissionNo || '',
        rollNo: s.rollNo || '',
        name: s.fullName,
        classId: s.classId,
        className: s.className || '',
        sectionId: s.sectionId,
        sectionName: s.sectionName || '',
        guardianPhone,
        guardianEmail,
        presentDays: st.presentDays,
        absentDays: st.absentDays,
        lateDays: st.lateDays,
        halfDays: st.halfDays,
        totalMarked: st.totalMarked,
        percent,
      });
    }

    atRiskItems.sort(
      (a, b) =>
        a.percent - b.percent || b.absentDays - a.absentDays || a.name.localeCompare(b.name),
    );

    const totalAtRisk = atRiskItems.length;
    const skip = (page - 1) * pageSize;
    const items = atRiskItems.slice(skip, skip + pageSize);

    return {
      threshold,
      month: month || null,
      totalAtRisk,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(totalAtRisk / pageSize)),
      items,
    };
  }

  async notifyLowAttendance(
    tenantId: string,
    userId: string,
    dto: LowAttendanceNotifyDto | LowAttendanceNotifyInput,
  ) {
    const safeTenantId = assertTenantId(tenantId);
    const requestedIds = Array.from(
      new Set((dto.studentIds || []).map((id) => String(id || '').trim()).filter(Boolean)),
    );
    if (requestedIds.length === 0) {
      throw new DomainError('VALIDATION_ERROR', 'At least one studentId is required');
    }

    const threshold = dto.threshold ?? 75;
    const customMessage = dto.customMessage ? String(dto.customMessage).trim() : '';
    const notifyParents = dto.notifyParents !== false;
    const notifyClassTeacher = dto.notifyClassTeacher !== false;

    const requestedIdSet = new Set(requestedIds);
    const studentsRaw = await this.prisma.saasStudent
      .findMany({
        where: { tenantId: safeTenantId, id: { in: requestedIds }, status: 'ACTIVE' },
      })
      .catch(() => []);

    const matchedStudents = (studentsRaw || []).filter(
      (s: any) =>
        s?.id &&
        requestedIdSet.has(String(s.id)) &&
        (!s.tenantId || s.tenantId === safeTenantId) &&
        (!s.status || s.status === 'ACTIVE'),
    );

    if (matchedStudents.length === 0) {
      return {
        threshold,
        studentsCount: 0,
        parentsNotified: 0,
        teachersNotified: 0,
        notified: 0,
      };
    }

    const matchedIds = matchedStudents.map((s: any) => s.id);
    const matchedIdSet = new Set(matchedIds);
    const sectionIds = Array.from(
      new Set(matchedStudents.map((s: any) => s.sectionId).filter(Boolean).map(String)),
    );

    const [attMarks, sections] = await Promise.all([
      this.prisma.saasStudentAttendance
        .findMany({
          where: { tenantId: safeTenantId, studentId: { in: matchedIds } },
          select: { tenantId: true, studentId: true, status: true },
        })
        .catch(() => []),
      notifyClassTeacher && sectionIds.length > 0 && typeof this.prisma.classSection?.findMany === 'function'
        ? this.prisma.classSection
            .findMany({
              where: { tenantId: safeTenantId, id: { in: sectionIds } },
              select: { id: true, tenantId: true, classTeacherId: true },
            })
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    const statsByStudent = new Map<
      string,
      { present: number; late: number; halfDay: number; totalDays: number }
    >();
    for (const m of attMarks || []) {
      if (m?.tenantId && m.tenantId !== safeTenantId) continue;
      if (!m?.studentId || !matchedIdSet.has(m.studentId)) continue;
      const cur = statsByStudent.get(m.studentId) || {
        present: 0,
        late: 0,
        halfDay: 0,
        totalDays: 0,
      };
      cur.totalDays += 1;
      if (m.status === 'PRESENT') cur.present += 1;
      else if (m.status === 'LATE') cur.late += 1;
      else if (m.status === 'HALF_DAY') cur.halfDay += 1;
      statsByStudent.set(m.studentId, cur);
    }

    const classTeacherBySection = new Map<string, string>();
    const classTeacherStaffIds: string[] = [];
    for (const sec of sections || []) {
      if (sec?.tenantId && sec.tenantId !== safeTenantId) continue;
      if (sec?.id && sec?.classTeacherId) {
        classTeacherBySection.set(String(sec.id), String(sec.classTeacherId));
        classTeacherStaffIds.push(String(sec.classTeacherId));
      }
    }

    const [parentIdsByStudent, staffResolution] = await Promise.all([
      notifyParents
        ? resolveParentUserIdsByStudent(this.prisma, safeTenantId, matchedStudents).catch(
            () => new Map<string, string[]>(),
          )
        : Promise.resolve(new Map<string, string[]>()),
      notifyClassTeacher && classTeacherStaffIds.length > 0
        ? resolveStaffUserIdsByStaff(this.prisma, safeTenantId, classTeacherStaffIds, {
            actorUserId: userId,
          }).catch(() => ({ userIdsByStaff: new Map<string, string[]>(), actorName: null }))
        : Promise.resolve({ userIdsByStaff: new Map<string, string[]>(), actorName: null }),
    ]);

    const parentItems: NotificationBatchItem[] = [];
    const teacherItems: NotificationBatchItem[] = [];

    for (const stu of matchedStudents) {
      const st = statsByStudent.get(stu.id) || { present: 0, late: 0, halfDay: 0, totalDays: 0 };
      const effectivePresent = st.present + st.late + 0.5 * st.halfDay;
      const percent =
        st.totalDays > 0
          ? Number(((effectivePresent / st.totalDays) * 100).toFixed(1))
          : Number(stu.attendancePercent ?? 0);
      const attendedDisplay =
        st.halfDay > 0 ? Number(effectivePresent.toFixed(1)) : st.present + st.late;
      const csLabel = stu.className
        ? `${stu.className}${stu.sectionName ? `-${stu.sectionName}` : ''}`
        : '';

      if (notifyParents) {
        const parentIds = parentIdsByStudent.get(stu.id) || [];
        for (const uid of parentIds) {
          parentItems.push({
            userId: uid,
            title: `Low Attendance Alert: ${stu.fullName}`,
            body: `Attendance Advisory: ${stu.fullName}${csLabel ? ` (${csLabel})` : ''} has ${percent}% attendance (${attendedDisplay}/${st.totalDays} days), below the ${threshold}% school requirement.${customMessage ? ` ${customMessage}` : ''}`,
            type: 'PARENT_ATTENDANCE',
            link: '/attendance',
          });
        }
      }

      if (notifyClassTeacher && stu.sectionId) {
        const teacherStaffId = classTeacherBySection.get(String(stu.sectionId));
        const teacherUserIds = teacherStaffId
          ? staffResolution.userIdsByStaff.get(teacherStaffId) || []
          : [];
        for (const uid of teacherUserIds) {
          teacherItems.push({
            userId: uid,
            title: `Low Attendance Alert: ${stu.fullName}`,
            body: `Low-Attendance Alert Sent: Parents of ${stu.fullName}${csLabel ? ` (${csLabel}, ${percent}%)` : ` (${percent}%)`} were notified.${customMessage ? ` Note: ${customMessage}` : ''}`,
            type: 'ATTENDANCE',
            link: '/attendance',
          });
        }
      }
    }

    const [parentDispatch, teacherDispatch] = await Promise.all([
      parentItems.length > 0
        ? dispatchInAppNotificationBatch(this.prisma, this.idGen, safeTenantId, parentItems).catch(
            () => ({ count: 0 }),
          )
        : Promise.resolve({ count: 0 }),
      teacherItems.length > 0
        ? dispatchInAppNotificationBatch(this.prisma, this.idGen, safeTenantId, teacherItems).catch(
            () => ({ count: 0 }),
          )
        : Promise.resolve({ count: 0 }),
    ]);

    return {
      threshold,
      studentsCount: matchedStudents.length,
      parentsNotified: parentDispatch.count,
      teachersNotified: teacherDispatch.count,
      notified: parentDispatch.count + teacherDispatch.count,
    };
  }
}
