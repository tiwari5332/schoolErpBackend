-- Safe, idempotent backfill of default New Delhi campus geofence coordinates
-- (28.6139, 77.2090) for existing schools only. New schools continue to
-- default to NULL until explicitly configured.

CREATE TABLE IF NOT EXISTS "saas_tenant_preferences" (
  "tenant_id" VARCHAR(64) PRIMARY KEY,
  "data" JSONB NOT NULL,
  "updated_at" TIMESTAMP DEFAULT NOW()
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'tenants'
      AND column_name = 'campus_lat'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'tenants'
      AND column_name = 'campus_lng'
  ) THEN
    -- 1. If saas_tenant_preferences already holds valid custom coordinates for a tenant
    --    whose tenants columns are still NULL, promote them first so custom coordinates
    --    are never overwritten by the New Delhi default.
    UPDATE "tenants" AS t
    SET
      "campus_lat" = (p."data"->>'campusLat')::DOUBLE PRECISION,
      "campus_lng" = (p."data"->>'campusLng')::DOUBLE PRECISION,
      "geofence_radius_meters" = CASE
        WHEN t."geofence_radius_meters" IS NOT NULL AND t."geofence_radius_meters" > 0
          THEN t."geofence_radius_meters"
        WHEN jsonb_typeof(p."data"->'geofenceRadiusMeters') = 'number'
          THEN CASE
            WHEN (p."data"->>'geofenceRadiusMeters')::DOUBLE PRECISION BETWEEN 10 AND 5000
              THEN ROUND((p."data"->>'geofenceRadiusMeters')::NUMERIC)::INTEGER
            ELSE 50
          END
        ELSE 50
      END,
      "updated_at" = NOW()
    FROM "saas_tenant_preferences" AS p
    WHERE p."tenant_id" = t."id"
      AND (t."campus_lat" IS NULL OR t."campus_lng" IS NULL)
      AND CASE
        WHEN jsonb_typeof(p."data"->'campusLat') = 'number'
          THEN (p."data"->>'campusLat')::DOUBLE PRECISION BETWEEN -90 AND 90
        ELSE FALSE
      END
      AND CASE
        WHEN jsonb_typeof(p."data"->'campusLng') = 'number'
          THEN (p."data"->>'campusLng')::DOUBLE PRECISION BETWEEN -180 AND 180
        ELSE FALSE
      END;

    -- 2. Backfill existing tenants where campus_lat or campus_lng is still NULL
    --    with New Delhi center (28.6139, 77.2090), preserving valid radius (> 0)
    --    and defaulting to 50 only if <= 0 or NULL.
    UPDATE "tenants"
    SET
      "campus_lat" = 28.6139,
      "campus_lng" = 77.2090,
      "geofence_radius_meters" = CASE
        WHEN "geofence_radius_meters" IS NULL OR "geofence_radius_meters" <= 0 THEN 50
        ELSE "geofence_radius_meters"
      END,
      "updated_at" = NOW()
    WHERE "campus_lat" IS NULL OR "campus_lng" IS NULL;

    -- 3. Backfill existing saas_tenant_preferences rows lacking valid coordinates
    UPDATE "saas_tenant_preferences" AS p
    SET
      "data" = jsonb_set(
        jsonb_set(
          jsonb_set(
            COALESCE(p."data", '{}'::jsonb),
            '{campusLat}',
            to_jsonb(COALESCE(t."campus_lat", 28.6139::DOUBLE PRECISION)),
            true
          ),
          '{campusLng}',
          to_jsonb(COALESCE(t."campus_lng", 77.2090::DOUBLE PRECISION)),
          true
        ),
        '{geofenceRadiusMeters}',
        to_jsonb(
          CASE
            WHEN jsonb_typeof(p."data"->'geofenceRadiusMeters') = 'number'
              THEN CASE
                WHEN (p."data"->>'geofenceRadiusMeters')::DOUBLE PRECISION > 0
                  THEN ROUND((p."data"->>'geofenceRadiusMeters')::NUMERIC)::INTEGER
                WHEN t."geofence_radius_meters" IS NOT NULL AND t."geofence_radius_meters" > 0
                  THEN t."geofence_radius_meters"
                ELSE 50
              END
            WHEN t."geofence_radius_meters" IS NOT NULL AND t."geofence_radius_meters" > 0
              THEN t."geofence_radius_meters"
            ELSE 50
          END
        ),
        true
      ),
      "updated_at" = NOW()
    FROM "tenants" AS t
    WHERE t."id" = p."tenant_id"
      AND (
        p."data" IS NULL
        OR NOT (
          CASE
            WHEN jsonb_typeof(p."data"->'campusLat') = 'number'
              THEN (p."data"->>'campusLat')::DOUBLE PRECISION BETWEEN -90 AND 90
            ELSE FALSE
          END
        )
        OR NOT (
          CASE
            WHEN jsonb_typeof(p."data"->'campusLng') = 'number'
              THEN (p."data"->>'campusLng')::DOUBLE PRECISION BETWEEN -180 AND 180
            ELSE FALSE
          END
        )
      );

    -- 4. Insert missing saas_tenant_preferences rows for existing tenants
    INSERT INTO "saas_tenant_preferences" ("tenant_id", "data", "updated_at")
    SELECT
      t."id",
      jsonb_build_object(
        'campusLat', COALESCE(t."campus_lat", 28.6139::DOUBLE PRECISION),
        'campusLng', COALESCE(t."campus_lng", 77.2090::DOUBLE PRECISION),
        'geofenceRadiusMeters', CASE
          WHEN t."geofence_radius_meters" IS NOT NULL AND t."geofence_radius_meters" > 0
            THEN t."geofence_radius_meters"
          ELSE 50
        END
      ),
      NOW()
    FROM "tenants" AS t
    WHERE NOT EXISTS (
      SELECT 1 FROM "saas_tenant_preferences" AS p WHERE p."tenant_id" = t."id"
    )
    ON CONFLICT ("tenant_id") DO NOTHING;
  ELSE
    -- Fallback when tenants lacks campus_lat/campus_lng: backfill saas_tenant_preferences directly
    UPDATE "saas_tenant_preferences" AS p
    SET
      "data" = jsonb_set(
        jsonb_set(
          jsonb_set(
            COALESCE(p."data", '{}'::jsonb),
            '{campusLat}',
            to_jsonb(28.6139::DOUBLE PRECISION),
            true
          ),
          '{campusLng}',
          to_jsonb(77.2090::DOUBLE PRECISION),
          true
        ),
        '{geofenceRadiusMeters}',
        to_jsonb(
          CASE
            WHEN jsonb_typeof(p."data"->'geofenceRadiusMeters') = 'number'
              AND (p."data"->>'geofenceRadiusMeters')::DOUBLE PRECISION > 0
              THEN ROUND((p."data"->>'geofenceRadiusMeters')::NUMERIC)::INTEGER
            ELSE 50
          END
        ),
        true
      ),
      "updated_at" = NOW()
    WHERE p."data" IS NULL
      OR NOT (
        CASE
          WHEN jsonb_typeof(p."data"->'campusLat') = 'number'
            THEN (p."data"->>'campusLat')::DOUBLE PRECISION BETWEEN -90 AND 90
          ELSE FALSE
        END
      )
      OR NOT (
        CASE
          WHEN jsonb_typeof(p."data"->'campusLng') = 'number'
            THEN (p."data"->>'campusLng')::DOUBLE PRECISION BETWEEN -180 AND 180
          ELSE FALSE
        END
      );

    INSERT INTO "saas_tenant_preferences" ("tenant_id", "data", "updated_at")
    SELECT
      t."id",
      jsonb_build_object(
        'campusLat', 28.6139::DOUBLE PRECISION,
        'campusLng', 77.2090::DOUBLE PRECISION,
        'geofenceRadiusMeters', 50
      ),
      NOW()
    FROM "tenants" AS t
    WHERE NOT EXISTS (
      SELECT 1 FROM "saas_tenant_preferences" AS p WHERE p."tenant_id" = t."id"
    )
    ON CONFLICT ("tenant_id") DO NOTHING;
  END IF;
END $$;
