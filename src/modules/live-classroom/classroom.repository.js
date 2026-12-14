import crypto from "node:crypto";
import { executeMutation, executeQuery } from "../../core/database/query.js";
import { toMysqlDatetime3 } from "../../core/utils/date-timezone.js";

function parseJson(val, fallback = null) {
    if (val === null || val === undefined) return fallback;
    if (typeof val === "object") return val;
    try {
        return JSON.parse(val);
    } catch {
        return fallback;
    }
}

export const createLiveClassroomRepository = (query = executeQuery, mutate = executeMutation) => ({
    async findSessionInSchool(schoolId, sessionId, connection = null, forUpdate = false) {
        const rows = await query(
            `SELECT
                cs.*,
                c.name AS className,
                sec.name AS sectionName,
                sub.name AS subjectName,
                u.name AS teacherName
             FROM classroom_sessions cs
             INNER JOIN classes c ON c.id = cs.class_id AND c.school_id = cs.school_id
             INNER JOIN sections sec ON sec.id = cs.section_id AND sec.school_id = cs.school_id
             INNER JOIN subjects sub ON sub.id = cs.subject_id AND sub.school_id = cs.school_id
             INNER JOIN users u ON u.id = cs.teacher_id AND u.school_id = cs.school_id
             WHERE cs.school_id = ? AND cs.id = ?
             LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
            [String(schoolId), String(sessionId)],
            connection ?? undefined
        );
        return rows[0] ?? null;
    },

    async getSessionState(schoolId, sessionId, connection = null, forUpdate = false) {
        const rows = await query(
            `SELECT * FROM classroom_session_state WHERE school_id = ? AND session_id = ? LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
            [String(schoolId), String(sessionId)],
            connection ?? undefined
        );
        if (rows.length === 0) return null;
        return {
            ...rows[0],
            state_payload: parseJson(rows[0].state_payload, {})
        };
    },

    async createSession({
        schoolId,
        academicYearId,
        classId,
        sectionId,
        subjectId,
        teacherId,
        lessonId = null,
        lessonVersionId = null,
        lessonScheduleId = null,
        timetableOccurrenceId = null,
        sessionTitle,
        waitingRoomEnabled = false,
        scheduledStartAt = null,
        timezone = "Asia/Kolkata",
        createdBy,
        initialPointer = {}
    }, connection) {
        const publicId = crypto.randomUUID();
        const res = await mutate(
            `INSERT INTO classroom_sessions (
                public_id, school_id, academic_year_id, class_id, section_id, subject_id,
                teacher_id, lesson_id, lesson_version_id, lesson_schedule_id, timetable_occurrence_id,
                session_title, session_status, waiting_room_enabled, scheduled_start_at, timezone,
                control_revision, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CREATED', ?, ?, ?, 0, ?)`,
            [
                publicId, String(schoolId), String(academicYearId), String(classId), String(sectionId),
                String(subjectId), String(teacherId), lessonId ? String(lessonId) : null,
                lessonVersionId ? String(lessonVersionId) : null, lessonScheduleId ? String(lessonScheduleId) : null,
                timetableOccurrenceId ?? null, sessionTitle, waitingRoomEnabled ? 1 : 0,
                scheduledStartAt ? toMysqlDatetime3(scheduledStartAt) : null, timezone, String(createdBy)
            ],
            connection
        );
        const sessionId = String(res.insertId);

        await mutate(
            `INSERT INTO classroom_session_state (
                school_id, session_id, presentation_status, current_stage_id, current_block_id, current_slide_id,
                state_revision, last_sequence_number, state_payload
            ) VALUES (?, ?, 'IDLE', ?, ?, ?, 0, 0, ?)`,
            [
                String(schoolId), sessionId,
                initialPointer.stageId ?? null, initialPointer.blockId ?? null, initialPointer.slideId ?? null,
                JSON.stringify({ initialized: true })
            ],
            connection
        );

        await mutate(
            `INSERT INTO classroom_session_participants (
                public_id, school_id, session_id, user_id, participant_role, participant_status, connection_status, first_joined_at, last_joined_at, last_seen_at
            ) VALUES (?, ?, ?, ?, 'TEACHER', 'JOINED', 'CONNECTED', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
            [crypto.randomUUID(), String(schoolId), sessionId, String(teacherId)],
            connection
        );

        return { id: sessionId, publicId };
    },

    async appendEvent({ schoolId, sessionId, sequenceNumber, eventType, actorUserId = null, payload = {} }, connection) {
        const eventId = crypto.randomUUID();
        await mutate(
            `INSERT INTO classroom_session_events (
                school_id, session_id, event_id, sequence_number, event_type, event_version, actor_user_id, payload
            ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
            [String(schoolId), String(sessionId), eventId, Number(sequenceNumber), eventType, actorUserId ? String(actorUserId) : null, JSON.stringify(payload ?? {})],
            connection
        );
        return eventId;
    },

    async appendAudit({ schoolId, sessionId, actorUserId = null, actionType, targetType = null, targetId = null, actionPayload = {} }, connection = null) {
        await mutate(
            `INSERT INTO classroom_session_audit_logs (
                school_id, session_id, actor_user_id, action_type, target_type, target_id, action_payload
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [String(schoolId), String(sessionId), actorUserId ? String(actorUserId) : null, actionType, targetType, targetId ? String(targetId) : null, JSON.stringify(actionPayload ?? {})],
            connection ?? undefined
        );
    },

    async findParticipant(schoolId, sessionId, userId, connection = null) {
        const rows = await query(
            `SELECT * FROM classroom_session_participants WHERE school_id = ? AND session_id = ? AND user_id = ? LIMIT 1`,
            [String(schoolId), String(sessionId), String(userId)],
            connection ?? undefined
        );
        return rows[0] ?? null;
    },

    async listParticipants(schoolId, sessionId) {
        return query(
            `SELECT
                p.id AS participantId,
                p.public_id AS publicId,
                p.user_id AS userId,
                u.name,
                p.participant_role AS participantRole,
                p.participant_status AS participantStatus,
                p.connection_status AS connectionStatus,
                p.first_joined_at AS firstJoinedAt,
                p.last_joined_at AS lastJoinedAt,
                p.last_left_at AS lastLeftAt
             FROM classroom_session_participants p
             INNER JOIN users u ON u.id = p.user_id AND u.school_id = p.school_id
             WHERE p.school_id = ? AND p.session_id = ?
             ORDER BY p.participant_role ASC, u.name ASC`,
            [String(schoolId), String(sessionId)]
        );
    },

    async listSessions({ schoolId, teacherId = null, studentId = null, sectionId = null, subjectId = null, status = "ALL", page = 1, limit = 20 }) {
        const where = ["cs.school_id = ?"];
        const params = [String(schoolId)];

        if (teacherId) {
            where.push("cs.teacher_id = ?");
            params.push(String(teacherId));
        }
        if (studentId) {
            where.push(`EXISTS (
                SELECT 1 FROM student_enrollments se
                WHERE se.school_id = cs.school_id
                  AND se.section_id = cs.section_id
                  AND se.academic_year_id = cs.academic_year_id
                  AND se.student_id = ?
                  AND se.status = 'ACTIVE'
            )`);
            params.push(String(studentId));
        }
        if (sectionId) {
            where.push("cs.section_id = ?");
            params.push(String(sectionId));
        }
        if (subjectId) {
            where.push("cs.subject_id = ?");
            params.push(String(subjectId));
        }
        if (status && status !== "ALL") {
            where.push("cs.session_status = ?");
            params.push(status);
        }

        const countRows = await query(`SELECT COUNT(*) AS total FROM classroom_sessions cs WHERE ${where.join(" AND ")}`, params);
        const total = Number(countRows[0]?.total ?? 0);
        const offset = (page - 1) * limit;

        const rows = await query(
            `SELECT cs.*, c.name AS className, sec.name AS sectionName, sub.name AS subjectName
             FROM classroom_sessions cs
             INNER JOIN classes c ON c.id = cs.class_id AND c.school_id = cs.school_id
             INNER JOIN sections sec ON sec.id = cs.section_id AND sec.school_id = cs.school_id
             INNER JOIN subjects sub ON sub.id = cs.subject_id AND sub.school_id = cs.school_id
             WHERE ${where.join(" AND ")}
             ORDER BY COALESCE(cs.scheduled_start_at, cs.created_at) DESC, cs.id DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return { total, rows };
    },

    async getTodayCompletedCountForDashboard(schoolId, teacherId, startUtcIso, endUtcIso) {
        const rows = await query(
            `SELECT COUNT(*) AS completedClasses
             FROM classroom_sessions
             WHERE school_id = ?
               AND teacher_id = ?
               AND session_status = 'COMPLETED'
               AND COALESCE(actual_ended_at, updated_at) BETWEEN ? AND ?`,
            [String(schoolId), String(teacherId), toMysqlDatetime3(startUtcIso), toMysqlDatetime3(endUtcIso)]
        );
        return Number(rows[0]?.completedClasses ?? 0);
    },

    async getSessionsOverlayForWindow(schoolId, teacherId, startUtcIso, endUtcIso) {
        return query(
            `SELECT
                id AS sessionId,
                timetable_occurrence_id AS timetableOccurrenceId,
                section_id AS sectionId,
                subject_id AS subjectId,
                session_status AS sessionStatus,
                COALESCE(scheduled_start_at, actual_started_at, created_at) AS refTime
             FROM classroom_sessions
             WHERE school_id = ?
               AND teacher_id = ?
               AND session_status <> 'CANCELLED'
               AND COALESCE(scheduled_start_at, actual_started_at, created_at) BETWEEN ? AND ?`,
            [String(schoolId), String(teacherId), toMysqlDatetime3(startUtcIso), toMysqlDatetime3(endUtcIso)]
        );
    }
});

export const liveClassroomRepository = createLiveClassroomRepository();
