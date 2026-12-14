import assert from "node:assert/strict";
import test from "node:test";

import { executeMutation, executeQuery } from "../../src/core/database/query.js";
import { closeDatabasePool } from "../../src/core/database/pool.js";
import {
    getTeacherProfileAndSchool,
    getActiveAcademicYear,
    getTeacherAssignedSections
} from "../../src/modules/teacher/repositories/teacher-dashboard.repository.js";

test("Teacher Dashboard MySQL Repository Integration Suite", async (t) => {
    let tempSchoolId = null;
    let tempTeacherId = null;
    const tempEmail = `repo.test.${process.pid}.${Date.now()}@test.example`;
    const tempSchoolCode = `REPOSCH_${process.pid}_${Date.now()}`;

    await t.test("fetches live pilot teacher with schools.timezone and YYYY-MM-DD academic dates", async () => {
        const profile = await getTeacherProfileAndSchool("1", "3");
        assert.ok(profile);
        assert.equal(String(profile.teacherId), "3");
        assert.equal(String(profile.schoolId), "1");
        assert.equal(profile.schoolTimezone, "Asia/Kolkata");

        const year = await getActiveAcademicYear("1");
        assert.ok(year);
        assert.equal(year.academicYearName, "2026-2027");
        assert.equal(year.startDate, "2026-06-01");
        assert.equal(year.endDate, "2027-05-31");
    });

    await t.test("rejects cross-school lookup and non-teacher users cleanly at SQL level", async () => {
        const crossSchoolProfile = await getTeacherProfileAndSchool("3", "3");
        assert.equal(crossSchoolProfile, null);

        const adminAsTeacher = await getTeacherProfileAndSchool("1", "1");
        assert.equal(adminAsTeacher, null);

        const crossSchoolSections = await getTeacherAssignedSections(
            "3",
            "3",
            "1",
            "2026-12-09"
        );
        assert.deepEqual(crossSchoolSections, []);
    });

    await t.test("respects assignment active/date windows and non-IST school timezones in MySQL", async () => {
        const schoolInsert = await executeMutation(
            `INSERT INTO schools (name, code, timezone, is_active)
             VALUES (?, ?, ?, 1)`,
            ["Repo Test NY School", tempSchoolCode, "America/New_York"]
        );
        tempSchoolId = String(schoolInsert.insertId);

        const yearInsert = await executeMutation(
            `INSERT INTO academic_years (school_id, name, start_date, end_date, is_current)
             VALUES (?, '2026-2027', '2026-06-01', '2027-05-31', 1)`,
            [tempSchoolId]
        );
        const tempYearId = String(yearInsert.insertId);

        const classInsert = await executeMutation(
            `INSERT INTO classes (school_id, name, display_order)
             VALUES (?, 'Grade 5', 5)`,
            [tempSchoolId]
        );
        const tempClassId = String(classInsert.insertId);

        const secActive = await executeMutation(
            `INSERT INTO sections (school_id, class_id, academic_year_id, name)
             VALUES (?, ?, ?, 'A'), (?, ?, ?, 'B'), (?, ?, ?, 'C')`,
            [tempSchoolId, tempClassId, tempYearId, tempSchoolId, tempClassId, tempYearId, tempSchoolId, tempClassId, tempYearId]
        );
        const sections = await executeQuery(
            `SELECT id, name FROM sections WHERE school_id = ? ORDER BY name ASC`,
            [tempSchoolId]
        );
        assert.ok(secActive.affectedRows === 3);

        const teacherInsert = await executeMutation(
            `INSERT INTO users (school_id, name, email, password_hash, role, is_active)
             VALUES (?, 'Temp Repo Teacher', ?, 'not-used-in-repo-test', 'TEACHER', 1)`,
            [tempSchoolId, tempEmail]
        );
        tempTeacherId = String(teacherInsert.insertId);

        // Unassigned -> []
        const emptySections = await getTeacherAssignedSections(
            tempSchoolId,
            tempTeacherId,
            tempYearId,
            "2026-12-09"
        );
        assert.deepEqual(emptySections, []);

        // Verify stored non-IST timezone
        const profile = await getTeacherProfileAndSchool(tempSchoolId, tempTeacherId);
        assert.equal(profile.schoolTimezone, "America/New_York");

        // Insert 3 assignments: (A) active bounded window, (B) expired end_date, (C) is_active=0
        await executeMutation(
            `INSERT INTO teacher_assignments (school_id, teacher_id, section_id, is_active, start_date, end_date)
             VALUES
               (?, ?, ?, 1, '2026-12-01', '2026-12-31'),
               (?, ?, ?, 1, '2026-11-01', '2026-11-30'),
               (?, ?, ?, 0, '2026-12-01', '2026-12-31')`,
            [
                tempSchoolId, tempTeacherId, sections[0].id,
                tempSchoolId, tempTeacherId, sections[1].id,
                tempSchoolId, tempTeacherId, sections[2].id
            ]
        );

        const activeOnDec09 = await getTeacherAssignedSections(
            tempSchoolId,
            tempTeacherId,
            tempYearId,
            "2026-12-09"
        );
        assert.equal(activeOnDec09.length, 1);
        assert.equal(activeOnDec09[0].sectionName, "A");
        assert.equal(activeOnDec09[0].assignmentStartDate, "2026-12-01");
        assert.equal(activeOnDec09[0].assignmentEndDate, "2026-12-31");

        // Expired after 2026-12-31
        const activeOnJan05 = await getTeacherAssignedSections(
            tempSchoolId,
            tempTeacherId,
            tempYearId,
            "2027-01-05"
        );
        assert.deepEqual(activeOnJan05, []);
    });

    t.after(async () => {
        if (tempSchoolId) {
            await executeMutation("DELETE FROM teacher_assignments WHERE school_id = ?", [tempSchoolId]);
            await executeMutation("DELETE FROM sections WHERE school_id = ?", [tempSchoolId]);
            await executeMutation("DELETE FROM classes WHERE school_id = ?", [tempSchoolId]);
            await executeMutation("DELETE FROM academic_years WHERE school_id = ?", [tempSchoolId]);
            await executeMutation("DELETE FROM users WHERE school_id = ?", [tempSchoolId]);
            await executeMutation("DELETE FROM schools WHERE id = ?", [tempSchoolId]);
        }
        await closeDatabasePool();
    });
});
