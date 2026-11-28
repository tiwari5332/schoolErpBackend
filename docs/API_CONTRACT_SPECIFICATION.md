# EduTrio School ERP — API Contract Specification

> **Version:** 1.0.0  
> **Total Modules:** 16  
> **Total Endpoints:** 175  
> **Protocol:** HTTPS / JSON REST  
> **Base URL Prefix:** `/api/v1`  
> **Authentication:** Bearer JWT (`Authorization: Bearer <token>`)  

---

## 1. Architectural Standards & Envelopes

### 1.1 Global Headers
| Header | Description | Required | Example |
|---|---|---|---|
| `Authorization` | Bearer access token | Yes (for protected endpoints) | `Bearer eyJhbGci...` |
| `Content-Type` | Payload MIME type | Yes (for POST/PUT/PATCH) | `application/json` |
| `Accept` | Response MIME type | Recommended | `application/json` |
| `x-tenant-slug` | School identifier slug | Recommended | `apex-global` |
| `X-Session-Id` | Selected academic session | Optional | `ses_2026_27` |
| `X-Request-Id` | Client trace ID | Optional | `req_01m78...` |

### 1.2 Response Envelope Format

All API responses follow a uniform envelope format:

#### Success Envelope (`200 OK`, `201 Created`):
```json
{
  "success": true,
  "data": { ... },
  "meta": { "page": 1, "pageSize": 20, "total": 100 },
  "requestId": "req_01m78..."
}
```

#### Error Envelope (`400`, `401`, `403`, `404`, `409`, `422`, `500`):
```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid request parameters",
    "details": [
      { "field": "email", "message": "Email is required" }
    ]
  },
  "requestId": "req_01m78..."
}
```

---

## 2. Global Error Codes
- `VALIDATION_ERROR`
- `UNAUTHENTICATED`
- `TOKEN_EXPIRED`
- `FORBIDDEN`
- `NOT_FOUND`
- `CONFLICT`
- `DUPLICATE_ENTRY`
- `SUBSCRIPTION_EXPIRED`
- `PLAN_LIMIT_REACHED`
- `SESSION_LOCKED`
- `EXAM_PUBLISHED_LOCKED`
- `MARKS_LOCKED`
- `TIMETABLE_CONFLICT`
- `PAYMENT_FAILED`
- `IMPORT_VALIDATION_FAILED`
- `RATE_LIMITED`
- `NETWORK_ERROR`
- `INTERNAL_ERROR`

---

## 3. Module & Endpoint Directory

### 1. Auth (8 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `AUTH_LOGIN` | **POST** | `/auth/login` | Public | Login with email/phone + password |
| `AUTH_REFRESH` | **POST** | `/auth/refresh` | Public | Rotate tokens |
| `AUTH_LOGOUT` | **POST** | `/auth/logout` | Authenticated | Invalidate refresh token |
| `AUTH_ME` | **GET** | `/auth/me` | Authenticated | Current user, tenant, permissions, active session |
| `AUTH_FORGOT_PASSWORD` | **POST** | `/auth/forgot-password` | Public | Send reset link/OTP |
| `AUTH_RESET_PASSWORD` | **POST** | `/auth/reset-password` | Public | Reset password with token |
| `AUTH_CHANGE_PASSWORD` | **POST** | `/auth/change-password` | Authenticated | Change own password |
| `AUTH_UPDATE_PROFILE` | **PUT** | `/auth/profile` | Authenticated | Update own profile |

#### Detailed Specifications:

##### `POST /auth/login` — Login with email/phone + password
- **Endpoint ID:** `AUTH_LOGIN`
- **Auth Required:** No
- **Request Body:**
```json
{
  "identifier": "admin@sunrise.edu",
  "password": "Secret@123",
  "tenantSlug": "sunrise",
  "rememberMe": true
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "accessToken": "jwt...",
  "refreshToken": "rt...",
  "expiresIn": 900,
  "user": {
    "$ref": "#/components/entities/User"
  },
  "tenant": {
    "$ref": "#/components/entities/Tenant"
  },
  "permissions": [
    "dashboard.view",
    "students.view"
  ],
  "subscription": {
    "status": "TRIAL",
    "trialEndsAt": "2026-11-15"
  },
  "mustChangePassword": false
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`, `UNAUTHENTICATED`, `SUBSCRIPTION_EXPIRED`, `RATE_LIMITED`

##### `POST /auth/refresh` — Rotate tokens
- **Endpoint ID:** `AUTH_REFRESH`
- **Auth Required:** No
- **Request Body:**
```json
{
  "refreshToken": "rt..."
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "accessToken": "jwt...",
  "refreshToken": "rt2...",
  "expiresIn": 900
}
```
- **Possible Error Codes:** `TOKEN_EXPIRED`, `UNAUTHENTICATED`

##### `POST /auth/logout` — Invalidate refresh token
- **Endpoint ID:** `AUTH_LOGOUT`
- **Auth Required:** Yes
- **Request Body:**
```json
{
  "refreshToken": "rt..."
}
```
- **Response Status:** `204`

##### `GET /auth/me` — Current user, tenant, permissions, active session
- **Endpoint ID:** `AUTH_ME`
- **Auth Required:** Yes
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "user": {
    "$ref": "#/components/entities/User"
  },
  "tenant": {
    "$ref": "#/components/entities/Tenant"
  },
  "permissions": [
    "dashboard.view"
  ],
  "activeSession": {
    "$ref": "#/components/entities/AcademicSession"
  },
  "serverDate": "2026-11-12",
  "serverDateTime": "2026-11-12T08:31:00Z"
}
```

##### `POST /auth/forgot-password` — Send reset link/OTP
- **Endpoint ID:** `AUTH_FORGOT_PASSWORD`
- **Auth Required:** No
- **Request Body:**
```json
{
  "identifier": "admin@sunrise.edu"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "message": "If the account exists, a reset link has been sent."
}
```

##### `POST /auth/reset-password` — Reset password with token
- **Endpoint ID:** `AUTH_RESET_PASSWORD`
- **Auth Required:** No
- **Request Body:**
```json
{
  "token": "abc",
  "newPassword": "NewSecret@123"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "message": "Password updated"
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`, `TOKEN_EXPIRED`

##### `POST /auth/change-password` — Change own password
- **Endpoint ID:** `AUTH_CHANGE_PASSWORD`
- **Auth Required:** Yes
- **Request Body:**
```json
{
  "currentPassword": "old",
  "newPassword": "NewSecret@123"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "message": "Password changed"
}
```

##### `PUT /auth/profile` — Update own profile
- **Endpoint ID:** `AUTH_UPDATE_PROFILE`
- **Auth Required:** Yes
- **Request Body:**
```json
{
  "name": "Shubham Tiwari",
  "phone": "+919876543210",
  "avatarFileId": "fil_01"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/User"
}
```

---

### 2. Onboarding & Subscription (SaaS) (15 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `PLANS_LIST` | **GET** | `/public/plans` | Public | Public pricing plans |
| `TENANT_REGISTER` | **POST** | `/public/schools/register` | Public | School self-signup, creates tenant + super admin + trial |
| `ONBOARDING_STATUS` | **GET** | `/onboarding/status` | `settings.manage` | Getting-started checklist for new admin |
| `ONBOARDING_DISMISS` | **POST** | `/onboarding/dismiss` | `settings.manage` | Hide checklist |
| `SUBSCRIPTION_GET` | **GET** | `/subscription` | `subscription.manage` | Current subscription + usage |
| `SUBSCRIPTION_CHECKOUT` | **POST** | `/subscription/checkout` | `subscription.manage` | Start payment for plan (gateway order) |
| `SUBSCRIPTION_CONFIRM` | **POST** | `/subscription/confirm` | `subscription.manage` | Confirm payment after gateway callback |
| `SUBSCRIPTION_CHANGE_PLAN` | **POST** | `/subscription/change-plan` | `subscription.manage` | Upgrade/downgrade |
| `SUBSCRIPTION_CANCEL` | **POST** | `/subscription/cancel` | `subscription.manage` | Cancel at period end |
| `SUBSCRIPTION_INVOICES` | **GET** | `/subscription/invoices` | `subscription.manage` | Billing history |
| `PLATFORM_METRICS` | **GET** | `/platform/metrics` | `PLATFORM_OWNER` | Platform owner KPIs |
| `PLATFORM_TENANTS_LIST` | **GET** | `/platform/tenants` | `PLATFORM_OWNER` | All schools |
| `PLATFORM_TENANT_STATUS` | **PATCH** | `/platform/tenants/{tenantId}/status` | `PLATFORM_OWNER` | Suspend/activate school |
| `PLATFORM_PLAN_CREATE` | **POST** | `/platform/plans` | `PLATFORM_OWNER` | Create plan |
| `PLATFORM_PLAN_UPDATE` | **PUT** | `/platform/plans/{planId}` | `PLATFORM_OWNER` | Update plan |

#### Detailed Specifications:

##### `GET /public/plans` — Public pricing plans
- **Endpoint ID:** `PLANS_LIST`
- **Auth Required:** No
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Plan"
    }
  ]
}
```

##### `POST /public/schools/register` — School self-signup, creates tenant + super admin + trial
- **Endpoint ID:** `TENANT_REGISTER`
- **Auth Required:** No
- **Request Body:**
```json
{
  "schoolName": "Sunrise Public School",
  "board": "CBSE",
  "city": "Prayagraj",
  "state": "Uttar Pradesh",
  "adminName": "Shubham Tiwari",
  "email": "admin@sunrise.edu",
  "phone": "+919876543210",
  "password": "Secret@123",
  "planCode": "GROWTH",
  "billingCycle": "YEARLY",
  "acceptTerms": true
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "tenant": {
    "$ref": "#/components/entities/Tenant"
  },
  "user": {
    "$ref": "#/components/entities/User"
  },
  "subscription": {
    "$ref": "#/components/entities/Subscription"
  },
  "accessToken": "jwt...",
  "refreshToken": "rt..."
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`, `DUPLICATE_ENTRY`

##### `GET /onboarding/status` — Getting-started checklist for new admin
- **Endpoint ID:** `ONBOARDING_STATUS`
- **Auth Required:** Yes
- **Permission:** `settings.manage`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "completedCount": 2,
  "totalCount": 7,
  "steps": [
    {
      "key": "school_profile",
      "title": "Complete school profile",
      "isDone": true,
      "link": "/settings/school"
    },
    {
      "key": "academic_session",
      "title": "Set academic session",
      "isDone": true,
      "link": "/academic/sessions"
    },
    {
      "key": "classes",
      "title": "Add classes & sections",
      "isDone": false,
      "link": "/academic/classes"
    },
    {
      "key": "fee_structure",
      "title": "Create fee structure",
      "isDone": false,
      "link": "/fees/structures"
    },
    {
      "key": "staff",
      "title": "Add staff",
      "isDone": false,
      "link": "/staff/new"
    },
    {
      "key": "students",
      "title": "Add or import students",
      "isDone": false,
      "link": "/students/import"
    },
    {
      "key": "invite_team",
      "title": "Invite your team",
      "isDone": false,
      "link": "/administrators"
    }
  ]
}
```

##### `POST /onboarding/dismiss` — Hide checklist
- **Endpoint ID:** `ONBOARDING_DISMISS`
- **Auth Required:** Yes
- **Permission:** `settings.manage`
- **Response Status:** `204`

##### `GET /subscription` — Current subscription + usage
- **Endpoint ID:** `SUBSCRIPTION_GET`
- **Auth Required:** Yes
- **Permission:** `subscription.manage`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Subscription"
}
```

##### `POST /subscription/checkout` — Start payment for plan (gateway order)
- **Endpoint ID:** `SUBSCRIPTION_CHECKOUT`
- **Auth Required:** Yes
- **Permission:** `subscription.manage`
- **Request Body:**
```json
{
  "planCode": "GROWTH",
  "billingCycle": "YEARLY",
  "couponCode": "WELCOME10"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "orderId": "ord_01",
  "gateway": "RAZORPAY",
  "amount": 26991,
  "currency": "INR",
  "gatewayPayload": {
    "key": "rzp_test_x",
    "orderId": "order_x"
  }
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`, `PAYMENT_FAILED`

##### `POST /subscription/confirm` — Confirm payment after gateway callback
- **Endpoint ID:** `SUBSCRIPTION_CONFIRM`
- **Auth Required:** Yes
- **Permission:** `subscription.manage`
- **Request Body:**
```json
{
  "orderId": "ord_01",
  "paymentId": "pay_x",
  "signature": "sig"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Subscription"
}
```
- **Possible Error Codes:** `PAYMENT_FAILED`

##### `POST /subscription/change-plan` — Upgrade/downgrade
- **Endpoint ID:** `SUBSCRIPTION_CHANGE_PLAN`
- **Auth Required:** Yes
- **Permission:** `subscription.manage`
- **Request Body:**
```json
{
  "planCode": "PRO",
  "billingCycle": "MONTHLY"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Subscription"
}
```
- **Possible Error Codes:** `PLAN_LIMIT_REACHED`

##### `POST /subscription/cancel` — Cancel at period end
- **Endpoint ID:** `SUBSCRIPTION_CANCEL`
- **Auth Required:** Yes
- **Permission:** `subscription.manage`
- **Request Body:**
```json
{
  "reason": "Switching software",
  "feedback": ""
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Subscription"
}
```

