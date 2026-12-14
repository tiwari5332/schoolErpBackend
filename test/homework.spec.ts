import 'reflect-metadata';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import fs from 'fs';
import path from 'path';
import { HomeworkController } from '../src/modules/homework/homework.controller';
import { HomeworkService } from '../src/modules/homework/homework.service';
import { PrismaService } from '../src/infra/db/prisma.service';
import { IdGenerator } from '../src/common/id.generator';
import { Clock } from '../src/common/clock';
import { AuthGuard } from '../src/common/guards/auth.guard';
import { PermissionsGuard } from '../src/common/guards/permissions.guard';
import { EnvelopeInterceptor } from '../src/common/envelope.interceptor';
import { GlobalExceptionFilter } from '../src/common/exception.filter';
import { TokenService } from '../src/modules/auth/token.service';

function createHomeworkMockDb() {
  const tenantAlpha = 'ten_hw_alpha';
  const tenantBeta = 'ten_hw_beta';

  const tenants = [
    { id: tenantAlpha, name: 'Alpha School', slug: 'alpha-school', status: 'ACTIVE' },
    { id: tenantBeta, name: 'Beta School', slug: 'beta-school', status: 'ACTIVE' },
  ];

  const classes = [
    { id: 'cls_8', tenantId: tenantAlpha, name: 'Grade 8', displayOrder: 8 },
    { id: 'cls_9', tenantId: tenantAlpha, name: 'Grade 9', displayOrder: 9 },
    { id: 'cls_b8', tenantId: tenantBeta, name: 'Grade 8', displayOrder: 8 },
  ];

  const sections = [
    { id: 'sec_8a', tenantId: tenantAlpha, classId: 'cls_8', name: 'A', classTeacherId: 'stf_t1' },
    { id: 'sec_8b', tenantId: tenantAlpha, classId: 'cls_8', name: 'B', classTeacherId: 'stf_t2' },
    { id: 'sec_9a', tenantId: tenantAlpha, classId: 'cls_9', name: 'A', classTeacherId: 'stf_t2' },
    { id: 'sec_b8a', tenantId: tenantBeta, classId: 'cls_b8', name: 'A', classTeacherId: null },
  ];

  const staff = [
    {
      id: 'stf_t1',
      tenantId: tenantAlpha,
      userId: 'usr_t1',
      fullName: 'Asha Verma',
      email: 'asha@alpha.edu',
      phone: '9000000001',
      assignments: [{ classId: 'cls_8', sectionId: 'sec_8a', subjectId: 'sbj_math' }],
    },
    {
      id: 'stf_t2',
      tenantId: tenantAlpha,
      userId: 'usr_t2',
      fullName: 'Ramesh Gupta',
      email: 'ramesh@alpha.edu',
      phone: '9000000002',
      assignments: [
        { classId: 'cls_8', sectionId: 'sec_8b', subjectId: 'sbj_sci' },
        { classId: 'cls_9', sectionId: 'sec_9a', subjectId: 'sbj_sci' },
      ],
    },
    {
      id: 'stf_custom',
      tenantId: tenantAlpha,
      userId: 'usr_custom',
      fullName: 'Kavita Coordinator',
      email: 'kavita@alpha.edu',
      phone: '9000000003',
      assignments: [{ classId: 'cls_8', sectionId: 'sec_8a' }],
    },
  ];

  const students = [
    {
      id: 'stu_8a_1',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-001',
      rollNo: '01',
      fullName: 'Aarav Sharma',
      classId: 'cls_8',
      className: 'Grade 8',
      sectionId: 'sec_8a',
      sectionName: 'A',
      status: 'ACTIVE',
      email: 'aarav@alpha.edu',
      guardians: [{ name: 'Parent One', email: 'p1@alpha.edu', phone: '9111111111' }],
    },
    {
      id: 'stu_8a_2',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-002',
      rollNo: '02',
      fullName: 'Diya Patel',
      classId: 'cls_8',
      className: 'Grade 8',
      sectionId: 'sec_8a',
      sectionName: 'A',
      status: 'ACTIVE',
      email: 'diya@alpha.edu',
      guardians: [],
    },
    {
      id: 'stu_8b_1',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-003',
      rollNo: '01',
      fullName: 'Kabir Mehta',
      classId: 'cls_8',
      className: 'Grade 8',
      sectionId: 'sec_8b',
      sectionName: 'B',
      status: 'ACTIVE',
      email: 'kabir@alpha.edu',
      guardians: [{ name: 'Parent Two', email: 'p2@alpha.edu', phone: '9222222222' }],
    },
    {
      id: 'stu_8a_inactive',
      tenantId: tenantAlpha,
      admissionNo: 'ADM-004',
      rollNo: '03',
      fullName: 'Former Student',
      classId: 'cls_8',
      className: 'Grade 8',
      sectionId: 'sec_8a',
      sectionName: 'A',
      status: 'INACTIVE',
      email: 'former@alpha.edu',
      guardians: [],
    },
    {
      id: 'stu_b8_1',
      tenantId: tenantBeta,
      admissionNo: 'BETA-001',
      rollNo: '01',
      fullName: 'Beta Kid',
      classId: 'cls_b8',
      className: 'Grade 8',
      sectionId: 'sec_b8a',
      sectionName: 'A',
      status: 'ACTIVE',
      email: 'betakid@beta.edu',
      guardians: [],
    },
  ];

  const users = [
    { id: 'usr_admin', tenantId: tenantAlpha, name: 'Admin User', roleKey: 'ADMIN', email: 'admin@alpha.edu' },
    { id: 'usr_t1', tenantId: tenantAlpha, name: 'Asha Verma', roleKey: 'TEACHER', email: 'asha@alpha.edu', linkedStaffId: 'stf_t1' },
    { id: 'usr_t2', tenantId: tenantAlpha, name: 'Ramesh Gupta', roleKey: 'TEACHER', email: 'ramesh@alpha.edu', linkedStaffId: 'stf_t2' },
    { id: 'usr_custom', tenantId: tenantAlpha, name: 'Kavita Coordinator', roleKey: 'CUSTOM_ACADEMIC_HEAD', email: 'kavita@alpha.edu', linkedStaffId: 'stf_custom' },
    {
      id: 'usr_p1',
      tenantId: tenantAlpha,
      name: 'Parent One',
      roleKey: 'PARENT',
      email: 'p1@alpha.edu',
      phone: '9111111111',
      linkedStudentIds: ['stu_8a_1'],
    },
    {
      id: 'usr_p2',
      tenantId: tenantAlpha,
      name: 'Parent Two',
      roleKey: 'PARENT',
      email: 'p2@alpha.edu',
      phone: '9222222222',
      linkedStudentIds: ['stu_8b_1', 'stu_8a_inactive'],
    },
    {
      id: 'usr_s1',
      tenantId: tenantAlpha,
      name: 'Aarav Sharma',
      roleKey: 'STUDENT',
      email: 'aarav@alpha.edu',
      linkedStudentIds: ['stu_8a_1'],
    },
    { id: 'usr_beta', tenantId: tenantBeta, name: 'Beta Admin', roleKey: 'ADMIN', email: 'admin@beta.edu' },
  ];

  const homeworks: any[] = [];
  const submissions: any[] = [];
  const files: any[] = [];
  const notifications: any[] = [];
  const sequences = new Map<string, number>();

  const matchField = (actual: any, cond: any) => {
    if (cond === undefined) return true;
    if (cond === null) return actual == null;
    if (typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ('in' in cond && Array.isArray(cond.in)) return cond.in.includes(actual);
      return true;
    }
    return actual === cond;
  };

  const matchWhere = (row: any, where: any) => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (!matchField(row[k], v)) return false;
    }
    return true;
  };

  const formatHwWithStats = (h: any) => {
    const subs = submissions.filter((s) => s.tenant_id === h.tenant_id && s.homework_id === h.id);
    const tFile = files.find((f) => f.tenant_id === h.tenant_id && f.homework_id === h.id && f.student_id === null);
    return {
      ...h,
      submitted_count: subs.length,
      graded_count: subs.filter((s) => String(s.status || '').toUpperCase() === 'GRADED').length,
      file_id: tFile ? tFile.id : null,
    };
  };

  const filterHomeworksBySql = (sql: string, params: any[]) => {
    const tenantId = params[0];
    let list = homeworks.filter((h) => h.tenant_id === tenantId).map(formatHwWithStats);

    const applyParamFilter = (pattern: RegExp, fn: (row: any, val: any) => boolean) => {
      const m = pattern.exec(sql);
      if (m) {
        const idx = Number(m[1]) - 1;
        list = list.filter((row) => fn(row, params[idx]));
      }
    };

    applyParamFilter(/h\.class_id = \$(\d+)/, (r, v) => r.class_id === v);
    applyParamFilter(/h\.section_id = \$(\d+)/, (r, v) => r.section_id === v);
    applyParamFilter(/LOWER\(h\.subject\) = LOWER\(\$(\d+)\)/, (r, v) => String(r.subject).toLowerCase() === String(v).toLowerCase());

    const scopeWithClasses = /h\.teacher_id = ANY\(\$(\d+)::text\[\]\) OR \(h\.class_id = ANY\(\$(\d+)::text\[\]\) AND \(h\.section_id IS NULL OR h\.section_id = ANY\(\$(\d+)::text\[\]\) OR h\.class_id = ANY\(\$(\d+)::text\[\]\)\)\)/.exec(sql);
    if (scopeWithClasses) {
      const creatorIds: string[] = params[Number(scopeWithClasses[1]) - 1] || [];
      const clsIds: string[] = params[Number(scopeWithClasses[2]) - 1] || [];
      const secIds: string[] = params[Number(scopeWithClasses[3]) - 1] || [];
      const wholeIds: string[] = params[Number(scopeWithClasses[4]) - 1] || [];
      list = list.filter((r) => {
        if (creatorIds.includes(r.teacher_id)) return true;
        if (!clsIds.includes(r.class_id)) return false;
        return r.section_id === null || secIds.includes(r.section_id) || wholeIds.includes(r.class_id);
      });
    } else {
      const scopeCreatorOnly = /h\.teacher_id = ANY\(\$(\d+)::text\[\]\)/.exec(sql);
      if (scopeCreatorOnly) {
        const creatorIds: string[] = params[Number(scopeCreatorOnly[1]) - 1] || [];
        list = list.filter((r) => creatorIds.includes(r.teacher_id));
      }
    }

    if (sql.includes('h.total_students > 0 AND COALESCE(sub_stats.submitted_count, 0) >= h.total_students)')) {
      if (sql.includes('AND (h.total_students > 0')) {
        list = list.filter((r) => r.total_students > 0 && r.submitted_count >= r.total_students);
      } else {
        const overdueM = /h\.due_date < \$(\d+)/.exec(sql);
        const activeM = /h\.due_date >= \$(\d+)/.exec(sql);
        if (overdueM) {
          const today = params[Number(overdueM[1]) - 1];
          list = list.filter(
            (r) => r.due_date && r.due_date < today && !(r.total_students > 0 && r.submitted_count >= r.total_students),
          );
        } else if (activeM) {
          const today = params[Number(activeM[1]) - 1];
          list = list.filter(
            (r) => (!r.due_date || r.due_date >= today) && !(r.total_students > 0 && r.submitted_count >= r.total_students),
          );
        }
      }
    }

    list.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
    return list;
  };

  const prisma: any = {
    tenant: {
      findFirst: vi.fn(async ({ where }: any) => tenants.find((t) => matchWhere(t, where)) || null),
    },
    schoolClass: {
      findFirst: vi.fn(async ({ where }: any) => classes.find((c) => matchWhere(c, where)) || null),
    },
    classSection: {
      findFirst: vi.fn(async ({ where }: any) => sections.find((s) => matchWhere(s, where)) || null),
      findMany: vi.fn(async ({ where }: any) => sections.filter((s) => matchWhere(s, where))),
    },
    saasTimetableEntry: {
      findMany: vi.fn(async () => []),
    },
    saasStaff: {
      findFirst: vi.fn(async ({ where }: any) => staff.find((s) => matchWhere(s, where)) || null),
    },
    saasStudent: {
      findFirst: vi.fn(async ({ where }: any) => students.find((s) => matchWhere(s, where)) || null),
      findMany: vi.fn(async ({ where }: any) => students.filter((s) => matchWhere(s, where))),
      count: vi.fn(async ({ where }: any) => students.filter((s) => matchWhere(s, where)).length),
    },
    user: {
      findFirst: vi.fn(async ({ where }: any) => users.find((u) => matchWhere(u, where)) || null),
      findUnique: vi.fn(async ({ where }: any) => users.find((u) => matchWhere(u, where)) || null),
      findMany: vi.fn(async ({ where }: any) => users.filter((u) => matchWhere(u, where))),
    },
    saasNotification: {
      create: vi.fn(async ({ data }: any) => {
        const rec = { ...data, createdAt: new Date() };
        notifications.push(rec);
        return rec;
      }),
      createMany: vi.fn(async ({ data }: any) => {
        for (const item of data) {
          notifications.push({ ...item, createdAt: new Date() });
        }
        return { count: data.length };
      }),
    },
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: any[]) => {
      if (sql.includes('INSERT INTO saas_homeworks')) {
        const [
          id,
          tenant_id,
          class_id,
          section_id,
          class_name,
          subject,
          title,
          description,
          due_date,
          submission_type,
          max_marks,
          allow_late,
          attachment_name,
          attachment_url,
          attachment_mime_type,
          attachment_size_bytes,
          teacher_id,
          teacher_name,
          total_students,
        ] = params;
        const now = new Date();
        homeworks.push({
          id,
          tenant_id,
          class_id,
          section_id,
          class_name,
          subject,
          title,
          description,
          due_date,
          submission_type,
          max_marks,
          allow_late,
          attachment_name,
          attachment_url,
          attachment_mime_type,
          attachment_size_bytes,
          teacher_id,
          teacher_name,
          total_students,
          created_at: now,
          updated_at: now,
        });
        return 1;
      }

      if (sql.includes('UPDATE saas_homeworks')) {
        const [
          id,
          tenant_id,
          class_id,
          section_id,
          class_name,
          subject,
          title,
          description,
          due_date,
          submission_type,
          max_marks,
          allow_late,
          attachment_name,
          attachment_url,
          attachment_mime_type,
          attachment_size_bytes,
          total_students,
        ] = params;
        const idx = homeworks.findIndex((h) => h.id === id && h.tenant_id === tenant_id);
        if (idx === -1) return 0;
        homeworks[idx] = {
          ...homeworks[idx],
          class_id,
          section_id,
          class_name,
          subject,
          title,
          description,
          due_date,
          submission_type,
          max_marks,
          allow_late,
          attachment_name,
          attachment_url,
          attachment_mime_type,
          attachment_size_bytes,
          total_students,
          updated_at: new Date(),
        };
        return 1;
      }

      if (sql.includes('INSERT INTO saas_homework_files')) {
        const isTeacherNull = sql.includes('NULL, $4, $5');
        if (isTeacherNull) {
          const [id, tenant_id, homework_id, name, mime_type, size_bytes, content_base64, uploaded_by] = params;
          files.push({
            id,
            tenant_id,
            homework_id,
            student_id: null,
            name,
            mime_type,
            size_bytes,
            content_base64,
            uploaded_by,
            created_at: new Date(),
          });
        } else {
          const [id, tenant_id, homework_id, student_id, name, mime_type, size_bytes, content_base64, uploaded_by] = params;
          files.push({
            id,
            tenant_id,
            homework_id,
            student_id,
            name,
            mime_type,
            size_bytes,
            content_base64,
            uploaded_by,
            created_at: new Date(),
          });
        }
        return 1;
      }

      if (sql.includes('DELETE FROM saas_homework_files')) {
        if (sql.includes('student_id IS NULL')) {
          const [tid, hid] = params;
          for (let i = files.length - 1; i >= 0; i--) {
            if (files[i].tenant_id === tid && files[i].homework_id === hid && files[i].student_id === null) {
              files.splice(i, 1);
            }
          }
        } else if (sql.includes('student_id = $3')) {
          const [tid, hid, sid] = params;
          for (let i = files.length - 1; i >= 0; i--) {
            if (files[i].tenant_id === tid && files[i].homework_id === hid && files[i].student_id === sid) {
              files.splice(i, 1);
            }
          }
        } else {
          const [tid, hid] = params;
          for (let i = files.length - 1; i >= 0; i--) {
            if (files[i].tenant_id === tid && files[i].homework_id === hid) {
              files.splice(i, 1);
            }
          }
        }
        return 1;
      }

      if (sql.includes('DELETE FROM saas_homework_submissions')) {
        const [tid, hid] = params;
        for (let i = submissions.length - 1; i >= 0; i--) {
          if (submissions[i].tenant_id === tid && submissions[i].homework_id === hid) {
            submissions.splice(i, 1);
          }
        }
        return 1;
      }

      if (sql.includes('DELETE FROM saas_homeworks')) {
        const [tid, hid] = params;
        for (let i = homeworks.length - 1; i >= 0; i--) {
          if (homeworks[i].tenant_id === tid && homeworks[i].id === hid) {
            homeworks.splice(i, 1);
          }
        }
        return 1;
      }

      return 1;
    }),
    $queryRawUnsafe: vi.fn(async (sql: string, ...params: any[]) => {
      if (sql.includes('INSERT INTO saas_id_sequences')) {
        const key = params[0];
        const next = (sequences.get(key) || 0) + 1;
        sequences.set(key, next);
        return [{ last_val: next }];
      }

      if (sql.includes('FROM saas_section_subject_mappings')) {
        return [];
      }

      if (sql.includes('SELECT COUNT(*)::int AS total') && sql.includes('FROM saas_homeworks h')) {
        const matched = filterHomeworksBySql(sql, params);
        return [{ total: matched.length }];
      }

      if (sql.includes('SELECT h.*') && sql.includes('LIMIT $')) {
        const limit = Number(params[params.length - 2]);
        const offset = Number(params[params.length - 1]);
        const matched = filterHomeworksBySql(sql, params.slice(0, params.length - 2));
        return matched.slice(offset, offset + limit);
      }

      if (sql.includes('WHERE h.tenant_id = $1 AND h.id = $2')) {
        const [tid, hid] = params;
        const row = homeworks.find((h) => h.tenant_id === tid && h.id === hid);
        return row ? [formatHwWithStats(row)] : [];
      }

      if (sql.includes('SELECT id, class_id, section_id FROM saas_homeworks WHERE id = $1 AND tenant_id = $2')) {
        const [hid, tid] = params;
        const row = homeworks.find((h) => h.id === hid && h.tenant_id === tid);
        return row ? [{ id: row.id, class_id: row.class_id, section_id: row.section_id }] : [];
      }

      if (sql.includes('SELECT id, teacher_id FROM saas_homeworks WHERE id = $1 AND tenant_id = $2')) {
        const [hid, tid] = params;
        const row = homeworks.find((h) => h.id === hid && h.tenant_id === tid);
        return row ? [{ id: row.id, teacher_id: row.teacher_id }] : [];
      }

      if (sql.includes('SELECT id FROM saas_homeworks WHERE id = $1 AND tenant_id = $2')) {
        const [hid, tid] = params;
        const row = homeworks.find((h) => h.id === hid && h.tenant_id === tid);
        return row ? [{ id: row.id }] : [];
      }

      if (sql.includes('SELECT * FROM saas_homeworks WHERE id = $1 AND tenant_id = $2')) {
        const [hid, tid] = params;
        const row = homeworks.find((h) => h.id === hid && h.tenant_id === tid);
        return row ? [row] : [];
      }

      if (sql.includes('FROM saas_homeworks h') && sql.includes('h.class_id = $3')) {
        const [tid, sid, classId, sectionId] = params;
        return homeworks
          .filter(
            (h) =>
              h.tenant_id === tid &&
              h.class_id === classId &&
              (h.section_id === null || h.section_id === sectionId),
          )
          .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
          .map((h) => {
            const sub = submissions.find(
              (s) => s.tenant_id === tid && s.homework_id === h.id && s.student_id === sid,
            );
            const tf = files.find(
              (f) => f.tenant_id === tid && f.homework_id === h.id && f.student_id === null,
            );
            const sf = files.find(
              (f) => f.tenant_id === tid && f.homework_id === h.id && f.student_id === sid,
            );
            return {
              ...h,
              sub_status: sub?.status ?? null,
              sub_grade: sub?.grade ?? null,
              sub_score: sub?.score ?? null,
              sub_teacher_feedback: sub?.teacher_feedback ?? null,
              sub_attachment: sub?.attachment_name ?? null,
              sub_note: sub?.note ?? null,
              sub_submitted_at: sub?.submitted_at ?? null,
              sub_graded_at: sub?.graded_at ?? null,
              teacher_file_id: tf?.id ?? null,
              teacher_file_name: tf?.name ?? null,
              sub_file_id: sf?.id ?? null,
              sub_file_name: sf?.name ?? null,
            };
          });
      }

      if (sql.includes('INSERT INTO saas_homework_submissions')) {
        if (sql.includes('graded_by')) {
          const [id, tenant_id, homework_id, student_id, status, grade, score, teacher_feedback, graded_by] = params;
          const idx = submissions.findIndex(
            (s) => s.tenant_id === tenant_id && s.homework_id === homework_id && s.student_id === student_id,
          );
          const now = new Date();
          if (idx >= 0) {
            submissions[idx] = {
              ...submissions[idx],
              status,
              grade,
              score,
              teacher_feedback,
              graded_by,
              graded_at: now,
            };
            return [submissions[idx]];
          }
          const rec = {
            id,
            tenant_id,
            homework_id,
            student_id,
            status,
            grade,
            score,
            teacher_feedback,
            attachment_name: null,
            attachment_mime_type: null,
            attachment_size_bytes: 0,
            note: null,
            graded_by,
            graded_at: now,
            submitted_at: now,
          };
          submissions.push(rec);
          return [rec];
        } else {
          const [
            id,
            tenant_id,
            homework_id,
            student_id,
            attachment_name,
            attachment_mime_type,
            attachment_size_bytes,
            note,
          ] = params;
          const idx = submissions.findIndex(
            (s) => s.tenant_id === tenant_id && s.homework_id === homework_id && s.student_id === student_id,
          );
          const now = new Date();
          if (idx >= 0) {
            submissions[idx] = {
              ...submissions[idx],
              status: 'submitted',
              attachment_name: attachment_name ?? submissions[idx].attachment_name,
              attachment_mime_type: attachment_mime_type ?? submissions[idx].attachment_mime_type,
              attachment_size_bytes:
                attachment_name !== null ? attachment_size_bytes : submissions[idx].attachment_size_bytes,
              note,
              submitted_at: now,
            };
            return [submissions[idx]];
          }
          const rec = {
            id,
            tenant_id,
            homework_id,
            student_id,
            status: 'submitted',
            grade: null,
            score: null,
            teacher_feedback: null,
            attachment_name,
            attachment_mime_type,
            attachment_size_bytes,
            note,
            graded_by: null,
            graded_at: null,
            submitted_at: now,
          };
          submissions.push(rec);
          return [rec];
        }
      }

      if (sql.includes('SELECT * FROM saas_homework_submissions WHERE tenant_id = $1 AND homework_id = $2')) {
        const [tid, hid] = params;
        return submissions.filter((s) => s.tenant_id === tid && s.homework_id === hid);
      }

      if (sql.includes('FROM saas_homework_files')) {
        if (sql.includes('student_id IS NULL')) {
          const [tid, hid] = params;
          return files.filter((f) => f.tenant_id === tid && f.homework_id === hid && f.student_id === null);
        }
        if (sql.includes('student_id IS NOT NULL')) {
          const [tid, hid] = params;
          return files.filter((f) => f.tenant_id === tid && f.homework_id === hid && f.student_id !== null);
        }
        if (sql.includes('student_id = $3')) {
          const [tid, hid, sid] = params;
          return files.filter((f) => f.tenant_id === tid && f.homework_id === hid && f.student_id === sid);
        }
      }

      return [];
    }),
  };

  return { prisma, homeworks, submissions, files, notifications, tenantAlpha, tenantBeta };
}

