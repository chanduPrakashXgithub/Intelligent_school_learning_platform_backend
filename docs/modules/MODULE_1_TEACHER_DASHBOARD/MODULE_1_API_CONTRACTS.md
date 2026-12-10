# Module 1 — Teacher Dashboard: API Specifications & Contracts

> **Document Status**: Authoritative API Specification  
> **Base Path**: `/api/v1/teacher/dashboard`  
> **Authentication**: Mandatory (`Authorization: Bearer <JWT>`)  
> **Authorization**: Mandatory (`role: "TEACHER"`)

---

## 1. Global API Conventions

1. **Security & Headers**:
   - Every request requires a valid Bearer JWT token issued by the auth module.
   - Every request receives an `X-Request-ID` header containing a UUIDv4.
2. **Multi-Tenancy Enforcement**:
   - `school_id` is resolved strictly server-side from `req.user.schoolId`.
   - Any client-supplied `schoolId`, `school_id`, or `x-school-id` in query parameters, headers, or body returns `403 Forbidden` (`CLIENT_TENANT_OVERRIDE`).
3. **Response Envelope**:
   - Success: `{ "success": true, "data": ..., "meta": { "requestId": "..." }, "error": null }`
   - Failure: `{ "success": false, "data": null, "meta": { "requestId": "..." }, "error": { "code": "...", "message": "...", "details": ... } }`

---

## 2. Endpoint Catalog

### 2.1 Complete Dashboard Aggregation
- **Method**: `GET`
- **Route**: `/api/v1/teacher/dashboard`
- **Description**: Single-call aggregation fetching teacher context, metric counts, today's schedule, upcoming classes, pending tasks, and recent alerts.
- **Query Parameters**:
  | Parameter | Type | Validation Rules | Default | Description |
  | :--- | :--- | :--- | :--- | :--- |
  | `date` | string | ISO format `YYYY-MM-DD`, valid calendar date | Current school date | Date to resolve daily schedule |
  | `upcomingDays` | integer | Min: 1, Max: 30 | 7 | Horizon for upcoming classes & lessons |
  | `taskLimit` | integer | Min: 1, Max: 50 | 10 | Max pending tasks to return |
  | `notificationLimit`| integer | Min: 1, Max: 20 | 5 | Max alerts to return |

#### Example Request:
```http
GET /api/v1/teacher/dashboard?date=2026-11-16&upcomingDays=7 HTTP/1.1
Host: localhost:5000
Authorization: Bearer <VALID_TEACHER_JWT>
```

#### Example Response (HTTP 200 OK):
```json
{
  "success": true,
  "data": {
    "teacher": {
      "id": "3",
      "name": "Pilot Teacher",
      "email": "teacher@pilotschool.example"
    },
    "schoolTimezone": "Asia/Kolkata",
    "academicYear": {
      "id": "1",
      "name": "2026-2027"
    },
    "summary": {
      "todayClasses": 4,
      "completedClasses": 1,
      "upcomingClasses": 3,
      "pendingTasks": 3,
      "unreadNotifications": 2,
      "draftLessons": 1,
      "pendingGrading": 2
    },
    "todayClasses": [
      {
        "scheduleId": "sched-001",
        "subject": "Mathematics",
        "class": "Class 8",
        "section": "A",
        "room": "Room 204",
        "startsAt": "2026-11-16T03:30:00.000Z",
        "endsAt": "2026-11-16T04:15:00.000Z",
        "scheduleStatus": "SCHEDULED",
        "sessionStatus": null
      }
    ],
    "upcomingClasses": [],
    "tasks": [
      {
        "publicId": "task-grad-1",
        "title": "Grade Class 8A Geometry Quiz",
        "category": "ASSESSMENT_GRADING",
        "sourceModule": "ASSESSMENT",
        "dueAt": "2026-11-18T12:00:00.000Z",
        "priority": "HIGH",
        "status": "OPEN",
        "actionPath": "/teacher/assessments/101/submissions"
      }
    ],
    "notifications": [
      {
        "id": "notif-001",
        "title": "Semester Examination schedule published",
        "category": "ANNOUNCEMENT",
        "priority": "INFO",
        "isRead": false,
        "createdAt": "2026-11-16T08:00:00.000Z"
      }
    ],
    "generatedAt": "2026-11-16T15:20:00.000Z",
    "sources": {
      "timetable": "SUCCESS",
      "teachingStudio": "SUCCESS",
      "assessment": "SUCCESS",
      "notifications": "SUCCESS"
    }
  },
  "meta": {
    "requestId": "48af4820-aebd-4acc-8918-0689d1c6b527"
  },
  "error": null
}
```

---

### 2.2 Today's Classes Endpoint
- **Method**: `GET`
- **Route**: `/api/v1/teacher/dashboard/today`
- **Description**: Dedicated endpoint retrieving today's timetable sessions, resolved date, active academic year, assigned sections, and metrics.
- **Query Parameters**:
  | Parameter | Type | Validation Rules | Default |
  | :--- | :--- | :--- | :--- |
  | `date` | string | ISO format `YYYY-MM-DD`, valid calendar date | Current school date |

#### Example Response (HTTP 200 OK):
```json
{
  "success": true,
  "data": {
    "date": "2026-11-23",
    "timezone": "Asia/Kolkata",
    "academicYear": {
      "id": "1",
      "name": "2026-2027"
    },
    "assignedSections": [
      {
        "sectionId": "1",
        "sectionName": "A",
        "classId": "1",
        "className": "Class 1",
        "classDisplayOrder": 1,
        "academicYearId": "1",
        "assignmentId": "1",
        "assignmentStartDate": null,
        "assignmentEndDate": null
      }
    ],
    "classes": [],
    "metrics": null,
    "sourceStatus": "UNAVAILABLE"
  },
  "meta": {
    "requestId": "7125fc00-374f-464f-a3fa-10b126debb20"
  },
  "error": null
}
```