##### `GET /subscription/invoices` — Billing history
- **Endpoint ID:** `SUBSCRIPTION_INVOICES`
- **Auth Required:** Yes
- **Permission:** `subscription.manage`
- **Query Params:** `{"page":1,"pageSize":20}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "id": "inv_01",
      "number": "INV-2026-0001",
      "amount": 26991,
      "currency": "INR",
      "status": "PAID",
      "issuedAt": "2026-11-01",
      "pdfUrl": "https://files/inv.pdf"
    }
  ]
}
```

##### `GET /platform/metrics` — Platform owner KPIs
- **Endpoint ID:** `PLATFORM_METRICS`
- **Auth Required:** Yes
- **Permission:** `PLATFORM_OWNER`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "totalSchools": 120,
  "activeSchools": 95,
  "trialSchools": 20,
  "mrr": 245000,
  "churnPercent": 2.1,
  "signupsTrend": [
    {
      "date": "2026-11-01",
      "count": 3
    }
  ]
}
```

##### `GET /platform/tenants` — All schools
- **Endpoint ID:** `PLATFORM_TENANTS_LIST`
- **Auth Required:** Yes
- **Permission:** `PLATFORM_OWNER`
- **Query Params:** `{"page":1,"pageSize":20,"status":"TRIAL","q":"sunrise"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Tenant"
    }
  ]
}
```

##### `PATCH /platform/tenants/{tenantId}/status` — Suspend/activate school
- **Endpoint ID:** `PLATFORM_TENANT_STATUS`
- **Auth Required:** Yes
- **Permission:** `PLATFORM_OWNER`
- **Request Body:**
```json
{
  "status": "SUSPENDED",
  "reason": "Non payment"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Tenant"
}
```

##### `POST /platform/plans` — Create plan
- **Endpoint ID:** `PLATFORM_PLAN_CREATE`
- **Auth Required:** Yes
- **Permission:** `PLATFORM_OWNER`
- **Request Body:**
```json
{
  "code": "PRO",
  "name": "Pro",
  "priceMonthly": 5999,
  "priceYearly": 59990,
  "trialDays": 14,
  "limits": {
    "students": 3000,
    "staff": 300,
    "storageGb": 100,
    "smsCredits": 10000
  },
  "features": [
    "Everything in Growth"
  ],
  "isActive": true
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Plan"
}
```

##### `PUT /platform/plans/{planId}` — Update plan
- **Endpoint ID:** `PLATFORM_PLAN_UPDATE`
- **Auth Required:** Yes
- **Permission:** `PLATFORM_OWNER`
- **Request Body:**
```json
{
  "name": "Pro",
  "priceMonthly": 6499,
  "priceYearly": 64990,
  "limits": {
    "students": 3000,
    "staff": 300,
    "storageGb": 100,
    "smsCredits": 10000
  },
  "features": [
    "Everything in Growth"
  ],
  "isActive": true
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Plan"
}
```

---

### 3. Dashboard (19 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `DASH_KPI_STUDENTS` | **GET** | `/dashboard/kpi/students` | `dashboard.view` | Students card (independent so each card can fail/retry alone) |
| `DASH_KPI_STAFF` | **GET** | `/dashboard/kpi/staff` | `dashboard.view` | Staff card |
| `DASH_KPI_FEES_TODAY` | **GET** | `/dashboard/kpi/fees-today` | `dashboard.view` | Fees collected today card |
| `DASH_KPI_ATTENDANCE` | **GET** | `/dashboard/kpi/attendance` | `dashboard.view` | Student attendance today card |
| `DASH_QUICK_ACTIONS` | **GET** | `/dashboard/quick-actions` | `dashboard.view` | Role-aware shortcuts |
| `DASH_FEE_TREND` | **GET** | `/dashboard/fee-trend` | `dashboard.view` | Fee collection trend |
| `DASH_ATTENDANCE_TREND` | **GET** | `/dashboard/attendance-trend` | `dashboard.view` | Attendance trend |
| `DASH_PENDING_APPROVALS` | **GET** | `/dashboard/pending-approvals` | `approvals.decide` | Pending approvals widget |
| `APPROVAL_DECIDE` | **POST** | `/approvals/{approvalId}/decision` | `approvals.decide` | Approve or reject |
| `APPROVALS_LIST` | **GET** | `/approvals` | `approvals.decide` | All approvals |
| `CALENDAR_EVENTS` | **GET** | `/calendar/events` | `dashboard.view` | Events + holidays for a month |
| `CALENDAR_UPCOMING` | **GET** | `/calendar/upcoming` | `dashboard.view` | Upcoming events in N days |
| `CALENDAR_EVENT_CREATE` | **POST** | `/calendar/events` | `academic.manage` | Add event/holiday |
| `CALENDAR_EVENT_UPDATE` | **PUT** | `/calendar/events/{eventId}` | `academic.manage` | Update event |
| `CALENDAR_EVENT_DELETE` | **DELETE** | `/calendar/events/{eventId}` | `academic.manage` | Delete event |
| `GLOBAL_SEARCH` | **GET** | `/search` | Authenticated | Header search across students, staff, pages |
| `NOTIFICATIONS_LIST` | **GET** | `/notifications` | Authenticated | Bell dropdown |
| `NOTIFICATION_READ` | **PATCH** | `/notifications/{notificationId}/read` | Authenticated | Mark one as read |
| `NOTIFICATIONS_READ_ALL` | **POST** | `/notifications/read-all` | Authenticated | Mark all read |

#### Detailed Specifications:

##### `GET /dashboard/kpi/students` — Students card (independent so each card can fail/retry alone)
- **Endpoint ID:** `DASH_KPI_STUDENTS`
- **Auth Required:** Yes
- **Permission:** `dashboard.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "total": 342,
  "active": 330,
  "newThisMonth": 12,
  "deltaPercent": 3.6,
  "sparkline": [
    320,
    325,
    330,
    342
  ]
}
```

##### `GET /dashboard/kpi/staff` — Staff card
- **Endpoint ID:** `DASH_KPI_STAFF`
- **Auth Required:** Yes
- **Permission:** `dashboard.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "total": 28,
  "teaching": 21,
  "nonTeaching": 7,
  "onLeaveToday": 2
}
```

##### `GET /dashboard/kpi/fees-today` — Fees collected today card
- **Endpoint ID:** `DASH_KPI_FEES_TODAY`
- **Auth Required:** Yes
- **Permission:** `dashboard.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "amount": 84500,
  "currency": "INR",
  "transactions": 23,
  "vsYesterdayPercent": 12.4,
  "pendingTotal": 640000
}
```

##### `GET /dashboard/kpi/attendance` — Student attendance today card
- **Endpoint ID:** `DASH_KPI_ATTENDANCE`
- **Auth Required:** Yes
- **Permission:** `dashboard.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "date": "2026-11-12",
  "present": 310,
  "absent": 20,
  "late": 5,
  "total": 335,
  "percent": 92.5,
  "markedClasses": 14,
  "totalClasses": 16
}
```

##### `GET /dashboard/quick-actions` — Role-aware shortcuts
- **Endpoint ID:** `DASH_QUICK_ACTIONS`
- **Auth Required:** Yes
- **Permission:** `dashboard.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "role": "SUPER_ADMIN",
  "actions": [
    {
      "key": "add_student",
      "label": "Add Student",
      "icon": "user-plus",
      "link": "/students/new",
      "permission": "students.create"
    },
    {
      "key": "mark_attendance",
      "label": "Mark Attendance",
      "icon": "check-square",
      "link": "/attendance/students",
      "permission": "attendance.student.mark"
    },
    {
      "key": "collect_fee",
      "label": "Collect Fee",
      "icon": "wallet",
      "link": "/fees/collect",
      "permission": "fees.collect"
    },
    {
      "key": "send_notice",
      "label": "Send Notice",
      "icon": "megaphone",
      "link": "/communication/new",
      "permission": "communication.send"
    },
    {
      "key": "create_exam",
      "label": "Create Exam",
      "icon": "file-text",
      "link": "/exams/new",
      "permission": "exams.create"
    },
    {
      "key": "bulk_upload",
      "label": "Bulk Upload",
      "icon": "upload",
      "link": "/bulk-upload",
      "permission": "students.import"
    }
  ]
}
```

##### `GET /dashboard/fee-trend` — Fee collection trend
- **Endpoint ID:** `DASH_FEE_TREND`
- **Auth Required:** Yes
- **Permission:** `dashboard.view`
- **Query Params:** `{"range":"7d"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "range": "7d",
  "points": [
    {
      "date": "2026-11-06",
      "collected": 52000,
      "due": 80000
    }
  ],
  "totalCollected": 410000
}
```

##### `GET /dashboard/attendance-trend` — Attendance trend
- **Endpoint ID:** `DASH_ATTENDANCE_TREND`
- **Auth Required:** Yes
- **Permission:** `dashboard.view`
- **Query Params:** `{"range":"30d"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "points": [
    {
      "date": "2026-11-06",
      "studentPercent": 93.1,
      "staffPercent": 96
    }
  ]
}
```

##### `GET /dashboard/pending-approvals` — Pending approvals widget
- **Endpoint ID:** `DASH_PENDING_APPROVALS`
- **Auth Required:** Yes
- **Permission:** `approvals.decide`
- **Query Params:** `{"limit":5}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "total": 4,
  "items": [
    {
      "$ref": "#/components/entities/Approval"
    }
  ]
}
```

##### `POST /approvals/{approvalId}/decision` — Approve or reject
- **Endpoint ID:** `APPROVAL_DECIDE`
- **Auth Required:** Yes
- **Permission:** `approvals.decide`
- **Request Body:**
```json
{
  "decision": "APPROVED",
  "note": "Ok"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Approval"
}
```
- **Possible Error Codes:** `NOT_FOUND`, `CONFLICT`

##### `GET /approvals` — All approvals
- **Endpoint ID:** `APPROVALS_LIST`
- **Auth Required:** Yes
- **Permission:** `approvals.decide`
- **Query Params:** `{"status":"PENDING","type":"LEAVE","page":1,"pageSize":20}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Approval"
    }
  ]
}
```

##### `GET /calendar/events` — Events + holidays for a month
- **Endpoint ID:** `CALENDAR_EVENTS`
- **Auth Required:** Yes
- **Permission:** `dashboard.view`
- **Query Params:** `{"month":"2026-11"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "month": "2026-11",
  "serverDate": "2026-11-12",
  "events": [
    {
      "$ref": "#/components/entities/CalendarEvent"
    }
  ]
}
```

##### `GET /calendar/upcoming` — Upcoming events in N days
- **Endpoint ID:** `CALENDAR_UPCOMING`
- **Auth Required:** Yes
- **Permission:** `dashboard.view`
- **Query Params:** `{"days":30}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "count": 1,
  "items": [
    {
      "$ref": "#/components/entities/CalendarEvent"
    }
  ]
}
```

##### `POST /calendar/events` — Add event/holiday
- **Endpoint ID:** `CALENDAR_EVENT_CREATE`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Request Body:**
```json
{
  "title": "Annual Day",
  "type": "EVENT",
  "startDate": "2026-11-25",
  "endDate": "2026-11-25",
  "allDay": true,
  "startTime": null,
  "endTime": null,
  "description": "",
  "audience": "ALL",
  "isHoliday": false,
  "notify": true
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/CalendarEvent"
}
```

##### `PUT /calendar/events/{eventId}` — Update event
- **Endpoint ID:** `CALENDAR_EVENT_UPDATE`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Request Body:**
```json
{
  "title": "Annual Day",
  "type": "EVENT",
  "startDate": "2026-11-26",
  "endDate": "2026-11-26",
  "allDay": true,
  "description": "",
  "audience": "ALL",
  "isHoliday": false
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/CalendarEvent"
}
```

##### `DELETE /calendar/events/{eventId}` — Delete event
- **Endpoint ID:** `CALENDAR_EVENT_DELETE`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Response Status:** `204`

##### `GET /search` — Header search across students, staff, pages
- **Endpoint ID:** `GLOBAL_SEARCH`
- **Auth Required:** Yes
- **Query Params:** `{"q":"aarav","limit":8}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "students": [
    {
      "id": "stu_01",
      "title": "Aarav Sharma",
      "subtitle": "Class 5-A | ADM-2026-0001",
      "link": "/students/stu_01"
    }
  ],
  "staff": [],
  "pages": [
    {
      "title": "Fee Management",
      "link": "/fees"
    }
  ]
}
```

##### `GET /notifications` — Bell dropdown
- **Endpoint ID:** `NOTIFICATIONS_LIST`
- **Auth Required:** Yes
- **Query Params:** `{"unreadOnly":false,"page":1,"pageSize":20}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "unreadCount": 3,
  "items": [
    {
      "$ref": "#/components/entities/Notification"
    }
  ]
}
```

##### `PATCH /notifications/{notificationId}/read` — Mark one as read
- **Endpoint ID:** `NOTIFICATION_READ`
- **Auth Required:** Yes
- **Response Status:** `204`

##### `POST /notifications/read-all` — Mark all read
- **Endpoint ID:** `NOTIFICATIONS_READ_ALL`
- **Auth Required:** Yes
- **Response Status:** `204`

---

### 4. Academic Setup (15 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `SESSIONS_LIST` | **GET** | `/academic/sessions` | `academic.view` | Header session dropdown |
| `SESSION_CREATE` | **POST** | `/academic/sessions` | `academic.manage` | Create session |
| `SESSION_ACTIVATE` | **POST** | `/academic/sessions/{sessionId}/activate` | `academic.manage` | Make active |
| `SESSION_ROLLOVER` | **POST** | `/academic/sessions/{sessionId}/rollover` | `academic.manage` | Copy classes, fee structures, subjects into new session |
| `SESSION_LOCK` | **POST** | `/academic/sessions/{sessionId}/lock` | `academic.manage` | Lock a past session (read only) |
| `CLASSES_LIST` | **GET** | `/academic/classes` | `academic.view` | Classes with sections |
| `CLASS_CREATE` | **POST** | `/academic/classes` | `academic.manage` | Create class with sections |
| `CLASS_UPDATE` | **PUT** | `/academic/classes/{classId}` | `academic.manage` | Update class and sections |
| `CLASS_DELETE` | **DELETE** | `/academic/classes/{classId}` | `academic.manage` | Delete (blocked if students exist) |
| `SUBJECTS_LIST` | **GET** | `/academic/subjects` | `academic.view` | Subjects |
| `SUBJECT_CREATE` | **POST** | `/academic/subjects` | `academic.manage` | Create subject |
| `SUBJECT_UPDATE` | **PUT** | `/academic/subjects/{subjectId}` | `academic.manage` | Update subject |
| `CLASS_SUBJECTS_ASSIGN` | **PUT** | `/academic/classes/{classId}/subjects` | `academic.manage` | Map subjects to class |
| `GRADE_SCALES_LIST` | **GET** | `/academic/grade-scales` | `academic.view` | Grading schemes |
| `GRADE_SCALE_UPSERT` | **PUT** | `/academic/grade-scales/{gradeScaleId}` | `academic.manage` | Edit grading scheme |

#### Detailed Specifications:

##### `GET /academic/sessions` — Header session dropdown
- **Endpoint ID:** `SESSIONS_LIST`
- **Auth Required:** Yes
- **Permission:** `academic.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/AcademicSession"
    }
  ]
}
```

##### `POST /academic/sessions` — Create session
- **Endpoint ID:** `SESSION_CREATE`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Request Body:**
```json
{
  "name": "2027-28",
  "startDate": "2027-04-01",
  "endDate": "2028-03-31"
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/AcademicSession"
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`, `CONFLICT`

##### `POST /academic/sessions/{sessionId}/activate` — Make active
- **Endpoint ID:** `SESSION_ACTIVATE`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/AcademicSession"
}
```

##### `POST /academic/sessions/{sessionId}/rollover` — Copy classes, fee structures, subjects into new session
- **Endpoint ID:** `SESSION_ROLLOVER`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Request Body:**
```json
{
  "targetSessionId": "ses_2728",
  "copy": [
    "CLASSES",
    "SUBJECTS",
    "FEE_STRUCTURES",
    "TIMETABLE"
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "copied": {
    "classes": 12,
    "subjects": 40,
    "feeStructures": 12,
    "timetableEntries": 480
  }
}
```

##### `POST /academic/sessions/{sessionId}/lock` — Lock a past session (read only)
- **Endpoint ID:** `SESSION_LOCK`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/AcademicSession"
}
```

##### `GET /academic/classes` — Classes with sections
- **Endpoint ID:** `CLASSES_LIST`
- **Auth Required:** Yes
- **Permission:** `academic.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Class"
    }
  ]
}
```

##### `POST /academic/classes` — Create class with sections
- **Endpoint ID:** `CLASS_CREATE`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Request Body:**
```json
{
  "name": "Class 6",
  "displayOrder": 6,
  "sections": [
    {
      "name": "A",
      "capacity": 40,
      "classTeacherId": null
    },
    {
      "name": "B",
      "capacity": 40,
      "classTeacherId": null
    }
  ]
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Class"
}
```

##### `PUT /academic/classes/{classId}` — Update class and sections
- **Endpoint ID:** `CLASS_UPDATE`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Request Body:**
```json
{
  "name": "Class 6",
  "displayOrder": 6,
  "sections": [
    {
      "id": "sec_06A",
      "name": "A",
      "capacity": 45,
      "classTeacherId": "stf_21"
    }
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Class"
}
```

##### `DELETE /academic/classes/{classId}` — Delete (blocked if students exist)
- **Endpoint ID:** `CLASS_DELETE`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Response Status:** `204`
- **Possible Error Codes:** `CONFLICT`

##### `GET /academic/subjects` — Subjects
- **Endpoint ID:** `SUBJECTS_LIST`
- **Auth Required:** Yes
- **Permission:** `academic.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Subject"
    }
  ]
}
```

##### `POST /academic/subjects` — Create subject
- **Endpoint ID:** `SUBJECT_CREATE`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Request Body:**
```json
{
  "name": "Science",
  "code": "SCI",
  "type": "THEORY",
  "isElective": false
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Subject"
}
```

##### `PUT /academic/subjects/{subjectId}` — Update subject
- **Endpoint ID:** `SUBJECT_UPDATE`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Request Body:**
```json
{
  "name": "Science",
  "code": "SCI",
  "type": "THEORY",
  "isElective": false
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Subject"
}
```

##### `PUT /academic/classes/{classId}/subjects` — Map subjects to class
- **Endpoint ID:** `CLASS_SUBJECTS_ASSIGN`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Request Body:**
```json
{
  "subjectIds": [
    "sbj_math",
    "sbj_eng"
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Class"
}
```

##### `GET /academic/grade-scales` — Grading schemes
- **Endpoint ID:** `GRADE_SCALES_LIST`
- **Auth Required:** Yes
- **Permission:** `academic.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/GradeScale"
    }
  ]
}
```

##### `PUT /academic/grade-scales/{gradeScaleId}` — Edit grading scheme
- **Endpoint ID:** `GRADE_SCALE_UPSERT`
- **Auth Required:** Yes
- **Permission:** `academic.manage`
- **Request Body:**
```json
{
  "name": "CBSE 9-point",
  "bands": [
    {
      "grade": "A1",
      "minPercent": 91,
      "maxPercent": 100,
      "gradePoint": 10
    }
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/GradeScale"
}
```

---

### 5. Students (11 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `STUDENTS_LIST` | **GET** | `/students` | `students.view` | Paginated list |
| `STUDENT_CREATE` | **POST** | `/students` | `students.create` | Add student with guardians (auto fee assignment from class structure) |
| `STUDENT_GET` | **GET** | `/students/{studentId}` | `students.view` | Student 360 profile |
| `STUDENT_UPDATE` | **PUT** | `/students/{studentId}` | `students.update` | Update student |
| `STUDENT_STATUS` | **PATCH** | `/students/{studentId}/status` | `students.update` | Change status |
| `STUDENT_DELETE` | **DELETE** | `/students/{studentId}` | `students.delete` | Soft delete |
| `STUDENT_DOCUMENT_UPLOAD` | **POST** | `/students/{studentId}/documents` | `students.update` | Upload document (multipart) |
| `STUDENT_PROMOTE` | **POST** | `/students/promotions` | `students.promote` | Bulk promote / detain / alumni at year end |
| `STUDENT_TC_GENERATE` | **POST** | `/students/{studentId}/transfer-certificate` | `students.update` | Generate TC (blocked if dues pending unless override) |
| `STUDENT_ID_CARDS` | **POST** | `/students/id-cards` | `students.view` | Generate ID cards PDF for selected students |
| `STUDENT_NEXT_ADMISSION_NO` | **GET** | `/students/next-admission-no` | `students.create` | Suggested admission number |

#### Detailed Specifications:

##### `GET /students` — Paginated list
- **Endpoint ID:** `STUDENTS_LIST`
- **Auth Required:** Yes
- **Permission:** `students.view`
- **Query Params:** `{"page":1,"pageSize":20,"q":"aarav","classId":"cls_05","sectionId":"sec_05A","status":"ACTIVE","gender":"MALE","feeDue":true,"sortBy":"fullName","sortOrder":"asc"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Student"
    }
  ]
}
```

##### `POST /students` — Add student with guardians (auto fee assignment from class structure)
- **Endpoint ID:** `STUDENT_CREATE`
- **Auth Required:** Yes
- **Permission:** `students.create`
- **Request Body:**
```json
{
  "admissionNo": "ADM-2026-0002",
  "firstName": "Diya",
  "lastName": "Singh",
  "gender": "FEMALE",
  "dob": "2014-02-20",
  "bloodGroup": "O+",
  "classId": "cls_05",
  "sectionId": "sec_05A",
  "rollNo": "13",
  "admissionDate": "2026-11-12",
  "category": "GENERAL",
  "photoFileId": null,
  "address": {
    "line1": "10 Park St",
    "city": "Prayagraj",
    "state": "Uttar Pradesh",
    "pincode": "211001"
  },
  "guardians": [
    {
      "name": "Amit Singh",
      "relation": "FATHER",
      "phone": "+919833333333",
      "email": "amit@mail.com",
      "occupation": "Business",
      "isPrimary": true,
      "createLogin": true
    }
  ],
  "autoAssignFees": true
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Student"
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`, `DUPLICATE_ENTRY`, `PLAN_LIMIT_REACHED`

##### `GET /students/{studentId}` — Student 360 profile
- **Endpoint ID:** `STUDENT_GET`
- **Auth Required:** Yes
- **Permission:** `students.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "student": {
    "$ref": "#/components/entities/Student"
  },
  "attendanceSummary": {
    "present": 120,
    "absent": 8,
    "late": 3,
    "percent": 94.5
  },
  "feeSummary": {
    "totalDue": 4500,
    "totalPaid": 13500
  },
  "recentResults": [
    {
      "examName": "Unit Test 1",
      "percentage": 88
    }
  ],
  "documents": [
    {
      "id": "doc_01",
      "name": "Birth Certificate",
      "url": "https://files/doc.pdf",
      "type": "BIRTH_CERTIFICATE"
    }
  ]
}
```
- **Possible Error Codes:** `NOT_FOUND`

##### `PUT /students/{studentId}` — Update student
- **Endpoint ID:** `STUDENT_UPDATE`
- **Auth Required:** Yes
- **Permission:** `students.update`
- **Request Body:**
```json
{
  "firstName": "Diya",
  "lastName": "Singh",
  "gender": "FEMALE",
  "dob": "2014-02-20",
  "bloodGroup": "O+",
  "classId": "cls_05",
  "sectionId": "sec_05B",
  "rollNo": "13",
  "address": {
    "line1": "10 Park St",
    "city": "Prayagraj",
    "state": "Uttar Pradesh",
    "pincode": "211001"
  },
  "guardians": [
    {
      "id": "grd_01",
      "name": "Amit Singh",
      "relation": "FATHER",
      "phone": "+919833333333",
      "email": "amit@mail.com",
      "isPrimary": true
    }
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Student"
}
```

##### `PATCH /students/{studentId}/status` — Change status
- **Endpoint ID:** `STUDENT_STATUS`
- **Auth Required:** Yes
- **Permission:** `students.update`
- **Request Body:**
```json
{
  "status": "INACTIVE",
  "reason": "Relocated",
  "effectiveDate": "2026-11-12"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Student"
}
```

##### `DELETE /students/{studentId}` — Soft delete
- **Endpoint ID:** `STUDENT_DELETE`
- **Auth Required:** Yes
- **Permission:** `students.delete`
- **Response Status:** `204`

##### `POST /students/{studentId}/documents` — Upload document (multipart)
- **Endpoint ID:** `STUDENT_DOCUMENT_UPLOAD`
- **Auth Required:** Yes
- **Permission:** `students.update`
- **Request Body:**
```json
{
  "file": "<binary>",
  "type": "BIRTH_CERTIFICATE",
  "name": "Birth Certificate"
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "id": "doc_01",
  "name": "Birth Certificate",
  "url": "https://files/doc.pdf",
  "type": "BIRTH_CERTIFICATE"
}
```

##### `POST /students/promotions` — Bulk promote / detain / alumni at year end
- **Endpoint ID:** `STUDENT_PROMOTE`
- **Auth Required:** Yes
- **Permission:** `students.promote`
- **Request Body:**
```json
{
  "fromSessionId": "ses_2627",
  "toSessionId": "ses_2728",
  "fromClassId": "cls_05",
  "fromSectionId": "sec_05A",
  "toClassId": "cls_06",
  "toSectionId": "sec_06A",
  "studentIds": [
    "stu_01",
    "stu_02"
  ],
  "action": "PROMOTE",
  "carryForwardDues": true
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "total": 2,
  "succeeded": 2,
  "failed": 0,
  "errors": []
}
```

##### `POST /students/{studentId}/transfer-certificate` — Generate TC (blocked if dues pending unless override)
- **Endpoint ID:** `STUDENT_TC_GENERATE`
- **Auth Required:** Yes
- **Permission:** `students.update`
- **Request Body:**
```json
{
  "leavingDate": "2026-11-30",
  "reason": "Relocation",
  "conduct": "GOOD",
  "overrideDues": false
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "tcNumber": "TC-2026-004",
  "pdfUrl": "https://files/tc.pdf"
}
```
- **Possible Error Codes:** `CONFLICT`

##### `POST /students/id-cards` — Generate ID cards PDF for selected students
- **Endpoint ID:** `STUDENT_ID_CARDS`
- **Auth Required:** Yes
- **Permission:** `students.view`
- **Request Body:**
```json
{
  "studentIds": [
    "stu_01"
  ],
  "template": "DEFAULT"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "pdfUrl": "https://files/idcards.pdf"
}
```

##### `GET /students/next-admission-no` — Suggested admission number
- **Endpoint ID:** `STUDENT_NEXT_ADMISSION_NO`
- **Auth Required:** Yes
- **Permission:** `students.create`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "admissionNo": "ADM-2026-0003"
}
```

---

### 6. Staff (10 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `STAFF_LIST` | **GET** | `/staff` | `staff.view` | Paginated list |
| `STAFF_CREATE` | **POST** | `/staff` | `staff.create` | Add staff and optionally create login |
| `STAFF_GET` | **GET** | `/staff/{staffId}` | `staff.view` | Staff profile |
| `STAFF_UPDATE` | **PUT** | `/staff/{staffId}` | `staff.update` | Update staff |
| `STAFF_STATUS` | **PATCH** | `/staff/{staffId}/status` | `staff.update` | Change status |
| `STAFF_DELETE` | **DELETE** | `/staff/{staffId}` | `staff.delete` | Soft delete |
| `LEAVE_APPLY` | **POST** | `/leaves` | `leave.apply` | Apply leave (creates approval) |
| `LEAVES_LIST` | **GET** | `/leaves` | `leave.apply` | My leaves or all (if leave.approve) |
| `LEAVE_DECIDE` | **POST** | `/leaves/{leaveId}/decision` | `leave.approve` | Approve / reject leave |
| `LEAVE_CANCEL` | **POST** | `/leaves/{leaveId}/cancel` | `leave.apply` | Cancel own pending leave |

#### Detailed Specifications:

##### `GET /staff` — Paginated list
- **Endpoint ID:** `STAFF_LIST`
- **Auth Required:** Yes
- **Permission:** `staff.view`
- **Query Params:** `{"page":1,"pageSize":20,"q":"anita","department":"Academics","status":"ACTIVE","roleId":"rol_teacher"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Staff"
    }
  ]
}
```

##### `POST /staff` — Add staff and optionally create login
- **Endpoint ID:** `STAFF_CREATE`
- **Auth Required:** Yes
- **Permission:** `staff.create`
- **Request Body:**
```json
{
  "employeeCode": "EMP-0022",
  "firstName": "Ravi",
  "lastName": "Kumar",
  "gender": "MALE",
  "dob": "1990-05-10",
  "email": "ravi@school.edu",
  "phone": "+919844444444",
  "designation": "PGT Physics",
  "department": "Academics",
  "joiningDate": "2026-11-12",
  "qualification": "M.Sc",
  "roleId": "rol_teacher",
  "createLogin": true,
  "assignments": [
    {
      "classId": "cls_05",
      "sectionId": "sec_05A",
      "subjectId": "sbj_math",
      "isClassTeacher": false
    }
  ]
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Staff"
}
```
- **Possible Error Codes:** `DUPLICATE_ENTRY`, `PLAN_LIMIT_REACHED`

##### `GET /staff/{staffId}` — Staff profile
- **Endpoint ID:** `STAFF_GET`
- **Auth Required:** Yes
- **Permission:** `staff.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "staff": {
    "$ref": "#/components/entities/Staff"
  },
  "attendanceSummary": {
    "present": 20,
    "absent": 1,
    "leave": 2,
    "percent": 95
  },
  "leaveBalance": [
    {
      "type": "CASUAL",
      "total": 12,
      "used": 3
    }
  ]
}
```

##### `PUT /staff/{staffId}` — Update staff
- **Endpoint ID:** `STAFF_UPDATE`
- **Auth Required:** Yes
- **Permission:** `staff.update`
- **Request Body:**
```json
{
  "firstName": "Ravi",
  "lastName": "Kumar",
  "designation": "PGT Physics",
  "department": "Academics",
  "phone": "+919844444444",
  "roleId": "rol_teacher",
  "assignments": [
    {
      "classId": "cls_06",
      "sectionId": "sec_06A",
      "subjectId": "sbj_phy",
      "isClassTeacher": true
    }
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Staff"
}
```

##### `PATCH /staff/{staffId}/status` — Change status
- **Endpoint ID:** `STAFF_STATUS`
- **Auth Required:** Yes
- **Permission:** `staff.update`
- **Request Body:**
```json
{
  "status": "RESIGNED",
  "reason": "Personal",
  "effectiveDate": "2026-12-31"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Staff"
}
```

##### `DELETE /staff/{staffId}` — Soft delete
- **Endpoint ID:** `STAFF_DELETE`
- **Auth Required:** Yes
- **Permission:** `staff.delete`
- **Response Status:** `204`

##### `POST /leaves` — Apply leave (creates approval)
- **Endpoint ID:** `LEAVE_APPLY`
- **Auth Required:** Yes
- **Permission:** `leave.apply`
- **Request Body:**
```json
{
  "type": "CASUAL",
  "fromDate": "2026-11-20",
  "toDate": "2026-11-21",
  "reason": "Family function",
  "halfDay": false
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/LeaveRequest"
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`, `CONFLICT`

##### `GET /leaves` — My leaves or all (if leave.approve)
- **Endpoint ID:** `LEAVES_LIST`
- **Auth Required:** Yes
- **Permission:** `leave.apply`
- **Query Params:** `{"status":"PENDING","staffId":"stf_21","from":"2026-11-01","to":"2026-11-30","page":1,"pageSize":20}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/LeaveRequest"
    }
  ]
}
```

##### `POST /leaves/{leaveId}/decision` — Approve / reject leave
- **Endpoint ID:** `LEAVE_DECIDE`
- **Auth Required:** Yes
- **Permission:** `leave.approve`
- **Request Body:**
```json
{
  "decision": "APPROVED",
  "note": "Approved"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/LeaveRequest"
}
```

##### `POST /leaves/{leaveId}/cancel` — Cancel own pending leave
- **Endpoint ID:** `LEAVE_CANCEL`
- **Auth Required:** Yes
- **Permission:** `leave.apply`
- **Response Status:** `204`

---

### 7. Attendance (8 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `ATT_STUDENT_GET` | **GET** | `/attendance/students` | `attendance.student.view` | Roster for class/section/date with existing marks |
| `ATT_STUDENT_MARK` | **POST** | `/attendance/students` | `attendance.student.mark` | Save whole class attendance (upsert, bulk). Default all PRESENT in UI. |
| `ATT_STUDENT_SUMMARY` | **GET** | `/attendance/students/summary` | `attendance.student.view` | Day/month summary by class |
| `ATT_STUDENT_MONTHLY` | **GET** | `/attendance/students/monthly` | `attendance.student.view` | Monthly register grid |
| `ATT_STAFF_GET` | **GET** | `/attendance/staff` | `attendance.staff.view` | Staff roster for date |
| `ATT_STAFF_MARK` | **POST** | `/attendance/staff` | `attendance.staff.mark` | Bulk mark staff attendance |
| `ATT_STAFF_SELF_CHECKIN` | **POST** | `/attendance/staff/check-in` | `attendance.staff.mark` | Self check-in / check-out |
| `ATT_STAFF_MONTHLY` | **GET** | `/attendance/staff/monthly` | `attendance.staff.view` | Staff monthly register |

#### Detailed Specifications:

##### `GET /attendance/students` — Roster for class/section/date with existing marks
- **Endpoint ID:** `ATT_STUDENT_GET`
- **Auth Required:** Yes
- **Permission:** `attendance.student.view`
- **Query Params:** `{"classId":"cls_05","sectionId":"sec_05A","date":"2026-11-12"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "date": "2026-11-12",
  "isHoliday": false,
  "isMarked": false,
  "records": [
    {
      "$ref": "#/components/entities/StudentAttendanceRecord"
    }
  ]
}
```

##### `POST /attendance/students` — Save whole class attendance (upsert, bulk). Default all PRESENT in UI.
- **Endpoint ID:** `ATT_STUDENT_MARK`
- **Auth Required:** Yes
- **Permission:** `attendance.student.mark`
- **Request Body:**
```json
{
  "classId": "cls_05",
  "sectionId": "sec_05A",
  "date": "2026-11-12",
  "records": [
    {
      "studentId": "stu_01",
      "status": "PRESENT",
      "remark": null
    },
    {
      "studentId": "stu_02",
      "status": "ABSENT",
      "remark": "Fever"
    }
  ],
  "notifyParentsOfAbsent": true
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "date": "2026-11-12",
  "present": 35,
  "absent": 1,
  "late": 0,
  "notified": 1
}
```
- **Possible Error Codes:** `SESSION_LOCKED`, `VALIDATION_ERROR`

##### `GET /attendance/students/summary` — Day/month summary by class
- **Endpoint ID:** `ATT_STUDENT_SUMMARY`
- **Auth Required:** Yes
- **Permission:** `attendance.student.view`
- **Query Params:** `{"date":"2026-11-12","month":"2026-11"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "classes": [
    {
      "classId": "cls_05",
      "sectionId": "sec_05A",
      "label": "Class 5-A",
      "total": 36,
      "present": 34,
      "absent": 2,
      "percent": 94.4,
      "isMarked": true,
      "markedBy": "Anita Verma"
    }
  ]
}
```

##### `GET /attendance/students/monthly` — Monthly register grid
- **Endpoint ID:** `ATT_STUDENT_MONTHLY`
- **Auth Required:** Yes
- **Permission:** `attendance.student.view`
- **Query Params:** `{"classId":"cls_05","sectionId":"sec_05A","month":"2026-11"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "month": "2026-11",
  "days": [
    "2026-11-02",
    "2026-11-03"
  ],
  "students": [
    {
      "studentId": "stu_01",
      "name": "Aarav Sharma",
      "marks": {
        "2026-11-02": "PRESENT",
        "2026-11-03": "ABSENT"
      },
      "presentCount": 20,
      "absentCount": 1,
      "percent": 95.2
    }
  ]
}
```

##### `GET /attendance/staff` — Staff roster for date
- **Endpoint ID:** `ATT_STAFF_GET`
- **Auth Required:** Yes
- **Permission:** `attendance.staff.view`
- **Query Params:** `{"date":"2026-11-12","department":"Academics"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "date": "2026-11-12",
  "isMarked": false,
  "records": [
    {
      "$ref": "#/components/entities/StaffAttendanceRecord"
    }
  ]
}
```

##### `POST /attendance/staff` — Bulk mark staff attendance
- **Endpoint ID:** `ATT_STAFF_MARK`
- **Auth Required:** Yes
- **Permission:** `attendance.staff.mark`
- **Request Body:**
```json
{
  "date": "2026-11-12",
  "records": [
    {
      "staffId": "stf_21",
      "status": "PRESENT",
      "checkIn": "08:45",
      "checkOut": null,
      "remark": null
    }
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "present": 25,
  "absent": 1,
  "leave": 2
}
```

##### `POST /attendance/staff/check-in` — Self check-in / check-out
- **Endpoint ID:** `ATT_STAFF_SELF_CHECKIN`
- **Auth Required:** Yes
- **Permission:** `attendance.staff.mark`
- **Request Body:**
```json
{
  "action": "CHECK_IN"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "status": "PRESENT",
  "checkIn": "08:45",
  "checkOut": null
}
```

##### `GET /attendance/staff/monthly` — Staff monthly register
- **Endpoint ID:** `ATT_STAFF_MONTHLY`
- **Auth Required:** Yes
- **Permission:** `attendance.staff.view`
- **Query Params:** `{"month":"2026-11"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "month": "2026-11",
  "days": [
    "2026-11-02"
  ],
  "staff": [
    {
      "staffId": "stf_21",
      "name": "Anita Verma",
      "marks": {
        "2026-11-02": "PRESENT"
      },
      "presentCount": 20,
      "percent": 95
    }
  ]
}
```

---

### 8. Schedule & Timetable (8 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `PERIODS_GET` | **GET** | `/timetable/periods` | `timetable.view` | Bell schedule |
| `PERIODS_PUT` | **PUT** | `/timetable/periods` | `timetable.manage` | Replace bell schedule |
| `TIMETABLE_BY_CLASS` | **GET** | `/timetable/class` | `timetable.view` | Class timetable |
| `TIMETABLE_BY_TEACHER` | **GET** | `/timetable/teacher` | `timetable.view` | Teacher timetable (own by default) |
| `TIMETABLE_ENTRY_UPSERT` | **PUT** | `/timetable/entries` | `timetable.manage` | Set a cell. Server rejects teacher double-booking. |
| `TIMETABLE_ENTRY_DELETE` | **DELETE** | `/timetable/entries/{entryId}` | `timetable.manage` | Clear cell |
| `TIMETABLE_SUBSTITUTE` | **POST** | `/timetable/substitutions` | `timetable.manage` | Assign substitute teacher for a date |
| `TIMETABLE_FREE_TEACHERS` | **GET** | `/timetable/free-teachers` | `timetable.view` | Teachers free in a period |

#### Detailed Specifications:

##### `GET /timetable/periods` — Bell schedule
- **Endpoint ID:** `PERIODS_GET`
- **Auth Required:** Yes
- **Permission:** `timetable.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Period"
    }
  ],
  "workingDays": [
    1,
    2,
    3,
    4,
    5,
    6
  ]
}
```

##### `PUT /timetable/periods` — Replace bell schedule
- **Endpoint ID:** `PERIODS_PUT`
- **Auth Required:** Yes
- **Permission:** `timetable.manage`
- **Request Body:**
```json
{
  "workingDays": [
    1,
    2,
    3,
    4,
    5,
    6
  ],
  "periods": [
    {
      "name": "Period 1",
      "startTime": "08:30",
      "endTime": "09:15",
      "isBreak": false,
      "order": 1
    }
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Period"
    }
  ]
}
```

##### `GET /timetable/class` — Class timetable
- **Endpoint ID:** `TIMETABLE_BY_CLASS`
- **Auth Required:** Yes
- **Permission:** `timetable.view`
- **Query Params:** `{"classId":"cls_05","sectionId":"sec_05A"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "periods": [
    {
      "$ref": "#/components/entities/Period"
    }
  ],
  "entries": [
    {
      "$ref": "#/components/entities/TimetableEntry"
    }
  ]
}
```

##### `GET /timetable/teacher` — Teacher timetable (own by default)
- **Endpoint ID:** `TIMETABLE_BY_TEACHER`
- **Auth Required:** Yes
- **Permission:** `timetable.view`
- **Query Params:** `{"staffId":"stf_21"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "periods": [
    {
      "$ref": "#/components/entities/Period"
    }
  ],
  "entries": [
    {
      "$ref": "#/components/entities/TimetableEntry"
    }
  ]
}
```

##### `PUT /timetable/entries` — Set a cell. Server rejects teacher double-booking.
- **Endpoint ID:** `TIMETABLE_ENTRY_UPSERT`
- **Auth Required:** Yes
- **Permission:** `timetable.manage`
- **Request Body:**
```json
{
  "classId": "cls_05",
  "sectionId": "sec_05A",
  "dayOfWeek": 1,
  "periodId": "per_01",
  "subjectId": "sbj_math",
  "teacherId": "stf_21",
  "room": "R-101"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/TimetableEntry"
}
```
- **Possible Error Codes:** `TIMETABLE_CONFLICT`

##### `DELETE /timetable/entries/{entryId}` — Clear cell
- **Endpoint ID:** `TIMETABLE_ENTRY_DELETE`
- **Auth Required:** Yes
- **Permission:** `timetable.manage`
- **Response Status:** `204`

##### `POST /timetable/substitutions` — Assign substitute teacher for a date
- **Endpoint ID:** `TIMETABLE_SUBSTITUTE`
- **Auth Required:** Yes
- **Permission:** `timetable.manage`
- **Request Body:**
```json
{
  "date": "2026-11-13",
  "entryId": "ttb_01",
  "substituteTeacherId": "stf_22",
  "reason": "Leave"
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "id": "sbs_01",
  "date": "2026-11-13",
  "entryId": "ttb_01",
  "substituteTeacherId": "stf_22"
}
```
- **Possible Error Codes:** `TIMETABLE_CONFLICT`

##### `GET /timetable/free-teachers` — Teachers free in a period
- **Endpoint ID:** `TIMETABLE_FREE_TEACHERS`
- **Auth Required:** Yes
- **Permission:** `timetable.view`
- **Query Params:** `{"date":"2026-11-13","periodId":"per_01"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "staffId": "stf_22",
      "name": "Ravi Kumar"
    }
  ]
}
```

---

### 9. Exams & Results (17 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `EXAMS_LIST` | **GET** | `/exams` | `exams.view` | Exams list |
| `EXAM_CREATE` | **POST** | `/exams` | `exams.create` | Create exam (wizard step 1-3 saved in one call) |
| `EXAM_GET` | **GET** | `/exams/{examId}` | `exams.view` | Exam detail with papers and marks-entry progress |
| `EXAM_UPDATE` | **PUT** | `/exams/{examId}` | `exams.create` | Update exam/papers (blocked once published) |
| `EXAM_DELETE` | **DELETE** | `/exams/{examId}` | `exams.create` | Delete draft exam |
| `EXAM_MARKS_GET` | **GET** | `/exams/{examId}/marks` | `exams.marks.enter` | Marks sheet for class/section/subject (teacher sees only assigned) |
| `EXAM_MARKS_SAVE` | **PUT** | `/exams/{examId}/marks` | `exams.marks.enter` | Save marks (draft, autosave friendly) |
| `EXAM_MARKS_LOCK` | **POST** | `/exams/{examId}/marks/lock` | `exams.marks.lock` | Lock marks for a paper (teacher submit) |
| `EXAM_MARKS_UNLOCK` | **POST** | `/exams/{examId}/marks/unlock` | `exams.publish` | Admin unlock |
| `EXAM_MARKS_IMPORT` | **POST** | `/exams/{examId}/marks/import` | `exams.marks.enter` | Use BULK_UPLOAD with entity MARKS (this is a shortcut that returns importId) |
| `EXAM_PUBLISH` | **POST** | `/exams/{examId}/publish` | `exams.publish` | Publish results; requires all papers locked; notifies parents |
| `EXAM_UNPUBLISH` | **POST** | `/exams/{examId}/unpublish` | `exams.publish` | Withdraw published results |
| `EXAM_RESULTS` | **GET** | `/exams/{examId}/results` | `exams.view` | Class-wise consolidated results with ranks |
| `REPORT_CARD_GET` | **GET** | `/students/{studentId}/report-card` | `exams.view` | Report card JSON (PDF built on client or via REPORT_CARD_PDF) |
| `REPORT_CARD_PDF_BULK` | **POST** | `/exams/{examId}/report-cards/pdf` | `exams.view` | Generate report cards PDF for class |
| `ADMIT_CARDS_PDF` | **POST** | `/exams/{examId}/admit-cards/pdf` | `exams.view` | Generate admit cards (blocked for students with fee dues if setting enabled) |
| `PORTAL_RESULTS` | **GET** | `/portal/children/{studentId}/results` | `PARENT` | Published exam list for parent/student |

#### Detailed Specifications:

##### `GET /exams` — Exams list
- **Endpoint ID:** `EXAMS_LIST`
- **Auth Required:** Yes
- **Permission:** `exams.view`
- **Query Params:** `{"status":"SCHEDULED","classId":"cls_05","page":1,"pageSize":20}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Exam"
    }
  ]
}
```

##### `POST /exams` — Create exam (wizard step 1-3 saved in one call)
- **Endpoint ID:** `EXAM_CREATE`
- **Auth Required:** Yes
- **Permission:** `exams.create`
- **Request Body:**
```json
{
  "name": "Half Yearly 2026",
  "type": "TERM",
  "startDate": "2026-12-01",
  "endDate": "2026-12-12",
  "classIds": [
    "cls_05"
  ],
  "gradeScaleId": "grs_01",
  "weightage": 50,
  "papers": [
    {
      "classId": "cls_05",
      "subjectId": "sbj_math",
      "date": "2026-12-02",
      "startTime": "10:00",
      "endTime": "12:00",
      "maxMarks": 100,
      "passMarks": 33,
      "room": "R-101"
    }
  ]
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "exam": {
    "$ref": "#/components/entities/Exam"
  },
  "papers": [
    {
      "$ref": "#/components/entities/ExamPaper"
    }
  ]
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`

##### `GET /exams/{examId}` — Exam detail with papers and marks-entry progress
- **Endpoint ID:** `EXAM_GET`
- **Auth Required:** Yes
- **Permission:** `exams.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "exam": {
    "$ref": "#/components/entities/Exam"
  },
  "papers": [
    {
      "$ref": "#/components/entities/ExamPaper"
    }
  ],
  "progress": [
    {
      "classId": "cls_05",
      "subjectId": "sbj_math",
      "entered": 30,
      "total": 36,
      "isLocked": false
    }
  ]
}
```

##### `PUT /exams/{examId}` — Update exam/papers (blocked once published)
- **Endpoint ID:** `EXAM_UPDATE`
- **Auth Required:** Yes
- **Permission:** `exams.create`
- **Request Body:**
```json
{
  "name": "Half Yearly 2026",
  "startDate": "2026-12-01",
  "endDate": "2026-12-14",
  "papers": [
    {
      "id": "pap_01",
      "date": "2026-12-03",
      "startTime": "10:00",
      "endTime": "12:00",
      "maxMarks": 100,
      "passMarks": 33,
      "room": "R-102"
    }
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Exam"
}
```
- **Possible Error Codes:** `EXAM_PUBLISHED_LOCKED`

##### `DELETE /exams/{examId}` — Delete draft exam
- **Endpoint ID:** `EXAM_DELETE`
- **Auth Required:** Yes
- **Permission:** `exams.create`
- **Response Status:** `204`
- **Possible Error Codes:** `EXAM_PUBLISHED_LOCKED`

##### `GET /exams/{examId}/marks` — Marks sheet for class/section/subject (teacher sees only assigned)
- **Endpoint ID:** `EXAM_MARKS_GET`
- **Auth Required:** Yes
- **Permission:** `exams.marks.enter`
- **Query Params:** `{"classId":"cls_05","sectionId":"sec_05A","subjectId":"sbj_math"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "paper": {
    "$ref": "#/components/entities/ExamPaper"
  },
  "isLocked": false,
  "rows": [
    {
      "$ref": "#/components/entities/MarksRow"
    }
  ]
}
```

##### `PUT /exams/{examId}/marks` — Save marks (draft, autosave friendly)
- **Endpoint ID:** `EXAM_MARKS_SAVE`
- **Auth Required:** Yes
- **Permission:** `exams.marks.enter`
- **Request Body:**
```json
{
  "classId": "cls_05",
  "sectionId": "sec_05A",
  "subjectId": "sbj_math",
  "rows": [
    {
      "studentId": "stu_01",
      "marks": 87.5,
      "isAbsent": false,
      "remark": null
    },
    {
      "studentId": "stu_02",
      "marks": null,
      "isAbsent": true,
      "remark": "Sick"
    }
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "saved": 36,
  "entered": 36,
  "total": 36
}
```
- **Possible Error Codes:** `MARKS_LOCKED`, `VALIDATION_ERROR`

##### `POST /exams/{examId}/marks/lock` — Lock marks for a paper (teacher submit)
- **Endpoint ID:** `EXAM_MARKS_LOCK`
- **Auth Required:** Yes
- **Permission:** `exams.marks.lock`
- **Request Body:**
```json
{
  "classId": "cls_05",
  "sectionId": "sec_05A",
  "subjectId": "sbj_math"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "isLocked": true
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`

##### `POST /exams/{examId}/marks/unlock` — Admin unlock
- **Endpoint ID:** `EXAM_MARKS_UNLOCK`
- **Auth Required:** Yes
- **Permission:** `exams.publish`
- **Request Body:**
```json
{
  "classId": "cls_05",
  "sectionId": "sec_05A",
  "subjectId": "sbj_math",
  "reason": "Correction"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "isLocked": false
}
```

##### `POST /exams/{examId}/marks/import` — Use BULK_UPLOAD with entity MARKS (this is a shortcut that returns importId)
- **Endpoint ID:** `EXAM_MARKS_IMPORT`
- **Auth Required:** Yes
- **Permission:** `exams.marks.enter`
- **Request Body:**
```json
{
  "file": "<binary>",
  "classId": "cls_05",
  "sectionId": "sec_05A",
  "subjectId": "sbj_math"
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/ImportJob"
}
```

##### `POST /exams/{examId}/publish` — Publish results; requires all papers locked; notifies parents
- **Endpoint ID:** `EXAM_PUBLISH`
- **Auth Required:** Yes
- **Permission:** `exams.publish`
- **Request Body:**
```json
{
  "classIds": [
    "cls_05"
  ],
  "notifyParents": true,
  "channels": [
    "IN_APP",
    "SMS"
  ],
  "showRank": true
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "exam": {
    "$ref": "#/components/entities/Exam"
  },
  "notified": 342
}
```
- **Possible Error Codes:** `MARKS_LOCKED`, `VALIDATION_ERROR`

##### `POST /exams/{examId}/unpublish` — Withdraw published results
- **Endpoint ID:** `EXAM_UNPUBLISH`
- **Auth Required:** Yes
- **Permission:** `exams.publish`
- **Request Body:**
```json
{
  "reason": "Error in marks"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Exam"
}
```

##### `GET /exams/{examId}/results` — Class-wise consolidated results with ranks
- **Endpoint ID:** `EXAM_RESULTS`
- **Auth Required:** Yes
- **Permission:** `exams.view`
- **Query Params:** `{"classId":"cls_05","sectionId":"sec_05A"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "subjects": [
    "Mathematics",
    "English"
  ],
  "rows": [
    {
      "studentId": "stu_01",
      "name": "Aarav Sharma",
      "marks": {
        "Mathematics": 87.5,
        "English": 80
      },
      "total": 450,
      "percentage": 90,
      "grade": "A1",
      "rank": 3,
      "result": "PASS"
    }
  ],
  "stats": {
    "passPercent": 95,
    "average": 72.4,
    "topper": "Aarav Sharma"
  }
}
```

##### `GET /students/{studentId}/report-card` — Report card JSON (PDF built on client or via REPORT_CARD_PDF)
- **Endpoint ID:** `REPORT_CARD_GET`
- **Auth Required:** Yes
- **Permission:** `exams.view`
- **Query Params:** `{"examId":"exm_01"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/ReportCard"
}
```
- **Possible Error Codes:** `NOT_FOUND`

##### `POST /exams/{examId}/report-cards/pdf` — Generate report cards PDF for class
- **Endpoint ID:** `REPORT_CARD_PDF_BULK`
- **Auth Required:** Yes
- **Permission:** `exams.view`
- **Request Body:**
```json
{
  "classId": "cls_05",
  "sectionId": "sec_05A",
  "studentIds": []
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "pdfUrl": "https://files/reportcards.pdf"
}
```

##### `POST /exams/{examId}/admit-cards/pdf` — Generate admit cards (blocked for students with fee dues if setting enabled)
- **Endpoint ID:** `ADMIT_CARDS_PDF`
- **Auth Required:** Yes
- **Permission:** `exams.view`
- **Request Body:**
```json
{
  "classId": "cls_05",
  "sectionId": "sec_05A"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "pdfUrl": "https://files/admit.pdf",
  "skippedForDues": [
    "stu_09"
  ]
}
```

##### `GET /portal/children/{studentId}/results` — Published exam list for parent/student
- **Endpoint ID:** `PORTAL_RESULTS`
- **Auth Required:** Yes
- **Permission:** `PARENT`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "examId": "exm_01",
      "examName": "Half Yearly 2026",
      "percentage": 90,
      "grade": "A1",
      "publishedAt": "2026-12-20T10:00:00Z"
    }
  ]
}
```

---

### 10. Fee Management (17 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `FEE_CATEGORIES_LIST` | **GET** | `/fees/categories` | `fees.view` | Fee heads |
| `FEE_CATEGORY_CREATE` | **POST** | `/fees/categories` | `fees.manage` | Create fee head |
| `FEE_STRUCTURES_LIST` | **GET** | `/fees/structures` | `fees.view` | Fee structures |
| `FEE_STRUCTURE_CREATE` | **POST** | `/fees/structures` | `fees.manage` | Create structure and generate fee lines for enrolled students |
| `FEE_STRUCTURE_UPDATE` | **PUT** | `/fees/structures/{structureId}` | `fees.manage` | Update structure (affects future lines only) |
| `FEE_ASSIGN_STUDENT` | **POST** | `/fees/students/{studentId}/assign` | `fees.manage` | Assign extra/custom fee (e.g. transport) to a student |
| `FEE_STUDENT_LEDGER` | **GET** | `/fees/students/{studentId}/ledger` | `fees.view` | All fee lines + payments for a student (collect screen) |
| `FEE_COLLECT` | **POST** | `/fees/payments` | `fees.collect` | Collect payment against selected lines (idempotent). Returns receipt. |
| `FEE_PAYMENTS_LIST` | **GET** | `/fees/payments` | `fees.view` | Payment register |
| `FEE_RECEIPT` | **GET** | `/fees/payments/{paymentId}/receipt` | `fees.view` | Receipt data (client renders PDF) or pdfUrl |
| `FEE_PAYMENT_REFUND` | **POST** | `/fees/payments/{paymentId}/refund` | `fees.refund` | Request refund (goes to approvals) |
| `FEE_CONCESSION` | **POST** | `/fees/concessions` | `fees.concession` | Concession/waiver (goes to approvals above threshold) |
| `FEE_DUES` | **GET** | `/fees/dues` | `fees.view` | Defaulters list |
| `FEE_REMINDERS_SEND` | **POST** | `/fees/reminders` | `fees.manage` | Send due reminders to selected students' guardians |
| `FEE_SUMMARY` | **GET** | `/fees/summary` | `fees.view` | Fee module landing cards |
| `FEE_ONLINE_INITIATE` | **POST** | `/fees/online/initiate` | `PARENT` | Parent pays online |
| `FEE_ONLINE_CONFIRM` | **POST** | `/fees/online/confirm` | `PARENT` | Confirm after gateway |

#### Detailed Specifications:

##### `GET /fees/categories` — Fee heads
- **Endpoint ID:** `FEE_CATEGORIES_LIST`
- **Auth Required:** Yes
- **Permission:** `fees.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/FeeCategory"
    }
  ]
}
```

##### `POST /fees/categories` — Create fee head
- **Endpoint ID:** `FEE_CATEGORY_CREATE`
- **Auth Required:** Yes
- **Permission:** `fees.manage`
- **Request Body:**
```json
{
  "name": "Transport Fee",
  "code": "TRN",
  "isRefundable": false
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/FeeCategory"
}
```

##### `GET /fees/structures` — Fee structures
- **Endpoint ID:** `FEE_STRUCTURES_LIST`
- **Auth Required:** Yes
- **Permission:** `fees.view`
- **Query Params:** `{"classId":"cls_05"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/FeeStructure"
    }
  ]
}
```

##### `POST /fees/structures` — Create structure and generate fee lines for enrolled students
- **Endpoint ID:** `FEE_STRUCTURE_CREATE`
- **Auth Required:** Yes
- **Permission:** `fees.manage`
- **Request Body:**
```json
{
  "name": "Class 5 - 2026-27",
  "classIds": [
    "cls_05"
  ],
  "items": [
    {
      "categoryId": "fcat_tuition",
      "amount": 1500,
      "frequency": "MONTHLY",
      "dueDay": 10,
      "lateFeePerDay": 5
    }
  ],
  "applyToExistingStudents": true
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "structure": {
    "$ref": "#/components/entities/FeeStructure"
  },
  "linesGenerated": 432
}
```

##### `PUT /fees/structures/{structureId}` — Update structure (affects future lines only)
- **Endpoint ID:** `FEE_STRUCTURE_UPDATE`
- **Auth Required:** Yes
- **Permission:** `fees.manage`
- **Request Body:**
```json
{
  "name": "Class 5 - 2026-27",
  "items": [
    {
      "categoryId": "fcat_tuition",
      "amount": 1600,
      "frequency": "MONTHLY",
      "dueDay": 10,
      "lateFeePerDay": 5
    }
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/FeeStructure"
}
```

##### `POST /fees/students/{studentId}/assign` — Assign extra/custom fee (e.g. transport) to a student
- **Endpoint ID:** `FEE_ASSIGN_STUDENT`
- **Auth Required:** Yes
- **Permission:** `fees.manage`
- **Request Body:**
```json
{
  "categoryId": "fcat_transport",
  "amount": 800,
  "frequency": "MONTHLY",
  "fromPeriod": "2026-11",
  "toPeriod": "2027-03"
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "linesCreated": 5
}
```

##### `GET /fees/students/{studentId}/ledger` — All fee lines + payments for a student (collect screen)
- **Endpoint ID:** `FEE_STUDENT_LEDGER`
- **Auth Required:** Yes
- **Permission:** `fees.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "student": {
    "id": "stu_01",
    "name": "Aarav Sharma",
    "className": "Class 5-A",
    "admissionNo": "ADM-2026-0001",
    "guardianName": "Rakesh Sharma",
    "guardianPhone": "+919811111111"
  },
  "totalAmount": 18000,
  "totalPaid": 13500,
  "totalConcession": 0,
  "totalDue": 4500,
  "lines": [
    {
      "$ref": "#/components/entities/FeeLine"
    }
  ],
  "payments": [
    {
      "$ref": "#/components/entities/FeePayment"
    }
  ]
}
```

##### `POST /fees/payments` — Collect payment against selected lines (idempotent). Returns receipt.
- **Endpoint ID:** `FEE_COLLECT`
- **Auth Required:** Yes
- **Permission:** `fees.collect`
- **Request Body:**
```json
{
  "studentId": "stu_01",
  "lines": [
    {
      "feeLineId": "fln_01",
      "amount": 1550
    }
  ],
  "mode": "UPI",
  "reference": "UPI12345",
  "paidAt": "2026-11-12T10:15:00Z",
  "remark": "",
  "sendReceipt": {
    "channels": [
      "SMS",
      "EMAIL"
    ]
  }
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/FeePayment"
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`, `CONFLICT`, `PAYMENT_FAILED`

##### `GET /fees/payments` — Payment register
- **Endpoint ID:** `FEE_PAYMENTS_LIST`
- **Auth Required:** Yes
- **Permission:** `fees.view`
- **Query Params:** `{"from":"2026-11-01","to":"2026-11-12","mode":"UPI","classId":"cls_05","q":"RCPT","page":1,"pageSize":20}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/FeePayment"
    }
  ],
  "totals": {
    "amount": 84500,
    "count": 23
  }
}
```

##### `GET /fees/payments/{paymentId}/receipt` — Receipt data (client renders PDF) or pdfUrl
- **Endpoint ID:** `FEE_RECEIPT`
- **Auth Required:** Yes
- **Permission:** `fees.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "payment": {
    "$ref": "#/components/entities/FeePayment"
  },
  "school": {
    "name": "Sunrise Public School",
    "address": "12 Civil Lines",
    "phone": "+915322000000",
    "logoUrl": null
  },
  "amountInWords": "Three thousand rupees only",
  "pdfUrl": "https://files/receipt.pdf"
}
```

##### `POST /fees/payments/{paymentId}/refund` — Request refund (goes to approvals)
- **Endpoint ID:** `FEE_PAYMENT_REFUND`
- **Auth Required:** Yes
- **Permission:** `fees.refund`
- **Request Body:**
```json
{
  "amount": 500,
  "reason": "Excess paid"
}
```
- **Response Status:** `202`
- **Response Data Sample:**
```json
{
  "approvalId": "apr_09",
  "status": "PENDING"
}
```

##### `POST /fees/concessions` — Concession/waiver (goes to approvals above threshold)
- **Endpoint ID:** `FEE_CONCESSION`
- **Auth Required:** Yes
- **Permission:** `fees.concession`
- **Request Body:**
```json
{
  "studentId": "stu_01",
  "feeLineIds": [
    "fln_01"
  ],
  "type": "PERCENT",
  "value": 10,
  "reason": "Sibling discount"
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "approvalId": "apr_10",
  "status": "PENDING",
  "estimatedAmount": 150
}
```

##### `GET /fees/dues` — Defaulters list
- **Endpoint ID:** `FEE_DUES`
- **Auth Required:** Yes
- **Permission:** `fees.view`
- **Query Params:** `{"classId":"cls_05","minAmount":500,"overdueOnly":true,"page":1,"pageSize":20}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "studentId": "stu_01",
      "name": "Aarav Sharma",
      "className": "Class 5-A",
      "guardianName": "Rakesh Sharma",
      "guardianPhone": "+919811111111",
      "totalDue": 4500,
      "oldestDueDate": "2026-09-10",
      "overdueDays": 63
    }
  ],
  "totals": {
    "due": 640000,
    "students": 120
  }
}
```

##### `POST /fees/reminders` — Send due reminders to selected students' guardians
- **Endpoint ID:** `FEE_REMINDERS_SEND`
- **Auth Required:** Yes
- **Permission:** `fees.manage`
- **Request Body:**
```json
{
  "studentIds": [
    "stu_01"
  ],
  "channels": [
    "SMS",
    "IN_APP"
  ],
  "templateId": "tpl_fee_due",
  "message": null
}
```
- **Response Status:** `202`
- **Response Data Sample:**
```json
{
  "queued": 1
}
```

##### `GET /fees/summary` — Fee module landing cards
- **Endpoint ID:** `FEE_SUMMARY`
- **Auth Required:** Yes
- **Permission:** `fees.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "collectedToday": 84500,
  "collectedThisMonth": 920000,
  "totalDue": 640000,
  "overdue": 210000,
  "collectionRatePercent": 78.5,
  "byMode": [
    {
      "mode": "UPI",
      "amount": 40000
    }
  ]
}
```

##### `POST /fees/online/initiate` — Parent pays online
- **Endpoint ID:** `FEE_ONLINE_INITIATE`
- **Auth Required:** Yes
- **Permission:** `PARENT`
- **Request Body:**
```json
{
  "studentId": "stu_01",
  "feeLineIds": [
    "fln_01"
  ],
  "returnUrl": "https://app/fees/return"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "orderId": "ord_77",
  "gateway": "RAZORPAY",
  "amount": 1550,
  "gatewayPayload": {
    "key": "rzp_test_x",
    "orderId": "order_x"
  }
}
```

##### `POST /fees/online/confirm` — Confirm after gateway
- **Endpoint ID:** `FEE_ONLINE_CONFIRM`
- **Auth Required:** Yes
- **Permission:** `PARENT`
- **Request Body:**
```json
{
  "orderId": "ord_77",
  "paymentId": "pay_x",
  "signature": "sig"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/FeePayment"
}
```
- **Possible Error Codes:** `PAYMENT_FAILED`

---

### 11. Communication Hub (13 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `NOTICES_LIST` | **GET** | `/communication/notices` | `communication.view` | Sent/scheduled notices |
| `NOTICE_CREATE` | **POST** | `/communication/notices` | `communication.send` | Compose and send/schedule notice via selected channels |
| `NOTICE_GET` | **GET** | `/communication/notices/{noticeId}` | `communication.view` | Notice with delivery report |
| `NOTICE_DELETE` | **DELETE** | `/communication/notices/{noticeId}` | `communication.send` | Delete or cancel scheduled |
| `NOTICE_RECIPIENT_COUNT` | **POST** | `/communication/recipient-count` | `communication.send` | Live recipient count while composing |
| `TEMPLATES_LIST` | **GET** | `/communication/templates` | `communication.view` | Message templates |
| `TEMPLATE_UPSERT` | **PUT** | `/communication/templates/{templateId}` | `communication.send` | Create/update template |
| `THREADS_LIST` | **GET** | `/communication/threads` | `communication.view` | Teacher-parent chat threads for current user |
| `THREAD_CREATE` | **POST** | `/communication/threads` | `communication.send` | Start thread with parent of a student |
| `THREAD_MESSAGES` | **GET** | `/communication/threads/{threadId}/messages` | `communication.view` | Messages (cursor) |
| `THREAD_SEND` | **POST** | `/communication/threads/{threadId}/messages` | `communication.send` | Send message |
| `THREAD_READ` | **POST** | `/communication/threads/{threadId}/read` | `communication.view` | Mark thread read |
| `PORTAL_NOTICES` | **GET** | `/portal/notices` | `PARENT` | Notices visible to parent/student |

#### Detailed Specifications:

##### `GET /communication/notices` — Sent/scheduled notices
- **Endpoint ID:** `NOTICES_LIST`
- **Auth Required:** Yes
- **Permission:** `communication.view`
- **Query Params:** `{"status":"SENT","audience":"CLASS","page":1,"pageSize":20}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Notice"
    }
  ]
}
```

##### `POST /communication/notices` — Compose and send/schedule notice via selected channels
- **Endpoint ID:** `NOTICE_CREATE`
- **Auth Required:** Yes
- **Permission:** `communication.send`
- **Request Body:**
```json
{
  "title": "Annual Day Rehearsal",
  "body": "Rehearsal on Monday.",
  "audience": "CLASS",
  "classIds": [
    "cls_05"
  ],
  "sectionIds": [],
  "userIds": [],
  "channels": [
    "IN_APP",
    "SMS"
  ],
  "attachmentFileIds": [
    "fil_01"
  ],
  "scheduledAt": null,
  "templateId": null
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Notice"
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`, `PLAN_LIMIT_REACHED`

##### `GET /communication/notices/{noticeId}` — Notice with delivery report
- **Endpoint ID:** `NOTICE_GET`
- **Auth Required:** Yes
- **Permission:** `communication.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "notice": {
    "$ref": "#/components/entities/Notice"
  },
  "recipients": [
    {
      "userId": "usr_88",
      "name": "Rakesh Sharma",
      "channel": "SMS",
      "status": "DELIVERED",
      "readAt": null
    }
  ]
}
```

##### `DELETE /communication/notices/{noticeId}` — Delete or cancel scheduled
- **Endpoint ID:** `NOTICE_DELETE`
- **Auth Required:** Yes
- **Permission:** `communication.send`
- **Response Status:** `204`

##### `POST /communication/recipient-count` — Live recipient count while composing
- **Endpoint ID:** `NOTICE_RECIPIENT_COUNT`
- **Auth Required:** Yes
- **Permission:** `communication.send`
- **Request Body:**
```json
{
  "audience": "CLASS",
  "classIds": [
    "cls_05"
  ],
  "sectionIds": [],
  "userIds": []
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "count": 36,
  "withoutContact": 1
}
```

##### `GET /communication/templates` — Message templates
- **Endpoint ID:** `TEMPLATES_LIST`
- **Auth Required:** Yes
- **Permission:** `communication.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "id": "tpl_fee_due",
      "name": "Fee due reminder",
      "channel": "SMS",
      "body": "Dear {{guardianName}}, fee of Rs {{amount}} for {{studentName}} is due.",
      "variables": [
        "guardianName",
        "amount",
        "studentName"
      ]
    }
  ]
}
```

##### `PUT /communication/templates/{templateId}` — Create/update template
- **Endpoint ID:** `TEMPLATE_UPSERT`
- **Auth Required:** Yes
- **Permission:** `communication.send`
- **Request Body:**
```json
{
  "name": "Fee due reminder",
  "channel": "SMS",
  "body": "Dear {{guardianName}}, fee of Rs {{amount}} is due."
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "id": "tpl_fee_due",
  "name": "Fee due reminder",
  "channel": "SMS",
  "body": "Dear {{guardianName}}, fee of Rs {{amount}} is due.",
  "variables": [
    "guardianName",
    "amount"
  ]
}
```

##### `GET /communication/threads` — Teacher-parent chat threads for current user
- **Endpoint ID:** `THREADS_LIST`
- **Auth Required:** Yes
- **Permission:** `communication.view`
- **Query Params:** `{"q":"","page":1,"pageSize":20}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Thread"
    }
  ]
}
```

##### `POST /communication/threads` — Start thread with parent of a student
- **Endpoint ID:** `THREAD_CREATE`
- **Auth Required:** Yes
- **Permission:** `communication.send`
- **Request Body:**
```json
{
  "studentId": "stu_01",
  "recipientUserIds": [
    "usr_88"
  ],
  "subject": "Homework doubt",
  "firstMessage": "Hello"
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Thread"
}
```

##### `GET /communication/threads/{threadId}/messages` — Messages (cursor)
- **Endpoint ID:** `THREAD_MESSAGES`
- **Auth Required:** Yes
- **Permission:** `communication.view`
- **Query Params:** `{"cursor":null,"limit":30}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Message"
    }
  ],
  "nextCursor": null
}
```

##### `POST /communication/threads/{threadId}/messages` — Send message
- **Endpoint ID:** `THREAD_SEND`
- **Auth Required:** Yes
- **Permission:** `communication.send`
- **Request Body:**
```json
{
  "text": "Please check the worksheet",
  "attachmentFileIds": []
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Message"
}
```

##### `POST /communication/threads/{threadId}/read` — Mark thread read
- **Endpoint ID:** `THREAD_READ`
- **Auth Required:** Yes
- **Permission:** `communication.view`
- **Response Status:** `204`

##### `GET /portal/notices` — Notices visible to parent/student
- **Endpoint ID:** `PORTAL_NOTICES`
- **Auth Required:** Yes
- **Permission:** `PARENT`
- **Query Params:** `{"page":1,"pageSize":20}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Notice"
    }
  ]
}
```

---

### 12. Administrators, Roles & Permissions (11 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `ROLES_LIST` | **GET** | `/roles` | `roles.manage` | Roles |
| `ROLE_CREATE` | **POST** | `/roles` | `roles.manage` | Create custom role |
| `ROLE_UPDATE` | **PUT** | `/roles/{roleId}` | `roles.manage` | Update role permissions (system roles: only non-critical perms editable) |
| `ROLE_DELETE` | **DELETE** | `/roles/{roleId}` | `roles.manage` | Delete custom role (blocked if users assigned) |
| `PERMISSIONS_CATALOG` | **GET** | `/permissions` | `roles.manage` | Grouped permission catalog for matrix UI |
| `USERS_LIST` | **GET** | `/users` | `users.manage` | Administrators/users |
| `USER_INVITE` | **POST** | `/users/invite` | `users.manage` | Invite admin/user by email with role |
| `USER_UPDATE` | **PUT** | `/users/{userId}` | `users.manage` | Change role/details |
| `USER_STATUS` | **PATCH** | `/users/{userId}/status` | `users.manage` | Activate/deactivate |
| `USER_RESET_PASSWORD` | **POST** | `/users/{userId}/reset-password` | `users.manage` | Admin triggers reset link |
| `INVITE_ACCEPT` | **POST** | `/auth/accept-invite` | Public | Invitee sets password |

#### Detailed Specifications:

##### `GET /roles` — Roles
- **Endpoint ID:** `ROLES_LIST`
- **Auth Required:** Yes
- **Permission:** `roles.manage`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/Role"
    }
  ]
}
```

