# Module 2 — My Classes & Students: Technical Implementation Plan & Specification

> **Document Status**: PLANNED — NOT IMPLEMENTED  
> **Target Audience**: Backend Developer (User-implemented)  
> **Platform Version**: v1.0.0-alpha  
> **Module Type**: Core Academic & Rostering Management (Modular Monolith)  
> **Verification**: 0 Code Implemented in this Step — Authoritative Blueprint Only

---

## 1. Executive Summary & Module Objective

Module 2 (**My Classes & Students**) provides authenticated teachers with secure, tenant-isolated visibility into their instructional scope: assigned academic classes, active sections, subject assignments, student rosters, student profiles, and academic context.

### Core Objectives:
1. **Instructional Scope Visibility**: Allow teachers to view only the classes, sections, and subjects explicitly assigned to them in the active academic year.
2. **Authorized Student Rostering**: Retrieve deterministic student rosters for assigned sections with stable sorting, pagination, and status filtering.
3. **Scoped Student Discovery**: Provide parametric search and filtering restricted strictly to students within the teacher's authorized instructional boundary.
4. **Student Privacy Protection**: Expose permitted educational profile information while strictly protecting sensitive guardian financial or administrative data.
5. **Decoupled Academic Context**: Integrate student academic performance through an adapter pattern that gracefully degrades when upstream assessment or analytics modules are pending.
6. **Strict Multi-Tenant Isolation**: Enforce server-authoritative tenant scoping (`school_id`) and prevent cross-school or cross-teacher data leakage.

---

## 2. Feature Catalog (MC-01 to MC-10)

| Feature ID | Feature Name | Description & Development Tasks | Target API Endpoint |
| :--- | :--- | :--- | :--- |
| **MC-01** | Assigned Classes | Retrieve all distinct grade classes assigned to the authenticated teacher for the current academic year. | `GET /api/v1/teacher/classes` |
| **MC-02** | Assigned Sections | Retrieve sections within an assigned class that the teacher is authorized to teach. | `GET /api/v1/teacher/classes/:classId/sections` |
| **MC-03** | Class Overview | Retrieve class-level aggregate academic context (assigned sections, total students, subjects taught). | `GET /api/v1/teacher/classes/:classId` |
| **MC-04** | Student Roster | Retrieve enrolled students in an authorized section with active academic year validation, pagination, and stable sorting. | `GET /api/v1/teacher/sections/:sectionId/students` |
| **MC-05** | Student Search | Search students by name, admission number, or roll number within the teacher's authorized teaching scope. | `GET /api/v1/teacher/students` & `GET /api/v1/teacher/sections/:sectionId/students?q=...` |
| **MC-06** | Student Filters | Filter student rosters by enrollment status, gender, and academic attributes. | `GET /api/v1/teacher/sections/:sectionId/students?status=ACTIVE` |
| **MC-07** | Student Profile | Retrieve permitted student educational profile (roll number, admission number, DOB, guardian contact, emergency contact). | `GET /api/v1/teacher/students/:studentId` |
| **MC-08** | Student Academic Context | Retrieve student academic summary and progress via decoupled adapter contract with graceful degradation. | `GET /api/v1/teacher/students/:studentId/academic-summary` |
| **MC-09** | Subject Context | Retrieve subjects assigned to the teacher within a class/section context. | `GET /api/v1/teacher/classes/:classId/sections/:sectionId/subjects` |
| **MC-10** | Acceptance Testing | Comprehensive automated test suite verifying tenant isolation, authorization, roster accuracy, and privacy. | Test Suite (`test/classes-students/`) |

---

## 3. Database Inspection Findings & Dependency Analysis (Phase 4)

A rigorous audit of the live MySQL database (`school_learning_platform`) and existing migrations was conducted to determine how entities are currently modeled.

### 3.1 Existing Database Assets (Module 0 Foundation)

1. **`schools`**:
   - Columns: `id, name, code, email, phone, address, is_active, created_at, updated_at`.
   - Multi-tenant root.
2. **`academic_years`**:
   - Columns: `id, school_id, name, start_date, end_date, is_current, created_at`.
   - Constraints: `FOREIGN KEY (school_id) REFERENCES schools(id)`, `UNIQUE (school_id, id)`, `UNIQUE (school_id, name)`.
3. **`classes`**:
   - Columns: `id, school_id, name, display_order, created_at`.
   - Constraints: `FOREIGN KEY (school_id) REFERENCES schools(id)`, `UNIQUE (school_id, id)`, `UNIQUE (school_id, name)`, `UNIQUE (school_id, display_order)`.
