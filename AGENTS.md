# School ERP — Codebase Memory & Architectural Knowledge Base

> **CRITICAL AGENT INSTRUCTION (PERSISTENT MEMORY PROTOCOL):**
> 1. This document serves as the permanent, in-context memory space for the `school_erp` repository.
> 2. **NEVER scan the entire codebase (`find`, full grep sweeps, recursive file listings)** when asked to perform work, inspect features, or modify code. Consult this document first.
> 3. **INCREMENTAL MEMORY UPDATE RULE:** Whenever you create, modify, refactor, or delete any code (entity, DTO, repository, service, controller, migration, security rule, or configuration), you **MUST** immediately update this `AGENTS.md` (and `.agents/rules/codebase_memory.md`) to reflect the changes. This ensures our memory space is always synchronized with the code.

---

## 1. System Overview & Technology Stack

- **Runtime & Language**: Node.js 22 LTS, TypeScript (v5.9 strict)
- **Framework & Monolith**: NestJS 10.4+ with Fastify v4 adapter (`@nestjs/platform-fastify`), modular monolith mapping 1:1 to `api-contract.json` (175 endpoints across 16 modules)
- **Database & ORM**: PostgreSQL 16 with Prisma Client (`@prisma/client`), connection pooling, RLS (`SET LOCAL app.tenant_id = :tenantId`)
- **Cache & Async Queues**: Redis 7 (`ioredis`) with tenant namespacing `t:{tenantId}:*`, BullMQ v5 (`outbox-relay`, `notifications`, `imports`, `exports`)
- **Security & Auth**: JWT access tokens (15m, signed with HMAC-SHA256), rotating opaque refresh tokens (SHA-256 hashed in DB with family reuse detection), Argon2id (`argon2`) password hashing, Helmet, CORS (dynamic origin reflection with `x-tenant-slug`, `x-tenant-id`, `X-Session-Id` allowed headers), Rate Limit
- **Validation & Docs**: Zod schemas derived from `api-contract.json`, OpenAPI 3.1 served at `/docs`
- **Utilities**: `decimal.js` for financial arithmetic, `ulidx` for prefixed identifiers (`usr_`, `ten_`, `rol_`, `sub_`, `pln_`), `pino` for structured JSON logging
- **Dual Process Model**:
  - `npm start` -> `node dist/main.js` (Fastify API server on `/api/v1`)
  - `npm run start:worker` -> `node dist/worker.js` (BullMQ workers & schedulers)
  - `npm run build` -> `prisma generate && tsc` (Generates Prisma Client then compiles TypeScript to `./dist`)
  - `npm test` -> Vitest unit & contract test suite
