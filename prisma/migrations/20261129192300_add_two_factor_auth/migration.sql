-- Safe, additive migration for Role-Based Google Authenticator 2FA

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "two_factor_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "two_factor_secret_encrypted" TEXT,
  ADD COLUMN IF NOT EXISTS "two_factor_pending_secret_encrypted" TEXT,
  ADD COLUMN IF NOT EXISTS "last_totp_step" INTEGER,
  ADD COLUMN IF NOT EXISTS "two_factor_enabled_at" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "two_factor_recovery_codes" (
  "id" VARCHAR(64) NOT NULL,
  "user_id" VARCHAR(64) NOT NULL,
  "code_hash" VARCHAR(255) NOT NULL,
  "used_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "two_factor_recovery_codes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "two_factor_recovery_codes_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "two_factor_recovery_codes_user_id_idx" ON "two_factor_recovery_codes"("user_id");
CREATE INDEX IF NOT EXISTS "two_factor_recovery_codes_user_id_code_hash_idx" ON "two_factor_recovery_codes"("user_id", "code_hash");

CREATE TABLE IF NOT EXISTS "two_factor_challenges" (
  "id" VARCHAR(64) NOT NULL,
  "user_id" VARCHAR(64) NOT NULL,
  "tenant_id" VARCHAR(64),
  "purpose" VARCHAR(32) NOT NULL,
  "token_hash" VARCHAR(255) NOT NULL,
  "remember_me" BOOLEAN NOT NULL DEFAULT false,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "locked_until" TIMESTAMP(3),
  "expires_at" TIMESTAMP(3) NOT NULL,
  "consumed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "two_factor_challenges_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "two_factor_challenges_token_hash_key" ON "two_factor_challenges"("token_hash");
CREATE INDEX IF NOT EXISTS "two_factor_challenges_user_id_idx" ON "two_factor_challenges"("user_id");

CREATE TABLE IF NOT EXISTS "two_factor_recovery_requests" (
  "id" VARCHAR(64) NOT NULL,
  "target_user_id" VARCHAR(64) NOT NULL,
  "initiated_by_user_id" VARCHAR(64),
  "tenant_id" VARCHAR(64),
  "action" VARCHAR(64) NOT NULL,
  "reason" TEXT NOT NULL,
  "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  "approved_by" VARCHAR(64),
  "review_note" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMP(3),
  CONSTRAINT "two_factor_recovery_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "two_factor_recovery_requests_target_user_id_fkey"
    FOREIGN KEY ("target_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "two_factor_recovery_requests_target_user_id_idx" ON "two_factor_recovery_requests"("target_user_id");
CREATE INDEX IF NOT EXISTS "two_factor_recovery_requests_tenant_id_status_idx" ON "two_factor_recovery_requests"("tenant_id", "status");