4. **`sections`**:
   - Columns: `id, school_id, class_id, academic_year_id, name, created_at`.
   - Constraints: `FOREIGN KEY (school_id, class_id) REFERENCES classes(school_id, id)`, `FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years(school_id, id)`.
5. **`subjects`**:
   - Columns: `id, school_id, name, code, created_at`.
   - Constraints: `FOREIGN KEY (school_id) REFERENCES schools(id)`, `UNIQUE (school_id, code)`.
6. **`users`**:
   - Columns: `id, school_id, name, email, password_hash, role, is_active, last_login_at, created_at, updated_at`.
   - Role ENUM: `'SCHOOL_ADMIN'`, `'TEACHER'`, `'STUDENT'`.
7. **`teacher_assignments`**:
   - Columns: `id, school_id, teacher_id, section_id, is_active, start_date, end_date, created_at`.
   - Constraints: `FOREIGN KEY (school_id, teacher_id) REFERENCES users(school_id, id)`, `FOREIGN KEY (school_id, section_id) REFERENCES sections(school_id, id)`, `UNIQUE (school_id, teacher_id, section_id)`.

### 3.2 Analysis of Entity Representation & Gaps

| Entity / Relationship | Current Representation in Codebase | Status | Implementation Plan Strategy |
| :--- | :--- | :--- | :--- |
| **1. Teachers & Accounts** | `users` table where `role = 'TEACHER'` and `is_active = 1`. Token sets `req.user.teacherId = user.id`. | **Fully Existing** | Reuse existing `users` table directly. |
| **2. Teacher-to-Class** | Derived via `teacher_assignments` $\rightarrow$ `sections` $\rightarrow$ `classes`. | **Derivable** | Query distinct classes joined through assigned sections. |
| **3. Teacher-to-Section** | `teacher_assignments` table with `(school_id, teacher_id, section_id)`. | **Fully Existing** | Enforce active date checks (`start_date <= CURRENT_DATE` and `end_date >= CURRENT_DATE`). |
| **4. Teacher-to-Subject** | `subjects` table exists, but `teacher_assignments` has NO `subject_id` column. | **Missing Relationship** | Add `teacher_subject_assignments` table linking `(teacher_id, section_id, subject_id)`. |
| **5. Student Records** | `users` table has `role = 'STUDENT'`, but lacks student attributes (admission number, roll number, DOB, guardian). | **Partial (Account only)** | Add `student_profiles` table linked 1-to-1 with `users(school_id, id)`. |
| **6. Student Enrollment** | No enrollment table exists connecting a student to a `section_id` or `class_id`. | **Missing Entirely** | Add `student_enrollments` table linking student, section, and academic year. |
| **7. Academic Year & Status** | `academic_years` exists; enrollment status does not exist. | **Partial** | Include `status ENUM('ACTIVE', 'TRANSFERRED', 'GRADUATED', 'WITHDRAWN', 'INACTIVE')` in `student_enrollments`. |
| **8. Academic History & Progress** | Assessment and analytics modules are not yet implemented. | **Future Module Dependency** | Implement `adapters/academic-summary.adapter.js` returning graceful fallback (`status: "UNAVAILABLE"`). |

---

## 4. Proposed Database Schema Changes (Migration 002)

To satisfy Module 2 requirements without modifying Module 0 foundation tables or creating duplicate records, a new database migration (`src/database/migrations/002_students_and_enrollments.sql`) is planned.

### 4.1 Migration DDL Specification

