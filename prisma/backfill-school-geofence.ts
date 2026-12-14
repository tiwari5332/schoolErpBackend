import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';

export const DEFAULT_BACKFILL_CAMPUS_LAT = 28.6139;
export const DEFAULT_BACKFILL_CAMPUS_LNG = 77.209;
export const DEFAULT_BACKFILL_GEOFENCE_RADIUS_METERS = 50;

export interface BackfillGeofenceOptions {
  lat?: number;
  lng?: number;
  defaultRadiusMeters?: number;
}

export interface BackfillTenantRecord {
  id: string;
}

export interface BackfillPrismaClient {
  tenant: {
    findMany: (args?: any) => Promise<BackfillTenantRecord[]>;
  };
  $queryRawUnsafe?: <T = any>(query: string, ...values: any[]) => Promise<T>;
  $executeRawUnsafe?: (query: string, ...values: any[]) => Promise<number>;
  $disconnect?: () => Promise<void>;
}

export interface BackfillGeofenceResult {
  totalTenantsScanned: number;
  tenantsUpdated: number;
  tenantsPreserved: number;
  tenantColumnsPresent: boolean;
  preferencesTablePresent: boolean;
  preferencesUpdated: number;
  preferencesPreserved: number;
  coordinates: {
    lat: number;
    lng: number;
    defaultRadiusMeters: number;
  };
}

interface TenantGeofenceColumnRow {
  campusLat: number | null;
  campusLng: number | null;
  geofenceRadiusMeters: number | null;
}

function isValidCoordinate(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isValidPositiveRadius(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function normalizePrefData(raw: unknown): Record<string, any> | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, any>;
  }
  return null;
}

async function ensurePreferencesTable(prisma: BackfillPrismaClient): Promise<boolean> {
  if (typeof prisma.$executeRawUnsafe === 'function') {
    try {
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_tenant_preferences (
          tenant_id VARCHAR(64) PRIMARY KEY,
          data JSONB NOT NULL,
          updated_at TIMESTAMP DEFAULT NOW()
        );
      `);
    } catch {
      // Fall through to to_regclass check
    }
  }
  return doesPreferencesTableExist(prisma);
}

async function doesPreferencesTableExist(prisma: BackfillPrismaClient): Promise<boolean> {
  if (typeof prisma.$queryRawUnsafe !== 'function') return false;
  try {
    const rows = await prisma.$queryRawUnsafe<Array<{ reg?: string | null }>>(
      `SELECT COALESCE(to_regclass('saas_tenant_preferences'), to_regclass('public.saas_tenant_preferences'))::text AS reg`,
    );
    return Boolean(Array.isArray(rows) && rows[0]?.reg);
  } catch {
    return false;
  }
}

async function fetchAllTenantIds(prisma: BackfillPrismaClient): Promise<string[]> {
  const BATCH_SIZE = 200;
  const tenantIds: string[] = [];
  const seenIds = new Set<string>();
  let skip = 0;

  while (true) {
    const batch = await prisma.tenant.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
      skip,
      take: BATCH_SIZE,
    });

    if (!Array.isArray(batch) || batch.length === 0) break;

    let addedInBatch = 0;
    for (const row of batch) {
      if (!row || typeof row.id !== 'string' || seenIds.has(row.id)) continue;
      seenIds.add(row.id);
      tenantIds.push(row.id);
      addedInBatch += 1;
    }

    if (batch.length < BATCH_SIZE || addedInBatch === 0) break;
    skip += batch.length;
  }

  return tenantIds;
}

async function fetchTenantGeofenceColumns(
  prisma: BackfillPrismaClient,
  tenantIds: string[],
): Promise<{
  columnsPresent: boolean;
  hasRadiusColumn: boolean;
  byTenantId: Map<string, TenantGeofenceColumnRow>;
}> {
  const byTenantId = new Map<string, TenantGeofenceColumnRow>();
  if (typeof prisma.$queryRawUnsafe !== 'function') {
    return { columnsPresent: false, hasRadiusColumn: false, byTenantId };
  }

  let hasLat = false;
  let hasLng = false;
  let hasRadiusColumn = false;

  try {
    const colRows = await prisma.$queryRawUnsafe<Array<{ column_name?: string }>>(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'tenants'
         AND column_name IN ('campus_lat', 'campus_lng', 'geofence_radius_meters')`,
    );
    const cols = new Set(
      (Array.isArray(colRows) ? colRows : [])
        .map((r) => String(r?.column_name || '').toLowerCase())
        .filter(Boolean),
    );
    hasLat = cols.has('campus_lat');
    hasLng = cols.has('campus_lng');
    hasRadiusColumn = cols.has('geofence_radius_meters');
  } catch {
    return { columnsPresent: false, hasRadiusColumn: false, byTenantId };
  }

  if (!hasLat || !hasLng) {
    return { columnsPresent: false, hasRadiusColumn: false, byTenantId };
  }

  const selectCols = hasRadiusColumn
    ? `id, campus_lat, campus_lng, geofence_radius_meters`
    : `id, campus_lat, campus_lng`;

  const CHUNK_SIZE = 200;
  try {
    for (let i = 0; i < tenantIds.length; i += CHUNK_SIZE) {
      const chunkIds = tenantIds.slice(i, i + CHUNK_SIZE);
      const rows = await prisma.$queryRawUnsafe<any[]>(
        `SELECT ${selectCols} FROM tenants WHERE id = ANY($1::varchar[])`,
        chunkIds,
      );
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        if (!row || typeof row.id !== 'string') continue;
        byTenantId.set(row.id, {
          campusLat: typeof row.campus_lat === 'number' ? row.campus_lat : null,
          campusLng: typeof row.campus_lng === 'number' ? row.campus_lng : null,
          geofenceRadiusMeters:
            typeof row.geofence_radius_meters === 'number' ? row.geofence_radius_meters : null,
        });
      }
    }
  } catch {
    return { columnsPresent: false, hasRadiusColumn: false, byTenantId: new Map() };
  }

  return { columnsPresent: true, hasRadiusColumn, byTenantId };
}