- **Project Structure**:
  - `src/contract/` -> Generated contract artefacts (`routes.ts`, `enums.ts`, `fixtures.ts`, `openapi.json`, `schemas.ts`), `@Endpoint()` decorator, `ContractCoverageChecker`
  - `src/common/` -> Envelopes, exceptions, domain errors, decorators, guards, utilities (`Clock`, `IdGenerator`, `Money`, `PaginationUtil`, `IdempotencyService`)
  - `src/infra/` -> Prisma, Redis, Queue, Storage (serverless `/tmp` fallback for Vercel/Lambda read-only root), Mail (Nodemailer SMTP + fallback console logging), TenantTx context
  - `src/modules/` -> Feature modules:
    - `health` -> Health checks (`/health/live`, `/health/ready`)
    - `auth` -> Authentication with tenantId verification, public tenant dropdown catalog (`GET /auth/tenants`, `GET /public/tenants`, `GET /tenants` with `id` and `name` only, and search support), refresh rotation with reuse detection, optional/self-managed Google Authenticator 2FA (`GET /auth/2fa/status`, `POST /auth/2fa/enroll/start`, `POST /auth/2fa/enroll/verify`, `POST /auth/2fa/disable`, `POST /auth/2fa/reset`, `POST /auth/2fa/challenge/verify-otp`, `POST /auth/2fa/challenge/verify-recovery`, `POST /auth/2fa/recovery-codes/regenerate`), reset/change password (email OTP dispatch for mobile & email inputs), me (`GET /me`, `GET /auth/me` with `SaasAcademicSession` resolution and resilient string/date formatting), profile (`POST /auth/login`, `POST /login`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /auth/change-password`, `PUT /auth/profile`)
    - `onboarding` -> Pricing plans, school self-signup, onboarding checklist (`GET /public/plans`, `POST /public/schools/register`, `GET /onboarding/status`, `POST /onboarding/dismiss`). Registration transaction optimized with 30s timeout, batched role generation via `createMany`, atomic `SaasAcademicSession` creation, and automated onboarding welcome email dispatch with dashboard login link via `MailService`.
    - `subscription` -> Billing, Razorpay/Mock checkout, payment confirm, plan change, invoices (`GET /subscription`, `POST /subscription/checkout`, `POST /subscription/confirm`, `POST /subscription/change-plan`, `POST /subscription/cancel`, `GET /subscription/invoices`)
    - `platform` -> Platform owner KPIs, tenant suspension/activation, plan creation/modification (`GET /platform/metrics`, `GET /platform/tenants`, `PATCH /platform/tenants/:tenantId/status`, `POST /platform/plans`, `PUT /platform/plans/:planId`)
    - `roles` -> RBAC role management, matrix catalog (`GET /roles`, `POST /roles`, `PUT /roles/:roleId`, `DELETE /roles/:roleId`, `GET /permissions`)
    - `users` -> Team administration, invitations, account status, invite acceptance (`GET /users`, `POST /users/invite`, `PUT /users/:userId`, `PATCH /users/:userId/status`, `POST /users/:userId/reset-password`, `POST /auth/accept-invite`)
    - `academic` -> Sessions (`GET /academic/sessions` & `GET /academic-sessions`, `POST /academic/sessions` & `POST /academic-sessions`, `POST /academic-sessions/:id/activate`, `POST /academic-sessions/:id/rollover`, `POST /academic-sessions/:id/lock`), classes, sections, subjects, grade scales, departments (`GET /academic/departments`, `POST /academic/departments`, `PUT /academic/departments/:id`, `DELETE /academic/departments/:id`, plus `/departments` and `/staff/departments` aliases) (`GET /academic/classes`, `POST /academic/classes`, `PUT /academic/classes/:id`, `DELETE /academic/classes/:id`, `GET /academic/subjects`, `POST /academic/subjects`, `PUT /academic/subjects/:id`, `PUT /academic/classes/:id/subjects`, `GET /academic/grade-scales`, `PUT /academic/grade-scales/:id`)
    - `calendar` -> Events, holidays, exams, upcoming agenda (`GET /calendar/events` & `/events`, `GET /calendar/upcoming` & `/events/upcoming`, `POST /calendar/events`, `PUT /calendar/events/:id`, `DELETE /calendar/events/:id`)
    - `students` -> Student lifecycle, profile, status, document upload, batch promotion, transfer certificate (TC) generation with fee dues check, ID cards, admission number sequencing (`GET /students`, `POST /students`, `GET /students/:studentId`, `PUT /students/:studentId`, `PATCH /students/:studentId/status`, `DELETE /students/:studentId`, `POST /students/:studentId/documents`, `POST /students/promotions`, `POST /students/:studentId/transfer-certificate`, `POST /students/id-cards`, `GET /students/next-admission-no`)
    - `staff` -> Staff administration, departments, assignments, login provisioning, leave management (`GET /staff`, `POST /staff`, `GET /staff/:staffId`, `PUT /staff/:staffId`, `PATCH /staff/:staffId/status`, `DELETE /staff/:staffId`, `POST /leaves`, `GET /leaves`, `POST /leaves/:leaveId/decision`, `POST /leaves/:leaveId/cancel`)
    - `attendance` -> Student daily/monthly roster, bulk marking, day/month summary, staff roster, bulk staff marking, staff self check-in/out, monthly registers (`GET /attendance/students`, `POST /attendance/students`, `GET /attendance/students/summary`, `GET /attendance/students/monthly`, `GET /attendance/staff`, `POST /attendance/staff`, `POST /attendance/staff/check-in`, `GET /attendance/staff/monthly`)
    - `timetable` -> Bell schedule, class timetable, teacher timetable, timetable entry upsert with teacher double-booking conflict detection, substitutions, free teachers query (`GET /timetable/periods`, `PUT /timetable/periods`, `GET /timetable/class`, `GET /timetable/teacher`, `PUT /timetable/entries`, `DELETE /timetable/entries/:entryId`, `POST /timetable/substitutions`, `GET /timetable/free-teachers`)
    - `exams` -> Examination lifecycle, papers scheduling, marks entry sheet, paper locking/unlocking, CSV/Excel import, publishing/unpublishing, consolidated class rank results, report cards JSON, bulk report card PDFs, admit cards PDFs (`GET /exams`, `POST /exams`, `GET /exams/:examId`, `PUT /exams/:examId`, `DELETE /exams/:examId`, `GET /exams/:examId/marks`, `PUT /exams/:examId/marks`, `POST /exams/:examId/marks/lock`, `POST /exams/:examId/marks/unlock`, `POST /exams/:examId/marks/import`, `POST /exams/:examId/publish`, `POST /exams/:examId/unpublish`, `GET /exams/:examId/results`, `GET /students/:studentId/report-card`, `POST /exams/:examId/report-cards/pdf`, `POST /exams/:examId/admit-cards/pdf`)
    - `fees` -> Fee heads/categories, fee structures with auto-line generation for enrolled students, student fee assignments, student ledger, fee collection & receipts, payment registers, refunds, concessions/waivers, defaulters list, due reminders, executive fee summary, online gateway payments (`GET /fees/categories`, `POST /fees/categories`, `GET /fees/structures`, `POST /fees/structures`, `PUT /fees/structures/:structureId`, `POST /fees/students/:studentId/assign`, `GET /fees/students/:studentId/ledger`, `POST /fees/payments`, `GET /fees/payments`, `GET /fees/payments/:paymentId/receipt`, `POST /fees/payments/:paymentId/refund`, `POST /fees/concessions`, `GET /fees/dues`, `POST /fees/reminders`, `GET /fees/summary`, `POST /fees/online/initiate`, `POST /fees/online/confirm`)
    - `communication` -> School notice board, recipient estimation, WhatsApp/SMS/Email pre-approved templates, direct & class chat threads, real-time messages, portal notices (`GET /communication/notices`, `POST /communication/notices`, `GET /communication/notices/:id`, `DELETE /communication/notices/:id`, `POST /communication/notices/estimate-recipients`, `GET /communication/templates`, `POST /communication/templates`, `PUT /communication/templates/:id`, `GET /communication/threads`, `POST /communication/threads`, `GET /communication/threads/:threadId/messages`, `POST /communication/threads/:threadId/messages`, `POST /communication/threads/:threadId/read`, `GET /portal/notices`)
    - `dashboard` -> Executive KPIs (students, staff, fees, attendance via both `/dashboard/kpi/*` and `/dashboard/kpis/*` with optional `?date=`), communication balance (`GET /dashboard/communication-balance`), staff attendance widget (`GET /dashboard/staff-attendance`), pending actions (`GET /dashboard/pending-actions`), quick actions matrix, fee & attendance trends, pending approvals backlog, approvals decision, global omni-search, notification bell management (`GET /dashboard/kpi/attendance`, `GET /dashboard/kpis/attendance`, `GET /dashboard/kpi/students`, `GET /dashboard/kpis/students`, `GET /dashboard/kpi/staff`, `GET /dashboard/kpis/staff`, `GET /dashboard/kpi/fees-today`, `GET /dashboard/kpis/fees-today`, `GET /dashboard/summary`, `GET /dashboard/quick-actions`, `GET /dashboard/charts/fee-trend`, `GET /dashboard/charts/attendance-trend`, `GET /dashboard/pending-approvals`, `GET /approvals`, `POST /approvals/:approvalId/decision`, `GET /search`, `GET /notifications`, `PATCH /notifications/:notificationId/read`, `POST /notifications/read-all`)
    - `reports` -> Pre-built report catalog, on-demand report runner with filtering & pagination, async background export jobs, export status & download tracking (`GET /reports/catalog`, `POST /reports/:reportKey/data`, `POST /reports/:reportKey/export`, `GET /reports/exports/:jobId`)
    - `bulk` -> Master CSV/Excel template generator, bulk file upload & server-side validation/parsing, paged row preview with error reporting, atomic commit, and import cancellation (`GET /bulk/templates/:entity`, `POST /bulk/upload`, `GET /bulk/imports/:importId`, `GET /bulk/imports/:importId/rows`, `POST /bulk/imports/:importId/commit`, `GET /bulk/imports/:importId/error-report`, `POST /bulk/imports/:importId/cancel`, `GET /bulk/history`)
    - `settings` -> School profile management, global ERP preferences, pre-signed/direct file uploads, tamper-evident audit logs (`GET /settings/school`, `PUT /settings/school`, `GET /settings/preferences`, `PUT /settings/preferences`, `POST /files/upload`, `GET /audit-logs`)
    - `portal` -> Parent & student self-service portal: linked children, student 360 overview dashboard, calendar attendance marks, real-time fee dues & payment receipts ledger, published examination report cards, student leave application (`GET /portal/children`, `GET /portal/children/:studentId/overview`, `GET /portal/children/:studentId/attendance`, `GET /portal/children/:studentId/fees`, `GET /portal/children/:studentId/results`, `POST /portal/children/:studentId/leave`)
  - `legacy/` -> Archived Express prototype controllers, routes, middleware, and database pool for historical reference

---

## 2. Multi-Tenancy & Tenant Isolation Architecture

- **Isolation Pattern**: Shared database, discriminator column (`school_id`), enforced via Hibernate ORM-level filter (`@Filter(name = "tenantFilter", condition = "school_id = :schoolId")`).
- **Core Abstractions**:
  - `TenantScoped`: Interface requiring `UUID getSchoolId()`. Implemented by all tenant-owned entities.
  - `TenantContext`: Static accessor wrapping `SecurityContextHolder` to resolve `currentSchoolId()` and `currentPrincipal()`.
  - `TenantFilterInterceptor`: Spring `OncePerRequestFilter` (Order 2, runs after `JwtAuthFilter`). Unwraps Hibernate `Session`, enables `tenantFilter` with caller's `schoolId`, and disables it in `finally`.
  - **Super-Admin Bypass**: When `schoolId` is null (Super Admin or public endpoints), `tenantFilter` is NOT enabled, allowing cross-tenant operations.
- **ORM Filter Coverage**:
  - Active: `Department`, `Grade`, `Section`, `Subject`, `AcademicYear`, `Admin`, `Teacher`, `ParentAccount`, `Student`.

---

## 3. Security, Authentication & 3-Layer Authorization Pipeline

### Pipeline Steps:
0. **Step 0 — Request/Response Logging (`RequestResponseLoggingInterceptor`)**:
   - Order 0 (runs before `JwtAuthFilter`).
   - Resolves `sessionId` (`X-Session-Id` header -> `sess-<tokenHash>` from Bearer token matching `AuthSession.tokenHash` -> `anon-<uuid>` fallback) and `requestId`.
   - Populates SLF4J MDC (`sessionId`, `requestId`) and sets `X-Session-Id` and `X-Request-Id` response headers.
   - Wraps request/response with `ContentCachingRequestWrapper` and `ContentCachingResponseWrapper`.
   - **Selective Body Logging (`app.logging.detailed-uris`)**: Configured via `application.properties` (empty by default). When a URI is in the whitelist, outputs full structured banner blocks (`==============================Request==============================` and `==============================Response=============================` / `[WARN]` / `[ERROR]`) with indented headers, pretty-printed JSON request/response payloads, and masked credentials. For all other URIs, prints a concise 1-line HTTP log (`[HTTP] METHOD URI -> Status (took Xms)`) with zero request/response body.
   - `GlobalExceptionHandler` logs all validation failures, business rule conflicts, not-found errors, access denials, and unhandled server errors with stack traces.
1. **Step 1 — Authentication (`JwtAuthFilter`)**:
   - Intercepts `Authorization: Bearer <token>`.
   - Parses JWT via `JwtService`, extracting `actorType`, `actorId`, `schoolId`, `planCode`, and `features`.
   - Populates `SecurityContextHolder` with `UsernamePasswordAuthenticationToken` carrying `SecurityPrincipal`.
2. **Step 2 — Tenant Isolation (`TenantFilterInterceptor`)**:
   - Sets Hibernate session filter `tenantFilter` using `principal.getSchoolId()`.
3. **Step 3 — Coarse Authorization (`SchoolErpPermissionEvaluator` + `PermissionService`)**:
   - Hooks into Spring Security SpEL `@PreAuthorize("hasPermission(null, 'PERMISSION_CODE')")`.
   - `PermissionService.effectivePermissions(principal)` is cached under `"effectivePermissions"` (key: `actorType:actorId`).
   - Evicted via `permissionService.evict(actorType, actorId)` whenever roles are assigned or updated.
4. **Step 4 — Business Domain Validation (Layer 3)**:
   - Handled inside service methods (e.g. validating teacher belongs to school, section belongs to academic year). Throws `BusinessRuleException` (mapped to HTTP 409).

### Identity & Single-Session Rule:
- Enforced in `AuthSessionRepository.deactivateAllActiveSessions(actorType, actorId)` on every login.
- Only one active session is permitted per actor. A new login invalidates previous sessions.

### Token & Hash Specifications:
- **Login Token (Session JWT)**: Signed with HMAC-SHA256 (`HS256`) via `app.jwt.secret`.
  - Claims: `sub` (`actorId` UUID), `actorType` (`ADMIN|TEACHER|PARENT|SUPER_ADMIN`), `schoolId` (UUID, null for Super Admin), `planCode` (`BASIC|ADVANCE|PREMIUM|ENTERPRISE`), `features` (`List<String>`), `iat`, `exp` (60m).
- **Signup Token (`signupToken`)**: Signed with HMAC-SHA256 (`HS256`) with 15m expiry.
  - Claims: `sub` (`actorId` UUID), `purpose: "SIGNUP"`, `actorType` (`TEACHER|PARENT`), `schoolId` (UUID), `msisdn`, `iat`, `exp`.
- **Database Hash Token (`AuthSession.tokenHash`)**:
  - `tokenHash` stores hex string of 32-bit hash code: `Integer.toHexString(token.hashCode())`. Raw token is never persisted in DB.
- **Other Hash Fields**:
  - `passwordHash` (in `Admin`, `Teacher`, `ParentAccount`): BCrypt hash (`PasswordEncoder.encode(password)`).
  - `otpHash` (in `OtpRequest`): BCrypt hash (`PasswordEncoder.encode(otpCode)`).

### Whitelisted (Public / Unauthenticated) Endpoints:
- `GET /`, `GET /health`, `GET /api/public/ping`
- `POST /api/auth/register` (School onboarding & initial admin creation)
- `POST /api/auth/admin/login`
- `POST /api/auth/teacher/login`
- `POST /api/auth/parent/login`
- `GET /api/auth/parent/schools?msisdn=...` (Step 1 of parent login)
- `POST /api/auth/signup` (Teacher/parent initial account verification)
- `POST /api/auth/create-password` (One-time password creation using signup token)
- `POST /api/auth/forgot-password`, `POST /api/auth/reset-password`
- `POST /api/auth/otp/send`, `POST /api/auth/otp/resend`, `POST /api/auth/otp/verify`
- `GET /api/public/schools/{schoolId}/roles/{roleId}/permissions`
- `GET /api/public/schools/{schoolId}/roles/by-name/{roleName}/permissions`
- `GET /api/roles`, `POST /api/roles`, `POST /api/roles/assign`

---

## 4. RBAC & Identity Architecture

### System Roles (Seeded in `V2__seed_rbac.sql` with `school_id = NULL`):
1. `SUPER_ADMIN`: Cross-tenant platform administrator. Possesses all permissions.
2. `ADMIN`: School administrator. Possesses all permissions except platform billing/overrides (`SUBSCRIPTION_OVERRIDE`, `PLAN_MANAGE`, `SCHOOL_MANAGE`).
3. `TEACHER`: Teaching staff (`STUDENT_VIEW`, `FEE_INVOICE_VIEW`, `BROADCAST_SEND`, `ACADEMIC_SETUP_VIEW`).
4. `PARENT`: Guardian/parent.
- **Custom Roles**: Created at runtime with `school_id != NULL` by school Admins.

### Polymorphic Actor Role Assignment:
- `ActorType`: `SUPER_ADMIN`, `ADMIN`, `TEACHER`, `PARENT`, `STAFF`
- `ActorRoleAssignment`: Links `(actorType, actorId)` to `Role`. Extensible without schema alteration. Effective permissions are computed via union in `ActorRoleAssignmentRepository.findEffectivePermissionCodes`.

---

## 5. Domain Entity Directory

### 1. Tenancy (`com.schoolerp.tenancy`):
- `School`: Root tenant (`name`, `address`, `contactEmail`, `contactPhone`, `currentSubscription`, `status: ACTIVE|SUSPENDED|ARCHIVED`).
- `Plan`: Subscription tier (`code: BASIC|ADVANCE|PREMIUM|ENTERPRISE`, `displayName`, `monthlyPrice`, `yearlyPrice`, `studentCap`, `teacherCap`, `smsQuota`, `whatsappQuota`, `active`, `featuresJson`).
- `Feature`: Plan feature item (`code`, `description`).
- `PlanFeature`: M-to-M between `Plan` and `Feature` (`enabled`).
- `SchoolSubscription`: School's active/historic plan (`school`, `plan`, `billingCycle: MONTHLY|YEARLY`, `startDate`, `endDate`, `status: ACTIVE|EXPIRED|CANCELLED|UPGRADED`, `overrideMaxStudents`, `overrideMaxTeachers`, `overriddenBySuperAdminId`, `overrideReason`, `changeReason`).
- `TopUpPack`: Quota expansion pack (`school`, `channel: SMS|WHATSAPP`, `creditsPurchased`, `costPaid`, `purchasedAt`).
- `UsageLedger`: Monthly credit usage tracker (`school`, `channel`, `yearMonth`, `planCreditsUsed`, `topUpCreditsUsed`).
- `SuperAdmin`: Platform owner entity (`email`, `passwordHash`, `name`).

### 2. Identity (`com.schoolerp.identity`):
- `Admin`: School administrator (`school`, `name`, `email`, `msisdn`, `passwordHash`, `status`).
- `Teacher`: School teacher (`school`, `employeeCode`, `name`, `email`, `loginMsisdn`, `msisdns`, `dob`, `gender`, `address`, `aadharNo`, `panNo`, `bank details`, `dateOfJoining`, `designation`, `passwordHash`, `passwordSet`, `status`).
- `ParentAccount`: School-scoped parent login (`school`, `msisdn`, `name`, `email`, `passwordHash`, `passwordSet`, `status`). Unique on `(school_id, msisdn)`.
- `Guardian`: Join table between `ParentAccount` and `Student` (`parentAccount`, `student`, `relation`, `occupation`, `address`, `isPrimary`).
- `AuthSession`: Token session tracking (`actorType`, `actorId`, `deviceId`, `tokenHash`, `expiresAt`, `active`).
- `OtpRequest`: OTP lifecycle (`msisdn`, `otpHash`, `purpose: LOGIN|RESET_PASSWORD`, `expiresAt`, `verifiedAt`).
- `Department`: Academic department (`school`, `name`, `code`, `hodTeacher`).
- `TeacherDepartmentMap`: Join between `Teacher` and `Department`.

### 3. Academic Setup (`com.schoolerp.academic`):
- `AcademicYear`: Session year (`school`, `name`, `startDate`, `endDate`, `status: ACTIVE|COMPLETED`).
- `Grade`: Stable grade label (`school`, `name`, `sequenceOrder`). E.g., "Grade 5", "Grade 10".
- `Section`: **Anchor Entity** (`school`, `grade`, `academicYear`, `name`, `classTeacher`, `capacity`). All student enrollments, subject mappings, and fee structures anchor here.
- `SubjectType`: School-scoped subject classification (`school`, `name`, `code`, `description`). E.g., Core, Elective, Language, Extracurricular.
- `Subject`: Subject definition (`school`, `name`, `code`, `subjectType`).
- `SectionSubjectMap`: Maps `Subject` to `Section`.
- `SectionSubjectTeacher`: Assigns `Teacher` to `(Section, Subject)` pair.
- `TeacherBroadcastQuota`: Quota allocation per teacher for communications.

### 4. Student Management (`com.schoolerp.student`):
- `Student`: Year-independent identity (`school`, `studentCode`, `name`, `email`, `phone`, `dob`, `address`, `aadharNo`, `bloodGroup`, `dateOfAdmission`, `previousSchool`).
- `Enrollment`: Year-scoped placement (`student`, `section`, `rollNo`, `enrolledAt`, `status: ACTIVE|PROMOTED|TRANSFERRED|WITHDRAWN`). Enforced single active enrollment per student via partial unique index.

### 5. Fee Management (`com.schoolerp.fee`):
- `FeeComponent`: Fee head (`school`, `name`, `code`). E.g., Tuition, Transport.
- `SectionFeeStructure`: Per-section pricing (`section`, `feeComponent`, `amount`, `frequency: MONTHLY|ONE_TIME|ANNUAL`).
- `LateFeeSlab`: Append-only, effective-dated overdue penalty rules (`school`, `daysOverdueFrom`, `daysOverdueTo`, `amount`, `effectiveFrom`, `effectiveTo`).
- `BulkPaymentDiscountPolicy`: Append-only, effective-dated discount rules (`school`, `grade` (optional), `monthsCount: 3|6|12`, `discountPercentage`, `effectiveFrom`, `effectiveTo`).
- `FeeInvoice`: Monthly bill (`student`, `enrollment`, `yearMonth`, `dueDate`, `totalAmount`, `lateFeeAmount`, `discountAmount`, `paidAmount`, `balance`, `status: PENDING|PARTIAL|PAID|OVERDUE`). Unique on `(student_id, year_month)`.
- `FeeInvoiceLine`: Line-item breakdown (`invoice`, `feeComponent`, `amount`).
- `Payment`: Payment record (`student`, `amount`, `mode: UPI|CARD|CASH`, `gatewayTxnId` (unique), `paidByGuardianId`, `recordedByAdminId`, `paidAt`, `status: SUCCESS|FAILED|PENDING`).
- `PaymentAllocation`: Maps payment amount to specific `FeeInvoice`.
- `FeeWaiverLog`: Audit trail of waived late fees (`invoice`, `waivedByAdminId`, `originalLateFee`, `reason`, `waivedAt`).
- `Refund`: Refund record (`payment`, `amount`, `mode: CREDIT_ADJUSTMENT|MANUAL_CASH`, `reason`, `approvedByAdminId`, `processedAt`). Never mutates original `Payment`.

### 6. Communication Hub (`com.schoolerp.communication`):
- `Broadcast`: Communication record (`school`, `senderTeacherId`, `channel: SMS|WHATSAPP|EMAIL|IN_APP`, `messageBody`, `recipientCount`, `scheduledAt`, `sentAt`, `status`).
- `MessageTemplate`: Pre-approved notification templates (`name`, `code`, `template`, `channel`).
- `TeacherBroadcastQuota`: Quota limits and tracking per teacher, channel, and yearMonth (`teacherId`, `channel`, `quotaLimit`, `quotaUsed`, `yearMonth`).

### 7. Attendance Engine (`com.schoolerp.attendance`):
- `StudentAttendance`: Attendance mark per student (`school`, `student`, `section`, `academicYear`, `date`, `attendanceType: DAILY_HOMEROOM|SUBJECT_WISE`, `subject`, `status: PRESENT|ABSENT|LATE|HALF_DAY|EXCUSED`, `remarks`, `recordedByTeacher`).
- `StaffAttendance`: Biometric/RFID/manual check-in & check-out (`school`, `teacher`, `date`, `checkInTime`, `checkOutTime`, `status: PRESENT|ABSENT|HALF_DAY|ON_LEAVE`, `source: BIOMETRIC|RFID|MANUAL|GEOFENCE`, `remarks`).
- `MonthlyAttendanceLedger`: Monthly roll-up & exam eligibility (`school`, `student`, `section`, `yearMonth`, `totalWorkingDays`, `presentDays`, `absentDays`, `lateDays`, `halfDays`, `excusedDays`, `percentage`, `examEligible`).

---

## 6. Complete API Route Reference

### Authentication & Public (`/api/auth`, `/api/public`):
- `POST /api/auth/register` -> `RegisterResponse` (Onboards school + admin + assigns BASIC plan)
- `POST /api/auth/admin/login` -> `TokenResponse`
- `POST /api/auth/teacher/login` -> `TokenResponse`
- `POST /api/auth/parent/login?parentAccountId=&deviceId=` -> `TokenResponse`
- `GET  /api/auth/parent/schools?msisdn=` -> `List<ParentSchoolOption>`
- `POST /api/auth/signup` -> `UserSignupResponse` (Initial signup eligibility check)
- `POST /api/auth/create-password` -> `UserCreatePasswordResponse` (One-time password creation)
- `POST /api/auth/forgot-password?email=&mobileNo=` -> `boolean`
- `POST /api/auth/reset-password` -> `boolean`
- `POST /api/auth/change-password` -> `boolean`
- `POST /api/auth/otp/send` -> `SendOtpResponse`
- `POST /api/auth/otp/resend` -> `SendOtpResponse`
- `POST /api/auth/otp/verify` -> `VerifyOtpResponse`
- `GET  /api/public/schools/{schoolId}/roles/{roleId}/permissions` -> `RolePermissionsResponse`
- `GET  /api/public/schools/{schoolId}/roles/by-name/{roleName}/permissions` -> `RolePermissionsResponse`

### Academic Setup (`/api/academic`):
- `GET    /api/academic/academic-years` (and `/years`) [ACADEMIC_SETUP_VIEW] -> `List<AcademicYearResponse>` (All academic sessions ordered by start date desc)
- `GET    /api/academic/academic-years/active` (and `/years/active`) [ACADEMIC_SETUP_VIEW] -> `AcademicYearResponse` (Current active session)
- `GET    /api/academic/academic-years/{id}` (and `/years/{id}`) [ACADEMIC_SETUP_VIEW] -> `AcademicYearResponse`
- `POST   /api/academic/academic-years` (and `/years`) [ACADEMIC_SETUP_MANAGE] -> `AcademicYearResponse` (Creates session; if ACTIVE, closes previous)
- `PUT    /api/academic/academic-years/{id}` (and `/years/{id}`) [ACADEMIC_SETUP_MANAGE] -> `AcademicYearResponse`
- `PATCH  /api/academic/academic-years/{id}/activate` (and `/years/{id}/activate`) [ACADEMIC_SETUP_MANAGE] -> `AcademicYearResponse` (Flipping to ACTIVE closes prior session)
- `PATCH  /api/academic/academic-years/{id}/close` (and `/years/{id}/close`) [ACADEMIC_SETUP_MANAGE] -> `AcademicYearResponse`
- `GET    /api/academic/grades` (and `/classes`) [ACADEMIC_SETUP_VIEW]
- `POST   /api/academic/grades` (and `/classes`) [ACADEMIC_SETUP_MANAGE]
- `PUT    /api/academic/grades/{id}` (and `/classes/{id}`) [ACADEMIC_SETUP_MANAGE]
- `GET    /api/academic/departments?academicYearId=` [ACADEMIC_SETUP_VIEW] -> `List<DepartmentResponse>` (includes `facultyCount` for year)
- `POST   /api/academic/departments` [ACADEMIC_SETUP_MANAGE]
- `PUT    /api/academic/departments/{id}` [ACADEMIC_SETUP_MANAGE]
- `DELETE /api/academic/departments/{id}` [ACADEMIC_SETUP_MANAGE]
- `POST   /api/academic/departments/assign-faculty` [ACADEMIC_SETUP_MANAGE] (Assigns teachers to department for an academic year)
- `GET    /api/academic/sections?academicYearId=` [ACADEMIC_SETUP_VIEW] -> `List<SectionResponse>`
- `GET    /api/academic/sections/{id}/subjects` [ACADEMIC_SETUP_VIEW] -> `List<SubjectResponse>` (Subjects mapped to section)
- `POST   /api/academic/sections` [ACADEMIC_SETUP_MANAGE]
- `PUT    /api/academic/sections/{id}` [ACADEMIC_SETUP_MANAGE]
- `PATCH  /api/academic/sections/{id}/class-teacher?teacherId=` [ACADEMIC_SETUP_MANAGE]
- `POST   /api/academic/rollover?fromAcademicYearId=&toAcademicYearId=` [ACADEMIC_SETUP_MANAGE] -> `AcademicRolloverResult` (Clones sections & subject mappings to new academic year)
- `POST   /api/academic/progression/batch-promote` [ACADEMIC_SETUP_MANAGE] -> `BatchPromotionResult` (Step 4 rollover: updates old enrollment to PROMOTED/RETAINED, creates new ACTIVE enrollment in destination section)
- `GET    /api/academic/students/{studentId}/enrollment-history` [ACADEMIC_SETUP_VIEW] -> `List<EnrollmentHistoryResponse>` (Historical progression chain across academic years)
- `GET    /api/academic/subjects` [ACADEMIC_SETUP_VIEW]
- `POST   /api/academic/subjects` [ACADEMIC_SETUP_MANAGE]
- `POST   /api/academic/subjects/map-to-section` [ACADEMIC_SETUP_MANAGE] -> `List<UUID>` (Maps subjects to section via `subjectIds` list)
- `POST   /api/academic/subjects/assign-teacher` [ACADEMIC_SETUP_MANAGE]
- `GET    /api/academic/subject-types` [ACADEMIC_SETUP_VIEW]
- `POST   /api/academic/subject-types` [ACADEMIC_SETUP_MANAGE]
- `PUT    /api/academic/subject-types/{id}` [ACADEMIC_SETUP_MANAGE]
- `DELETE /api/academic/subject-types/{id}` [ACADEMIC_SETUP_MANAGE]

### Academic Sessions & User Preferences (`/api/academic-sessions`, `/api/me`):
- `GET   /api/academic-sessions?status=` [All Authenticated] -> `List<AcademicSessionResponse>` (Dropdown supplier with `Cache-Control: private, max-age=300` and `ETag`)
- `POST  /api/academic-sessions` [SUPER_ADMIN only] -> `AcademicSessionResponse` (Creates upcoming session; auto-generates name if omitted; optional atomic cloning with `copyFromSessionId`)
- `PUT   /api/academic-sessions/{id}` [SUPER_ADMIN only] -> `AcademicSessionResponse` (Editable name & dates; blocks date edits on closed sessions; validates date overlap)
- `PATCH /api/academic-sessions/{id}/set-current` [SUPER_ADMIN only] -> `AcademicSessionResponse` (Atomic transaction marking old current as closed, target as current; records audit log)
- `GET   /api/me` [All Authenticated] -> User Profile with `selectedSessionId` (fallback to current session ID)
- `PUT   /api/me/preferences` [All Authenticated] -> `{ selectedSessionId }` (Validates session belongs to school)
- `GET   /api/me/quick-actions` [All Authenticated] -> `{ actions }` (Permitted quick actions derived from RBAC permissions)

### Dashboard & Analytics Widgets (`/api/dashboard`):
- `GET /api/dashboard/summary` [All Authenticated, Role-Gated] -> Executive summary (students, staff, fees, attendance, dayType; 60s cache per school+session)
- `GET /api/dashboard/staff-attendance?date=&limit=` [Excludes ACCOUNTANT] -> Staff attendance roll-call ordered absent -> notMarked -> leave -> present (60s cache)
- `GET /api/dashboard/communication-balance` [All Authenticated] -> Remaining & total quotas for SMS, WhatsApp, Email with `lowBalance` flag (300s cache)
- `GET /api/dashboard/pending-actions` [All Authenticated] -> Unmarked student/staff attendance & pending approvals backlog (60s cache)
- `GET /api/dashboard/fee-trend?days=7|30` [Excludes TEACHER] -> Daily collection points, total & previous period total in paise (300s cache)

### Calendar, Events & Notifications (`/api/calendar`, `/api/events`, `/api/notifications`):
- `GET  /api/calendar/events?from=&to=` [All Authenticated] -> Range events, holidays, fee dues & Sunday weekly offs (max 62 days)
- `GET  /api/events/upcoming?days=30&limit=5` [All Authenticated] -> Next 30 days events from server today
- `POST /api/calendar/events` [EVENT_CREATE | SUPER_ADMIN] -> Creates calendar event / holiday / exam
- `GET  /api/notifications/unread-count` [All Authenticated] -> Unread bell badge count for actor

### Onboarding (`/api/onboarding`):
- `POST /api/onboarding/students` [STUDENT_CREATE] -> `StudentResponse` (Atomic Student + Enrollment + Guardian creation)
- `POST /api/onboarding/students/bulk` (multipart CSV) [STUDENT_CREATE] -> `BulkUploadResult`
- `PUT  /api/onboarding/students/{id}` [STUDENT_CREATE] -> `StudentDetailsResponse` (Alias for updating student)
- `POST /api/onboarding/teachers` [TEACHER_CREATE] -> `TeacherResponse`
- `POST /api/onboarding/teachers/bulk` (multipart CSV) [TEACHER_CREATE] -> `BulkUploadResult`
- `PUT  /api/onboarding/teachers/{id}` [TEACHER_CREATE] -> `Teacher` (Alias for updating staff)

### Teachers & Staff (`/api/teachers`):
- `GET   /api/teachers` [TEACHER_VIEW | ACADEMIC_SETUP_VIEW] -> `List<TeacherSummaryResponse>` (All teachers in current school; supports optional `?sectionId=`)
- `GET   /api/teachers/{id}` [TEACHER_VIEW | ACADEMIC_SETUP_VIEW] -> Teacher profile with active department mapping
- `GET   /api/teachers/section/{sectionId}` [TEACHER_VIEW | ACADEMIC_SETUP_VIEW] -> `List<SectionTeacherResponse>` (All teachers of particular section: homeroom teacher + subject teachers with subject mappings)
- `PUT   /api/teachers/{id}` [TEACHER_CREATE] -> Full staff update (name, designation, address, contact, status, departmentId; validates mobile uniqueness)
- `PATCH /api/teachers/{id}` [TEACHER_CREATE] -> Partial staff update

### Students & Directory (`/api/students`):
- `GET   /api/students?search=&sectionId=&limit=&offset=` [STUDENT_VIEW] -> Paginated student directory with active enrollment, roll number, and primary parent/guardian info
- `GET   /api/students/{id}` [STUDENT_VIEW] -> Single student details with active section, grade name, roll number, and primary parent account info
- `PUT   /api/students/{id}` [STUDENT_CREATE] -> Full student update (personal details, active enrollment section/rollNo reassignment, parent account and guardian details)
- `PATCH /api/students/{id}` [STUDENT_CREATE] -> Partial student update (atomic dynamic updates across students, enrollments, guardians, and parent_accounts)

### Roles & RBAC (`/api/roles`):
- `GET  /api/roles` (List school custom roles)
- `POST /api/roles` (Create school custom role)
- `POST /api/roles/assign` (Assign role to actor)

### Communication Hub (`/api/broadcast`):
- `GET  /api/broadcast/list?channel=&status=` [BROADCAST_VIEW] -> `List<Broadcast>` (Get broadcast list for school)
- `POST /api/broadcast/send` [BROADCAST_SEND] -> `SendBroadcastResult` (Dispatches multi-channel broadcast, enforces TeacherBroadcastQuota, spends monthly plan credits then unexpired top-up credits)
- `GET  /api/broadcast/templates?channel=` [BROADCAST_VIEW] -> `List<MessageTemplate>` (Pre-approved message templates)
- `POST /api/broadcast/templates` [BROADCAST_SEND] -> `MessageTemplate` (Create message template)
- `POST /api/broadcast/quotas/assign` [BROADCAST_SEND] -> `TeacherBroadcastQuota` (Assigns monthly quota to teacher)
- `GET  /api/broadcast/quotas/teacher/{teacherId}?yearMonth=` [BROADCAST_VIEW] -> `List<TeacherBroadcastQuota>` (Check quota & usage)

### Attendance Engine (`/api/attendance`):
- `POST /api/attendance/daily` [ATTENDANCE_RECORD] -> `RecordDailyAttendanceResult` (Morning homeroom attendance by class teacher, automatically dispatches parent absence alert if ABSENT, updates monthly ledger)
- `POST /api/attendance/subject` [ATTENDANCE_RECORD] -> `RecordSubjectAttendanceResult` (Lecture slot/subject-wise attendance by subject teacher)
- `GET  /api/attendance/sections/{sectionId}?date=&attendanceType=&subjectId=` [ATTENDANCE_VIEW] -> `List<StudentAttendanceItem>` (Section-wide daily attendance)
- `GET  /api/attendance/students/{studentId}/summary?yearMonth=` [ATTENDANCE_VIEW] -> `StudentAttendanceSummaryResult` (Student cumulative attendance & monthly ledger with exam eligibility)
- `POST /api/attendance/staff/check-in` [ATTENDANCE_RECORD] -> `StaffAttendance` (Biometric/RFID/manual check-in)
- `POST /api/attendance/staff/check-out` [ATTENDANCE_RECORD] -> `StaffAttendance` (Check-out with automatic half-day/present calculation)
- `GET  /api/attendance/staff?date=&yearMonth=` [ATTENDANCE_VIEW] -> `List<StaffAttendanceItem>` (Staff attendance history)


### Fee Management (`/api/fee`, `/api/fee-invoices`):
- `GET  /api/fee-invoices/search?status=&classId=&yearMonth=` [FEE_INVOICE_VIEW]
- `GET  /api/fee/setup/components` [FEE_STRUCTURE_VIEW]
- `POST /api/fee/setup/components` [FEE_STRUCTURE_MANAGE]
- `GET  /api/fee/setup/sections/{sectionId}/structure` [FEE_STRUCTURE_VIEW]
- `POST /api/fee/setup/sections/structure` [FEE_STRUCTURE_MANAGE]
- `GET  /api/fee/setup/late-fee-slabs` [FEE_STRUCTURE_VIEW]
- `POST /api/fee/setup/late-fee-slabs` [FEE_STRUCTURE_MANAGE] (Replaces whole slab set)
- `POST /api/fee/setup/bulk-discount-policies` [FEE_STRUCTURE_MANAGE]
- `POST /api/fee/payments/gateway` [FEE_PAYMENT_RECORD]
- `POST /api/fee/payments/manual-cash` [FEE_PAYMENT_RECORD]
- `POST /api/fee/payments/bulk` [FEE_PAYMENT_RECORD]
- `POST /api/fee/invoices/{invoiceId}/waiver` [FEE_WAIVER_APPLY]
- `POST /api/fee/payments/{paymentId}/refund` [FEE_REFUND_PROCESS]

### Billing & Tenancy (`/api/billing`):
- `GET  /api/billing/plans` [PLAN_VIEW]
- `POST /api/billing/plans` [PLAN_MANAGE] (Super Admin only)
- `PUT  /api/billing/plans/{id}` [PLAN_MANAGE] (Super Admin only)
- `POST /api/billing/schools` [SCHOOL_MANAGE] (Super Admin only - creates School + Admin + Subscription)
- `POST /api/billing/schools/{schoolId}/subscription/override-cap` [SUBSCRIPTION_OVERRIDE] (Super Admin only)
- `GET  /api/billing/subscription` [SUBSCRIPTION_VIEW] (Current school subscription)
- `POST /api/billing/subscription/upgrade` [SUBSCRIPTION_MANAGE] (Closes old, starts new subscription)
- `POST /api/billing/topups` [TOPUP_MANAGE]
- `GET  /api/billing/topups` [USAGE_VIEW]
- `GET  /api/billing/topups/usage?channel=` [USAGE_VIEW]

---

## 7. Key Business Logic & Invariants

1. **No Mid-Cycle Proration**:
   - Monthly fee invoices charge the full fee regardless of enrollment day.
   - Subscription plan upgrades terminate the old subscription and initiate a new one cleanly.
2. **Atomic Student Onboarding**:
   - Single flow generates `Student`, `Enrollment`, `ParentAccount` (if missing), and `Guardian` in one atomic transaction.
3. **Isolated Bulk CSV Processing (`REQUIRES_NEW`)**:
   - In `StudentOnboardingService.bulkOnboard` and `TeacherOnboardingService.bulkOnboard`, each CSV row runs in an isolated `REQUIRES_NEW` transaction. A failure in one row never aborts valid rows.
4. **Capacity Enforcement**:
   - `CapacityCheckService` checks active student/teacher counts against `overrideCap ?? planCap` before any onboarding operation proceeds.
5. **Nightly Late Fee Sweep**:
   - `LateFeeAutoApplyService` runs scheduled at 2 AM (`app.late-fee-sweep.cron`). Cross-tenant by design.
   - Strictly skips invoices with existing `FeeWaiverLog` entries.
6. **Append-Only Effective-Dated Policies**:
   - `LateFeeSlab` and `BulkPaymentDiscountPolicy` are never mutated in-place; old entries are closed out with `effectiveTo`, and new rows are inserted with `effectiveFrom`.
7. **Idempotent Webhooks & Payments**:
   - `Payment.gatewayTxnId` is unique. Duplicate webhook notifications result in idempotent no-ops.
8. **Notification System**:
   - Dispatched via `NotificationService` -> `dispatchEmail`, `dispatchSms`, `dispatchWhatsApp`.
9. **Parent Absence Alerting**:
   - Marking a student `ABSENT` during morning homeroom roll call automatically triggers an SMS/WhatsApp notification to the primary guardian.
10. **Multi-Tier Broadcast Quota & Metering**:
    - Teachers cannot broadcast beyond `TeacherBroadcastQuota`.
    - SMS and WhatsApp broadcasts spend monthly plan quota first, then unexpired top-up credits from `TopUpPack`.
11. **Student Progression & Placement History**:
    - Batch promotion closes previous enrollment with `PROMOTED` or `RETAINED` and creates a single active enrollment in the destination section, enforcing the partial unique index `idx_single_active_enrollment`.

---

## 8. Development & Maintenance Guidelines

- **NEVER scan all files**: Use this document to inspect models, routes, and logic.
- **SYNC AFTER EDITS**: When adding or altering entities, fields, endpoints, or services, update this file immediately.
- **PROGRESS LOG (`PROGRESS.md`)**: Tracks completed milestones and completed modules for developer context. **RULE**: Only write/update `PROGRESS.md` when the user explicitly requests it.
- **LOW LEVEL DESIGN (`school-erp-lld.md`)**: Complete LLD specifications, entity diagrams, and database dictionary.
  - Interactive HTML Viewer: `school-erp-lld-diagram.html`
  - Vector SVG Diagram: `school-erp-lld.svg` (and `school-erp-lld-diagram.svg`)
- **POSTMAN COLLECTION (`School_ERP.postman_collection.json`)**: Complete 79-request Postman v2.1.0 collection covering all endpoints across 9 domain modules.
- **DIAGRAM GENERATION RULE**: Do **NOT** regenerate or modify diagrams (`school-erp-lld.svg`, `school-erp-lld-diagram.html`, `generate_diagram_svg.py`, etc.) automatically. Only modify or regenerate diagrams when the user explicitly requests it.
- **CURL REQUEST RULE**: When the user asks for cURL commands, output **ONLY** the cURL commands (no explanations, no sample responses, no extra commentary). Always use base URL `https://miraculous-education-production-bee2.up.railway.app` and header `Authorization: Bearer {{authToken}}`.