```sql
-- Migration: 002_students_and_enrollments.sql
-- Description: Adds student educational profiles, class section enrollments, and teacher subject assignments.

-- 1. Student Profiles Table
-- Stores educational and demographic information for students.
-- Authentication credentials remain securely in the `users` table.
CREATE TABLE IF NOT EXISTS student_profiles (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    admission_number VARCHAR(50) NOT NULL,
    gender ENUM('MALE', 'FEMALE', 'OTHER') DEFAULT NULL,
    date_of_birth DATE DEFAULT NULL,
    blood_group VARCHAR(10) DEFAULT NULL,
    guardian_name VARCHAR(150) DEFAULT NULL,
    guardian_relationship VARCHAR(50) DEFAULT NULL,
    guardian_phone VARCHAR(20) DEFAULT NULL,
    guardian_email VARCHAR(255) DEFAULT NULL,
    emergency_contact VARCHAR(20) DEFAULT NULL,
    address TEXT DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    CONSTRAINT fk_student_profiles_school
        FOREIGN KEY (school_id)
        REFERENCES schools(id),

    CONSTRAINT fk_student_profiles_user
        FOREIGN KEY (school_id, user_id)
        REFERENCES users(school_id, id),

    CONSTRAINT uq_student_profiles_user
        UNIQUE (school_id, user_id),

    CONSTRAINT uq_student_profiles_admission
        UNIQUE (school_id, admission_number),

    INDEX idx_student_profiles_school_user (school_id, user_id)
) ENGINE=InnoDB;

-- 2. Student Enrollments Table
-- Tracks student enrollment in a specific section and academic year.
-- Serves as the single authoritative source of truth for class rosters.
CREATE TABLE IF NOT EXISTS student_enrollments (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    student_id BIGINT UNSIGNED NOT NULL,
    section_id BIGINT UNSIGNED NOT NULL,
    academic_year_id BIGINT UNSIGNED NOT NULL,
    roll_number VARCHAR(30) DEFAULT NULL,
    status ENUM(
        'ACTIVE',
        'TRANSFERRED',
        'GRADUATED',
        'WITHDRAWN',
        'INACTIVE'
    ) NOT NULL DEFAULT 'ACTIVE',
    enrolled_at DATE NOT NULL DEFAULT (CURRENT_DATE),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    CONSTRAINT fk_student_enrollments_school
        FOREIGN KEY (school_id)
        REFERENCES schools(id),

    CONSTRAINT fk_student_enrollments_student
        FOREIGN KEY (school_id, student_id)
        REFERENCES users(school_id, id),

    CONSTRAINT fk_student_enrollments_section
        FOREIGN KEY (school_id, section_id)
        REFERENCES sections(school_id, id),

    CONSTRAINT fk_student_enrollments_academic_year
        FOREIGN KEY (school_id, academic_year_id)
        REFERENCES academic_years(school_id, id),

    CONSTRAINT uq_student_enrollment_year
        UNIQUE (school_id, student_id, academic_year_id),

    INDEX idx_student_enrollment_roster (school_id, section_id, status),
    INDEX idx_student_enrollment_lookup (school_id, student_id, status)
) ENGINE=InnoDB;

-- 3. Teacher Subject Assignments Table
-- Maps teachers to the specific subjects they teach within an assigned section.
CREATE TABLE IF NOT EXISTS teacher_subject_assignments (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    school_id BIGINT UNSIGNED NOT NULL,
    teacher_id BIGINT UNSIGNED NOT NULL,
    section_id BIGINT UNSIGNED NOT NULL,
    subject_id BIGINT UNSIGNED NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_tsa_school
        FOREIGN KEY (school_id)
        REFERENCES schools(id),

    CONSTRAINT fk_tsa_teacher
        FOREIGN KEY (school_id, teacher_id)
        REFERENCES users(school_id, id),

    CONSTRAINT fk_tsa_section
        FOREIGN KEY (school_id, section_id)
        REFERENCES sections(school_id, id),

    CONSTRAINT fk_tsa_subject
        FOREIGN KEY (school_id, subject_id)
        REFERENCES subjects(school_id, id),

    CONSTRAINT uq_teacher_section_subject
        UNIQUE (school_id, teacher_id, section_id, subject_id),

    INDEX idx_tsa_lookup (school_id, teacher_id, section_id, is_active)
) ENGINE=InnoDB;
```

### 4.2 Migration Rollback Strategy

If rollback is required:
```sql
DROP TABLE IF EXISTS teacher_subject_assignments;
DROP TABLE IF EXISTS student_enrollments;
DROP TABLE IF EXISTS student_profiles;
DELETE FROM schema_migrations WHERE version = '002';
```

---

## 5. Security & Authorization Architecture

Because Module 2 handles student records and rosters, authorization must prevent any unauthorized exposure of student data.

```
                    Incoming HTTP Request
                              │
                              ▼
        [1. authenticate] ── Verify Bearer JWT (HS256); active account check in DB
                              │
                              ▼
        [2. tenantContext] ── Bind req.context.schoolId; reject client schoolId overrides (403)
                              │
                              ▼
        [3. authorizeRole] ── Restrict to USER_ROLES.TEACHER (403 ROLE_ACCESS_DENIED)
                              │
                              ▼
        [4. validate] ─────── Validate req.params, req.query, req.body against strict Zod schema
                              │
                              ▼
    ┌────────────────────────────────────────────────────────┐
    │           Resource-Level Authorization Checks           │
    ├────────────────────────────────────────────────────────┤
    │ A. Class Authorization:                                │
    │    Verify teacher has at least 1 assigned section      │
    │    in target classId.                                  │
    │ B. Section Authorization:                              │
    │    Verify teacher has active assignment to sectionId   │
    │    in teacher_assignments.                             │
    │ C. Student Authorization:                              │
    │    Verify student is actively enrolled in at least     │
    │    one section assigned to this teacher.               │
    └────────────────────────────────────────────────────────┘
```

