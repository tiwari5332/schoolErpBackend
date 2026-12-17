import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../infra/db/prisma.service';
import { IdGenerator } from './id.generator';

/**
 * Safely converts any legacy non-readable ULID/timestamp IDs (`stu_01m...`, `stf_01...`, `cls_01...`,
 * `dep_01...`, etc.) in the database into human-readable `<SCHOOL_CODE>-<ENTITY>-<NNNN>` IDs
 * while updating all reference columns and syncing `saas_id_sequences`.
 */
@Injectable()
export class IdMigrationService implements OnModuleInit {
  private readonly logger = new Logger(IdMigrationService.name);
  private static readonly READABLE_PATTERN = /^[A-Z0-9]{2,8}-[A-Z0-9]{2,6}-\d{4,}$/;
  private static readonly MIGRATION_MARKER_KEY = '__SYS:LEGACY_ID_MIGRATION_V1__';
  private existingTables = new Set<string>();
  private migrationPromise: Promise<void> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    // Never block serverless/production cold-start HTTP handling waiting on full-database ID scans
    if (
      process.env.FORCE_LEGACY_ID_MIGRATION !== 'true' &&
      (process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL))
    ) {
      void this.migrateLegacyIdsSafely();
      return;
    }
    await this.migrateLegacyIdsSafely();
  }

  private needsMigration(id?: string | null): boolean {
    if (!id) return false;
    return !IdMigrationService.READABLE_PATTERN.test(id);
  }

  private async migrateLegacyIdsSafely() {
    if (this.migrationPromise) return this.migrationPromise;
    this.migrationPromise = this.runLegacyIdMigration();
    return this.migrationPromise;
  }

  private async runLegacyIdMigration() {
    if (!this.prisma?.$queryRawUnsafe || !this.prisma?.$executeRawUnsafe) return;

    try {
      if (process.env.FORCE_LEGACY_ID_MIGRATION !== 'true') {
        try {
          const markerRows: Array<{ last_val?: number }> = await this.prisma.$queryRawUnsafe(
            `SELECT last_val FROM saas_id_sequences WHERE seq_key = $1 LIMIT 1`,
            IdMigrationService.MIGRATION_MARKER_KEY,
          );
          if (Array.isArray(markerRows) && Number(markerRows[0]?.last_val || 0) >= 1) {
            return;
          }
        } catch {
          // Table doesn't exist yet; continue with one-time bootstrap check
        }
      }

      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_id_sequences (
          seq_key VARCHAR(96) PRIMARY KEY,
          last_val INTEGER NOT NULL DEFAULT 0
        );
      `);

      const [tableRows, tenants] = await Promise.all([
        this.prisma.$queryRawUnsafe<Array<{ table_name: string }>>(
          `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
        ),
        this.prisma.$queryRawUnsafe<Array<{ id: string; slug: string; name: string }>>(
          `SELECT id, slug, name FROM tenants`,
        ).catch(() => []),
      ]);
      this.existingTables = new Set((tableRows || []).map((r) => r.table_name));
      if (!this.existingTables.has('tenants')) return;

      if (Array.isArray(tenants) && tenants.length > 0) {
        for (const tenant of tenants) {
          const schoolCode = IdGenerator.schoolCodeFromSlug(tenant.name || tenant.slug || tenant.id);
          await this.healSplitMigratedClasses(tenant.id);
          await this.migrateTenantEntities(tenant.id, schoolCode);
        }
      }

      await this.safeExec(
        `INSERT INTO saas_id_sequences (seq_key, last_val)
         VALUES ($1, 1)
         ON CONFLICT (seq_key) DO UPDATE SET last_val = 1`,
        IdMigrationService.MIGRATION_MARKER_KEY,
      );
    } catch (err: any) {
      // Do not fail application startup in mocked/unreachable DB environments
      this.logger.warn(`Legacy ID migration skipped or partial: ${err?.message || err}`);
    }
  }

  private async healSplitMigratedClasses(tenantId: string) {
    try {
      const migRows: Array<{ id: string; name: string }> = await this.prisma.$queryRawUnsafe(
        `SELECT id, name FROM school_classes WHERE tenant_id = $1 AND name LIKE '%__MIG_%'`,
        tenantId,
      );
      if (!Array.isArray(migRows) || migRows.length === 0) return;

      for (const mig of migRows) {
        const origName = mig.name.replace(/__MIG_\d+$/, '');
        const dupRows: Array<{ id: string }> = await this.prisma.$queryRawUnsafe(
          `SELECT id FROM school_classes WHERE tenant_id = $1 AND name = $2 AND id <> $3`,
          tenantId,
          origName,
          mig.id,
        );

        for (const dup of dupRows || []) {
          // Move any children attached to the duplicate row back onto mig.id, then remove dup
          await this.safeExec(`UPDATE class_sections SET class_id = $1 WHERE class_id = $2`, mig.id, dup.id);
          await this.safeExec(`UPDATE saas_students SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, mig.id, tenantId, dup.id);
          await this.safeExec(`UPDATE saas_student_attendance SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, mig.id, tenantId, dup.id);
          await this.safeExec(`UPDATE saas_timetable_entries SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, mig.id, tenantId, dup.id);
          await this.safeExec(`UPDATE saas_timetable_substitutions SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, mig.id, tenantId, dup.id);
          await this.safeExec(`UPDATE saas_exam_papers SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, mig.id, tenantId, dup.id);
          await this.safeExec(`UPDATE saas_exam_marks SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, mig.id, tenantId, dup.id);
          await this.safeExec(`UPDATE saas_fee_structures SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, mig.id, tenantId, dup.id);
          await this.safeExec(
            `UPDATE saas_exams SET class_ids = REPLACE(class_ids::text, $1, $2)::jsonb WHERE tenant_id = $3 AND class_ids::text LIKE $4`,
            dup.id,
            mig.id,
            tenantId,
            `%${dup.id}%`,
          );
          await this.safeExec(
            `UPDATE saas_notices SET target_class_ids = REPLACE(target_class_ids::text, $1, $2)::jsonb WHERE tenant_id = $3 AND target_class_ids::text LIKE $4`,
            dup.id,
            mig.id,
            tenantId,
            `%${dup.id}%`,
          );
          await this.safeExec(`DELETE FROM school_classes WHERE id = $1`, dup.id);
        }

        await this.safeExec(`UPDATE school_classes SET name = $1 WHERE id = $2`, origName, mig.id);
      }
    } catch {
      // Ignore safely
    }
  }

  private async safeExec(sql: string, ...params: any[]) {
    if (this.existingTables.size > 0) {
      const m = sql.trim().match(/^(?:UPDATE|DELETE\s+FROM|INSERT\s+INTO)\s+([a-zA-Z0-9_]+)/i);
      if (m && !this.existingTables.has(m[1])) {
        return;
      }
    }
    try {
      await this.prisma.$executeRawUnsafe(sql, ...params);
    } catch {
      // Ignore if optional table/column doesn't exist yet
    }
  }

  private async syncSequence(tenantId: string, schoolCode: string, entity: string, count: number) {
    if (count <= 0) return;
    for (const seqKey of [`${tenantId}:${entity}`, `${schoolCode}:${entity}`]) {
      await this.safeExec(
        `INSERT INTO saas_id_sequences (seq_key, last_val)
         VALUES ($1, $2)
         ON CONFLICT (seq_key) DO UPDATE SET last_val = GREATEST(saas_id_sequences.last_val, $2)`,
        seqKey,
        count,
      );
    }
  }

  private extractMaxSeq(rows: Array<{ id: string }>, prefix: string): number {
    let max = 0;
    const regex = new RegExp(`^${prefix}-(\\d+)$`);
    for (const r of rows) {
      const m = String(r.id || '').match(regex);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return max;
  }

  private async migrateTenantEntities(tenantId: string, schoolCode: string) {
    // 1. Departments
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_departments', 'DEP', async (oldId, newId) => {
      await this.safeExec(`UPDATE school_classes SET department_id = $1 WHERE tenant_id = $2 AND department_id = $3`, newId, tenantId, oldId);
    });

    // 2. School Classes (has ClassSection FK, so use temporary clone + child update + delete old)
    try {
      const classes: Array<{ id: string; name: string; display_order: number; subject_ids: any; created_at: Date; department_id?: string | null; stream?: string | null }> =
        await this.prisma.$queryRawUnsafe(
          `SELECT id, name, display_order, subject_ids, created_at FROM school_classes WHERE tenant_id = $1 ORDER BY display_order ASC, created_at ASC`,
          tenantId,
        );
      if (Array.isArray(classes) && classes.some((c) => this.needsMigration(c.id))) {
        const prefix = `${schoolCode}-CLS`;
        const globalPrefixRows: Array<{ id: string }> = await this.prisma.$queryRawUnsafe(
          `SELECT id FROM school_classes WHERE id LIKE $1`,
          `${prefix}-%`,
        );
        let seq = this.extractMaxSeq(globalPrefixRows, prefix);
        for (const cls of classes) {
          if (!this.needsMigration(cls.id)) continue;
          seq += 1;
          const newId = `${prefix}-${String(seq).padStart(4, '0')}`;
          const oldId = cls.id;
          const tmpName = `${cls.name}__MIG_${seq}`;

          // Clone row under tmp name, repoint all children, delete old, restore name
          await this.safeExec(
            `INSERT INTO school_classes (id, tenant_id, name, display_order, subject_ids, created_at, updated_at)
             SELECT $1, tenant_id, $2, display_order, subject_ids, created_at, NOW() FROM school_classes WHERE id = $3`,
            newId,
            tmpName,
            oldId,
          );
          await this.safeExec(`UPDATE school_classes SET department_id = old.department_id, stream = old.stream FROM (SELECT department_id, stream FROM school_classes WHERE id = $1) old WHERE school_classes.id = $2`, oldId, newId);
          await this.safeExec(`UPDATE class_sections SET class_id = $1 WHERE class_id = $2`, newId, oldId);
          await this.safeExec(`UPDATE saas_students SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, newId, tenantId, oldId);
          await this.safeExec(`UPDATE saas_student_attendance SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, newId, tenantId, oldId);
          await this.safeExec(`UPDATE saas_timetable_entries SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, newId, tenantId, oldId);
          await this.safeExec(`UPDATE saas_timetable_substitutions SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, newId, tenantId, oldId);
          await this.safeExec(`UPDATE saas_exam_papers SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, newId, tenantId, oldId);
          await this.safeExec(`UPDATE saas_exam_marks SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, newId, tenantId, oldId);
          await this.safeExec(`UPDATE saas_fee_structures SET class_id = $1 WHERE tenant_id = $2 AND class_id = $3`, newId, tenantId, oldId);
          await this.safeExec(
            `UPDATE saas_exams SET class_ids = REPLACE(class_ids::text, $1, $2)::jsonb WHERE tenant_id = $3 AND class_ids::text LIKE $4`,
            oldId,
            newId,
            tenantId,
            `%${oldId}%`,
          );
          await this.safeExec(
            `UPDATE saas_notices SET target_class_ids = REPLACE(target_class_ids::text, $1, $2)::jsonb WHERE tenant_id = $3 AND target_class_ids::text LIKE $4`,
            oldId,
            newId,
            tenantId,
            `%${oldId}%`,
          );
          await this.safeExec(`DELETE FROM school_classes WHERE id = $1`, oldId);
          await this.safeExec(`UPDATE school_classes SET name = $1 WHERE id = $2`, cls.name, newId);
        }
        await this.syncSequence(tenantId, schoolCode, 'CLS', seq);
      }
    } catch {
      // Ignore if table not present
    }

    // 3. Class Sections
    await this.migrateSimpleTable(tenantId, schoolCode, 'class_sections', 'SEC', async (oldId, newId) => {
      await this.safeExec(`UPDATE saas_students SET section_id = $1 WHERE tenant_id = $2 AND section_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_student_attendance SET section_id = $1 WHERE tenant_id = $2 AND section_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_timetable_entries SET section_id = $1 WHERE tenant_id = $2 AND section_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_timetable_substitutions SET section_id = $1 WHERE tenant_id = $2 AND section_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_exam_marks SET section_id = $1 WHERE tenant_id = $2 AND section_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_section_subject_mappings SET section_id = $1 WHERE tenant_id = $2 AND section_id = $3`, newId, tenantId, oldId);
    });

    // 4. Subjects
    await this.migrateSimpleTable(tenantId, schoolCode, 'school_subjects', 'SBJ', async (oldId, newId) => {
      await this.safeExec(`UPDATE saas_exam_papers SET subject_id = $1 WHERE tenant_id = $2 AND subject_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_exam_marks SET subject_id = $1 WHERE tenant_id = $2 AND subject_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_timetable_entries SET subject_id = $1 WHERE tenant_id = $2 AND subject_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_section_subject_mappings SET subject_id = $1 WHERE tenant_id = $2 AND subject_id = $3`, newId, tenantId, oldId);
      await this.safeExec(
        `UPDATE school_classes SET subject_ids = REPLACE(subject_ids::text, $1, $2)::jsonb WHERE tenant_id = $3 AND subject_ids::text LIKE $4`,
        oldId,
        newId,
        tenantId,
        `%${oldId}%`,
      );
    });

    // 5. Staff
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_staff', 'STF', async (oldId, newId) => {
      await this.safeExec(`UPDATE class_sections SET class_teacher_id = $1 WHERE tenant_id = $2 AND class_teacher_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_leaves SET staff_id = $1 WHERE tenant_id = $2 AND staff_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_staff_attendance SET staff_id = $1 WHERE tenant_id = $2 AND staff_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_timetable_entries SET teacher_id = $1 WHERE tenant_id = $2 AND teacher_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_timetable_substitutions SET absent_teacher_id = $1 WHERE tenant_id = $2 AND absent_teacher_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_timetable_substitutions SET substitute_teacher_id = $1 WHERE tenant_id = $2 AND substitute_teacher_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_departments SET hod_id = $1 WHERE tenant_id = $2 AND hod_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_section_subject_mappings SET teacher_id = $1 WHERE tenant_id = $2 AND teacher_id = $3`, newId, tenantId, oldId);
      await this.safeExec(
        `UPDATE saas_departments SET teacher_ids = REPLACE(teacher_ids::text, $1, $2)::jsonb WHERE tenant_id = $3 AND teacher_ids::text LIKE $4`,
        oldId,
        newId,
        tenantId,
        `%${oldId}%`,
      );
    });

    // 6. Students (`STD` as explicitly requested!)
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_students', 'STD', async (oldId, newId) => {
      await this.safeExec(`UPDATE saas_student_attendance SET student_id = $1 WHERE tenant_id = $2 AND student_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_student_fee_lines SET student_id = $1 WHERE tenant_id = $2 AND student_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_fee_payments SET student_id = $1 WHERE tenant_id = $2 AND student_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_fee_concessions SET student_id = $1 WHERE tenant_id = $2 AND student_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_exam_marks SET student_id = $1 WHERE tenant_id = $2 AND student_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_student_leaves SET student_id = $1 WHERE tenant_id = $2 AND student_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_chat_threads SET student_id = $1 WHERE tenant_id = $2 AND student_id = $3`, newId, tenantId, oldId);
    });

    // 7. Remaining tenant-scoped modules
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_academic_sessions', 'SES');
    await this.migrateSimpleTable(tenantId, schoolCode, 'grade_scales', 'GRS');
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_periods', 'PER', async (oldId, newId) => {
      await this.safeExec(`UPDATE saas_timetable_entries SET period_id = $1 WHERE tenant_id = $2 AND period_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_timetable_substitutions SET period_id = $1 WHERE tenant_id = $2 AND period_id = $3`, newId, tenantId, oldId);
    });
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_exams', 'EXM', async (oldId, newId) => {
      await this.safeExec(`UPDATE saas_exam_papers SET exam_id = $1 WHERE tenant_id = $2 AND exam_id = $3`, newId, tenantId, oldId);
      await this.safeExec(`UPDATE saas_exam_marks SET exam_id = $1 WHERE tenant_id = $2 AND exam_id = $3`, newId, tenantId, oldId);
    });
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_exam_papers', 'PPR', async (oldId, newId) => {
      await this.safeExec(`UPDATE saas_exam_marks SET paper_id = $1 WHERE tenant_id = $2 AND paper_id = $3`, newId, tenantId, oldId);
    });
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_fee_categories', 'FCAT', async (oldId, newId) => {
      await this.safeExec(`UPDATE saas_student_fee_lines SET category_id = $1 WHERE tenant_id = $2 AND category_id = $3`, newId, tenantId, oldId);
    });
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_fee_structures', 'FSTR');
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_student_fee_lines', 'FLN');
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_fee_payments', 'PAY');
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_fee_concessions', 'FCON');
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_notices', 'NTC');
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_leaves', 'LEV');
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_student_leaves', 'SLE');
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_calendar_events', 'EVT');
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_approvals', 'APR');
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_timetable_entries', 'TTB');
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_classrooms', 'RM');
    await this.migrateSimpleTable(tenantId, schoolCode, 'saas_houses', 'HS');
  }

  private async migrateSimpleTable(
    tenantId: string,
    schoolCode: string,
    tableName: string,
    entityCode: string,
    onAfterRename?: (oldId: string, newId: string) => Promise<void>,
  ) {
    if (this.existingTables.size > 0 && !this.existingTables.has(tableName)) {
      return;
    }
    try {
      const rows: Array<{ id: string }> = await this.prisma.$queryRawUnsafe(
        `SELECT id FROM ${tableName} WHERE tenant_id = $1 ORDER BY created_at ASC`,
        tenantId,
      );
      if (!Array.isArray(rows) || !rows.some((r) => this.needsMigration(r.id))) return;

      const prefix = `${schoolCode}-${entityCode}`;
      const globalPrefixRows: Array<{ id: string }> = await this.prisma.$queryRawUnsafe(
        `SELECT id FROM ${tableName} WHERE id LIKE $1`,
        `${prefix}-%`,
      );
      let seq = this.extractMaxSeq(globalPrefixRows, prefix);

      for (const r of rows) {
        if (!this.needsMigration(r.id)) continue;
        seq += 1;
        const newId = `${prefix}-${String(seq).padStart(4, '0')}`;
        await this.prisma.$executeRawUnsafe(
          `UPDATE ${tableName} SET id = $1 WHERE id = $2 AND tenant_id = $3`,
          newId,
          r.id,
          tenantId,
        );
        if (onAfterRename) {
          await onAfterRename(r.id, newId);
        }
      }
      await this.syncSequence(tenantId, schoolCode, entityCode, seq);
    } catch {
      // Ignore tables without created_at or not yet created
    }
  }
}