##### `POST /roles` — Create custom role
- **Endpoint ID:** `ROLE_CREATE`
- **Auth Required:** Yes
- **Permission:** `roles.manage`
- **Request Body:**
```json
{
  "name": "Front Office",
  "description": "Reception staff",
  "permissions": [
    "students.view",
    "fees.collect"
  ],
  "cloneFromRoleId": null
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Role"
}
```

##### `PUT /roles/{roleId}` — Update role permissions (system roles: only non-critical perms editable)
- **Endpoint ID:** `ROLE_UPDATE`
- **Auth Required:** Yes
- **Permission:** `roles.manage`
- **Request Body:**
```json
{
  "name": "Front Office",
  "description": "Reception staff",
  "permissions": [
    "students.view",
    "fees.collect",
    "students.create"
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Role"
}
```
- **Possible Error Codes:** `FORBIDDEN`

##### `DELETE /roles/{roleId}` — Delete custom role (blocked if users assigned)
- **Endpoint ID:** `ROLE_DELETE`
- **Auth Required:** Yes
- **Permission:** `roles.manage`
- **Response Status:** `204`
- **Possible Error Codes:** `CONFLICT`

##### `GET /permissions` — Grouped permission catalog for matrix UI
- **Endpoint ID:** `PERMISSIONS_CATALOG`
- **Auth Required:** Yes
- **Permission:** `roles.manage`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "groups": [
    {
      "module": "Students",
      "permissions": [
        {
          "key": "students.view",
          "label": "View students"
        },
        {
          "key": "students.create",
          "label": "Add students"
        }
      ]
    }
  ]
}
```

##### `GET /users` — Administrators/users
- **Endpoint ID:** `USERS_LIST`
- **Auth Required:** Yes
- **Permission:** `users.manage`
- **Query Params:** `{"roleId":"rol_01","status":"ACTIVE","q":"","page":1,"pageSize":20}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/User"
    }
  ]
}
```

##### `POST /users/invite` — Invite admin/user by email with role
- **Endpoint ID:** `USER_INVITE`
- **Auth Required:** Yes
- **Permission:** `users.manage`
- **Request Body:**
```json
{
  "name": "Priya Nair",
  "email": "priya@school.edu",
  "phone": "+919855555555",
  "roleId": "rol_accountant",
  "linkedStaffId": null
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "user": {
    "$ref": "#/components/entities/User"
  },
  "inviteLink": "https://app/accept-invite?token=abc"
}
```
- **Possible Error Codes:** `DUPLICATE_ENTRY`, `PLAN_LIMIT_REACHED`

##### `PUT /users/{userId}` — Change role/details
- **Endpoint ID:** `USER_UPDATE`
- **Auth Required:** Yes
- **Permission:** `users.manage`
- **Request Body:**
```json
{
  "name": "Priya Nair",
  "phone": "+919855555555",
  "roleId": "rol_admin"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/User"
}
```

##### `PATCH /users/{userId}/status` — Activate/deactivate
- **Endpoint ID:** `USER_STATUS`
- **Auth Required:** Yes
- **Permission:** `users.manage`
- **Request Body:**
```json
{
  "status": "INACTIVE"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/User"
}
```

##### `POST /users/{userId}/reset-password` — Admin triggers reset link
- **Endpoint ID:** `USER_RESET_PASSWORD`
- **Auth Required:** Yes
- **Permission:** `users.manage`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "message": "Reset link sent"
}
```

