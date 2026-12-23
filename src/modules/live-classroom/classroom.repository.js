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
                ct.title AS topicTitle,
                l.title AS lessonTitle,
                u.name AS teacherName
             FROM classroom_sessions cs
             INNER JOIN classes c ON c.id = cs.class_id AND c.school_id = cs.school_id
             INNER JOIN sections sec ON sec.id = cs.section_id AND sec.school_id = cs.school_id
             INNER JOIN subjects sub ON sub.id = cs.subject_id AND sub.school_id = cs.school_id
             INNER JOIN users u ON u.id = cs.teacher_id AND u.school_id = cs.school_id
             LEFT JOIN curriculum_topics ct ON ct.id = cs.topic_id AND ct.school_id = cs.school_id
             LEFT JOIN lessons l ON l.id = cs.lesson_id AND l.school_id = cs.school_id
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
        topicId = null,
        teacherId,
        lessonId = null,
        lessonVersionId = null,
        lessonScheduleId = null,
        timetableOccurrenceId = null,
        sessionTitle,
        description = null,
        meetingInstructions = null,
        waitingRoomEnabled = false,
        scheduledStartAt = null,
        expectedDurationMinutes = 45,
        timezone = "Asia/Kolkata",
        videoProvider = "WEBRTC_MESH",
        providerRoomName = null,
        recordingEnabled = false,
        allowStudentMic = true,
        allowStudentCamera = true,
        allowStudentScreenShare = false,
        createdBy,
        initialPointer = {}
    }, connection) {
        const publicId = crypto.randomUUID();
        const res = await mutate(
            `INSERT INTO classroom_sessions (
                public_id, school_id, academic_year_id, class_id, section_id, subject_id, topic_id,
                teacher_id, lesson_id, lesson_version_id, lesson_schedule_id, timetable_occurrence_id,
                session_title, description, meeting_instructions, session_status, waiting_room_enabled,
                scheduled_start_at, expected_duration_minutes, timezone,
                video_provider, provider_room_name, recording_enabled,
                allow_student_mic, allow_student_camera, allow_student_screen_share,
                control_revision, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CREATED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
            [
                publicId, String(schoolId), String(academicYearId), String(classId), String(sectionId),
                String(subjectId), topicId ? String(topicId) : null,
                String(teacherId), lessonId ? String(lessonId) : null,
                lessonVersionId ? String(lessonVersionId) : null, lessonScheduleId ? String(lessonScheduleId) : null,
                timetableOccurrenceId ?? null, sessionTitle, description ?? null, meetingInstructions ?? null,
                waitingRoomEnabled ? 1 : 0,
                scheduledStartAt ? toMysqlDatetime3(scheduledStartAt) : null,
                Number(expectedDurationMinutes || 45),
                timezone,
                videoProvider,
                providerRoomName ?? null,
                recordingEnabled ? 1 : 0,
                allowStudentMic ? 1 : 0,
                allowStudentCamera ? 1 : 0,
                allowStudentScreenShare ? 1 : 0,
                String(createdBy)
            ],
            connection
        );
        const sessionId = String(res.insertId);
        if (!providerRoomName) {
            await mutate(
                `UPDATE classroom_sessions SET provider_room_name = ? WHERE school_id = ? AND id = ?`,
                [`slp-s${String(schoolId)}-cls${sessionId}`, String(schoolId), sessionId],
                connection
            );
        }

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
                p.is_mic_muted AS isMicMuted,
                p.is_camera_off AS isCameraOff,
                p.is_hand_raised AS isHandRaised,
                p.hand_raised_at AS handRaisedAt,
                p.can_speak AS canSpeak,
                p.total_duration_seconds AS totalDurationSeconds,
                p.rejoin_count AS rejoinCount,
                p.attendance_status AS attendanceStatus,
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
            `SELECT cs.*, c.name AS className, sec.name AS sectionName, sub.name AS subjectName,
                    u.name AS teacherName, ct.title AS topicTitle, l.title AS lessonTitle
             FROM classroom_sessions cs
             INNER JOIN classes c ON c.id = cs.class_id AND c.school_id = cs.school_id
             INNER JOIN sections sec ON sec.id = cs.section_id AND sec.school_id = cs.school_id
             INNER JOIN subjects sub ON sub.id = cs.subject_id AND sub.school_id = cs.school_id
             INNER JOIN users u ON u.id = cs.teacher_id AND u.school_id = cs.school_id
             LEFT JOIN curriculum_topics ct ON ct.id = cs.topic_id AND ct.school_id = cs.school_id
             LEFT JOIN lessons l ON l.id = cs.lesson_id AND l.school_id = cs.school_id
             WHERE ${where.join(" AND ")}
             ORDER BY COALESCE(cs.scheduled_start_at, cs.created_at) DESC, cs.id DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return { total, rows };
    },

    async recordAttendanceEvent({ schoolId, sessionId, participantId, userId, eventType, metadata = null }, connection = null) {
        await mutate(
            `INSERT INTO classroom_attendance_events (school_id, session_id, participant_id, user_id, event_type, metadata_json)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [String(schoolId), String(sessionId), String(participantId), String(userId), eventType, metadata ? JSON.stringify(metadata) : null],
            connection ?? undefined
        );
    },

    async listAttendanceEvents(schoolId, sessionId) {
        return query(
            `SELECT id, participant_id AS participantId, user_id AS userId, event_type AS eventType,
                    occurred_at AS occurredAt, metadata_json AS metadata
             FROM classroom_attendance_events
             WHERE school_id = ? AND session_id = ?
             ORDER BY occurred_at ASC, id ASC`,
            [String(schoolId), String(sessionId)]
        );
    },

    async findOverlappingSession({ schoolId, teacherId, sectionId, scheduledStartAt, durationMinutes = 45, excludeSessionId = null }) {
        const startMs = new Date(scheduledStartAt).getTime();
        const endMs = startMs + Number(durationMinutes) * 60_000;
        const where = [
            "school_id = ?",
            "session_status IN ('CREATED', 'WAITING', 'LIVE', 'RECONNECTING')",
            "scheduled_start_at IS NOT NULL",
            "(teacher_id = ? OR section_id = ?)",
            "scheduled_start_at < ?",
            "DATE_ADD(scheduled_start_at, INTERVAL expected_duration_minutes MINUTE) > ?"
        ];
        const params = [
            String(schoolId),
            String(teacherId),
            String(sectionId),
            toMysqlDatetime3(new Date(endMs).toISOString()),
            toMysqlDatetime3(new Date(startMs).toISOString())
        ];
        if (excludeSessionId) {
            where.push("id <> ?");
            params.push(String(excludeSessionId));
        }
        const rows = await query(
            `SELECT id, session_title AS sessionTitle, teacher_id AS teacherId, section_id AS sectionId,
                    scheduled_start_at AS scheduledStartAt, expected_duration_minutes AS expectedDurationMinutes
             FROM classroom_sessions
             WHERE ${where.join(" AND ")}
             LIMIT 1`,
            params
        );
        return rows[0] ?? null;
    },

    async listRecordingsForSession(schoolId, sessionId, role) {
        const where = ["school_id = ?", "session_id = ?"];
        if (role === "STUDENT") {
            where.push("visibility = 'SECTION_STUDENTS'", "status = 'READY'");
        }
        return query(
            `SELECT id, public_id AS publicId, session_id AS sessionId, title, status, visibility,
                    provider_egress_id AS providerEgressId, external_url AS externalUrl,
                    duration_seconds AS durationSeconds, consent_confirmed AS consentConfirmed,
                    error_message AS errorMessage, created_at AS createdAt
             FROM classroom_recordings
             WHERE ${where.join(" AND ")}
             ORDER BY created_at DESC`,
            [String(schoolId), String(sessionId)]
        );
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