### 5.1 The 403 vs 404 Convention

To prevent cross-tenant enumeration attacks while providing clear debugging context to authorized users:

1. **Cross-Tenant Isolation (`404 Not Found`)**:
   - Every database query enforces `WHERE school_id = ?`.
   - If a client requests a `classId`, `sectionId`, or `studentId` belonging to another school tenant, MySQL returns zero rows, and the API returns `404 Not Found` (`RESOURCE_NOT_FOUND`).
   - This prevents revealing whether an ID exists in another school.
2. **Within-Tenant Scope Denial (`403 Forbidden`)**:
   - If the resource exists within the teacher's school, but the teacher is NOT assigned to it, the API returns `403 Forbidden` with a machine-readable error code:
     - `CLASS_ACCESS_DENIED`: Teacher is not assigned to any section in this class.
     - `SECTION_ASSIGNMENT_REQUIRED`: Teacher is not assigned to this section (matches Module 0 convention).
     - `STUDENT_ACCESS_DENIED`: Student is not enrolled in any of the teacher's assigned sections.
3. **Nonexistent ID in School (`404 Not Found`)**:
   - If the resource ID does not exist in the teacher's school, return `404 Not Found` (`RESOURCE_NOT_FOUND`).

---

## 6. API Endpoint Catalog & Specifications

All endpoints are prefixed with `/api/v1/teacher`.

### 6.1 `GET /api/v1/teacher/classes`
- **Purpose**: Retrieve all classes assigned to the logged-in teacher for the active academic year.
- **Middleware**: `[authenticate, tenantContext, authorizeRole(TEACHER)]`.
- **Query Parameters**: None (strict empty query).
- **Response Structure (200 OK)**:
```json
{
  "success": true,
  "data": [
    {
      "classId": "1",
      "className": "Class 1",
      "displayOrder": 1,
      "assignedSectionsCount": 1,
      "academicYear": {
        "id": "1",
        "name": "2026-2027"
      }
    }
  ],
  "meta": { "requestId": "..." },
  "error": null
}
```

---

### 6.2 `GET /api/v1/teacher/classes/:classId`
- **Purpose**: Retrieve class overview with aggregate statistics for the teacher's scope.
- **Params**: `classId` (positive integer).
- **Authorization**: Teacher must have at least one assigned section in `classId`.
- **Response Structure (200 OK)**:
```json
{
  "success": true,
  "data": {
    "classId": "1",
    "className": "Class 1",
    "displayOrder": 1,
    "academicYear": {
      "id": "1",
      "name": "2026-2027"
    },
    "assignedSections": [
      {
        "sectionId": "1",
        "sectionName": "A",
        "enrolledStudentsCount": 32
      }
    ],
    "totalAssignedStudents": 32,
    "assignedSubjects": [
      {
        "subjectId": "1",
        "subjectName": "Mathematics",
        "subjectCode": "MATH"
      }
    ]
  },
  "meta": { "requestId": "..." },
  "error": null
}
```

---

### 6.3 `GET /api/v1/teacher/classes/:classId/sections`
- **Purpose**: Retrieve all authorized sections for the teacher in the given class.
- **Params**: `classId` (positive integer).
- **Authorization**: Teacher must have access to `classId`.
- **Response Structure (200 OK)**:
```json
{
  "success": true,
  "data": [
    {
      "sectionId": "1",
      "sectionName": "A",
      "classId": "1",
      "className": "Class 1",
      "academicYearId": "1",
      "enrolledStudentsCount": 32
    }
  ],
  "meta": { "requestId": "..." },
  "error": null
}
```

---

### 6.4 `GET /api/v1/teacher/sections/:sectionId/students`
- **Purpose**: Retrieve enrolled student roster for an authorized section.
- **Params**: `sectionId` (positive integer).
- **Query Parameters**:
  | Parameter | Type | Validation | Default | Description |
  | :--- | :--- | :--- | :--- | :--- |
  | `q` | string | Optional, max: 100 | None | Search student name, admission no, roll no |
  | `status` | string | `ACTIVE`, `INACTIVE`, `ALL` | `ACTIVE` | Enrollment status filter |
  | `sortBy` | string | `rollNumber`, `name`, `admissionNumber` | `rollNumber` | Stable sort key |
  | `sortOrder`| string | `asc`, `desc` | `asc` | Sort direction |
  | `page` | integer| Min: 1 | 1 | Pagination page |
  | `limit` | integer| Min: 1, Max: 100 | 25 | Items per page |