describe('Homework Module — Attachments, Section Scoping, Grading & Security', () => {
  let app: NestFastifyApplication;
  let db: ReturnType<typeof createHomeworkMockDb>;
  const tokenService = new TokenService();

  const tokenFor = (opts: { userId: string; tenantId: string; roleKey: string; linkedStaffId?: string | null }) =>
    tokenService.generateAccessToken({
      id: opts.userId,
      tenantId: opts.tenantId,
      schoolId: opts.tenantId,
      roleId: `rol_${opts.roleKey.toLowerCase()}`,
      roleKey: opts.roleKey,
      roleName: opts.roleKey,
      linkedStaffId: opts.linkedStaffId ?? null,
      permissions: [],
    });

  beforeEach(async () => {
    db = createHomeworkMockDb();
    const idGen = new IdGenerator();
    const clock = new Clock();
    const reflector = new Reflector();
    Reflect.defineMetadata('design:paramtypes', [HomeworkService], HomeworkController);

    const moduleRef = await Test.createTestingModule({
      controllers: [HomeworkController],
      providers: [
        {
          provide: HomeworkService,
          useFactory: () => new HomeworkService(db.prisma, idGen, clock),
        },
        { provide: PrismaService, useValue: db.prisma },
      ],
    }).compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter({ bodyLimit: 8 * 1024 * 1024 }),
    );
    app.setGlobalPrefix('api/v1');
    app.useGlobalGuards(new AuthGuard(reflector), new PermissionsGuard(reflector));
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  it('configures 8 MB bodyLimit in src/server.ts and accepts > 1 MB base64 JSON attachment payloads', async () => {
    const serverSrc = fs.readFileSync(path.resolve(__dirname, '../src/server.ts'), 'utf8');
    expect(serverSrc).toContain('8 * 1024 * 1024');

    const t1Token = tokenFor({ userId: 'usr_t1', tenantId: db.tenantAlpha, roleKey: 'TEACHER', linkedStaffId: 'stf_t1' });
    // 1.5 MB raw PDF payload (> 1 MB old JSON limit, <= 5 MB file limit)
    const bigPdfPayload = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1.5 * 1024 * 1024, 65)]).toString('base64');

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${t1Token}` },
      payload: {
        classId: 'cls_8',
        sectionId: 'sec_8a',
        subject: 'Mathematics',
        title: 'Large Algebra Packet',
        dueDate: '2099-12-31',
        attachmentName: 'algebra_packet.pdf',
        attachmentMimeType: 'application/pdf',
        attachmentData: bigPdfPayload,
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.data.hasAttachment).toBe(true);
    expect(body.data.attachmentSizeBytes).toBeGreaterThan(1024 * 1024);
  });

  it('validates class/section ownership, MIME allowlist, 5 MB file cap, HTTP(S) URLs, and dispatches parent notifications', async () => {
    const t1Token = tokenFor({ userId: 'usr_t1', tenantId: db.tenantAlpha, roleKey: 'TEACHER', linkedStaffId: 'stf_t1' });
    const customToken = tokenFor({ userId: 'usr_custom', tenantId: db.tenantAlpha, roleKey: 'CUSTOM_ACADEMIC_HEAD', linkedStaffId: 'stf_custom' });
    const p1Token = tokenFor({ userId: 'usr_p1', tenantId: db.tenantAlpha, roleKey: 'PARENT' });

    // Parent blocked from creating homework
    const parentCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${p1Token}` },
      payload: {
        classId: 'cls_8',
        subject: 'Math',
        title: 'Unauthorized',
        dueDate: '2099-12-31',
      },
    });
    expect(parentCreate.statusCode).toBe(403);

    // Rejects section from another class
    const badSec = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${t1Token}` },
      payload: {
        classId: 'cls_8',
        sectionId: 'sec_9a',
        subject: 'Math',
        title: 'Bad Section',
        dueDate: '2099-12-31',
      },
    });
    expect(badSec.statusCode).toBe(422);

    // Rejects unsafe MIME type
    const badMime = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${t1Token}` },
      payload: {
        classId: 'cls_8',
        sectionId: 'sec_8a',
        subject: 'Math',
        title: 'Bad MIME',
        dueDate: '2099-12-31',
        attachmentName: 'evil.svg',
        attachmentMimeType: 'image/svg+xml',
        attachmentData: Buffer.from('<svg></svg>').toString('base64'),
      },
    });
    expect(badMime.statusCode).toBe(422);

    // Rejects > 5 MB decoded attachment
    const oversized = Buffer.alloc(5 * 1024 * 1024 + 128, 65).toString('base64');
    const badSize = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${t1Token}` },
      payload: {
        classId: 'cls_8',
        sectionId: 'sec_8a',
        subject: 'Math',
        title: 'Too Big',
        dueDate: '2099-12-31',
        attachmentName: 'huge.pdf',
        attachmentMimeType: 'application/pdf',
        attachmentData: oversized,
      },
    });
    expect(badSize.statusCode).toBe(422);

    // Rejects non-HTTP(S) URL
    const badUrl = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${t1Token}` },
      payload: {
        classId: 'cls_8',
        sectionId: 'sec_8a',
        subject: 'Math',
        title: 'XSS Link',
        dueDate: '2099-12-31',
        attachmentUrl: 'javascript:alert(1)',
      },
    });
    expect(badUrl.statusCode).toBe(422);

    // Custom academic staff role succeeds & notifies ONLY active parents of target class/section
    const okCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${customToken}` },
      payload: {
        classId: 'cls_8',
        sectionId: 'sec_8a',
        subject: 'Science',
        title: 'Photosynthesis Notes',
        dueDate: '2099-12-20',
        submissionType: 'FILE_ONLY',
        maxMarks: 25,
        allowLate: false,
        attachmentUrl: 'https://edu.example.com/worksheet',
        attachmentName: 'worksheet.pdf',
        attachmentMimeType: 'application/pdf',
        attachmentData: Buffer.from('%PDF-1.4\nWorksheet').toString('base64'),
      },
    });
    expect(okCreate.statusCode).toBe(201);
    const created = okCreate.json().data;
    expect(created.submissionType).toBe('FILE_ONLY');
    expect(created.maxMarks).toBe(25);
    expect(created.allowLate).toBe(false);
    expect(created.hasAttachment).toBe(true);
    expect(created.total).toBe(2); // 2 active students in cls_8/sec_8a

    // Only Parent 1 (active child in sec_8a) notified; Parent 2 (active child in sec_8b, inactive in sec_8a) NOT notified
    expect(db.notifications.length).toBe(1);
    expect(db.notifications[0].userId).toBe('usr_p1');
    expect(db.notifications[0].type).toBe('HOMEWORK');
  });

  it('scopes GET /homework by teacher assignment by default, respects assignedOnly=false, filters, updates, and deletes', async () => {
    const t1Token = tokenFor({ userId: 'usr_t1', tenantId: db.tenantAlpha, roleKey: 'TEACHER', linkedStaffId: 'stf_t1' });
    const t2Token = tokenFor({ userId: 'usr_t2', tenantId: db.tenantAlpha, roleKey: 'TEACHER', linkedStaffId: 'stf_t2' });
    const adminToken = tokenFor({ userId: 'usr_admin', tenantId: db.tenantAlpha, roleKey: 'ADMIN' });

    // T1 creates sec_8a homework (active)
    const hw1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${t1Token}` },
      payload: {
        classId: 'cls_8',
        sectionId: 'sec_8a',
        subject: 'Mathematics',
        title: 'Active 8A Math',
        dueDate: '2099-12-30',
        attachmentName: 'guide.txt',
        attachmentMimeType: 'text/plain',
        attachmentData: Buffer.from('Read chapter 3').toString('base64'),
      },
    });
    const hw1Id = hw1Res.json().data.id;

    // T2 creates sec_8b homework (overdue) and class-wide cls_8 homework
    const hw2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${t2Token}` },
      payload: {
        classId: 'cls_8',
        sectionId: 'sec_8b',
        subject: 'Physics',
        title: 'Overdue 8B Physics',
        dueDate: '2020-01-10',
      },
    });
    const hw2Id = hw2Res.json().data.id;

    await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        classId: 'cls_8',
        sectionId: null,
        subject: 'English',
        title: 'All Sections Grade 8 Essay',
        dueDate: '2099-12-25',
      },
    });

    // T1 default GET /homework -> assignedOnly defaults to true -> sees sec_8a & class-wide cls_8, NOT sec_8b
    const t1Scoped = await app.inject({
      method: 'GET',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(t1Scoped.statusCode).toBe(200);
    const t1Titles = t1Scoped.json().data.items.map((i: any) => i.title);
    expect(t1Titles).toContain('Active 8A Math');
    expect(t1Titles).toContain('All Sections Grade 8 Essay');
    expect(t1Titles).not.toContain('Overdue 8B Physics');

    // T1 with assignedOnly=false sees all 3
    const t1Unscoped = await app.inject({
      method: 'GET',
      url: '/api/v1/homework?assignedOnly=false',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(t1Unscoped.json().data.items.length).toBe(3);

    // Filter by status=OVERDUE as admin
    const overdueRes = await app.inject({
      method: 'GET',
      url: '/api/v1/homework?status=OVERDUE',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(overdueRes.json().data.items.map((i: any) => i.id)).toEqual([hw2Id]);

    // T2 cannot update T1's homework
    const forbiddenPut = await app.inject({
      method: 'PUT',
      url: `/api/v1/homework/${hw1Id}`,
      headers: { authorization: `Bearer ${t2Token}` },
      payload: { title: 'Hijacked' },
    });
    expect(forbiddenPut.statusCode).toBe(403);

    // T1 partially updates title & removes attachment without wiping subject/dueDate
    const okPut = await app.inject({
      method: 'PUT',
      url: `/api/v1/homework/${hw1Id}`,
      headers: { authorization: `Bearer ${t1Token}` },
      payload: { title: 'Updated 8A Math', removeAttachment: true },
    });
    expect(okPut.statusCode).toBe(200);
    expect(okPut.json().data.title).toBe('Updated 8A Math');
    expect(okPut.json().data.subject).toBe('Mathematics');
    expect(okPut.json().data.hasAttachment).toBe(false);

    // Removed attachment returns 404
    const missingAtt = await app.inject({
      method: 'GET',
      url: `/api/v1/homework/${hw1Id}/attachment`,
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(missingAtt.statusCode).toBe(404);

    // Delete missing homework -> 404
    const delMissing = await app.inject({
      method: 'DELETE',
      url: '/api/v1/homework/HWK-DOES-NOT-EXIST',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(delMissing.statusCode).toBe(404);

    // Deleted existing homework -> 204
    const delOk = await app.inject({
      method: 'DELETE',
      url: `/api/v1/homework/${hw2Id}`,
      headers: { authorization: `Bearer ${t2Token}` },
    });
    expect(delOk.statusCode).toBe(204);
  });

  it('enforces SAFE_INLINE_MIMES on non-inline attachments and FILE_ONLY enforcement on active homework', async () => {
    const t1Token = tokenFor({ userId: 'usr_t1', tenantId: db.tenantAlpha, roleKey: 'TEACHER', linkedStaffId: 'stf_t1' });
    const p1Token = tokenFor({ userId: 'usr_p1', tenantId: db.tenantAlpha, roleKey: 'PARENT' });

    const hwTxt = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${t1Token}` },
      payload: {
        classId: 'cls_8',
        sectionId: 'sec_8a',
        subject: 'Computer Science',
        title: 'TXT + File Only',
        dueDate: '2099-12-31',
        submissionType: 'FILE_ONLY',
        attachmentName: 'instructions.txt',
        attachmentMimeType: 'text/plain',
        attachmentData: Buffer.from('Write code').toString('base64'),
      },
    });
    expect(hwTxt.statusCode).toBe(201);
    const hwId = hwTxt.json().data.id;

    // text/plain is NOT in SAFE_INLINE_MIMES -> forced attachment disposition even with ?inline=1
    const attRes = await app.inject({
      method: 'GET',
      url: `/api/v1/homework/${hwId}/attachment?inline=1`,
      headers: { authorization: `Bearer ${p1Token}` },
    });
    expect(attRes.statusCode).toBe(200);
    expect(attRes.headers['x-content-type-options']).toBe('nosniff');
    expect(attRes.headers['content-disposition']).toBe('attachment; filename="instructions.txt"');

    // FILE_ONLY rejects note-only submission without attachmentData
    const missingFileSubmit = await app.inject({
      method: 'POST',
      url: `/api/v1/portal/children/stu_8a_1/homework/${hwId}/submit`,
      headers: { authorization: `Bearer ${p1Token}` },
      payload: { note: 'Only text no file' },
    });
    expect(missingFileSubmit.statusCode).toBe(422);

    // Filter GET /homework by subject and classId
    const filterRes = await app.inject({
      method: 'GET',
      url: '/api/v1/homework?classId=cls_8&subject=computer%20science',
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(filterRes.statusCode).toBe(200);
    expect(filterRes.json().data.items.map((x: any) => x.id)).toEqual([hwId]);

    // Submission attachment missing -> 404
    const noSubAtt = await app.inject({
      method: 'GET',
      url: `/api/v1/homework/${hwId}/submissions/stu_8a_1/attachment`,
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(noSubAtt.statusCode).toBe(404);
  });

  it('enforces attachment download permissions, portal section isolation, submission upload/no-fake-filename, and teacher grading', async () => {
    const t1Token = tokenFor({ userId: 'usr_t1', tenantId: db.tenantAlpha, roleKey: 'TEACHER', linkedStaffId: 'stf_t1' });
    const p1Token = tokenFor({ userId: 'usr_p1', tenantId: db.tenantAlpha, roleKey: 'PARENT' });
    const p2Token = tokenFor({ userId: 'usr_p2', tenantId: db.tenantAlpha, roleKey: 'PARENT' });
    const betaToken = tokenFor({ userId: 'usr_beta', tenantId: db.tenantBeta, roleKey: 'ADMIN' });

    // Create 8A homework (FILE_OR_NOTE, maxMarks: 10, allowLate: true) + 8B homework + late-blocked homework
    const hw8aRes = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${t1Token}` },
      payload: {
        classId: 'cls_8',
        sectionId: 'sec_8a',
        subject: 'English',
        title: 'Grammar Sheet',
        dueDate: '2099-12-31',
        submissionType: 'FILE_OR_NOTE',
        maxMarks: 10,
        allowLate: true,
        attachmentName: 'grammar"test.pdf',
        attachmentMimeType: 'application/pdf',
        attachmentData: Buffer.from('%PDF-1.4\nGrammar').toString('base64'),
      },
    });
    const hw8aId = hw8aRes.json().data.id;

    const hw8bRes = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${t1Token}` },
      payload: {
        classId: 'cls_8',
        sectionId: 'sec_8b',
        subject: 'English',
        title: '8B Only Sheet',
        dueDate: '2099-12-31',
      },
    });
    const hw8bId = hw8bRes.json().data.id;

    const hwClosedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/homework',
      headers: { authorization: `Bearer ${t1Token}` },
      payload: {
        classId: 'cls_8',
        sectionId: 'sec_8a',
        subject: 'History',
        title: 'Closed Past Due',
        dueDate: '2020-01-01',
        submissionType: 'FILE_ONLY',
        allowLate: false,
      },
    });
    const hwClosedId = hwClosedRes.json().data.id;

    // Parent 1 (active child in 8A) CAN download 8A attachment with sanitized filename & nosniff
    const p1Att = await app.inject({
      method: 'GET',
      url: `/api/v1/homework/${hw8aId}/attachment?inline=1`,
      headers: { authorization: `Bearer ${p1Token}` },
    });
    expect(p1Att.statusCode).toBe(200);
    expect(p1Att.headers['content-type']).toBe('application/pdf');
    expect(p1Att.headers['x-content-type-options']).toBe('nosniff');
    expect(p1Att.headers['content-disposition']).toBe('inline; filename="grammar_test.pdf"');
    expect(p1Att.rawPayload.toString('utf8')).toContain('%PDF-1.4');

    // Parent 2 (active child in 8B, INACTIVE child in 8A) is FORBIDDEN from 8A attachment
    const p2Att = await app.inject({
      method: 'GET',
      url: `/api/v1/homework/${hw8aId}/attachment`,
      headers: { authorization: `Bearer ${p2Token}` },
    });
    expect(p2Att.statusCode).toBe(403);

    // Cross-tenant admin gets 404
    const betaAtt = await app.inject({
      method: 'GET',
      url: `/api/v1/homework/${hw8aId}/attachment`,
      headers: { authorization: `Bearer ${betaToken}` },
    });
    expect(betaAtt.statusCode).toBe(404);

    // Parent 1's portal list sees 8A homeworks, NOT 8B homework
    const portalList = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_8a_1/homework',
      headers: { authorization: `Bearer ${p1Token}` },
    });
    expect(portalList.statusCode).toBe(200);
    const portalIds = portalList.json().data.items.map((x: any) => x.id);
    expect(portalIds).toContain(hw8aId);
    expect(portalIds).not.toContain(hw8bId);

    // Rejects late submission when allowLate === false
    const lateSubmit = await app.inject({
      method: 'POST',
      url: `/api/v1/portal/children/stu_8a_1/homework/${hwClosedId}/submit`,
      headers: { authorization: `Bearer ${p1Token}` },
      payload: {
        attachmentName: 'late.pdf',
        attachmentMimeType: 'application/pdf',
        attachmentData: Buffer.from('%PDF-1.4\nLate').toString('base64'),
      },
    });
    expect(lateSubmit.statusCode).toBe(422);

    // Rejects submitting to another section's homework (8B) -> 404
    const wrongSecSubmit = await app.inject({
      method: 'POST',
      url: `/api/v1/portal/children/stu_8a_1/homework/${hw8bId}/submit`,
      headers: { authorization: `Bearer ${p1Token}` },
      payload: { note: 'Trying wrong section' },
    });
    expect(wrongSecSubmit.statusCode).toBe(404);

    // Text-only submission does NOT fabricate *_Completed_Work.pdf
    const noteOnlySubmit = await app.inject({
      method: 'POST',
      url: `/api/v1/portal/children/stu_8a_1/homework/${hw8aId}/submit`,
      headers: { authorization: `Bearer ${p1Token}` },
      payload: { note: 'Completed in notebook' },
    });
    expect(noteOnlySubmit.statusCode).toBe(200);
    expect(noteOnlySubmit.json().data.attachment).toBeNull();
    expect(noteOnlySubmit.json().data.hasSubmissionAttachment).toBe(false);
    expect(noteOnlySubmit.json().data.note).toBe('Completed in notebook');

    // Resubmit with real image attachment
    const fileSubmit = await app.inject({
      method: 'POST',
      url: `/api/v1/portal/children/stu_8a_1/homework/${hw8aId}/submit`,
      headers: { authorization: `Bearer ${p1Token}` },
      payload: {
        note: 'Photo of completed sheet',
        attachmentName: 'answer_page.png',
        attachmentMimeType: 'image/png',
        attachmentData: Buffer.from('PNG_BYTES').toString('base64'),
      },
    });
    expect(fileSubmit.statusCode).toBe(200);
    expect(fileSubmit.json().data.attachment).toBe('answer_page.png');
    expect(fileSubmit.json().data.hasSubmissionAttachment).toBe(true);

    // Submissions list for teacher
    const subsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/homework/${hw8aId}/submissions`,
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(subsRes.statusCode).toBe(200);
    expect(subsRes.json().data.summary).toEqual({
      total: 2,
      submitted: 1,
      graded: 0,
      returned: 0,
      pending: 1,
    });

    // Rejects score > maxMarks
    const badScore = await app.inject({
      method: 'PATCH',
      url: `/api/v1/homework/${hw8aId}/submissions/stu_8a_1`,
      headers: { authorization: `Bearer ${t1Token}` },
      payload: { score: 15, grade: 'A+' },
    });
    expect(badScore.statusCode).toBe(422);

    // Grades stu_8a_1 (online submitted) AND stu_8a_2 (offline work)
    db.notifications.length = 0;
    const grade1 = await app.inject({
      method: 'PATCH',
      url: `/api/v1/homework/${hw8aId}/submissions/stu_8a_1`,
      headers: { authorization: `Bearer ${t1Token}` },
      payload: { status: 'GRADED', grade: 'A+', score: 9.5, teacherFeedback: 'Well done!', notifyParent: true },
    });
    expect(grade1.statusCode).toBe(200);
    expect(grade1.json().data.status).toBe('GRADED');
    expect(grade1.json().data.score).toBe(9.5);
    expect(grade1.json().data.hasAttachment).toBe(true);
    expect(db.notifications.some((n) => n.userId === 'usr_p1' && n.title.includes('Graded'))).toBe(true);

    const gradeOffline = await app.inject({
      method: 'PATCH',
      url: `/api/v1/homework/${hw8aId}/submissions/stu_8a_2`,
      headers: { authorization: `Bearer ${t1Token}` },
      payload: { status: 'GRADED', grade: 'B', score: 8, notifyParent: false },
    });
    expect(gradeOffline.statusCode).toBe(200);

    // Teacher & Parent 1 can download student's submission attachment; Parent 2 gets 403
    const tDownloadSub = await app.inject({
      method: 'GET',
      url: `/api/v1/homework/${hw8aId}/submissions/stu_8a_1/attachment`,
      headers: { authorization: `Bearer ${t1Token}` },
    });
    expect(tDownloadSub.statusCode).toBe(200);
    expect(tDownloadSub.headers['x-content-type-options']).toBe('nosniff');
    expect(tDownloadSub.rawPayload.toString('utf8')).toBe('PNG_BYTES');

    const p2DownloadSub = await app.inject({
      method: 'GET',
      url: `/api/v1/homework/${hw8aId}/submissions/stu_8a_1/attachment`,
      headers: { authorization: `Bearer ${p2Token}` },
    });
    expect(p2DownloadSub.statusCode).toBe(403);

    // Portal child list now reflects graded status, feedback, and both attachments
    const portalAfter = await app.inject({
      method: 'GET',
      url: '/api/v1/portal/children/stu_8a_1/homework?status=graded',
      headers: { authorization: `Bearer ${p1Token}` },
    });
    expect(portalAfter.statusCode).toBe(200);
    expect(portalAfter.json().data.items.length).toBe(1);
    const gradedItem = portalAfter.json().data.items[0];
    expect(gradedItem.grade).toBe('A+');
    expect(gradedItem.score).toBe(9.5);
    expect(gradedItem.teacherFeedback).toBe('Well done!');
    expect(gradedItem.note).toBe('Photo of completed sheet');
    expect(gradedItem.hasTeacherAttachment).toBe(true);
    expect(gradedItem.hasSubmissionAttachment).toBe(true);
    expect(gradedItem.teacherAttachment).toBe('grammar"test.pdf');
    expect(gradedItem.submissionAttachment).toBe('answer_page.png');
  });
});
