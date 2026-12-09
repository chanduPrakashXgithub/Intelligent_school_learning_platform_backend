# Module 1 — Teacher Dashboard: Data Mapping & Ownership Matrix

> **Document Status**: Authoritative Data Specification  
> **Key Architectural Invariant**: Zero New Core Tables for Teacher Dashboard.

---

## 1. Data Ownership Matrix

| Dashboard Data Field | Authoritative Module | Underlying Database Tables | Relationship / Join Rule | Query Scope |
| :--- | :--- | :--- | :--- | :--- |
| **Teacher Identity** | User Management | `users` | Authenticated principal `users.id` | `school_id = ? AND id = ?` |
| **School & Timezone** | Institution Management | `schools` | `users.school_id = schools.id` | `schools.id = ?` |
| **Academic Year** | Institution Management | `academic_years` | `academic_years.school_id = schools.id` | `school_id = ? AND is_current = 1` |
| **Authorized Sections** | Teacher Assignment | `teacher_assignments`, `sections`, `classes` | Join `teacher_assignments` to `sections` and `classes` | `school_id = ? AND teacher_id = ? AND is_active = 1` |
| **Today's Classes** | Timetable Module | `timetable_entries` | Join to `sections`, `classes`, `subjects` | `school_id = ? AND teacher_id = ? AND day_of_week = ?` |
| **Completed Classes** | Live Classroom | `classroom_sessions` | Join to `timetable_entries` | `school_id = ? AND teacher_id = ? AND status = 'COMPLETED'` |
| **Draft Lessons** | Teaching Studio | `lessons`, `lesson_versions` | `lessons.id = lesson_versions.lesson_id` | `school_id = ? AND teacher_id = ? AND status = 'DRAFT'` |
| **Pending Grading** | Assessment Management | `student_assessment_attempts`, `assessments` | `assessments.teacher_id = ?` | `school_id = ? AND teacher_id = ? AND status = 'SUBMITTED'` |
| **Unread Alerts** | Notification Service | `notifications` | `notifications.user_id = users.id` | `school_id = ? AND user_id = ? AND is_read = 0` |

---

## 2. Upstream Module Integration Contracts

Because Modules 2, 3, 5, 6, and 8 have not yet been implemented, the dashboard accesses them through decoupled adapter interfaces.

### 2.1 Timetable Adapter Contract (`timetable.adapter.js`)
```typescript
interface TimetableAdapter {
  getDailySchedule(schoolId: string, teacherId: string, date: string): Promise<TimetableOccurrence[]>;
  getUpcomingSchedule(schoolId: string, teacherId: string, fromDate: string, days: number): Promise<TimetableOccurrence[]>;
  getTodayMetrics(schoolId: string, teacherId: string, date: string): Promise<{ todayClasses: number, upcomingClasses: number }>;
}
```

### 2.2 Teaching Studio Adapter Contract (`studio.adapter.js`)
```typescript
interface StudioAdapter {
  getLessonMetrics(schoolId: string, teacherId: string): Promise<{ draftLessons: number, publishedLessons: number }>;
  getRecentDrafts(schoolId: string, teacherId: string, limit: number): Promise<LessonSummary[]>;
}
```

### 2.3 Assessment Adapter Contract (`assessment.adapter.js`)
```typescript
interface AssessmentAdapter {
  getGradingMetrics(schoolId: string, teacherId: string): Promise<{ pendingGrading: number }>;
  getPendingGradingTasks(schoolId: string, teacherId: string, limit: number): Promise<TaskItem[]>;
}
```

### 2.4 Notification Adapter Contract (`notification.adapter.js`)
```typescript
interface NotificationAdapter {
  getUnreadCount(schoolId: string, userId: string): Promise<number>;
  getRecentAlerts(schoolId: string, userId: string, limit: number): Promise<NotificationItem[]>;
}
```

---

## 3. SQL Query Strategy for Implemented Master Data

### 3.1 Teacher Display & School Context
```sql
SELECT 
    u.id AS teacher_id,
    u.name AS teacher_name,
    u.email AS teacher_email,
    s.id AS school_id,
    s.name AS school_name,
    'Asia/Kolkata' AS school_timezone,
    ay.id AS academic_year_id,
    ay.name AS academic_year_name
FROM users u
INNER JOIN schools s 
    ON s.id = u.school_id
LEFT JOIN academic_years ay 
    ON ay.school_id = s.id 
   AND ay.is_current = 1
WHERE u.id = ? 
  AND u.school_id = ? 
  AND u.is_active = 1
LIMIT 1;
```

### 3.2 Authorized Teaching Sections Lookup
```sql
SELECT 
    ta.section_id,
    c.name AS class_name,
    sec.name AS section_name
FROM teacher_assignments ta
INNER JOIN sections sec 
    ON sec.id = ta.section_id 
   AND sec.school_id = ta.school_id
INNER JOIN classes c 
    ON c.id = sec.class_id 
   AND c.school_id = sec.school_id
WHERE ta.school_id = ?
  AND ta.teacher_id = ?
  AND ta.is_active = 1
  AND (ta.start_date IS NULL OR ta.start_date <= CURRENT_DATE)
  AND (ta.end_date IS NULL OR ta.end_date >= CURRENT_DATE);
```