- **Authorization**: Teacher must be actively assigned to `sectionId` in `teacher_assignments`.
- **Response Structure (200 OK)**:
```json
{
  "success": true,
  "data": {
    "section": {
      "sectionId": "1",
      "sectionName": "A",
      "classId": "1",
      "className": "Class 1"
    },
    "students": [
      {
        "studentId": "10",
        "admissionNumber": "ADM-2026-001",
        "rollNumber": "1",
        "name": "Aarav Sharma",
        "gender": "MALE",
        "enrollmentStatus": "ACTIVE",
        "enrolledAt": "2026-06-01"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 25,
      "total": 32,
      "totalPages": 2,
      "hasNextPage": true,
      "hasPreviousPage": false
    }
  },
  "meta": { "requestId": "..." },
  "error": null
}
```

---

### 6.5 `GET /api/v1/teacher/students/:studentId`
- **Purpose**: Retrieve permitted educational profile for a student.
- **Params**: `studentId` (positive integer).
- **Authorization**: Student must be actively enrolled in at least one section assigned to the teacher.
- **Privacy Rules**: Return educational demographics. Exclude sensitive guardian financial information.
- **Response Structure (200 OK)**:
```json
{
  "success": true,
  "data": {
    "studentId": "10",
    "name": "Aarav Sharma",
    "admissionNumber": "ADM-2026-001",
    "rollNumber": "1",
    "gender": "MALE",
    "dateOfBirth": "2015-04-12",
    "bloodGroup": "O+",
    "currentClass": {
      "classId": "1",
      "className": "Class 1",
      "sectionId": "1",
      "sectionName": "A",
      "academicYearId": "1",
      "academicYearName": "2026-2027"
    },
    "guardian": {
      "name": "Rajesh Sharma",
      "relationship": "Father",
      "phone": "+91 9876543210",
      "email": "rajesh.sharma@example.com"
    },
    "emergencyContact": "+91 9876543210",
    "enrollmentStatus": "ACTIVE"
  },
  "meta": { "requestId": "..." },
  "error": null
}
```

---

### 6.6 `GET /api/v1/teacher/students/:studentId/academic-summary`
- **Purpose**: Retrieve student academic summary and learning progress via decoupled adapter.
- **Params**: `studentId` (positive integer).
- **Authorization**: Student must be actively enrolled in teacher's assigned section.
- **Graceful Fallback**: Returns `sourceStatus: "UNAVAILABLE"` while Assessment and Analytics modules are pending.
- **Response Structure (200 OK)**:
```json
{
  "success": true,
  "data": {
    "studentId": "10",
    "attendanceSummary": null,
    "recentAssessments": [],
    "conceptMastery": [],
    "overallGrade": null,
    "sourceStatus": {
      "assessment": "UNAVAILABLE",
      "attendance": "UNAVAILABLE",
      "mastery": "UNAVAILABLE"
    }
  },
  "meta": { "requestId": "..." },
  "error": null
}
```

---

### 6.7 Recommended Supplemental Endpoints

To provide complete functional capability without extra round-trips:

1. **`GET /api/v1/teacher/students` (Global Student Search)**:
   - Allows searching students across **all** sections assigned to the teacher without having to click into a specific section first.
   - Query: `?q=sharma&classId=1&page=1&limit=20`.
2. **`GET /api/v1/teacher/classes/:classId/sections/:sectionId/subjects` (Subject Context)**:
   - Returns the specific subjects the teacher instructs in that section (`MC-09`).

---

## 7. Detailed Feature-by-Feature Implementation Design (MC-01 to MC-10)

### MC-01 — Assigned Classes
1. **Objective**: Provide the teacher with an immediate list of classes they instruct.
2. **Functional Requirements**: Query distinct classes linked through active section assignments.
3. **Business Rules**: Only include classes that have active section assignments for the teacher in the active academic year.
4. **Data Requirements**: `c.id`, `c.name`, `c.display_order`, `COUNT(sec.id) AS assigned_sections_count`.
5. **Tables**: `classes`, `sections`, `teacher_assignments`, `academic_years`.
6. **SQL Query**:
   ```sql
   SELECT 
       c.id AS classId,
       c.name AS className,
       c.display_order AS displayOrder,
       COUNT(DISTINCT sec.id) AS assignedSectionsCount,
       ay.id AS academicYearId,
       ay.name AS academicYearName
   FROM classes c
   INNER JOIN sections sec ON sec.class_id = c.id AND sec.school_id = c.school_id
   INNER JOIN academic_years ay ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
   INNER JOIN teacher_assignments ta ON ta.section_id = sec.id AND ta.school_id = sec.school_id
   WHERE ta.school_id = ?
     AND ta.teacher_id = ?
     AND ta.is_active = 1
     AND ay.is_current = 1
     AND (ta.start_date IS NULL OR ta.start_date <= CURRENT_DATE)
     AND (ta.end_date IS NULL OR ta.end_date >= CURRENT_DATE)
   GROUP BY c.id, c.name, c.display_order, ay.id, ay.name
   ORDER BY c.display_order ASC;
   ```