---

### 2.3 Upcoming Lessons & Classes Endpoint
- **Method**: `GET`
- **Route**: `/api/v1/teacher/dashboard/upcoming`
- **Description**: Returns future timetable occurrences and associated lesson preparation status with bounded pagination.
- **Query Parameters**:
  | Parameter | Type | Validation Rules | Default |
  | :--- | :--- | :--- | :--- |
  | `fromDate` | string | ISO format `YYYY-MM-DD` | Current school date |
  | `days` | integer | Min: 1, Max: 30 | 7 |
  | `page` | integer | Min: 1 | 1 |
  | `limit` | integer | Min: 1, Max: 50 | 20 |

#### Example Response (HTTP 200 OK):
```json
{
  "success": true,
  "data": {
    "fromDate": "2026-11-23",
    "days": 7,
    "classes": [],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 0,
      "totalPages": 0,
      "hasNextPage": false,
      "hasPreviousPage": false
    },
    "sourceStatus": "UNAVAILABLE"
  },
  "meta": {
    "requestId": "ed255786-69f7-4d44-9e32-a60a3504f7da"
  },
  "error": null
}
```

---

### 2.4 Pending Work & Tasks Endpoint
- **Method**: `GET`
- **Route**: `/api/v1/teacher/dashboard/pending-work`
- **Description**: Returns normalized list of teacher actionable items (grading, lesson drafts) with category and priority filters, pagination, and metric indicators.
- **Query Parameters**:
  | Parameter | Type | Validation Rules | Default |
  | :--- | :--- | :--- | :--- |
  | `category` | string | `ASSESSMENT_GRADING`, `LESSON_PREPARATION` | All categories |
  | `priority` | string | `HIGH`, `MEDIUM`, `LOW` | All priorities |
  | `page` | integer | Min: 1 | 1 |
  | `limit` | integer | Min: 1, Max: 50 | 20 |

#### Example Response (HTTP 200 OK):
```json
{
  "success": true,
  "data": {
    "tasks": [],
    "metrics": {
      "draftLessons": null,
      "pendingGrading": null
    },
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 0,
      "totalPages": 0,
      "hasNextPage": false,
      "hasPreviousPage": false
    },
    "sourceStatus": "UNAVAILABLE"
  },
  "meta": {
    "requestId": "197f9580-bb7b-4c94-9ee4-82a8f416bcb6"
  },
  "error": null
}
```

---

### 2.5 Alerts & Notifications Endpoint
- **Method**: `GET`
- **Route**: `/api/v1/teacher/dashboard/alerts`
- **Description**: Returns unread/recent notification items for the teacher with unread filtering, pagination, and unreadCount.
- **Query Parameters**:
  | Parameter | Type | Validation Rules | Default |
  | :--- | :--- | :--- | :--- |
  | `unreadOnly` | string | `"true"`, `"false"` | `"true"` |
  | `page` | integer | Min: 1 | 1 |
  | `limit` | integer | Min: 1, Max: 50 | 20 |

#### Example Response (HTTP 200 OK):
```json
{
  "success": true,
  "data": {
    "unreadCount": null,
    "notifications": [],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 0,
      "totalPages": 0,
      "hasNextPage": false,
      "hasPreviousPage": false
    },
    "sourceStatus": "UNAVAILABLE"
  },
  "meta": {
    "requestId": "c1beccb3-dac2-4f65-b3fa-d9c7979a6e1b"
  },
  "error": null
}
```

---

### 2.6 Lightweight Dashboard Summary Endpoint
- **Method**: `GET`
- **Route**: `/api/v1/teacher/dashboard/summary`
- **Description**: Lightweight metric/count-only summary endpoint (`TD-07`, `TD-09`) returning institutional context, summary KPI counts, derived `quickActions`, `preferences`, and `sources` health without schedule, task, or alert arrays.
- **Query Parameters**:
  | Parameter | Type | Validation Rules | Default |
  | :--- | :--- | :--- | :--- |
  | `date` | string | ISO format `YYYY-MM-DD`, valid calendar date | Current school date |

- **Overview Notes (`GET /api/v1/teacher/dashboard` & `GET /api/v1/teacher/dashboard/upcoming`)**:
  - `GET /api/v1/teacher/dashboard` also includes `quickActions` (derived allowlisted paths) and `preferences` (`{ status: "DEFERRED", reason: "PREFERENCES_DEFERRED_TO_MODULE_10", data: DEFAULT_DASHBOARD_PREFERENCES }`).
  - `GET /api/v1/teacher/dashboard/upcoming` includes `toDate` alongside `fromDate` and `days`.

---

## 3. Standard Error Responses

| HTTP Status | Error Code | Trigger Condition |
| :--- | :--- | :--- |
| `400 Bad Request` | `VALIDATION_ERROR` | Malformed date string, negative limits, invalid query parameter format |
| `401 Unauthorized` | `AUTH_TOKEN_MISSING` | Missing `Authorization` header |
| `401 Unauthorized` | `AUTH_TOKEN_EXPIRED` | Expired JWT token |
| `403 Forbidden` | `ROLE_ACCESS_DENIED` | Non-teacher role attempting to access dashboard |
| `403 Forbidden` | `CLIENT_TENANT_OVERRIDE` | Client attempting to pass `schoolId` in query/body/headers |
| `404 Not Found` | `NOT_FOUND` | Authenticated teacher profile or school record missing/inactive |
| `500 Server Error` | `INTERNAL_SERVER_ERROR` | Unexpected unhandled database or runtime failure (never leaks SQL/stack/credentials) |
