import assert from "node:assert/strict";
import test from "node:test";

import { executeMutation } from "../../src/core/database/query.js";
import { getIsoWeekday, getSchoolDate } from "../../src/core/utils/date-timezone.js";
import { createStudentDashboardService } from "../../src/modules/student/services/student-dashboard.service.js";
import {
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "../modules/_helpers.js";

test("Student Timetable, Notifications, Announcements & Dashboard Aggregation Suite", async (t) => {
    let server = null;
    let sandbox = null;

    t.after(async () => {
        try {
            if (server) await server.close();
        } finally {
            try {
                if (sandbox) await sandbox.cleanup();
            } finally {
                await shutdownDb();
            }
        }
    });

    server = await startTestServer();
    sandbox = await createSchoolSandbox("se-tt-notif");

    const teacher1Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher1.email
    });
    const adminToken = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.admin.email
    });
    const student1Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student1.email
    });
    const student2Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student2.email
    });
    const student3Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.student3.email
    });

    const todayIso = getSchoolDate("Asia/Kolkata");
    const todayDow = getIsoWeekday(todayIso);
    const tomorrowDow = todayDow === 7 ? 1 : todayDow + 1;

    // Seed timetable entries for section1 and section2
    const s1EntryRes = await executeMutation(
        `INSERT INTO timetable_entries (
            school_id, academic_year_id, section_id, subject_id, teacher_id,
            day_of_week, period_number, start_time, end_time, room_name, effective_from, effective_to, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, 1, '09:00:00', '09:45:00', 'Room 101', '2026-06-01', '2027-05-31', 1)`,
        [sandbox.schoolId, sandbox.academicYearId, sandbox.section1Id, sandbox.subject1Id, sandbox.teacher1.id, todayDow]
    );
    const s1EntryId = String(s1EntryRes.insertId);

    const s1NextRes = await executeMutation(
        `INSERT INTO timetable_entries (
            school_id, academic_year_id, section_id, subject_id, teacher_id,
            day_of_week, period_number, start_time, end_time, room_name, effective_from, effective_to, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, 2, '10:00:00', '10:45:00', 'Room 102', '2026-06-01', '2027-05-31', 1)`,
        [sandbox.schoolId, sandbox.academicYearId, sandbox.section1Id, sandbox.subject1Id, sandbox.teacher1.id, tomorrowDow]
    );
    const s1NextId = String(s1NextRes.insertId);

    const s2EntryRes = await executeMutation(
        `INSERT INTO timetable_entries (
            school_id, academic_year_id, section_id, subject_id, teacher_id,
            day_of_week, period_number, start_time, end_time, room_name, effective_from, effective_to, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, 1, '09:00:00', '09:45:00', 'Lab 201', '2026-06-01', '2027-05-31', 1)`,
        [sandbox.schoolId, sandbox.academicYearId, sandbox.section2Id, sandbox.subject2Id, sandbox.teacher2.id, todayDow]
    );
    const s2EntryId = String(s2EntryRes.insertId);

    // Room change exception on today's section1 slot
    await executeMutation(
        `INSERT INTO timetable_exceptions (
            school_id, timetable_entry_id, exception_date, exception_type, revised_room_name, reason
         ) VALUES (?, ?, ?, 'ROOM_CHANGED', 'Room 109', 'Projector maintenance')`,
        [sandbox.schoolId, s1EntryId, todayIso]
    );

    // Seed TEACHER-only calendar event and SECTION-1 calendar event
    const teacherEvRes = await executeMutation(
        `INSERT INTO calendar_events (
            school_id, academic_year_id, title, event_type, start_date, end_date, scope, teacher_id, is_published
         ) VALUES (?, ?, 'Faculty Review Private', 'EVENT', ?, ?, 'TEACHER', ?, 1)`,
        [sandbox.schoolId, sandbox.academicYearId, todayIso, todayIso, sandbox.teacher1.id]
    );
    const teacherEventId = String(teacherEvRes.insertId);

    const secEvRes = await executeMutation(
        `INSERT INTO calendar_events (
            school_id, academic_year_id, title, event_type, start_date, end_date, scope, section_id, is_published
         ) VALUES (?, ?, 'Math Olympiad Briefing', 'EVENT', ?, ?, 'SECTION', ?, 1)`,
        [sandbox.schoolId, sandbox.academicYearId, todayIso, todayIso, sandbox.section1Id]
    );
    const secEventId = String(secEvRes.insertId);

    await t.test("Student timetable day/week/month, exceptions, and strict section/event isolation", async () => {
        const dayRes = await requestJson(server.baseUrl, `/api/v1/student/timetable/day?date=${todayIso}`, {
            token: student1Token
        });
        assert.equal(dayRes.status, 200);
        assert.equal(dayRes.json.data.occurrences.length, 1);
        assert.equal(dayRes.json.data.occurrences[0].scheduleStatus, "ROOM_CHANGED");
        assert.equal(dayRes.json.data.occurrences[0].room, "Room 109");
        assert.ok(dayRes.json.data.calendarEvents.some((ev) => ev.eventId === secEventId));
        assert.equal(dayRes.json.data.calendarEvents.some((ev) => ev.eventId === teacherEventId), false);

        // Client cannot filter by another sectionId
        const badFilter = await requestJson(
            server.baseUrl,
            `/api/v1/student/timetable/day?sectionId=${sandbox.section2Id}`,
            { token: student1Token }
        );
        assert.equal(badFilter.status, 400);

        const weekRes = await requestJson(server.baseUrl, `/api/v1/student/timetable/week?date=${todayIso}`, {
            token: student1Token
        });
        assert.equal(weekRes.status, 200);
        assert.equal(weekRes.json.data.days.length, 7);

        const monthRes = await requestJson(
            server.baseUrl,
            `/api/v1/student/timetable/month?year=${todayIso.slice(0, 4)}&month=${todayIso.slice(5, 7)}`,
            { token: student1Token }
        );
        assert.equal(monthRes.status, 200);
        assert.ok(monthRes.json.data.days.length >= 28);

        // Occurrence detail works for own section, returns 403 for section2
        const ownOcc = await requestJson(
            server.baseUrl,
            `/api/v1/student/timetable/occurrences/${s1EntryId}_${todayIso}`,
            { token: student1Token }
        );
        assert.equal(ownOcc.status, 200);
        assert.equal(ownOcc.json.data.room, "Room 109");

        const otherOcc = await requestJson(
            server.baseUrl,
            `/api/v1/student/timetable/occurrences/${s2EntryId}_${todayIso}`,
            { token: student1Token }
        );
        assert.equal(otherOcc.status, 403);

        // Calendar event detail: section1 event allowed for student1, denied for student3; teacher event denied for all students
        const evOk = await requestJson(server.baseUrl, `/api/v1/student/timetable/events/${secEventId}`, { token: student1Token });
        assert.equal(evOk.status, 200);

        const evOtherSec = await requestJson(server.baseUrl, `/api/v1/student/timetable/events/${secEventId}`, { token: student3Token });
        assert.equal(evOtherSec.status, 403);

        const evTeacher = await requestJson(server.baseUrl, `/api/v1/student/timetable/events/${teacherEventId}`, { token: student1Token });
        assert.equal(evTeacher.status, 403);

        // Verify next-day entry exists cleanly
        assert.ok(s1NextId);
    });

    await t.test("Student notifications, announcements, acknowledgment, and IDOR checks", async () => {
        // Admin creates SCHOOL_WIDE, TEACHERS, and SECTION-1 announcements (dispatches notifications too)
        const annSchool = await requestJson(server.baseUrl, "/api/v1/admin/announcements", {
            method: "POST",
            token: adminToken,
            body: {
                title: "Annual Science Fair",
                body: "Projects due next Monday.",
                priority: "HIGH",
                audienceScope: "SCHOOL_WIDE",
                requiresAcknowledgment: true
            }
        });
        assert.equal(annSchool.status, 201);
        const schoolAnnId = annSchool.json.data.id;

        const annTeachers = await requestJson(server.baseUrl, "/api/v1/admin/announcements", {
            method: "POST",
            token: adminToken,
            body: {
                title: "Staff Appraisal Meeting",
                body: "Teachers only.",
                priority: "NORMAL",
                audienceScope: "TEACHERS",
                requiresAcknowledgment: false
            }
        });
        assert.equal(annTeachers.status, 201);
        const teacherAnnId = annTeachers.json.data.id;

        const annSec1 = await requestJson(server.baseUrl, "/api/v1/admin/announcements", {
            method: "POST",
            token: adminToken,
            body: {
                title: "Section A Lab Change",
                body: "Bring lab notebooks.",
                priority: "NORMAL",
                audienceScope: "SECTION",
                sectionId: sandbox.section1Id,
                requiresAcknowledgment: false
            }
        });
        assert.equal(annSec1.status, 201);
        const sec1AnnId = annSec1.json.data.id;

        // Student 1 sees SCHOOL_WIDE and SECTION-1, never TEACHERS
        const listAnn1 = await requestJson(server.baseUrl, "/api/v1/student/announcements", { token: student1Token });
        assert.equal(listAnn1.status, 200);
        const ids1 = listAnn1.json.data.items.map((a) => a.id);
        assert.ok(ids1.includes(schoolAnnId));
        assert.ok(ids1.includes(sec1AnnId));
        assert.equal(ids1.includes(teacherAnnId), false);

        // Student 3 (section 2) cannot read section 1 announcement or teachers announcement
        const s3Sec1 = await requestJson(server.baseUrl, `/api/v1/student/announcements/${sec1AnnId}`, { token: student3Token });
        assert.equal(s3Sec1.status, 404);
        const s1TeacherAnn = await requestJson(server.baseUrl, `/api/v1/student/announcements/${teacherAnnId}`, { token: student1Token });
        assert.equal(s1TeacherAnn.status, 404);

        const ackRes = await requestJson(server.baseUrl, `/api/v1/student/announcements/${schoolAnnId}/acknowledge`, {
            method: "POST",
            token: student1Token,
            body: {}
        });
        assert.equal(ackRes.status, 200);
        assert.equal(ackRes.json.data.isAcknowledged, true);

        // Notifications inbox & IDOR check
        const notifList = await requestJson(server.baseUrl, "/api/v1/student/notifications", { token: student1Token });
        assert.equal(notifList.status, 200);
        assert.ok(notifList.json.data.items.length >= 1);
        const s1NotifId = notifList.json.data.items[0].id;

        const unreadBefore = await requestJson(server.baseUrl, "/api/v1/student/notifications/unread-count", { token: student1Token });
        assert.equal(unreadBefore.status, 200);
        assert.ok(unreadBefore.json.data.unreadCount >= 1);

        // Student 2 cannot read or mark Student 1's notification
        const s2IdorRead = await requestJson(server.baseUrl, `/api/v1/student/notifications/${s1NotifId}`, { token: student2Token });
        assert.equal(s2IdorRead.status, 404);
        const s2IdorMark = await requestJson(server.baseUrl, `/api/v1/student/notifications/${s1NotifId}/read`, {
            method: "POST",
            token: student2Token,
            body: {}
        });
        assert.equal(s2IdorMark.status, 404);

        const markOne = await requestJson(server.baseUrl, `/api/v1/student/notifications/${s1NotifId}/read`, {
            method: "POST",
            token: student1Token,
            body: {}
        });
        assert.equal(markOne.status, 200);
        assert.equal(markOne.json.data.isRead, true);

        const markAll = await requestJson(server.baseUrl, "/api/v1/student/notifications/read-all", {
            method: "POST",
            token: student1Token,
            body: {}
        });
        assert.equal(markAll.status, 200);
        assert.equal(markAll.json.data.unreadCount, 0);

        // Notification preferences
        const prefRes = await requestJson(server.baseUrl, "/api/v1/student/notification-preferences", { token: student1Token });
        assert.equal(prefRes.status, 200);
        const disableSystem = await requestJson(server.baseUrl, "/api/v1/student/notification-preferences", {
            method: "PATCH",
            token: student1Token,
            body: { categories: { SYSTEM: false } }
        });
        assert.equal(disableSystem.status, 422);
    });

    await t.test("Student Dashboard live aggregation and partial source failure resilience", async () => {
        const dashRes = await requestJson(server.baseUrl, `/api/v1/student/dashboard?date=${todayIso}`, {
            token: student1Token
        });
        assert.equal(dashRes.status, 200);
        const dash = dashRes.json.data;
        assert.equal(dash.accessStatus, "ACTIVE_ENROLLMENT");
        assert.ok(Array.isArray(dash.enrolledSubjects));
        assert.equal(dash.todayClasses.length, 1);
        assert.equal(dash.sources.timetable, "AVAILABLE");
        assert.equal(dash.sources.learning, "AVAILABLE");
        assert.equal(dash.sources.assessments, "AVAILABLE");
        assert.equal(dash.sources.liveClassroom, "AVAILABLE");
        assert.equal(dash.sources.notifications, "AVAILABLE");
        assert.equal(dash.sources.progress, "AVAILABLE");
        assert.equal(dash.progressSummary.officialAttendance.status, "UNAVAILABLE");
        assert.equal(dash.progressSummary.officialAttendance.reason, "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE");

        // Partial adapter failure isolation unit check
        const resilientService = createStudentDashboardService({
            contextService: {
                async getStudentContext() {
                    return {
                        student: { userId: "42", name: "Test Student", preferredName: null, admissionNumber: "ADM-1" },
                        school: { schoolId: "1", timezone: "Asia/Kolkata" },
                        activeEnrollment: { enrollmentId: "1", classId: "1", sectionId: "1", academicYearId: "1" },
                        accessStatus: "ACTIVE_ENROLLMENT"
                    };
                }
            },
            adapters: {
                getTodaySchedule: async () => [{ scheduleId: "1" }],
                getUpcomingSchedule: async () => [],
                getContinueLearning: async () => { throw new Error("Learning DB down"); },
                getEnrolledSubjects: async () => { throw new Error("Subjects DB down"); },
                getAssessments: async () => ({ items: [] }),
                getLiveSessions: async () => ({ sessions: [] }),
                getNotifications: async () => ({ items: [], unreadCount: 0 }),
                getProgressOverview: async () => { throw new Error("Analytics timeout"); }
            }
        });

        const partial = await resilientService.getDashboard({ schoolId: "1", studentId: "42", query: { date: todayIso } });
        assert.equal(partial.sources.timetable, "AVAILABLE");
        assert.equal(partial.sources.learning, "UNAVAILABLE");
        assert.equal(partial.sources.progress, "UNAVAILABLE");
        assert.deepEqual(partial.enrolledSubjects, []);
        assert.equal(partial.continueLearning, null);
        assert.equal(partial.progressSummary.releasedAssessmentsAverage, null);
        assert.equal(partial.progressSummary.completedLessonsCount, null);
        assert.equal(partial.todayClasses.length, 1);
    });
});