7. **Authorization**: Teacher identity resolved from `req.user.teacherId`.
8. **Errors**: 401 if unauthenticated; 403 if role != TEACHER. Returns empty array if teacher has 0 assignments.

---

### MC-02 — Assigned Sections
1. **Objective**: Retrieve sections within a class assigned to the teacher.
2. **Functional Requirements**: Filter sections by `class_id`, `school_id`, and active `teacher_assignments`.
3. **Business Rules**: If teacher is assigned to Section A but not Section B in Class 8, return only Section A.
4. **Tables**: `sections`, `classes`, `teacher_assignments`, `student_enrollments`.
5. **SQL Query**:
   ```sql
   SELECT 
       sec.id AS sectionId,
       sec.name AS sectionName,
       c.id AS classId,
       c.name AS className,
       sec.academic_year_id AS academicYearId,
       COUNT(DISTINCT se.student_id) AS enrolledStudentsCount
   FROM sections sec
   INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
   INNER JOIN teacher_assignments ta ON ta.section_id = sec.id AND ta.school_id = sec.school_id
   LEFT JOIN student_enrollments se ON se.section_id = sec.id AND se.school_id = sec.school_id AND se.status = 'ACTIVE'
   WHERE sec.school_id = ?
     AND sec.class_id = ?
     AND ta.teacher_id = ?
     AND ta.is_active = 1
     AND (ta.start_date IS NULL OR ta.start_date <= CURRENT_DATE)
     AND (ta.end_date IS NULL OR ta.end_date >= CURRENT_DATE)
   GROUP BY sec.id, sec.name, c.id, c.name, sec.academic_year_id
   ORDER BY sec.name ASC;
   ```

---

### MC-03 — Class Overview
1. **Objective**: Provide top-level statistical view of a class.
2. **Functional Requirements**: Summarize total assigned students across all teacher's sections in that class and assigned subjects.
3. **Authorization**: Teacher must have at least one section in `classId`. Return 403 `CLASS_ACCESS_DENIED` if not assigned. Return 404 `RESOURCE_NOT_FOUND` if class doesn't exist in school.

---

### MC-04 — Student Roster
1. **Objective**: Fetch complete paginated student roster for an assigned section.
2. **Functional Requirements**:
   - Verify teacher assignment to `sectionId`.
   - Query `student_enrollments` joined with `users` and `student_profiles`.
   - Stable multi-column sorting: `ORDER BY se.roll_number ASC, u.name ASC, se.student_id ASC`.
   - Paginate with `limit` (max: 100) and `page`.
3. **SQL Query**:
   ```sql
   SELECT 
       u.id AS studentId,
       u.name,
       sp.admission_number AS admissionNumber,
       se.roll_number AS rollNumber,
       sp.gender,
       se.status AS enrollmentStatus,
       se.enrolled_at AS enrolledAt
   FROM student_enrollments se
   INNER JOIN users u ON u.id = se.student_id AND u.school_id = se.school_id
   LEFT JOIN student_profiles sp ON sp.user_id = u.id AND sp.school_id = u.school_id
   WHERE se.school_id = ?
     AND se.section_id = ?
     AND se.status = ?
   ORDER BY 
       CASE WHEN se.roll_number IS NULL THEN 1 ELSE 0 END,
       CAST(se.roll_number AS UNSIGNED) ASC,
       u.name ASC
   LIMIT ? OFFSET ?;
   ```

---

### MC-05 & MC-06 — Student Search & Filters
1. **Objective**: Enable teachers to search students by name, roll number, or admission number, and filter by status.
2. **Security Constraint**: Search is strictly parameterized (`LIKE ?`) and constrained by `WHERE se.section_id IN (authorized_sections)`.
3. **Safe Pattern**: Escape `%` and `_` in user search query to prevent wildcard denial-of-service.

---

