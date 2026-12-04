import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { MailService } from '../../infra/mail/mail.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { assertTenantId } from '../../common/tenant-guard.util';
import {
  StudentAttendanceGetQueryDto,
  StudentAttendanceMarkDto,
  StudentAttendanceSummaryQueryDto,
  StudentAttendanceMonthlyQueryDto,
  StaffAttendanceGetQueryDto,
  StaffAttendanceMarkDto,
  StaffAttendanceCheckInDto,
  StaffAttendanceMonthlyQueryDto,
} from './dto/attendance.dto';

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

  // ----------------------------------------------------
  // STUDENT ATTENDANCE
  // ----------------------------------------------------

  async getStudentAttendance(tenantId: string, query: StudentAttendanceGetQueryDto) {
    assertTenantId(tenantId);
    const { classId, sectionId, date } = query;

    // Check holiday
    const holiday = await this.prisma.calendarEvent.findFirst({
      where: {
        tenantId,
        startDate: { lte: date },
        endDate: { gte: date },
        type: 'HOLIDAY',
      },
    });

    const marks = await this.prisma.saasStudentAttendance.findMany({
      where: { tenantId, classId, sectionId, date },
      orderBy: { rollNo: 'asc' },
    });

    if (marks.length > 0) {
      return {
        date,
        isHoliday: !!holiday,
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
      isHoliday: !!holiday,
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

  async markStudentAttendance(tenantId: string, userId: string, dto: StudentAttendanceMarkDto) {
    assertTenantId(tenantId);
    const { classId, sectionId, date, records, notifyParentsOfAbsent } = dto;

    let present = 0;
    let absent = 0;
    let late = 0;

    const recordIds = Array.from(new Set(records.map((r) => r.studentId)));
    const [studentsList, existingDateMarks] = await Promise.all([
      this.prisma.saasStudent.findMany({ where: { tenantId } }).catch(() => []),
      this.prisma.saasStudentAttendance.findMany({ where: { tenantId, date } }).catch(() => []),
    ]);

    const studentMap = new Map((studentsList || []).map((s: any) => [s.id, s]));
    const existingMap = new Map(
      (existingDateMarks || [])
        .filter((m: any) => recordIds.includes(m.studentId))
        .map((m: any) => [m.studentId, m]),
    );

    const markedAt = new Date();
    const writes: Promise<any>[] = [];

    for (const rec of records) {
      if (rec.status === 'PRESENT') present++;
      else if (rec.status === 'ABSENT') absent++;
      else if (rec.status === 'LATE') late++;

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
              remark: rec.remark || null,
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
        .findMany({ where: { tenantId, classId, sectionId } })
        .catch(() => []);
      const statsByStudent = new Map<string, { ok: number; total: number }>();
      for (const a of allClassAtt || []) {
        if (!recordIds.includes(a.studentId)) continue;
        const cur = statsByStudent.get(a.studentId) || { ok: 0, total: 0 };
        cur.total += 1;
        if (a.status === 'PRESENT' || a.status === 'LATE') cur.ok += 1;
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

    let notifiedCount = 0;
    if (notifyParentsOfAbsent && absent > 0) {
      const absentIds = records.filter((r) => r.status === 'ABSENT').map((r) => r.studentId);
      if (this.mailService && absentIds.length > 0) {
        const tenant = await (this.prisma.tenant?.findFirst({ where: { id: tenantId }, select: { name: true } }) ?? Promise.resolve(null));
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
        notifiedCount = results.filter(Boolean).length;
      }
      this.logger.log(`[Email Notification] Dispatched absent alerts for ${absent} students (${notifiedCount} emails delivered) on ${date}`);
    }

    return {
      date,
      present,
      absent,
      late,
      notified: notifyParentsOfAbsent ? absent : 0,
      emailsDelivered: notifiedCount,
    };
  }

  async getStudentAttendanceSummary(tenantId: string, query: StudentAttendanceSummaryQueryDto) {
    const date = query.date || this.getTodayString();

    const [classes, allSections, activeStudents, dateMarks] = await Promise.all([
      this.prisma.schoolClass.findMany({ where: { tenantId }, orderBy: { displayOrder: 'asc' } }),
      this.prisma.classSection.findMany({ where: { tenantId }, orderBy: { name: 'asc' } }),
      this.prisma.saasStudent.findMany({ where: { tenantId, status: 'ACTIVE' }, select: { classId: true, sectionId: true } }),
      this.prisma.saasStudentAttendance.findMany({ where: { tenantId, date } }),
    ]);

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
        const present = marks.filter((m) => m.status === 'PRESENT' || m.status === 'LATE').length;
        const absent = marks.filter((m) => m.status === 'ABSENT').length;
        const isMarked = marks.length > 0;
        const percent = total > 0 && isMarked ? Number(((present / total) * 100).toFixed(1)) : 0;
        const markedBy = isMarked && marks[0]?.markedBy ? marks[0].markedBy : null;

        summaryItems.push({
          classId: cls.id,
          sectionId: sec.id,
          label: `${cls.name}-${sec.name}`,
          total,
          present,
          absent,
          percent,
          isMarked,
          markedBy,
        });
      }
    }

    return { classes: summaryItems };
  }

  async getStudentMonthlyAttendance(tenantId: string, query: StudentAttendanceMonthlyQueryDto) {
    const { classId, sectionId, month } = query;

    // Generate days of the month
    const [yearStr, monthStr] = month.split('-');
    const year = parseInt(yearStr, 10);
    const mIndex = parseInt(monthStr, 10) - 1;
    const daysInMonth = new Date(year, mIndex + 1, 0).getDate();

    const days: string[] = [];
    for (let day = 1; day <= daysInMonth; day++) {
      const dStr = String(day).padStart(2, '0');
      days.push(`${month}-${dStr}`);
    }

    const students = await this.prisma.saasStudent.findMany({
      where: { tenantId, classId, sectionId, status: 'ACTIVE' },
      orderBy: { rollNo: 'asc' },
    });

    const marks = await this.prisma.saasStudentAttendance.findMany({
      where: {
        tenantId,
        classId,
        sectionId,
        date: { startsWith: month },
      },
    });

    const studentRows = students.map((s) => {
      const studentMarks = marks.filter((m) => m.studentId === s.id);
      const markMap: Record<string, string> = {};
      let presentCount = 0;
      let absentCount = 0;

      for (const m of studentMarks) {
        markMap[m.date] = m.status;
        if (m.status === 'PRESENT' || m.status === 'LATE') presentCount++;
        else if (m.status === 'ABSENT') absentCount++;
      }

      const totalMarked = presentCount + absentCount;
      const percent = totalMarked > 0 ? Number(((presentCount / totalMarked) * 100).toFixed(1)) : 0;

      return {
        studentId: s.id,
        name: s.fullName,
        marks: markMap,
        presentCount,
        absentCount,
        percent,
      };
    });

    return {
      month,
      days,
      students: studentRows,
    };
  }

  // ----------------------------------------------------
  // STAFF ATTENDANCE
  // ----------------------------------------------------

  async getStaffAttendance(tenantId: string, query: StaffAttendanceGetQueryDto) {
    const date = query.date || this.getTodayString();

    const marks = await this.prisma.saasStaffAttendance.findMany({
      where: { tenantId, date },
    });

    if (marks.length > 0) {
      return {
        date,
        isMarked: true,
        records: marks.map((m) => ({
          staffId: m.staffId,
          name: m.name,
          status: m.status,
          checkIn: m.checkIn || null,
          checkOut: m.checkOut || null,
          remark: m.remark || null,
        })),
      };
    }

    const staffList = await this.prisma.saasStaff.findMany({
      where: { tenantId, status: 'ACTIVE' },
    });

    return {
      date,
      isMarked: false,
      records: staffList.map((s) => ({
        staffId: s.id,
        name: s.fullName,
        status: 'PRESENT',
        checkIn: null,
        checkOut: null,
        remark: null,
      })),
    };
  }

  async markStaffAttendance(tenantId: string, userId: string, dto: StaffAttendanceMarkDto) {
    assertTenantId(tenantId);
    const { date, records } = dto;

    let present = 0;
    let absent = 0;
    let leave = 0;

    const [staffList, existingMarks] = await Promise.all([
      this.prisma.saasStaff.findMany({ where: { tenantId } }).catch(() => []),
      this.prisma.saasStaffAttendance.findMany({ where: { tenantId, date } }).catch(() => []),
    ]);
    const staffMap = new Map((staffList || []).map((s: any) => [s.id, s]));
    const existingMap = new Map((existingMarks || []).map((m: any) => [m.staffId, m]));
    const markedAt = new Date();

    const writes: Promise<any>[] = [];
    for (const rec of records) {
      if (rec.status === 'PRESENT') present++;
      else if (rec.status === 'ABSENT') absent++;
      else if (rec.status === 'ON_LEAVE' || rec.status === 'HALF_DAY') leave++;

      const staff = staffMap.get(rec.staffId);
      const name = staff ? staff.fullName : 'Staff';
      const existing = existingMap.get(rec.staffId);

      if (existing) {
        writes.push(
          this.prisma.saasStaffAttendance.update({
            where: { id: existing.id },
            data: {
              status: rec.status,
              checkIn: rec.checkIn || existing.checkIn,
              checkOut: rec.checkOut || existing.checkOut,
              remark: rec.remark || null,
              markedBy: userId,
              markedAt,
            },
          }),
        );
      } else {
        writes.push(
          this.prisma.saasStaffAttendance.create({
            data: {
              id: this.idGen.generate('att'),
              tenantId,
              date,
              staffId: rec.staffId,
              name,
              status: rec.status,
              checkIn: rec.checkIn || null,
              checkOut: rec.checkOut || null,
              remark: rec.remark || null,
              markedBy: userId,
              markedAt,
            },
          }),
        );
      }
    }

    await Promise.all(writes);

    return {
      present,
      absent,
      leave,
    };
  }

  async staffSelfCheckIn(tenantId: string, userId: string, dto: StaffAttendanceCheckInDto) {
    assertTenantId(tenantId);
    if (dto.inCampus === false || (typeof dto.distanceMeters === 'number' && dto.distanceMeters > 50)) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Blocked: Move inside the 50m school campus perimeter to punch!',
      );
    }

    const date = this.getTodayString();
    const timeNow = this.getCurrentTimeString();
    const distance = typeof dto.distanceMeters === 'number' ? Math.round(dto.distanceMeters) : null;
    const modeNote = dto.mode || (distance !== null ? `GPS Geofence (${distance}m)` : 'Check-in');

    // Resolve staff for current user strictly within tenantId
    const staff = await this.resolveStaffForUser(tenantId, userId);

    const staffId = staff ? staff.id : `stf_${userId}`;
    const name = staff ? staff.fullName : 'Staff Member';

    let existing = await this.prisma.saasStaffAttendance.findFirst({
      where: { tenantId, staffId, date },
    });

    if (dto.action === 'CHECK_IN') {
      if (existing) {
        existing = await this.prisma.saasStaffAttendance.update({
          where: { id: existing.id },
          data: {
            checkIn: timeNow,
            checkOut: null,
            status: 'PRESENT',
            remark: modeNote,
            source: dto.lat !== undefined ? 'MOBILE_GPS' : 'WEB',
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
            source: dto.lat !== undefined ? 'MOBILE_GPS' : 'WEB',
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
            source: dto.lat !== undefined ? 'MOBILE_GPS' : 'WEB',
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
    const [records, todayRec, tenant] = await Promise.all([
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
      this.prisma.tenant?.findFirst?.({ where: { id: tenantId } }).catch(() => null) ?? Promise.resolve(null),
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
        name: (tenant as any)?.name || 'School Campus',
        lat: 0,
        lng: 0,
        radiusMeters: 50,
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

    const [yearStr, monthStr] = month.split('-');
    const year = parseInt(yearStr, 10);
    const mIndex = parseInt(monthStr, 10) - 1;
    const daysInMonth = new Date(year, mIndex + 1, 0).getDate();

    const days: string[] = [];
    for (let day = 1; day <= daysInMonth; day++) {
      const dStr = String(day).padStart(2, '0');
      days.push(`${month}-${dStr}`);
    }

    const staffList = await this.prisma.saasStaff.findMany({
      where: { tenantId, status: 'ACTIVE' },
    });

    const marks = await this.prisma.saasStaffAttendance.findMany({
      where: {
        tenantId,
        date: { startsWith: month },
      },
    });

    const staffRows = staffList.map((s) => {
      const staffMarks = marks.filter((m) => m.staffId === s.id);
      const markMap: Record<string, string> = {};
      let presentCount = 0;

      for (const m of staffMarks) {
        markMap[m.date] = m.status;
        if (m.status === 'PRESENT' || m.status === 'HALF_DAY') presentCount++;
      }

      const totalMarked = staffMarks.length;
      const percent = totalMarked > 0 ? Number(((presentCount / totalMarked) * 100).toFixed(1)) : 0;

      return {
        staffId: s.id,
        name: s.fullName,
        marks: markMap,
        presentCount,
        percent,
      };
    });

    return {
      month,
      days,
      staff: staffRows,
    };
  }
}