##### `POST /auth/accept-invite` — Invitee sets password
- **Endpoint ID:** `INVITE_ACCEPT`
- **Auth Required:** No
- **Request Body:**
```json
{
  "token": "abc",
  "password": "Secret@123"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "accessToken": "jwt...",
  "refreshToken": "rt..."
}
```

---

### 13. Reports (4 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `REPORTS_CATALOG` | **GET** | `/reports` | `reports.view` | All available reports grouped by module (filtered by permission) |
| `REPORT_DATA` | **POST** | `/reports/{reportKey}/data` | `reports.view` | Run report and get columns + rows (paginated preview). Client exports to xlsx/pdf/csv from this shape. |
| `REPORT_EXPORT_JOB` | **POST** | `/reports/{reportKey}/export` | `reports.export` | Server-side export for large reports (>5000 rows). Small ones are exported on client. |
| `REPORT_EXPORT_STATUS` | **GET** | `/reports/jobs/{jobId}` | `reports.export` | Poll export job |

#### Detailed Specifications:

##### `GET /reports` — All available reports grouped by module (filtered by permission)
- **Endpoint ID:** `REPORTS_CATALOG`
- **Auth Required:** Yes
- **Permission:** `reports.view`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/ReportDefinition"
    }
  ]
}
```

##### `POST /reports/{reportKey}/data` — Run report and get columns + rows (paginated preview). Client exports to xlsx/pdf/csv from this shape.
- **Endpoint ID:** `REPORT_DATA`
- **Auth Required:** Yes
- **Permission:** `reports.view`
- **Request Body:**
```json
{
  "filters": {
    "classId": "cls_05",
    "status": "ACTIVE",
    "from": "2026-11-01",
    "to": "2026-11-12"
  },
  "page": 1,
  "pageSize": 50,
  "sortBy": "fullName",
  "sortOrder": "asc"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "title": "Student List",
  "generatedAt": "2026-11-12T10:00:00Z",
  "filtersApplied": [
    {
      "label": "Class",
      "value": "Class 5"
    }
  ],
  "columns": [
    {
      "key": "admissionNo",
      "label": "Admission No",
      "type": "string",
      "width": 18
    },
    {
      "key": "fullName",
      "label": "Name",
      "type": "string",
      "width": 28
    },
    {
      "key": "feeDue",
      "label": "Fee Due",
      "type": "currency",
      "width": 14,
      "total": true
    }
  ],
  "rows": [
    {
      "admissionNo": "ADM-2026-0001",
      "fullName": "Aarav Sharma",
      "feeDue": 4500
    }
  ],
  "totals": {
    "feeDue": 4500
  }
}
```

##### `POST /reports/{reportKey}/export` — Server-side export for large reports (>5000 rows). Small ones are exported on client.
- **Endpoint ID:** `REPORT_EXPORT_JOB`
- **Auth Required:** Yes
- **Permission:** `reports.export`
- **Request Body:**
```json
{
  "format": "xlsx",
  "filters": {
    "classId": "cls_05"
  }
}
```
- **Response Status:** `202`
- **Response Data Sample:**
```json
{
  "jobId": "job_01",
  "status": "QUEUED"
}
```

##### `GET /reports/jobs/{jobId}` — Poll export job
- **Endpoint ID:** `REPORT_EXPORT_STATUS`
- **Auth Required:** Yes
- **Permission:** `reports.export`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "jobId": "job_01",
  "status": "COMPLETED",
  "progress": 100,
  "downloadUrl": "https://files/report.xlsx",
  "expiresAt": "2026-11-13T10:00:00Z"
}
```