### MC-07 — Student Profile
1. **Objective**: Return permitted student profile.
2. **Authorization**:
   ```sql
   SELECT 1 FROM student_enrollments se
   INNER JOIN teacher_assignments ta ON ta.section_id = se.section_id AND ta.school_id = se.school_id
   WHERE se.school_id = ?
     AND se.student_id = ?
     AND ta.teacher_id = ?
     AND ta.is_active = 1
     AND se.status = 'ACTIVE'
   LIMIT 1;
   ```
   If 0 rows returned $\rightarrow$ return 403 `STUDENT_ACCESS_DENIED`.
3. **Data Protection**: Only return academic demographics, guardian contact, and emergency phone. Never return student login passwords or financial data.

---

### MC-08 — Student Academic Context
1. **Objective**: Return academic summary (grades, attendance, assessments).
2. **Implementation Strategy**:
   - Module 5 (Assessments) and Module 7 (Analytics) do not exist yet.
   - Use `adapters/academic-summary.adapter.js`.
   - Stub returns:
     ```javascript
     export async function getStudentAcademicSummary(schoolId, studentId) {
         return {
             status: "UNAVAILABLE",
             data: null,
             reason: "UPSTREAM_MODULE_NOT_IMPLEMENTED"
         };
     }
     ```
   - No fake performance data is invented.

---

### MC-09 — Subject Context
1. **Objective**: Retrieve subjects taught by the teacher in a class/section.
2. **Data Source**: `teacher_subject_assignments` joined with `subjects`.
3. **Query**:
   ```sql
   SELECT 
       sub.id AS subjectId,
       sub.name AS subjectName,
       sub.code AS subjectCode
   FROM teacher_subject_assignments tsa
   INNER JOIN subjects sub ON sub.id = tsa.subject_id AND sub.school_id = tsa.school_id
   WHERE tsa.school_id = ?
     AND tsa.teacher_id = ?
     AND tsa.section_id = ?
     AND tsa.is_active = 1
   ORDER BY sub.name ASC;
   ```

---

### MC-10 — Acceptance Testing Suite
1. **Scope**: Full automated test suite verifying positive path, edge cases, negative authorization, and data isolation.

---

## 8. Proposed Folder Structure & Components

```
src/modules/classes-students/
├── classes-students.routes.js        # Express router mounted under /api/v1/teacher
├── classes-students.controller.js    # Request handling & ApiResponse formatting
├── classes-students.service.js       # Business logic, roster assembly, authorization checks
├── classes-students.repository.js    # Parameterized SQL queries for classes, sections, students
├── classes-students.validator.js     # Zod validation schemas for all routes, queries, params
├── classes-students.middleware.js    # Specialized resource authorization middlewares
└── adapters/
    └── academic-summary.adapter.js   # Decoupled adapter contract for future Assessment/Analytics modules

test/classes-students/
├── classes-students.validator.test.js # Unit tests for query and param validators
├── classes-students.service.test.js   # Unit tests with repository mocks
└── classes-students.test.js           # End-to-end integration & authorization test suite
```

---

## 9. Step-by-Step Implementation Sequence

```
Step 1: Database Migration (002_students_and_enrollments.sql)
   ├── Create student_profiles table
   ├── Create student_enrollments table
   └── Create teacher_subject_assignments table

Step 2: Seed Data Extension
   └── Add student test accounts (users role: STUDENT), profiles, and enrollments to Pilot School seed

Step 3: Zod Validation Schemas (classes-students.validator.js)
   ├── classIdParamsSchema, sectionIdParamsSchema, studentIdParamsSchema
   ├── rosterQuerySchema (q, status, sortBy, sortOrder, page, limit)
   └── searchStudentsQuerySchema

Step 4: Repository Layer (classes-students.repository.js)
   ├── getAssignedClasses(schoolId, teacherId)
   ├── getClassOverview(schoolId, teacherId, classId)
   ├── getAssignedSectionsByClass(schoolId, teacherId, classId)
   ├── getSectionRoster(schoolId, sectionId, options)
   ├── getStudentProfile(schoolId, studentId)
   ├── getAssignedSubjects(schoolId, teacherId, sectionId)
   └── Authorization verification queries:
       ├── verifyTeacherClassAssignment(schoolId, teacherId, classId)
       ├── verifyTeacherSectionAssignment(schoolId, teacherId, sectionId)
       └── verifyTeacherStudentAccess(schoolId, teacherId, studentId)

Step 5: Decoupled Academic Summary Adapter (adapters/academic-summary.adapter.js)
   └── Implement graceful fallback stub for future Assessment/Analytics modules

Step 6: Service Layer (classes-students.service.js)
   ├── Orchestrate queries and enforce business rules
   ├── Validate active academic year context
   └── Handle pagination and stable sorting

Step 7: Controller Layer (classes-students.controller.js)
   └── Extract authenticated context (req.context.schoolId, req.user.teacherId) and return ApiResponse

Step 8: Router & Middleware Pipeline (classes-students.routes.js)
   ├── Mount routes with authenticate, tenantContext, authorizeRole(TEACHER)
   └── Mount in src/routes/v1/index.js under /teacher

Step 9: Automated Testing & Verification
   ├── Unit tests for validator and service
   ├── HTTP integration tests for all 6+ endpoints
   ├── Authorization tests: 401 unauth, 403 role denial, 403 unassigned section/student
   ├── Tenant isolation tests: client schoolId override rejection, cross-tenant 404
   └── Roster pagination and search tests

Step 10: Documentation & Ledger Update
   └── Mark Module 2 as COMPLETED in progress tracker after all tests pass
```

