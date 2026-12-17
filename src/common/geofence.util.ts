export const DEFAULT_GEOFENCE_RADIUS_METERS = 50;

export interface GeofencePrismaLike {
  $queryRawUnsafe?: <T = any>(query: string, ...values: any[]) => Promise<T>;
  $executeRawUnsafe?: (query: string, ...values: any[]) => Promise<number>;
}

export interface CampusGeofenceConfig {
  campusLat: number | null;
  campusLng: number | null;
  geofenceRadiusMeters: number;
}

export function isValidCoordinate(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

export function isValidGeofenceRadius(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 10 && value <= 5000;
}

export function normalizePreferenceJson(raw: unknown): Record<string, any> | null {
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

const initializedPrefPrisms = new WeakMap<object, Promise<boolean>>();
const geofenceColsCache = new WeakMap<
  object,
  Promise<{ hasLat: boolean; hasLng: boolean; hasRadius: boolean }>
>();

/**
 * Ensures the JSONB tenant preferences table exists before preference reads or writes.
 */
export async function ensureTenantPreferencesTable(
  prisma: GeofencePrismaLike,
): Promise<boolean> {
  if (!prisma || typeof prisma !== 'object') return false;
  const execRaw = prisma.$executeRawUnsafe;
  if (typeof execRaw !== 'function') return false;
  const cached = initializedPrefPrisms.get(prisma);
  if (cached) return cached;

  const promise = (async () => {
    try {
      await execRaw.call(
        prisma,
        `CREATE TABLE IF NOT EXISTS saas_tenant_preferences (
          tenant_id VARCHAR(64) PRIMARY KEY,
          data JSONB NOT NULL,
          updated_at TIMESTAMP DEFAULT NOW()
        );`,
      );
      return true;
    } catch {
      initializedPrefPrisms.delete(prisma);
      return false;
    }
  })();

  initializedPrefPrisms.set(prisma, promise);
  return promise;
}

export async function readTenantPreferencesJson(
  prisma: GeofencePrismaLike,
  tenantId: string,
): Promise<Record<string, any> | null> {
  if (typeof prisma?.$queryRawUnsafe !== 'function') return null;
  try {
    const rows = await prisma.$queryRawUnsafe<any[]>(
      `SELECT data FROM saas_tenant_preferences WHERE tenant_id = $1`,
      tenantId,
    );
    if (Array.isArray(rows) && rows.length > 0) {
      return normalizePreferenceJson(rows[0]?.data);
    }
  } catch {
    // Safe fallback when table does not exist yet or in mocked tests
  }
  return null;
}

export async function writeTenantPreferencesJson(
  prisma: GeofencePrismaLike,
  tenantId: string,
  data: Record<string, any>,
): Promise<void> {
  if (typeof prisma?.$executeRawUnsafe !== 'function') return;
  try {
    await ensureTenantPreferencesTable(prisma);
    await prisma.$executeRawUnsafe(
      `INSERT INTO saas_tenant_preferences (tenant_id, data, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (tenant_id) DO UPDATE SET data = $2::jsonb, updated_at = NOW()`,
      tenantId,
      JSON.stringify(data),
    );
  } catch {
    // Safe fallback in mocked tests
  }
}

async function getAvailableTenantGeofenceColumns(prisma: GeofencePrismaLike): Promise<{
  hasLat: boolean;
  hasLng: boolean;
  hasRadius: boolean;
}> {
  if (!prisma || typeof prisma !== 'object') {
    return { hasLat: false, hasLng: false, hasRadius: false };
  }
  const queryRaw = prisma.$queryRawUnsafe;
  if (typeof queryRaw !== 'function') {
    return { hasLat: false, hasLng: false, hasRadius: false };
  }
  const cached = geofenceColsCache.get(prisma);
  if (cached) return cached;

  const promise = (async () => {
    try {
      const rows = await queryRaw.call(
        prisma,
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name = 'tenants'
           AND column_name IN ('campus_lat', 'campus_lng', 'geofence_radius_meters')`,
      ) as Array<{ column_name?: string }>;
      const cols = new Set(
        (Array.isArray(rows) ? rows : [])
          .map((r) => String(r?.column_name || '').toLowerCase())
          .filter(Boolean),
      );
      return {
        hasLat: cols.has('campus_lat'),
        hasLng: cols.has('campus_lng'),
        hasRadius: cols.has('geofence_radius_meters'),
      };
    } catch {
      geofenceColsCache.delete(prisma);
      return { hasLat: false, hasLng: false, hasRadius: false };
    }
  })();

  geofenceColsCache.set(prisma, promise);
  return promise;
}

/**
 * Safely reads optional geofence columns from `tenants` only when those columns exist in DB.
 * Never throws when `tenants.campus_lat` / `campus_lng` / `geofence_radius_meters` are absent.
 */
export async function readGuardedTenantGeofenceColumns(
  prisma: GeofencePrismaLike,
  tenantId: string,
): Promise<CampusGeofenceConfig | null> {
  if (typeof prisma?.$queryRawUnsafe !== 'function') return null;
  try {
    const { hasLat, hasLng, hasRadius } = await getAvailableTenantGeofenceColumns(prisma);
    if (!hasLat || !hasLng) return null;

    const selectCols = hasRadius
      ? `campus_lat, campus_lng, geofence_radius_meters`
      : `campus_lat, campus_lng`;
    const rows = await prisma.$queryRawUnsafe<any[]>(
      `SELECT ${selectCols} FROM tenants WHERE id = $1 LIMIT 1`,
      tenantId,
    );
    const row = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    if (!row) return null;

    const latRaw = row.campus_lat ?? row.campusLat;
    const lngRaw = row.campus_lng ?? row.campusLng;
    const radiusRaw = row.geofence_radius_meters ?? row.geofenceRadiusMeters;

    const campusLat = isValidCoordinate(latRaw, -90, 90) ? latRaw : null;
    const campusLng = isValidCoordinate(lngRaw, -180, 180) ? lngRaw : null;
    const geofenceRadiusMeters = isValidGeofenceRadius(radiusRaw)
      ? Math.round(radiusRaw)
      : DEFAULT_GEOFENCE_RADIUS_METERS;

    return { campusLat, campusLng, geofenceRadiusMeters };
  } catch {
    return null;
  }
}

/**
 * Safely mirrors geofence fields onto `tenants` via parameterized raw SQL if those columns exist.
 */
export async function mirrorTenantGeofenceColumns(
  prisma: GeofencePrismaLike,
  tenantId: string,
  config: CampusGeofenceConfig,
): Promise<void> {
  if (typeof prisma?.$executeRawUnsafe !== 'function') return;
  try {
    const { hasLat, hasLng, hasRadius } = await getAvailableTenantGeofenceColumns(prisma);
    if (!hasLat || !hasLng) return;

    if (hasRadius) {
      await prisma.$executeRawUnsafe(
        `UPDATE tenants
         SET campus_lat = $2, campus_lng = $3, geofence_radius_meters = $4, updated_at = NOW()
         WHERE id = $1`,
        tenantId,
        config.campusLat,
        config.campusLng,
        config.geofenceRadiusMeters,
      );
    } else {
      await prisma.$executeRawUnsafe(
        `UPDATE tenants
         SET campus_lat = $2, campus_lng = $3, updated_at = NOW()
         WHERE id = $1`,
        tenantId,
        config.campusLat,
        config.campusLng,
      );
    }
  } catch {
    // Safe no-op when optional columns are absent or in mocked tests
  }
}

/**
 * Reads campus geofence from `saas_tenant_preferences` first, falling back to guarded
 * `tenants` raw SQL columns only when present in DB, and finally to null / 50m defaults.
 */
export async function readCampusGeofenceConfig(
  prisma: GeofencePrismaLike,
  tenantId: string,
  rawPrefsInput?: Record<string, any> | null,
): Promise<{ config: CampusGeofenceConfig; rawPrefs: Record<string, any> | null }> {
  const rawPrefs =
    rawPrefsInput !== undefined
      ? rawPrefsInput
      : await readTenantPreferencesJson(prisma, tenantId);

  const prefLat = rawPrefs?.campusLat;
  const prefLng = rawPrefs?.campusLng;
  const prefRadius = rawPrefs?.geofenceRadiusMeters;

  const hasPrefCoords =
    isValidCoordinate(prefLat, -90, 90) && isValidCoordinate(prefLng, -180, 180);
  const hasPrefRadius = isValidGeofenceRadius(prefRadius);

  if (hasPrefCoords && hasPrefRadius) {
    return {
      rawPrefs,
      config: {
        campusLat: prefLat,
        campusLng: prefLng,
        geofenceRadiusMeters: Math.round(prefRadius),
      },
    };
  }

  const tenantCols = await readGuardedTenantGeofenceColumns(prisma, tenantId);

  const hasTenantCoords = Boolean(
    tenantCols &&
      isValidCoordinate(tenantCols.campusLat, -90, 90) &&
      isValidCoordinate(tenantCols.campusLng, -180, 180),
  );

  const campusLat = hasPrefCoords
    ? prefLat
    : hasTenantCoords
      ? tenantCols!.campusLat
      : null;
  const campusLng = hasPrefCoords
    ? prefLng
    : hasTenantCoords
      ? tenantCols!.campusLng
      : null;

  const geofenceRadiusMeters = hasPrefRadius
    ? Math.round(prefRadius)
    : tenantCols && isValidGeofenceRadius(tenantCols.geofenceRadiusMeters)
      ? Math.round(tenantCols.geofenceRadiusMeters)
      : DEFAULT_GEOFENCE_RADIUS_METERS;

  return {
    rawPrefs,
    config: {
      campusLat,
      campusLng,
      geofenceRadiusMeters,
    },
  };
}