async function fetchPreferencesByTenantIds(
  prisma: BackfillPrismaClient,
  tenantIds: string[],
): Promise<Map<string, Record<string, any>>> {
  const prefMap = new Map<string, Record<string, any>>();
  if (tenantIds.length === 0 || typeof prisma.$queryRawUnsafe !== 'function') {
    return prefMap;
  }

  const CHUNK_SIZE = 200;
  for (let i = 0; i < tenantIds.length; i += CHUNK_SIZE) {
    const chunkIds = tenantIds.slice(i, i + CHUNK_SIZE);
    const rows = await prisma.$queryRawUnsafe<
      Array<{ tenant_id?: string; tenantId?: string; data?: unknown }>
    >(
      `SELECT tenant_id, data FROM saas_tenant_preferences WHERE tenant_id = ANY($1::varchar[])`,
      chunkIds,
    );

    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const tid = typeof row?.tenant_id === 'string' ? row.tenant_id : row?.tenantId;
      if (!tid) continue;
      prefMap.set(tid, normalizePrefData(row.data) ?? {});
    }
  }

  return prefMap;
}

async function runInChunks<T>(
  items: T[],
  chunkSize: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    await Promise.all(chunk.map((item) => worker(item)));
  }
}

/**
 * Idempotently backfills campus geofence coordinates for existing schools into
 * `saas_tenant_preferences` (creating the table if missing) and optionally mirrors to
 * `tenants` via guarded raw SQL only if `tenants.campus_lat`/`campus_lng` columns exist.
 * Existing custom coordinates are always preserved.
 */
