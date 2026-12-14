-- Safe, additive migration for school campus geofence settings and leave lookup index

CREATE TABLE IF NOT EXISTS "saas_tenant_preferences" (
  "tenant_id" VARCHAR(64) PRIMARY KEY,
  "data" JSONB NOT NULL,
  "updated_at" TIMESTAMP DEFAULT NOW()
);

ALTER TABLE "tenants"
  ADD COLUMN IF NOT EXISTS "campus_lat" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "campus_lng" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "geofence_radius_meters" INTEGER NOT NULL DEFAULT 50;

CREATE INDEX IF NOT EXISTS "saas_leaves_tenant_id_staff_id_status_from_date_to_date_idx"
  ON "saas_leaves"("tenant_id", "staff_id", "status", "from_date", "to_date");
