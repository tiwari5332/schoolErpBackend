-- Performance indexes for fast Login, 2FA, Staff lookup, and Academic Session resolution
CREATE INDEX IF NOT EXISTS "users_email_idx" ON "users" ("email");
CREATE INDEX IF NOT EXISTS "users_email_lower_idx" ON "users" (LOWER("email"));
CREATE INDEX IF NOT EXISTS "users_phone_idx" ON "users" ("phone");
CREATE INDEX IF NOT EXISTS "users_linked_staff_id_idx" ON "users" ("linked_staff_id");

CREATE INDEX IF NOT EXISTS "saas_staff_employee_code_idx" ON "saas_staff" ("employee_code");
CREATE INDEX IF NOT EXISTS "saas_staff_employee_code_lower_idx" ON "saas_staff" (LOWER("employee_code"));
CREATE INDEX IF NOT EXISTS "saas_staff_tenant_email_idx" ON "saas_staff" ("tenant_id", "email");
CREATE INDEX IF NOT EXISTS "saas_staff_tenant_phone_idx" ON "saas_staff" ("tenant_id", "phone");

CREATE INDEX IF NOT EXISTS "subscriptions_tenant_created_idx" ON "subscriptions" ("tenant_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "saas_academic_sessions_tenant_active_idx" ON "saas_academic_sessions" ("tenant_id", "is_active");
CREATE INDEX IF NOT EXISTS "two_factor_challenges_expires_at_idx" ON "two_factor_challenges" ("expires_at");