export async function backfillExistingSchoolGeofence(
  prisma: BackfillPrismaClient,
  options: BackfillGeofenceOptions = {},
): Promise<BackfillGeofenceResult> {
  const {
    lat = DEFAULT_BACKFILL_CAMPUS_LAT,
    lng = DEFAULT_BACKFILL_CAMPUS_LNG,
    defaultRadiusMeters = DEFAULT_BACKFILL_GEOFENCE_RADIUS_METERS,
  } = options;

  if (!isValidCoordinate(lat, -90, 90)) {
    throw new RangeError(`Invalid campus latitude (${lat}). Must be between -90 and 90.`);
  }
  if (!isValidCoordinate(lng, -180, 180)) {
    throw new RangeError(`Invalid campus longitude (${lng}). Must be between -180 and 180.`);
  }
  if (
    typeof defaultRadiusMeters !== 'number' ||
    !Number.isFinite(defaultRadiusMeters) ||
    defaultRadiusMeters < 10 ||
    defaultRadiusMeters > 5000
  ) {
    throw new RangeError(
      `Invalid default geofence radius (${defaultRadiusMeters}). Must be between 10 and 5000 meters.`,
    );
  }

  const normalizedDefaultRadius = Math.round(defaultRadiusMeters);

  const [tenantIds, preferencesTablePresent] = await Promise.all([
    fetchAllTenantIds(prisma),
    ensurePreferencesTable(prisma),
  ]);

  const [tenantCols, prefMap] = await Promise.all([
    fetchTenantGeofenceColumns(prisma, tenantIds),
    preferencesTablePresent
      ? fetchPreferencesByTenantIds(prisma, tenantIds)
      : Promise.resolve(new Map<string, Record<string, any>>()),
  ]);

  const tenantColumnUpdates: Array<{
    id: string;
    campusLat: number;
    campusLng: number;
    geofenceRadiusMeters?: number;
  }> = [];

  const preferenceUpserts: Array<{
    tenantId: string;
    data: Record<string, any>;
  }> = [];

  let tenantsPreserved = 0;
  let preferencesPreserved = 0;

  for (const tenantId of tenantIds) {
    const colRow = tenantCols.columnsPresent ? tenantCols.byTenantId.get(tenantId) : undefined;
    const hasTenantCoords = Boolean(
      colRow &&
        isValidCoordinate(colRow.campusLat, -90, 90) &&
        isValidCoordinate(colRow.campusLng, -180, 180),
    );

    const hasPrefRow = preferencesTablePresent && prefMap.has(tenantId);
    const prefData = hasPrefRow ? prefMap.get(tenantId)! : null;
    const hasPrefCoords = Boolean(
      prefData &&
        isValidCoordinate(prefData.campusLat, -90, 90) &&
        isValidCoordinate(prefData.campusLng, -180, 180),
    );

    const tenantHasValidRadius = Boolean(colRow && isValidPositiveRadius(colRow.geofenceRadiusMeters));
    const prefHasValidRadius = Boolean(
      prefData && isValidPositiveRadius(prefData.geofenceRadiusMeters),
    );

    const effectiveRadius = tenantHasValidRadius
      ? Math.round(colRow!.geofenceRadiusMeters as number)
      : prefHasValidRadius &&
          (prefData!.geofenceRadiusMeters as number) >= 10 &&
          (prefData!.geofenceRadiusMeters as number) <= 5000
        ? Math.round(prefData!.geofenceRadiusMeters as number)
        : normalizedDefaultRadius;

    let effectiveLat: number;
    let effectiveLng: number;

    if (hasTenantCoords) {
      effectiveLat = colRow!.campusLat as number;
      effectiveLng = colRow!.campusLng as number;
      tenantsPreserved += 1;
    } else if (hasPrefCoords) {
      effectiveLat = prefData!.campusLat as number;
      effectiveLng = prefData!.campusLng as number;
      if (tenantCols.columnsPresent) {
        tenantColumnUpdates.push({
          id: tenantId,
          campusLat: effectiveLat,
          campusLng: effectiveLng,
          ...(!tenantHasValidRadius ? { geofenceRadiusMeters: effectiveRadius } : {}),
        });
      }
    } else {
      effectiveLat = lat;
      effectiveLng = lng;
      if (tenantCols.columnsPresent) {
        tenantColumnUpdates.push({
          id: tenantId,
          campusLat: effectiveLat,
          campusLng: effectiveLng,
          ...(!tenantHasValidRadius ? { geofenceRadiusMeters: effectiveRadius } : {}),
        });
      }
    }

    if (preferencesTablePresent) {
      if (hasPrefRow && hasPrefCoords) {
        preferencesPreserved += 1;
      } else {
        preferenceUpserts.push({
          tenantId,
          data: {
            ...(prefData || {}),
            campusLat: effectiveLat,
            campusLng: effectiveLng,
            geofenceRadiusMeters: prefHasValidRadius
              ? Math.round(prefData!.geofenceRadiusMeters as number)
              : effectiveRadius,
          },
        });
      }
    }
  }

  let actualTenantUpdates = 0;
  if (tenantCols.columnsPresent && typeof prisma.$executeRawUnsafe === 'function') {
    await runInChunks(tenantColumnUpdates, 20, async (update) => {
      try {
        if (tenantCols.hasRadiusColumn && update.geofenceRadiusMeters !== undefined) {
          await prisma.$executeRawUnsafe!(
            `UPDATE tenants
             SET campus_lat = $2, campus_lng = $3, geofence_radius_meters = $4, updated_at = NOW()
             WHERE id = $1`,
            update.id,
            update.campusLat,
            update.campusLng,
            update.geofenceRadiusMeters,
          );
        } else {
          await prisma.$executeRawUnsafe!(
            `UPDATE tenants
             SET campus_lat = $2, campus_lng = $3, updated_at = NOW()
             WHERE id = $1`,
            update.id,
            update.campusLat,
            update.campusLng,
          );
        }
        actualTenantUpdates += 1;
      } catch {
        // Safe no-op if column check raced or DB rejects update
      }
    });
  }

  if (preferencesTablePresent && typeof prisma.$executeRawUnsafe === 'function') {
    await runInChunks(preferenceUpserts, 20, async (prefUpsert) => {
      await prisma.$executeRawUnsafe!(
        `INSERT INTO saas_tenant_preferences (tenant_id, data, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (tenant_id) DO UPDATE SET data = $2::jsonb, updated_at = NOW()`,
        prefUpsert.tenantId,
        JSON.stringify(prefUpsert.data),
      );
    });
  }

  return {
    totalTenantsScanned: tenantIds.length,
    tenantsUpdated: actualTenantUpdates,
    tenantsPreserved,
    tenantColumnsPresent: tenantCols.columnsPresent,
    preferencesTablePresent,
    preferencesUpdated: preferenceUpserts.length,
    preferencesPreserved,
    coordinates: {
      lat,
      lng,
      defaultRadiusMeters: normalizedDefaultRadius,
    },
  };
}