---

## 10. Testing Strategy

### 10.1 Test Categories & Scenarios

| Category | Test Scenario | Expected Outcome |
| :--- | :--- | :--- |
| **Authentication** | Request any endpoint without `Authorization` header | 401 `AUTH_TOKEN_MISSING` |
| **Role Authorization** | Request endpoint with `SCHOOL_ADMIN` or `STUDENT` token | 403 `ROLE_ACCESS_DENIED` |
| **Tenant Isolation** | Supply `?schoolId=999` or `x-school-id: 999` | 403 `CLIENT_TENANT_OVERRIDE` |
| **Cross-Tenant Access** | Request `studentId` or `sectionId` belonging to another school | 404 `RESOURCE_NOT_FOUND` |
| **Unassigned Class** | Teacher requests `classId` where they have 0 assigned sections | 403 `CLASS_ACCESS_DENIED` |
| **Unassigned Section** | Teacher requests `sectionId` they are not assigned to | 403 `SECTION_ASSIGNMENT_REQUIRED` |
| **Unassigned Student** | Teacher requests profile of student in another section | 403 `STUDENT_ACCESS_DENIED` |
| **Roster Accuracy** | Fetch roster of assigned section with 32 students | Returns 32 students, zero duplicate records |
| **Pagination** | Request roster with `page=1&limit=10` | Returns 10 items, `pagination.hasNextPage = true` |
| **Search Filter** | Query roster with `?q=Aarav` | Returns only matching students; case-insensitive |
| **Status Filter** | Query roster with `?status=INACTIVE` | Excludes active students; returns inactive only |
| **Empty State** | Query section with 0 enrolled students | Returns empty array `[]` with valid pagination (total: 0) |
| **Invalid Parameters**| Pass negative ID, string ID, or invalid sort key | 400 `VALIDATION_ERROR` |

---

## 11. Dependencies, Risks & Unresolved Decisions

### Dependencies on Other Modules:
1. **Module 0**: Strictly reuses authentication, tenant context, database pool, error handling, and response envelope.
2. **Module 5 (Assessment Management)**: Authoritative source for student exam grades and test submissions. (Pending; stubbed in Module 2).
3. **Module 7 (Learning Analytics & Mastery)**: Authoritative source for topic mastery and skill gaps. (Pending; stubbed in Module 2).
4. **Module 6 (Attendance & Calendar)**: Authoritative source for daily attendance percentage. (Pending; stubbed in Module 2).

### Open Decisions & Recommendations:
- **Enrollment Roll Number Uniqueness**: Should roll numbers be strictly unique per section?
  *Recommendation*: Enforce `UNIQUE KEY uq_section_roll (school_id, section_id, roll_number)` in `student_enrollments` when roll number is non-null.
- **Student Profile Creation**: When is `student_profiles` created?
  *Recommendation*: Automatically created when student accounts are created by school administrators.

---

## 12. Definition of Done (DoD)

Module 2 is complete when:
1. Migration `002_students_and_enrollments.sql` runs cleanly via `npm run migrate`.
2. Seed data enables deterministic local testing with pilot students and section enrollments.
3. All 6 primary endpoints (`/classes`, `/classes/:classId`, `/classes/:classId/sections`, `/sections/:sectionId/students`, `/students/:studentId`, `/students/:studentId/academic-summary`) return standard envelopes.
4. Authorization strictly prevents teachers from accessing unassigned classes, sections, or students.
5. All automated unit and integration tests pass with 0 regressions.
6. Documentation is updated to reflect verified live endpoints.