---

### 14. Bulk Upload (8 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `BULK_TEMPLATE` | **GET** | `/bulk/templates/{entity}` | `students.import` | Download blank xlsx/csv template with headers, sample row, and validation hints (entity: STUDENTS|STAFF|FEE_ASSIGNMENTS|MARKS|GUARDIANS) |
| `BULK_UPLOAD` | **POST** | `/bulk/imports` | `students.import` | Upload file; server parses and validates all rows (no data written yet) |
| `BULK_GET` | **GET** | `/bulk/imports/{importId}` | `students.import` | Job status + summary (poll) |
| `BULK_ROWS` | **GET** | `/bulk/imports/{importId}/rows` | `students.import` | Preview rows with per-row validation |
| `BULK_COMMIT` | **POST** | `/bulk/imports/{importId}/commit` | `students.import` | Insert valid rows (invalid skipped). Idempotent. |
| `BULK_ERROR_REPORT` | **GET** | `/bulk/imports/{importId}/error-report` | `students.import` | Download xlsx of failed rows with error column so user can fix and re-upload |
| `BULK_CANCEL` | **POST** | `/bulk/imports/{importId}/cancel` | `students.import` | Cancel before commit |
| `BULK_HISTORY` | **GET** | `/bulk/imports` | `students.import` | Past imports |