function loadCliEnv(): void {
  const envLocalPath = path.resolve(process.cwd(), '.env.local');
  const envPath = path.resolve(process.cwd(), '.env');

  if (fs.existsSync(envLocalPath)) {
    dotenv.config({ path: envLocalPath });
  }
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
  }
}

async function main(): Promise<void> {
  loadCliEnv();
  const prisma = new PrismaClient();
  try {
    const result = await backfillExistingSchoolGeofence(prisma);
    console.log(
      `[db:backfill-geofence] Done: scanned=${result.totalTenantsScanned}, tenantColumnsPresent=${result.tenantColumnsPresent}, tenantsUpdated=${result.tenantsUpdated}, tenantsPreserved=${result.tenantsPreserved}, preferencesTablePresent=${result.preferencesTablePresent}, preferencesUpdated=${result.preferencesUpdated}, preferencesPreserved=${result.preferencesPreserved}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

const isDirectExecution =
  !process.env.VITEST &&
  ((typeof require !== 'undefined' && require.main === module) ||
    (typeof process.argv[1] === 'string' &&
      /[\\/]backfill-school-geofence(?:\.[cm]?[jt]s)?$/i.test(process.argv[1])));

if (isDirectExecution) {
  main().catch((err) => {
    console.error('[db:backfill-geofence] Error:', err);
    process.exit(1);
  });
}
