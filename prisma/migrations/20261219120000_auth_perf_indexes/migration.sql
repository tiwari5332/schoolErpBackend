-- Additive case-insensitive functional indexes for sub-millisecond login & staff code lookups
CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_saas_staff_employee_code_lower ON saas_staff (LOWER(employee_code));