#### Detailed Specifications:

##### `GET /bulk/templates/{entity}` — Download blank xlsx/csv template with headers, sample row, and validation hints (entity: STUDENTS|STAFF|FEE_ASSIGNMENTS|MARKS|GUARDIANS)
- **Endpoint ID:** `BULK_TEMPLATE`
- **Auth Required:** Yes
- **Permission:** `students.import`
- **Query Params:** `{"format":"xlsx"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
"<binary file>"
```

##### `POST /bulk/imports` — Upload file; server parses and validates all rows (no data written yet)
- **Endpoint ID:** `BULK_UPLOAD`
- **Auth Required:** Yes
- **Permission:** `students.import`
- **Request Body:**
```json
{
  "file": "<binary>",
  "entity": "STUDENTS",
  "options": {
    "skipDuplicates": true,
    "updateExisting": false,
    "defaultClassId": null
  }
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/ImportJob"
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`, `PLAN_LIMIT_REACHED`

##### `GET /bulk/imports/{importId}` — Job status + summary (poll)
- **Endpoint ID:** `BULK_GET`
- **Auth Required:** Yes
- **Permission:** `students.import`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/ImportJob"
}
```

##### `GET /bulk/imports/{importId}/rows` — Preview rows with per-row validation
- **Endpoint ID:** `BULK_ROWS`
- **Auth Required:** Yes
- **Permission:** `students.import`
- **Query Params:** `{"status":"INVALID","page":1,"pageSize":50}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "row": 5,
      "status": "INVALID",
      "values": {
        "firstName": "Diya",
        "dob": "32-13-2014"
      },
      "errors": [
        {
          "field": "dob",
          "message": "Invalid date. Use YYYY-MM-DD"
        }
      ]
    }
  ]
}
```

##### `POST /bulk/imports/{importId}/commit` — Insert valid rows (invalid skipped). Idempotent.
- **Endpoint ID:** `BULK_COMMIT`
- **Auth Required:** Yes
- **Permission:** `students.import`
- **Request Body:**
```json
{
  "skipInvalid": true
}
```
- **Response Status:** `202`
- **Response Data Sample:**
```json
{
  "importId": "imp_01",
  "status": "COMMITTING"
}
```
- **Possible Error Codes:** `IMPORT_VALIDATION_FAILED`, `PLAN_LIMIT_REACHED`

##### `GET /bulk/imports/{importId}/error-report` — Download xlsx of failed rows with error column so user can fix and re-upload
- **Endpoint ID:** `BULK_ERROR_REPORT`
- **Auth Required:** Yes
- **Permission:** `students.import`
- **Response Status:** `200`
- **Response Data Sample:**
```json
"<binary file>"
```

##### `POST /bulk/imports/{importId}/cancel` — Cancel before commit
- **Endpoint ID:** `BULK_CANCEL`
- **Auth Required:** Yes
- **Permission:** `students.import`
- **Response Status:** `204`

##### `GET /bulk/imports` — Past imports
- **Endpoint ID:** `BULK_HISTORY`
- **Auth Required:** Yes
- **Permission:** `students.import`
- **Query Params:** `{"entity":"STUDENTS","page":1,"pageSize":20}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/ImportJob"
    }
  ]
}
```

---

### 15. Settings, Files & Audit (6 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `SCHOOL_PROFILE_GET` | **GET** | `/settings/school` | `settings.manage` | School profile |
| `SCHOOL_PROFILE_UPDATE` | **PUT** | `/settings/school` | `settings.manage` | Update profile/branding |
| `PREFERENCES_GET` | **GET** | `/settings/preferences` | `settings.manage` | App preferences |
| `PREFERENCES_UPDATE` | **PUT** | `/settings/preferences` | `settings.manage` | Update preferences |
| `FILE_UPLOAD` | **POST** | `/files` | Authenticated | Generic upload (multipart). Max 10MB; png/jpg/pdf/xlsx/csv/docx |
| `AUDIT_LOGS` | **GET** | `/audit-logs` | `audit.view` | Who did what |

#### Detailed Specifications:

##### `GET /settings/school` — School profile
- **Endpoint ID:** `SCHOOL_PROFILE_GET`
- **Auth Required:** Yes
- **Permission:** `settings.manage`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Tenant"
}
```

