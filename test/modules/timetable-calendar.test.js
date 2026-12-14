import assert from "node:assert/strict";
import test from "node:test";

import { executeMutation } from "../../src/core/database/query.js";
import { getSchoolDate } from "../../src/core/utils/date-timezone.js";
import {
    createSchoolSandbox,
    loginViaApi,
    requestJson,
    shutdownDb,
    startTestServer
} from "./_helpers.js";

test("Module 03 Timetable, Calendar & Dashboard Schedule Integration", async (t) => {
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
    sandbox = await createSchoolSandbox("m03");

    const todayIso = getSchoolDate("Asia/Kolkata");
    const todayDate = new Date(`${todayIso}T00:00:00Z`);
    const dayOfWeek = todayDate.getUTCDay() === 0 ? 7 : todayDate.getUTCDay();
    const tomorrowDate = new Date(todayDate.getTime() + 86_400_000).toISOString().slice(0, 10);
    const tomorrowDow = (dayOfWeek % 7) + 1;
    const monthStr = todayIso.slice(0, 7);

    // 1. Recurring timetable entries for teacher1 (today + tomorrow) and teacher2 (tomorrow, unrelated section2)
    const entry1Res = await executeMutation(
        `INSERT INTO timetable_entries (
            school_id, academic_year_id, section_id, subject_id, teacher_id,
            day_of_week, period_number, start_time, end_time, room_name, effective_from, effective_to, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, 1, '09:00:00', '09:45:00', 'Room 101', '2026-06-01', '2027-05-31', 1)`,
        [sandbox.schoolId, sandbox.academicYearId, sandbox.section1Id, sandbox.subject1Id, sandbox.teacher1.id, dayOfWeek]
    );
    const entry1Id = String(entry1Res.insertId);

    const entry2Res = await executeMutation(
        `INSERT INTO timetable_entries (
            school_id, academic_year_id, section_id, subject_id, teacher_id,
            day_of_week, period_number, start_time, end_time, room_name, effective_from, effective_to, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, 2, '10:00:00', '10:45:00', 'Room 102', '2026-06-01', '2027-05-31', 1)`,
        [sandbox.schoolId, sandbox.academicYearId, sandbox.section1Id, sandbox.subject1Id, sandbox.teacher1.id, tomorrowDow]
    );
    const entry2Id = String(entry2Res.insertId);

    await executeMutation(
        `INSERT INTO timetable_entries (
            school_id, academic_year_id, section_id, subject_id, teacher_id,
            day_of_week, period_number, start_time, end_time, room_name, effective_from, effective_to, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, 2, '10:00:00', '10:45:00', 'Lab 2', '2026-06-01', '2027-05-31', 1)`,
        [sandbox.schoolId, sandbox.academicYearId, sandbox.section2Id, sandbox.subject2Id, sandbox.teacher2.id, dayOfWeek]
    );

    // 2. Room-changed exception on today's entry AND a holiday closure on tomorrow's date + room-changed on tomorrow to test holiday precedence!
    await executeMutation(
        `INSERT INTO timetable_exceptions (
            school_id, timetable_entry_id, exception_date, exception_type, revised_room_name, reason
         ) VALUES (?, ?, ?, 'ROOM_CHANGED', 'Room 202', 'Projector upgrade')`,
        [sandbox.schoolId, entry1Id, todayIso]
    );
    await executeMutation(
        `INSERT INTO timetable_exceptions (
            school_id, timetable_entry_id, exception_date, exception_type, revised_room_name, reason
         ) VALUES (?, ?, ?, 'ROOM_CHANGED', 'Room 999', 'Stale room change before holiday')`,
        [sandbox.schoolId, entry2Id, tomorrowDate]
    );

    // 3. Calendar events: SCHOOL_WIDE HOLIDAY tomorrow, SECTION EVENT for section1 today, SECTION EVENT for section2 (must not leak to teacher1)
    const holidayEventRes = await executeMutation(
        `INSERT INTO calendar_events (
            school_id, academic_year_id, title, description, event_type, start_date, end_date, scope, is_published
         ) VALUES (?, ?, 'Founders Day Holiday', 'Campus closed', 'HOLIDAY', ?, ?, 'SCHOOL_WIDE', 1)`,
        [sandbox.schoolId, sandbox.academicYearId, tomorrowDate, tomorrowDate]
    );
    const holidayEventId = String(holidayEventRes.insertId);

    const sec1EventRes = await executeMutation(
        `INSERT INTO calendar_events (
            school_id, academic_year_id, title, description, event_type, start_date, end_date, scope, class_id, section_id, is_published
         ) VALUES (?, ?, 'Section 1 Math Olympiad Prep', 'Bring geometry kit', 'EVENT', ?, ?, 'SECTION', ?, ?, 1)`,
        [sandbox.schoolId, sandbox.academicYearId, todayIso, todayIso, sandbox.classId, sandbox.section1Id]
    );
    const sec1EventId = String(sec1EventRes.insertId);

    const sec2EventRes = await executeMutation(
        `INSERT INTO calendar_events (
            school_id, academic_year_id, title, description, event_type, start_date, end_date, scope, class_id, section_id, is_published
         ) VALUES (?, ?, 'Section 2 Private Event', 'Secret', 'EVENT', ?, ?, 'SECTION', ?, ?, 1)`,
        [sandbox.schoolId, sandbox.academicYearId, todayIso, todayIso, sandbox.classId, sandbox.section2Id]
    );
    const sec2EventId = String(sec2EventRes.insertId);

    const teacher1Token = await loginViaApi(server.baseUrl, {
        schoolCode: sandbox.schoolCode,
        email: sandbox.teacher1.email
    });

    await t.test("TC-01..TC-06 timetable day/week/month views, filters, and holiday suspension precedence", async () => {
        const dayRes = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/timetable/day?date=${todayIso}`,
            { token: teacher1Token }
        );
        assert.equal(dayRes.status, 200);
        const todaySlots = dayRes.json.data.occurrences;
        assert.equal(todaySlots.length, 1);
        assert.equal(todaySlots[0].scheduleId, entry1Id);
        assert.equal(todaySlots[0].room, "Room 202");
        assert.equal(todaySlots[0].scheduleStatus, "ROOM_CHANGED");

        // Tomorrow has BOTH a ROOM_CHANGED exception AND a SCHOOL_WIDE HOLIDAY — holiday closure must suspend the slot!
        const tmrRes = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/timetable/day?date=${tomorrowDate}`,
            { token: teacher1Token }
        );
        assert.equal(tmrRes.status, 200);
        const tmrSlot = tmrRes.json.data.occurrences.find((s) => s.scheduleId === entry2Id);
        assert.ok(tmrSlot);
        assert.equal(tmrSlot.scheduleStatus, "HOLIDAY_CLOSURE");
        assert.equal(tmrSlot.isActive, false);

        const weekRes = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/timetable/week?date=${todayIso}`,
            { token: teacher1Token }
        );
        assert.equal(weekRes.status, 200);
        assert.ok(Array.isArray(weekRes.json.data.days));

        const monthRes = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/timetable/month?month=${monthStr}`,
            { token: teacher1Token }
        );
        assert.equal(monthRes.status, 200);
        assert.ok(monthRes.json.data.calendarEvents.some((e) => e.eventId === holidayEventId));
        assert.ok(monthRes.json.data.calendarEvents.some((e) => e.eventId === sec1EventId));
        assert.ok(!monthRes.json.data.calendarEvents.some((e) => e.eventId === sec2EventId));

        const filtersRes = await requestJson(server.baseUrl, "/api/v1/teacher/timetable/filters", {
            token: teacher1Token
        });
        assert.equal(filtersRes.status, 200);
        assert.ok(filtersRes.json.data.sections.some((s) => s.sectionId === sandbox.section1Id));
        assert.ok(filtersRes.json.data.subjects.some((s) => s.subjectId === sandbox.subject1Id));
    });

    await t.test("TC-07..TC-10 exceptions filter, occurrence detail, calendar event scope isolation", async () => {
        const excRes = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/timetable/exceptions?sectionId=${sandbox.section1Id}&academicYearId=${sandbox.academicYearId}`,
            { token: teacher1Token }
        );
        assert.equal(excRes.status, 200);
        assert.equal(excRes.json.data.exceptions.length, 2);

        const occRes = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/timetable/occurrences/${entry1Id}_${todayIso}`,
            { token: teacher1Token }
        );
        assert.equal(occRes.status, 200);
        assert.equal(occRes.json.data.scheduleId, entry1Id);

        const evtOk = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/calendar/events/${sec1EventId}`,
            { token: teacher1Token }
        );
        assert.equal(evtOk.status, 200);

        const evtForbidden = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/calendar/events/${sec2EventId}`,
            { token: teacher1Token }
        );
        assert.equal(evtForbidden.status, 403);
    });

    await t.test("Dashboard summary, today, and upcoming consume live timetable data", async () => {
        const summary = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/dashboard/summary?date=${todayIso}`,
            { token: teacher1Token }
        );
        assert.equal(summary.status, 200);
        assert.equal(summary.json.data.summary.todayClasses, 1);

        const todayDash = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/dashboard/today?date=${todayIso}`,
            { token: teacher1Token }
        );
        assert.equal(todayDash.status, 200);
        assert.equal(todayDash.json.data.classes.length, 1);
        assert.equal(todayDash.json.data.classes[0].subject, "Mathematics");

        const upcomingDash = await requestJson(
            server.baseUrl,
            `/api/v1/teacher/dashboard/upcoming?fromDate=${todayIso}&days=7`,
            { token: teacher1Token }
        );
        assert.equal(upcomingDash.status, 200);
        assert.ok(Array.isArray(upcomingDash.json.data.classes));
    });
});