##### `PUT /settings/school` — Update profile/branding
- **Endpoint ID:** `SCHOOL_PROFILE_UPDATE`
- **Auth Required:** Yes
- **Permission:** `settings.manage`
- **Request Body:**
```json
{
  "name": "Sunrise Public School",
  "board": "CBSE",
  "udiseCode": "09XXXXXXXX",
  "logoFileId": "fil_01",
  "brandColor": "#4F46E5",
  "address": {
    "line1": "12 Civil Lines",
    "city": "Prayagraj",
    "state": "Uttar Pradesh",
    "pincode": "211001"
  },
  "phone": "+915322000000",
  "email": "info@sunrise.edu"
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "$ref": "#/components/entities/Tenant"
}
```

##### `GET /settings/preferences` — App preferences
- **Endpoint ID:** `PREFERENCES_GET`
- **Auth Required:** Yes
- **Permission:** `settings.manage`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "admissionNoFormat": "ADM-{YYYY}-{SEQ:4}",
  "receiptNoFormat": "RCPT-{YYYY}-{SEQ:5}",
  "attendanceCutoffTime": "10:00",
  "lateFeeEnabled": true,
  "blockAdmitCardOnDues": false,
  "concessionApprovalThresholdPercent": 10,
  "notifyParentOnAbsent": true,
  "defaultChannels": [
    "IN_APP",
    "SMS"
  ],
  "workingDays": [
    1,
    2,
    3,
    4,
    5,
    6
  ],
  "dateFormat": "DD/MM/YYYY",
  "language": "en"
}
```

##### `PUT /settings/preferences` — Update preferences
- **Endpoint ID:** `PREFERENCES_UPDATE`
- **Auth Required:** Yes
- **Permission:** `settings.manage`
- **Request Body:**
```json
{
  "attendanceCutoffTime": "10:30",
  "lateFeeEnabled": true,
  "blockAdmitCardOnDues": true,
  "concessionApprovalThresholdPercent": 10,
  "notifyParentOnAbsent": true,
  "defaultChannels": [
    "IN_APP"
  ]
}
```
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "message": "Preferences saved"
}
```

##### `POST /files` — Generic upload (multipart). Max 10MB; png/jpg/pdf/xlsx/csv/docx
- **Endpoint ID:** `FILE_UPLOAD`
- **Auth Required:** Yes
- **Request Body:**
```json
{
  "file": "<binary>",
  "purpose": "STUDENT_PHOTO"
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "id": "fil_01",
  "name": "photo.png",
  "url": "https://files/photo.png",
  "size": 20480,
  "mimeType": "image/png"
}
```
- **Possible Error Codes:** `VALIDATION_ERROR`

##### `GET /audit-logs` — Who did what
- **Endpoint ID:** `AUDIT_LOGS`
- **Auth Required:** Yes
- **Permission:** `audit.view`
- **Query Params:** `{"actorId":"usr_01","entity":"Student","action":"STUDENT_CREATED","from":"2026-11-01","to":"2026-11-12","page":1,"pageSize":50}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "$ref": "#/components/entities/AuditLog"
    }
  ]
}
```

---

### 16. Parent / Student Portal (5 Endpoints)

| ID | Method | Path | Permission / Auth | Summary |
|---|---|---|---|---|
| `PORTAL_CHILDREN` | **GET** | `/portal/children` | `PARENT` | Children linked to logged-in parent |
| `PORTAL_OVERVIEW` | **GET** | `/portal/children/{studentId}/overview` | `PARENT` | Single-screen overview |
| `PORTAL_ATTENDANCE` | **GET** | `/portal/children/{studentId}/attendance` | `PARENT` | Monthly calendar attendance |
| `PORTAL_FEES` | **GET** | `/portal/children/{studentId}/fees` | `PARENT` | Fee ledger for parent |
| `PORTAL_LEAVE_APPLY` | **POST** | `/portal/children/{studentId}/leave` | `PARENT` | Parent applies leave for child (visible to class teacher) |

#### Detailed Specifications:

##### `GET /portal/children` — Children linked to logged-in parent
- **Endpoint ID:** `PORTAL_CHILDREN`
- **Auth Required:** Yes
- **Permission:** `PARENT`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "items": [
    {
      "id": "stu_01",
      "name": "Aarav Sharma",
      "className": "Class 5-A",
      "photoUrl": null
    }
  ]
}
```

##### `GET /portal/children/{studentId}/overview` — Single-screen overview
- **Endpoint ID:** `PORTAL_OVERVIEW`
- **Auth Required:** Yes
- **Permission:** `PARENT`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "student": {
    "id": "stu_01",
    "name": "Aarav Sharma",
    "className": "Class 5-A"
  },
  "attendance": {
    "monthPercent": 94.5,
    "todayStatus": "PRESENT"
  },
  "fees": {
    "totalDue": 4500,
    "nextDueDate": "2026-12-10",
    "nextDueAmount": 1500
  },
  "latestResult": {
    "examName": "Unit Test 1",
    "percentage": 88
  },
  "timetableToday": [
    {
      "period": "Period 1",
      "subject": "Mathematics",
      "teacher": "Anita Verma"
    }
  ],
  "notices": [
    {
      "id": "ntc_01",
      "title": "Annual Day Rehearsal",
      "sentAt": "2026-11-12T10:00:00Z"
    }
  ]
}
```

##### `GET /portal/children/{studentId}/attendance` — Monthly calendar attendance
- **Endpoint ID:** `PORTAL_ATTENDANCE`
- **Auth Required:** Yes
- **Permission:** `PARENT`
- **Query Params:** `{"month":"2026-11"}`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "month": "2026-11",
  "marks": {
    "2026-11-02": "PRESENT",
    "2026-11-03": "ABSENT"
  },
  "percent": 94.5
}
```

##### `GET /portal/children/{studentId}/fees` — Fee ledger for parent
- **Endpoint ID:** `PORTAL_FEES`
- **Auth Required:** Yes
- **Permission:** `PARENT`
- **Response Status:** `200`
- **Response Data Sample:**
```json
{
  "totalDue": 4500,
  "lines": [
    {
      "$ref": "#/components/entities/FeeLine"
    }
  ],
  "payments": [
    {
      "$ref": "#/components/entities/FeePayment"
    }
  ]
}
```

##### `POST /portal/children/{studentId}/leave` — Parent applies leave for child (visible to class teacher)
- **Endpoint ID:** `PORTAL_LEAVE_APPLY`
- **Auth Required:** Yes
- **Permission:** `PARENT`
- **Request Body:**
```json
{
  "fromDate": "2026-11-20",
  "toDate": "2026-11-21",
  "reason": "Family function"
}
```
- **Response Status:** `201`
- **Response Data Sample:**
```json
{
  "id": "sle_01",
  "status": "PENDING"
}
```

---

