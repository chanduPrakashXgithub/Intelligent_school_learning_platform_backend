import crypto from "node:crypto";
import { withTransaction } from "../../core/database/transaction.js";
import { executeMutation, executeQuery } from "../../core/database/query.js";
import { liveClassroomRepository } from "./classroom.repository.js";
import { studioService } from "../teacher/services/teaching-studio.service.js";
import { teacherClassesService } from "../teacher/services/teacher-classes.service.js";
import { websocketGateway } from "../../core/realtime/websocket-gateway.js";
import {
    buildPaginationMeta,
    getSchoolDate,
    localDateTimeToUtcIso,
    resolveSafeTimezone,
    toMysqlDatetime3
} from "../../core/utils/date-timezone.js";
import { ConflictError } from "../../core/errors/conflict.error.js";
import { ForbiddenError } from "../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../core/errors/unprocessable-entity.error.js";

function sanitizePlainText(text) {
    return String(text ?? "").replace(/<[^>]*>/g, "").trim();
}

function parseJson(val, fallback = null) {
    if (val === null || val === undefined) return fallback;
    if (typeof val === "object") return val;
    try {
        return JSON.parse(val);
    } catch {
        return fallback;
    }
}

function buildLinearSlideNav(lessonTree) {
    const items = [];
    for (const st of lessonTree?.stages || []) {
        let addedInStage = false;
        for (const blk of st.blocks || []) {
            if (blk.blockType === "PRESENTATION" && blk.presentation?.slides?.length) {
                for (const sl of blk.presentation.slides) {
                    if (!sl.isHidden) {
                        items.push({ stageId: st.id, blockId: blk.id, slideId: sl.id });
                        addedInStage = true;
                    }
                }
            } else if (blk.visibility !== "TEACHER") {
                items.push({ stageId: st.id, blockId: blk.id, slideId: null });
                addedInStage = true;
            }
        }
        if (!addedInStage) {
            items.push({ stageId: st.id, blockId: null, slideId: null });
        }
    }
    return items;
}

function sanitizePresentationTreeForRole(lessonTree, role) {
    if (!lessonTree) return null;
    if (role === "TEACHER") return lessonTree;

    return {
        ...lessonTree,
        stages: lessonTree.stages.map((st) => ({
            ...st,
            blocks: st.blocks
                .filter((b) => b.visibility !== "TEACHER")
                .map((b) => {
                    const safeContent = { ...(b.contentData || {}) };
                    delete safeContent.teacherNotes;
                    if (safeContent.activity) {
                        const { correctAnswerOrRules, ...safeAct } = safeContent.activity;
                        safeContent.activity = safeAct;
                    }
                    return {
                        ...b,
                        contentData: safeContent,
                        presentation: b.presentation ? {
                            ...b.presentation,
                            slides: b.presentation.slides
                                .filter((sl) => !sl.isHidden)
                                .map((sl) => {
                                    const { speakerNotes, ...rest } = sl;
                                    return rest;
                                })
                        } : null
                    };
                })
        }))
    };
}

export const createLiveClassroomService = ({
    repository = liveClassroomRepository,
    studio = studioService,
    classes = teacherClassesService,
    wsGateway = websocketGateway,
    attendanceSignalPort = {
        async emitSessionSignal() {
            return { status: "UNAVAILABLE", reason: "OFFICIAL_ATTENDANCE_OWNER_MISSING" };
        }
    }
} = {}) => {
    const assertSessionHost = async (schoolId, teacherId, sessionId, connection = null, forUpdate = false) => {
        const session = await repository.findSessionInSchool(schoolId, sessionId, connection, forUpdate);
        if (!session) throw new NotFoundError("Classroom session not found");
        if (String(session.teacher_id) !== String(teacherId)) {
            throw new ForbiddenError("Only the session host teacher can perform this action", "SESSION_CONTROL_FORBIDDEN");
        }
        return session;
    };

    const assertSessionParticipantOrHost = async (
        schoolId,
        userId,
        role,
        sessionId,
        connection = null,
        { allowWaiting = false } = {}
    ) => {
        const session = await repository.findSessionInSchool(schoolId, sessionId, connection);
        if (!session) throw new NotFoundError("Classroom session not found");

        if (role === "TEACHER" && String(session.teacher_id) === String(userId)) {
            return { session, participant: await repository.findParticipant(schoolId, sessionId, userId, connection) };
        }

        const participant = await repository.findParticipant(schoolId, sessionId, userId, connection);
        const allowedStatuses = allowWaiting ? ["JOINED", "WAITING"] : ["JOINED"];
        if (!participant || !allowedStatuses.includes(participant.participant_status)) {
            throw new ForbiddenError(
                participant?.participant_status === "WAITING"
                    ? "Waiting room admission by the teacher is required"
                    : "You are not an active participant in this session",
                participant?.participant_status === "REMOVED" ? "PARTICIPANT_REMOVED" : "PARTICIPANT_NOT_ADMITTED"
            );
        }
        return { session, participant };
    };

    const formatSessionDto = (s) => ({
        sessionId: String(s.id),
        publicId: s.public_id,
        sessionTitle: s.session_title,
        sessionStatus: s.session_status,
        classId: String(s.class_id),
        className: s.className ?? null,
        sectionId: String(s.section_id),
        sectionName: s.sectionName ?? null,
        subjectId: String(s.subject_id),
        subjectName: s.subjectName ?? null,
        teacherId: String(s.teacher_id),
        lessonId: s.lesson_id ? String(s.lesson_id) : null,
        lessonVersionId: s.lesson_version_id ? String(s.lesson_version_id) : null,
        lessonScheduleId: s.lesson_schedule_id ? String(s.lesson_schedule_id) : null,
        timetableOccurrenceId: s.timetable_occurrence_id ?? null,
        waitingRoomEnabled: Boolean(s.waiting_room_enabled),
        controlRevision: Number(s.control_revision ?? 0),
        timezone: s.timezone,
        scheduledStartAt: s.scheduled_start_at ? new Date(s.scheduled_start_at).toISOString() : null,
        actualStartedAt: s.actual_started_at ? new Date(s.actual_started_at).toISOString() : null,
        actualEndedAt: s.actual_ended_at ? new Date(s.actual_ended_at).toISOString() : null
    });

    const emitRoomEvent = (schoolId, sessionId, eventId, eventType, sequenceNumber, controlRevision, actor, payload) => {
        wsGateway.broadcastToRoom(`school:${schoolId}:session:${sessionId}`, {
            eventId,
            eventType,
            type: eventType,
            eventVersion: 1,
            sessionId: String(sessionId),
            sequenceNumber: Number(sequenceNumber),
            seq: Number(sequenceNumber),
            controlRevision: Number(controlRevision),
            occurredAt: new Date().toISOString(),
            actor,
            payload
        });
    };

    const recordAndBroadcast = async ({
        schoolId,
        sessionId,
        eventType,
        actorUserId,
        actorRole,
        payload,
        newStateValues = null,
        isControlCommand = false,
        isPresentationMutation = false
    }, connection) => {
        const state = await repository.getSessionState(schoolId, sessionId, connection, true);
        const session = await repository.findSessionInSchool(schoolId, sessionId, connection, true);
        const nextSeq = Number(state?.last_sequence_number ?? 0) + 1;
        const currentControlRev = Number(session?.control_revision ?? 0);
        const nextControlRev = isControlCommand ? currentControlRev + 1 : currentControlRev;
        const currentStateRev = Number(state?.state_revision ?? 0);
        const nextStateRev = (isPresentationMutation || isControlCommand) ? currentStateRev + 1 : currentStateRev;

        if (isControlCommand) {
            await executeMutation(
                `UPDATE classroom_sessions SET control_revision = ? WHERE school_id = ? AND id = ?`,
                [nextControlRev, String(schoolId), String(sessionId)],
                connection
            );
        }

        await executeMutation(
            `UPDATE classroom_session_state
             SET presentation_status = COALESCE(?, presentation_status),
                 current_stage_id = CASE WHEN ? THEN ? ELSE current_stage_id END,
                 current_block_id = CASE WHEN ? THEN ? ELSE current_block_id END,
                 current_slide_id = CASE WHEN ? THEN ? ELSE current_slide_id END,
                 active_activity_instance_id = CASE WHEN ? THEN ? ELSE active_activity_instance_id END,
                 playback_position_ms = COALESCE(?, playback_position_ms),
                 state_revision = ?,
                 last_sequence_number = ?
             WHERE school_id = ? AND session_id = ?`,
            [
                newStateValues?.presentationStatus ?? null,
                newStateValues && "stageId" in newStateValues ? 1 : 0, newStateValues?.stageId ?? null,
                newStateValues && "blockId" in newStateValues ? 1 : 0, newStateValues?.blockId ?? null,
                newStateValues && "slideId" in newStateValues ? 1 : 0, newStateValues?.slideId ?? null,
                newStateValues && "activeActivityInstanceId" in newStateValues ? 1 : 0, newStateValues?.activeActivityInstanceId ?? null,
                newStateValues?.playbackPositionMs ?? null,
                nextStateRev,
                nextSeq,
                String(schoolId),
                String(sessionId)
            ],
            connection
        );

        const eventId = await repository.appendEvent({
            schoolId,
            sessionId,
            sequenceNumber: nextSeq,
            eventType,
            actorUserId,
            payload
        }, connection);

        return {
            eventId,
            sequenceNumber: nextSeq,
            controlRevision: nextControlRev,
            stateRevision: nextStateRev,
            afterCommit: () => emitRoomEvent(schoolId, sessionId, eventId, eventType, nextSeq, nextControlRev, { userId: String(actorUserId), role: actorRole }, payload)
        };
    };

    const getSnapshotData = async ({ schoolId, session, role }) => {
        const state = await repository.getSessionState(schoolId, session.id);
        let lessonTree = null;
        if (session.lesson_id && session.lesson_version_id) {
            const rawTree = await studio.getPublishedVersionForLiveClassroom({
                schoolId,
                lessonId: session.lesson_id,
                lessonVersionId: session.lesson_version_id
            });
            lessonTree = sanitizePresentationTreeForRole(rawTree, role);
        }
        return {
            session: formatSessionDto(session),
            presentationState: {
                presentationStatus: state?.presentation_status ?? "IDLE",
                currentStageId: state?.current_stage_id ? String(state.current_stage_id) : null,
                currentBlockId: state?.current_block_id ? String(state.current_block_id) : null,
                currentSlideId: state?.current_slide_id ? String(state.current_slide_id) : null,
                activeActivityInstanceId: state?.active_activity_instance_id ? String(state.active_activity_instance_id) : null,
                playbackPositionMs: Number(state?.playback_position_ms ?? 0),
                stateRevision: Number(state?.state_revision ?? 0),
                lastSequenceNumber: Number(state?.last_sequence_number ?? 0)
            },
            lesson: lessonTree
        };
    };

    let serviceInstance;

    // Register /ws/live-classroom WebSocket handler once gateway supports it
    wsGateway.registerNamespace("/ws/live-classroom", {
        async authorizeUpgrade({ user, url }) {
            const sessionId = url.searchParams.get("sessionId");
            if (!sessionId || !/^[1-9]\d*$/.test(sessionId)) {
                return null;
            }
            await assertSessionParticipantOrHost(user.schoolId, user.userId, user.role, sessionId);
            return {
                roomKey: `school:${user.schoolId}:session:${sessionId}`,
                sessionId: String(sessionId),
                role: user.role
            };
        },
        async onConnect(client) {
            const snap = await serviceInstance.getSessionSnapshot({
                schoolId: client.user.schoolId,
                userId: client.user.userId,
                role: client.user.role,
                sessionId: client.channelMeta.sessionId
            }).catch(() => null);
            client.send({
                eventType: "SYNC.SNAPSHOT",
                type: "SYNC.SNAPSHOT",
                sessionId: client.channelMeta.sessionId,
                payload: snap
            });
        },
        async onMessage(client, msg) {
            const sessionId = client.channelMeta.sessionId;
            if (msg?.type === "SYNC.RESUME") {
                const syncData = await serviceInstance.reconnectSession({
                    schoolId: client.user.schoolId,
                    userId: client.user.userId,
                    role: client.user.role,
                    sessionId,
                    lastAppliedSequence: Number(msg.lastAppliedSequence ?? 0)
                });
                const evName = syncData.syncMode === "EVENTS" ? "SYNC.EVENTS" : "SYNC.SNAPSHOT";
                client.send({
                    eventType: evName,
                    type: evName,
                    sessionId,
                    payload: syncData
                });
            }
        },
        async onDisconnect(client) {
            await executeMutation(
                `UPDATE classroom_session_participants
                 SET connection_status = 'DISCONNECTED', last_seen_at = CURRENT_TIMESTAMP(3)
                 WHERE school_id = ? AND session_id = ? AND user_id = ?`,
                [String(client.user.schoolId), String(client.channelMeta.sessionId), String(client.user.userId)]
            ).catch(() => {});
        }
    });

    serviceInstance = {
        async getLaunchOptions({ schoolId, teacherId }) {
            const classesList = await classes.listClasses({ schoolId, teacherId });
            const lessonsData = await studio.listLessons({
                schoolId,
                teacherId,
                query: { status: "ACTIVE", versionStatus: "PUBLISHED", page: 1, limit: 50 }
            });
            return {
                classes: classesList,
                publishedLessons: lessonsData.lessons
            };
        },

        async listSessions({ schoolId, userId, role, query }) {
            const { total, rows } = await repository.listSessions({
                schoolId,
                teacherId: role === "TEACHER" ? userId : null,
                studentId: role === "STUDENT" ? userId : null,
                ...query
            });
            return {
                sessions: rows.map(formatSessionDto),
                pagination: buildPaginationMeta(query.page, query.limit, total)
            };
        },

        async createSession({ schoolId, teacherId, payload }) {
            const subRows = await executeQuery(`SELECT id FROM subjects WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(payload.subjectId)]);
            if (subRows.length === 0) throw new NotFoundError("Subject not found in school");

            const assigned = await classes.isTeacherAssignedToSubjectSection(schoolId, teacherId, payload.sectionId, payload.subjectId);
            if (!assigned) {
                throw new ForbiddenError("You are not assigned to teach this subject in the selected section", "TEACHER_ASSIGNMENT_INVALID");
            }

            const secRows = await executeQuery(
                `SELECT sec.class_id AS classId, sec.academic_year_id AS academicYearId, s.timezone
                 FROM sections sec INNER JOIN schools s ON s.id = sec.school_id
                 WHERE sec.school_id = ? AND sec.id = ? LIMIT 1`,
                [String(schoolId), String(payload.sectionId)]
            );
            if (secRows.length === 0) throw new NotFoundError("Section not found");

            if (payload.lessonScheduleId) {
                const lsRows = await executeQuery(
                    `SELECT id, section_id AS sectionId FROM lesson_schedules WHERE school_id = ? AND id = ? LIMIT 1`,
                    [String(schoolId), String(payload.lessonScheduleId)]
                );
                if (lsRows.length === 0) throw new NotFoundError("Lesson schedule not found in school");
                if (String(lsRows[0].sectionId) !== String(payload.sectionId)) {
                    throw new UnprocessableEntityError("lessonScheduleId does not belong to target section", "SECTION_MISMATCH");
                }
            }

            let initialPointer = {};
            if (payload.lessonId || payload.lessonVersionId) {
                if (!payload.lessonId || !payload.lessonVersionId) {
                    throw new UnprocessableEntityError("Both lessonId and lessonVersionId must be provided together", "LESSON_VERSION_MISMATCH");
                }
                const tree = await studio.getPublishedVersionForLiveClassroom({
                    schoolId,
                    lessonId: payload.lessonId,
                    lessonVersionId: payload.lessonVersionId
                });
                const lessonMeta = await executeQuery(
                    `SELECT class_id AS classId, subject_id AS subjectId FROM lessons WHERE school_id = ? AND id = ? LIMIT 1`,
                    [String(schoolId), String(payload.lessonId)]
                );
                if (lessonMeta[0] && (String(lessonMeta[0].classId) !== String(secRows[0].classId) || String(lessonMeta[0].subjectId) !== String(payload.subjectId))) {
                    throw new UnprocessableEntityError("Pinned lesson class or subject does not match session scope", "LESSON_SCOPE_MISMATCH");
                }
                const nav = buildLinearSlideNav(tree);
                if (nav.length > 0) initialPointer = nav[0];
            }

            const session = await withTransaction(async (connection) => {
                const created = await repository.createSession({
                    schoolId,
                    academicYearId: secRows[0].academicYearId,
                    classId: secRows[0].classId,
                    sectionId: payload.sectionId,
                    subjectId: payload.subjectId,
                    teacherId,
                    lessonId: payload.lessonId ?? null,
                    lessonVersionId: payload.lessonVersionId ?? null,
                    lessonScheduleId: payload.lessonScheduleId ?? null,
                    timetableOccurrenceId: payload.timetableOccurrenceId ?? null,
                    sessionTitle: payload.sessionTitle,
                    waitingRoomEnabled: payload.waitingRoomEnabled,
                    scheduledStartAt: payload.scheduledStartAt ?? null,
                    timezone: resolveSafeTimezone(secRows[0].timezone),
                    createdBy: teacherId,
                    initialPointer
                }, connection);

                await repository.appendAudit({
                    schoolId,
                    sessionId: created.id,
                    actorUserId: teacherId,
                    actionType: "SESSION_CREATED",
                    targetType: "SESSION",
                    targetId: created.id
                }, connection);

                return repository.findSessionInSchool(schoolId, created.id, connection);
            });

            return formatSessionDto(session);
        },

        async getSessionDetails({ schoolId, userId, role, sessionId }) {
            const session = await repository.findSessionInSchool(schoolId, sessionId);
            if (!session) throw new NotFoundError("Classroom session not found");
            if (role === "TEACHER" && String(session.teacher_id) !== String(userId)) {
                throw new ForbiddenError("You do not have access to this classroom session", "FORBIDDEN");
            }
            if (role === "STUDENT") {
                const enrolled = await executeQuery(
                    `SELECT id FROM student_enrollments WHERE school_id = ? AND section_id = ? AND academic_year_id = ? AND student_id = ? AND status = 'ACTIVE' LIMIT 1`,
                    [String(schoolId), String(session.section_id), String(session.academic_year_id), String(userId)]
                );
                if (enrolled.length === 0) {
                    throw new ForbiddenError("You are not enrolled in this class section", "STUDENT_SECTION_MISMATCH");
                }
            }
            const state = await repository.getSessionState(schoolId, sessionId);
            const participants = await repository.listParticipants(schoolId, sessionId);
            return {
                ...formatSessionDto(session),
                presentationStatus: state?.presentation_status ?? "IDLE",
                stateRevision: Number(state?.state_revision ?? 0),
                lastSequenceNumber: Number(state?.last_sequence_number ?? 0),
                participantsCount: participants.filter((p) => p.participantStatus === "JOINED").length
            };
        },

        async updateSession({ schoolId, teacherId, sessionId, payload }) {
            return withTransaction(async (connection) => {
                const session = await assertSessionHost(schoolId, teacherId, sessionId, connection, true);
                if (["COMPLETED", "CANCELLED"].includes(session.session_status)) {
                    throw new ConflictError("Cannot update a closed classroom session", null, "SESSION_ALREADY_COMPLETED");
                }
                const cleanTitle = payload.sessionTitle ? sanitizePlainText(payload.sessionTitle) : null;
                if (payload.sessionTitle !== undefined && !cleanTitle) {
                    throw new UnprocessableEntityError("Session title cannot be empty", "VALIDATION_FAILED");
                }
                await executeMutation(
                    `UPDATE classroom_sessions
                     SET session_title = COALESCE(?, session_title),
                         waiting_room_enabled = COALESCE(?, waiting_room_enabled),
                         scheduled_start_at = CASE WHEN ? THEN ? ELSE scheduled_start_at END
                     WHERE school_id = ? AND id = ?`,
                    [
                        cleanTitle,
                        payload.waitingRoomEnabled !== undefined ? (payload.waitingRoomEnabled ? 1 : 0) : null,
                        payload.scheduledStartAt !== undefined ? 1 : 0,
                        payload.scheduledStartAt ? toMysqlDatetime3(payload.scheduledStartAt) : null,
                        String(schoolId),
                        String(sessionId)
                    ],
                    connection
                );
                const updated = await repository.findSessionInSchool(schoolId, sessionId, connection);
                return formatSessionDto(updated);
            });
        },

        async getSessionHistory({ schoolId, userId, role, sessionId }) {
            await assertSessionParticipantOrHost(schoolId, userId, role, sessionId);
            const events = await executeQuery(
                `SELECT event_id AS eventId, sequence_number AS sequenceNumber, event_type AS eventType,
                        actor_user_id AS actorUserId, payload, occurred_at AS occurredAt
                 FROM classroom_session_events
                 WHERE school_id = ? AND session_id = ?
                 ORDER BY sequence_number ASC`,
                [String(schoolId), String(sessionId)]
            );
            return {
                sessionId: String(sessionId),
                events: events.map((ev) => ({
                    eventId: ev.eventId,
                    sequenceNumber: Number(ev.sequenceNumber),
                    eventType: ev.eventType,
                    actorUserId: ev.actorUserId ? String(ev.actorUserId) : null,
                    payload: parseJson(ev.payload, {}),
                    occurredAt: ev.occurredAt ? new Date(ev.occurredAt).toISOString() : null
                }))
            };
        },

        async transitionSession({ schoolId, teacherId, sessionId, action, expectedRevision = undefined, reason = null }) {
            const txResult = await withTransaction(async (connection) => {
                const session = await assertSessionHost(schoolId, teacherId, sessionId, connection, true);
                if (expectedRevision !== undefined && Number(expectedRevision) !== Number(session.control_revision)) {
                    throw new ConflictError("Session revision conflict", { expectedRevision, currentRevision: Number(session.control_revision) }, "REVISION_CONFLICT");
                }

                let nextStatus;
                let eventType;
                let extraSql = "";
                let newStateValues = null;

                if (action === "open") {
                    if (session.session_status !== "CREATED") throw new ConflictError("Only CREATED sessions can open waiting lobby", null, "INVALID_STATE_TRANSITION");
                    nextStatus = "WAITING";
                    eventType = "SESSION_WAITING";
                } else if (action === "start") {
                    if (!["CREATED", "WAITING", "RECONNECTING"].includes(session.session_status)) {
                        throw new ConflictError("Session cannot be started from current state", null, "SESSION_ALREADY_COMPLETED");
                    }
                    nextStatus = "LIVE";
                    eventType = "SESSION_STARTED";
                    extraSql = ", actual_started_at = COALESCE(actual_started_at, CURRENT_TIMESTAMP(3))";
                    newStateValues = { presentationStatus: "PLAYING" };
                } else if (action === "end") {
                    if (!["LIVE", "RECONNECTING", "WAITING"].includes(session.session_status)) {
                        throw new ConflictError("Session cannot be ended from current state", null, "SESSION_ALREADY_COMPLETED");
                    }
                    nextStatus = "COMPLETED";
                    eventType = "SESSION_COMPLETED";
                    extraSql = ", actual_ended_at = CURRENT_TIMESTAMP(3)";
                    newStateValues = { presentationStatus: "COMPLETED", activeActivityInstanceId: null };
                    await executeMutation(
                        `UPDATE classroom_activity_instances SET activity_status = 'CLOSED', closed_at = CURRENT_TIMESTAMP(3)
                         WHERE school_id = ? AND session_id = ? AND activity_status = 'ACTIVE'`,
                        [String(schoolId), String(sessionId)],
                        connection
                    );
                } else if (action === "cancel") {
                    if (!["CREATED", "WAITING"].includes(session.session_status)) {
                        throw new ConflictError("Only CREATED or WAITING sessions can be cancelled", null, "SESSION_ALREADY_STARTED");
                    }
                    nextStatus = "CANCELLED";
                    eventType = "SESSION_CANCELLED";
                }

                await executeMutation(
                    `UPDATE classroom_sessions SET session_status = ? ${extraSql} WHERE school_id = ? AND id = ?`,
                    [nextStatus, String(schoolId), String(sessionId)],
                    connection
                );

                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType,
                    actorUserId: teacherId,
                    actorRole: "TEACHER",
                    payload: { sessionStatus: nextStatus, reason },
                    newStateValues,
                    isControlCommand: true
                }, connection);

                await repository.appendAudit({
                    schoolId,
                    sessionId,
                    actorUserId: teacherId,
                    actionType: eventType,
                    targetType: "SESSION",
                    targetId: sessionId,
                    actionPayload: { sessionStatus: nextStatus, reason }
                }, connection);

                const updated = await repository.findSessionInSchool(schoolId, sessionId, connection);
                return { dto: formatSessionDto(updated), broadcast };
            });

            txResult.broadcast.afterCommit();
            if (action === "end") {
                attendanceSignalPort.emitSessionSignal({ schoolId, sessionId, event: "SESSION_COMPLETED" }).catch(() => {});
            }
            return txResult.dto;
        },

        async joinSession({ schoolId, userId, role, sessionId }) {
            const txResult = await withTransaction(async (connection) => {
                const session = await repository.findSessionInSchool(schoolId, sessionId, connection, true);
                if (!session) throw new NotFoundError("Classroom session not found");
                if (["COMPLETED", "CANCELLED"].includes(session.session_status)) {
                    throw new ConflictError("Session has already ended or been cancelled", null, "SESSION_NOT_AVAILABLE");
                }

                if (role === "STUDENT") {
                    const enrolled = await executeQuery(
                        `SELECT id FROM student_enrollments WHERE school_id = ? AND section_id = ? AND academic_year_id = ? AND student_id = ? AND status = 'ACTIVE' LIMIT 1`,
                        [String(schoolId), String(session.section_id), String(session.academic_year_id), String(userId)],
                        connection
                    );
                    if (enrolled.length === 0) {
                        throw new ForbiddenError("You are not enrolled in this class section", "STUDENT_NOT_ENROLLED");
                    }
                } else if (role === "TEACHER" && String(session.teacher_id) !== String(userId)) {
                    throw new ForbiddenError("You are not assigned as host for this session", "SESSION_CONTROL_FORBIDDEN");
                }

                const existing = await repository.findParticipant(schoolId, sessionId, userId, connection);
                if (existing?.participant_status === "REMOVED") {
                    throw new ForbiddenError("You were removed from this session by the teacher", "PARTICIPANT_REMOVED");
                }

                const targetParticipantStatus = (role === "STUDENT" && session.waiting_room_enabled && session.session_status === "WAITING")
                    ? "WAITING"
                    : "JOINED";

                if (existing) {
                    await executeMutation(
                        `UPDATE classroom_session_participants
                         SET participant_status = ?, connection_status = 'CONNECTED',
                             first_joined_at = COALESCE(first_joined_at, CURRENT_TIMESTAMP(3)),
                             last_joined_at = CURRENT_TIMESTAMP(3), last_seen_at = CURRENT_TIMESTAMP(3)
                         WHERE school_id = ? AND id = ?`,
                        [targetParticipantStatus, String(schoolId), String(existing.id)],
                        connection
                    );
                } else {
                    await executeMutation(
                        `INSERT INTO classroom_session_participants (
                            public_id, school_id, session_id, user_id, participant_role, participant_status, connection_status,
                            first_joined_at, last_joined_at, last_seen_at
                        ) VALUES (?, ?, ?, ?, ?, ?, 'CONNECTED', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`,
                        [crypto.randomUUID(), String(schoolId), String(sessionId), String(userId), role === "TEACHER" ? "TEACHER" : "STUDENT", targetParticipantStatus],
                        connection
                    );
                }

                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "PARTICIPANT_JOINED",
                    actorUserId: userId,
                    actorRole: role,
                    payload: { userId: String(userId), participantRole: role, participantStatus: targetParticipantStatus }
                }, connection);

                const updatedPart = await repository.findParticipant(schoolId, sessionId, userId, connection);
                return { participant: updatedPart, session, broadcast };
            });

            txResult.broadcast.afterCommit();
            return {
                sessionId: String(sessionId),
                participantId: String(txResult.participant.id),
                participantStatus: txResult.participant.participant_status,
                connectionStatus: txResult.participant.connection_status,
                wsPath: `/ws/live-classroom?sessionId=${sessionId}`
            };
        },

        async leaveSession({ schoolId, userId, role, sessionId }) {
            const txResult = await withTransaction(async (connection) => {
                const { participant } = await assertSessionParticipantOrHost(schoolId, userId, role, sessionId, connection, { allowWaiting: true });
                if (!participant) throw new NotFoundError("Participant record not found");
                await executeMutation(
                    `UPDATE classroom_session_participants
                     SET participant_status = 'LEFT', connection_status = 'DISCONNECTED', last_left_at = CURRENT_TIMESTAMP(3)
                     WHERE school_id = ? AND id = ?`,
                    [String(schoolId), String(participant.id)],
                    connection
                );
                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "PARTICIPANT_LEFT",
                    actorUserId: userId,
                    actorRole: role,
                    payload: { userId: String(userId) }
                }, connection);
                return { broadcast };
            });
            txResult.broadcast.afterCommit();
            wsGateway.disconnectUserFromRoom(`school:${schoolId}:session:${sessionId}`, userId, "PARTICIPANT_LEFT");
            return { sessionId: String(sessionId), participantStatus: "LEFT" };
        },

        async admitOrRemoveParticipant({ schoolId, teacherId, sessionId, participantId, action, reason = null }) {
            let targetUserId = null;
            const txResult = await withTransaction(async (connection) => {
                await assertSessionHost(schoolId, teacherId, sessionId, connection);
                const rows = await executeQuery(
                    `SELECT * FROM classroom_session_participants WHERE school_id = ? AND session_id = ? AND (id = ? OR user_id = ?) LIMIT 1`,
                    [String(schoolId), String(sessionId), String(participantId), String(participantId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Participant not found in session");
                const target = rows[0];
                targetUserId = String(target.user_id);

                if (action === "admit") {
                    await executeMutation(
                        `UPDATE classroom_session_participants SET participant_status = 'JOINED', last_joined_at = CURRENT_TIMESTAMP(3) WHERE school_id = ? AND id = ?`,
                        [String(schoolId), String(target.id)],
                        connection
                    );
                } else {
                    if (String(target.user_id) === String(teacherId)) {
                        throw new UnprocessableEntityError("Host teacher cannot remove themselves", "VALIDATION_FAILED");
                    }
                    await executeMutation(
                        `UPDATE classroom_session_participants SET participant_status = 'REMOVED', connection_status = 'DISCONNECTED', last_left_at = CURRENT_TIMESTAMP(3) WHERE school_id = ? AND id = ?`,
                        [String(schoolId), String(target.id)],
                        connection
                    );
                }

                const eventType = action === "admit" ? "PARTICIPANT_JOINED" : "PARTICIPANT_REMOVED";
                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType,
                    actorUserId: teacherId,
                    actorRole: "TEACHER",
                    payload: { userId: targetUserId, participantId: String(target.id), reason }
                }, connection);

                await repository.appendAudit({
                    schoolId,
                    sessionId,
                    actorUserId: teacherId,
                    actionType: eventType,
                    targetType: "PARTICIPANT",
                    targetId: target.id,
                    actionPayload: { userId: targetUserId, reason }
                }, connection);

                return { id: String(target.id), broadcast };
            });

            txResult.broadcast.afterCommit();
            if (action === "remove" && targetUserId) {
                wsGateway.disconnectUserFromRoom(`school:${schoolId}:session:${sessionId}`, targetUserId, "PARTICIPANT_REMOVED");
            }
            return { participantId: txResult.id, status: action === "admit" ? "JOINED" : "REMOVED" };
        },

        async listParticipants({ schoolId, userId, role, sessionId }) {
            await assertSessionParticipantOrHost(schoolId, userId, role, sessionId);
            const rows = await repository.listParticipants(schoolId, sessionId);
            return rows.map((r) => ({ ...r, participantId: String(r.participantId), userId: String(r.userId) }));
        },

        async getSessionSnapshot({ schoolId, userId, role, sessionId }) {
            const { session } = await assertSessionParticipantOrHost(schoolId, userId, role, sessionId);
            return getSnapshotData({ schoolId, session, role });
        },

        async reconnectSession({ schoolId, userId, role, sessionId, lastAppliedSequence = 0 }) {
            const { session } = await assertSessionParticipantOrHost(schoolId, userId, role, sessionId);
            const state = await repository.getSessionState(schoolId, sessionId);
            const currentSeq = Number(state?.last_sequence_number ?? 0);
            const delta = currentSeq - Number(lastAppliedSequence);

            if (delta >= 0 && delta <= 100 && lastAppliedSequence > 0) {
                const events = await executeQuery(
                    `SELECT event_id AS eventId, sequence_number AS sequenceNumber, event_type AS eventType, payload, occurred_at AS occurredAt
                     FROM classroom_session_events
                     WHERE school_id = ? AND session_id = ? AND sequence_number > ?
                     ORDER BY sequence_number ASC`,
                    [String(schoolId), String(sessionId), Number(lastAppliedSequence)]
                );
                return {
                    syncMode: "EVENTS",
                    fromSequence: Number(lastAppliedSequence) + 1,
                    toSequence: currentSeq,
                    events: events.map((ev) => ({ ...ev, sequenceNumber: Number(ev.sequenceNumber), payload: parseJson(ev.payload, {}) }))
                };
            }

            return {
                syncMode: "SNAPSHOT",
                snapshot: await getSnapshotData({ schoolId, session, role })
            };
        },

        async navigatePresentation({ schoolId, teacherId, sessionId, command, payload }) {
            const txResult = await withTransaction(async (connection) => {
                const session = await assertSessionHost(schoolId, teacherId, sessionId, connection, true);
                if (session.session_status !== "LIVE") {
                    throw new ConflictError("Presentation commands require LIVE session", null, "SESSION_NOT_LIVE");
                }
                const state = await repository.getSessionState(schoolId, sessionId, connection, true);
                if (Number(payload.expectedRevision) !== Number(state.state_revision)) {
                    throw new ConflictError(
                        "Presentation state revision conflict",
                        { expectedRevision: Number(payload.expectedRevision), currentRevision: Number(state.state_revision) },
                        "STATE_REVISION_CONFLICT"
                    );
                }

                let target = {
                    stageId: state.current_stage_id ? String(state.current_stage_id) : null,
                    blockId: state.current_block_id ? String(state.current_block_id) : null,
                    slideId: state.current_slide_id ? String(state.current_slide_id) : null
                };
                let nextPresStatus = state.presentation_status;
                let eventType = "PRESENTATION_NAVIGATED";

                if (command === "pause") {
                    nextPresStatus = "PAUSED";
                    eventType = "PRESENTATION_PAUSED";
                } else if (command === "resume") {
                    nextPresStatus = "PLAYING";
                    eventType = "PRESENTATION_RESUMED";
                } else {
                    let navItems = [];
                    if (session.lesson_id && session.lesson_version_id) {
                        const lessonTree = await studio.getPublishedVersionForLiveClassroom({
                            schoolId,
                            lessonId: session.lesson_id,
                            lessonVersionId: session.lesson_version_id
                        });
                        navItems = buildLinearSlideNav(lessonTree);
                    }

                    if (command === "restart" && navItems.length > 0) {
                        target = navItems[0];
                        nextPresStatus = "PLAYING";
                        eventType = "PRESENTATION_RESTARTED";
                    } else if ((command === "next" || command === "previous") && navItems.length > 0) {
                        const idx = navItems.findIndex((item) =>
                            item.stageId === target.stageId &&
                            item.blockId === target.blockId &&
                            item.slideId === target.slideId
                        );
                        const nextIdx = command === "next"
                            ? Math.min(navItems.length - 1, idx === -1 ? 0 : idx + 1)
                            : Math.max(0, idx <= 0 ? 0 : idx - 1);
                        target = navItems[nextIdx];
                        nextPresStatus = "PLAYING";
                    } else if (command === "goto" || command === "navigate") {
                        if (navItems.length > 0) {
                            const matched = navItems.find((item) =>
                                (!payload.stageId || item.stageId === String(payload.stageId)) &&
                                (!payload.blockId || item.blockId === String(payload.blockId)) &&
                                (!payload.slideId || item.slideId === String(payload.slideId))
                            );
                            if (!matched) {
                                throw new UnprocessableEntityError("Target slide/block does not belong to pinned lesson version", "INVALID_PRESENTATION_TARGET");
                            }
                            target = matched;
                        } else {
                            target = {
                                stageId: payload.stageId ?? null,
                                blockId: payload.blockId ?? null,
                                slideId: payload.slideId ?? null
                            };
                        }
                        nextPresStatus = "PLAYING";
                    }
                }

                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType,
                    actorUserId: teacherId,
                    actorRole: "TEACHER",
                    payload: {
                        presentationStatus: nextPresStatus,
                        currentStageId: target.stageId,
                        currentBlockId: target.blockId,
                        currentSlideId: target.slideId,
                        playbackPositionMs: payload.playbackPositionMs ?? Number(state.playback_position_ms)
                    },
                    newStateValues: {
                        presentationStatus: nextPresStatus,
                        stageId: target.stageId,
                        blockId: target.blockId,
                        slideId: target.slideId,
                        playbackPositionMs: payload.playbackPositionMs ?? Number(state.playback_position_ms)
                    },
                    isPresentationMutation: true
                }, connection);

                return {
                    state: {
                        presentationStatus: nextPresStatus,
                        currentStageId: target.stageId,
                        currentBlockId: target.blockId,
                        currentSlideId: target.slideId,
                        stateRevision: broadcast.stateRevision,
                        lastSequenceNumber: broadcast.sequenceNumber
                    },
                    broadcast
                };
            });

            txResult.broadcast.afterCommit();
            return txResult.state;
        },

        async listActivities({ schoolId, userId, role, sessionId }) {
            await assertSessionParticipantOrHost(schoolId, userId, role, sessionId);
            const rows = await executeQuery(
                `SELECT * FROM classroom_activity_instances WHERE school_id = ? AND session_id = ? ORDER BY created_at ASC`,
                [String(schoolId), String(sessionId)]
            );
            return rows.map((r) => {
                const cfg = parseJson(r.activity_config, {});
                if (role === "STUDENT") {
                    const { correctOption, ...safeCfg } = cfg;
                    return { activityId: String(r.id), activityType: r.activity_type, activityStatus: r.activity_status, activityConfig: safeCfg };
                }
                return { activityId: String(r.id), activityType: r.activity_type, activityStatus: r.activity_status, activityConfig: cfg };
            });
        },

        async startActivity({ schoolId, teacherId, sessionId, blockId, payload }) {
            const txResult = await withTransaction(async (connection) => {
                const session = await assertSessionHost(schoolId, teacherId, sessionId, connection, true);
                if (session.session_status !== "LIVE") {
                    throw new ConflictError("Session must be LIVE to start an activity", null, "SESSION_NOT_LIVE");
                }
                const activeActs = await executeQuery(
                    `SELECT id FROM classroom_activity_instances WHERE school_id = ? AND session_id = ? AND activity_status = 'ACTIVE' LIMIT 1`,
                    [String(schoolId), String(sessionId)],
                    connection
                );
                if (activeActs.length > 0) {
                    throw new ConflictError("Close the currently active classroom activity before starting another", null, "ACTIVITY_ALREADY_ACTIVE");
                }

                let config = payload.activityConfig || { question: "Quick Concept Check", options: ["Yes", "No"], showResultsToStudents: true };
                const sourceBlockId = blockId !== "0" ? blockId : null;
                if (sourceBlockId && session.lesson_id && session.lesson_version_id) {
                    const tree = await studio.getPublishedVersionForLiveClassroom({
                        schoolId,
                        lessonId: session.lesson_id,
                        lessonVersionId: session.lesson_version_id
                    });
                    const foundBlock = tree.stages.flatMap((s) => s.blocks).find((b) => b.id === String(sourceBlockId));
                    if (!foundBlock) {
                        throw new UnprocessableEntityError("Activity block does not belong to pinned lesson version", "LESSON_VERSION_MISMATCH");
                    }
                    if (!payload.activityConfig && foundBlock.contentData?.activity) {
                        config = foundBlock.contentData.activity;
                    }
                }

                const publicId = crypto.randomUUID();
                const res = await executeMutation(
                    `INSERT INTO classroom_activity_instances (
                        public_id, school_id, session_id, lesson_version_id, source_block_id,
                        activity_type, activity_schema_version, activity_config, activity_status, started_by
                    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'ACTIVE', ?)`,
                    [publicId, String(schoolId), String(sessionId), session.lesson_version_id ? String(session.lesson_version_id) : null, sourceBlockId, payload.activityType, JSON.stringify(config), String(teacherId)],
                    connection
                );
                const activityId = String(res.insertId);

                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "ACTIVITY_STARTED",
                    actorUserId: teacherId,
                    actorRole: "TEACHER",
                    payload: { activityId, activityType: payload.activityType },
                    newStateValues: { activeActivityInstanceId: activityId, presentationStatus: "WAITING_FOR_INTERACTION" },
                    isControlCommand: true
                }, connection);

                await repository.appendAudit({ schoolId, sessionId, actorUserId: teacherId, actionType: "ACTIVITY_STARTED", targetType: "ACTIVITY", targetId: activityId }, connection);

                return {
                    activity: { activityId, publicId, sessionId: String(sessionId), activityType: payload.activityType, activityStatus: "ACTIVE", activityConfig: config },
                    broadcast
                };
            });

            txResult.broadcast.afterCommit();
            return txResult.activity;
        },

        async submitActivityResponse({ schoolId, userId, role, sessionId, activityId, payload, idempotencyKey = null }) {
            const explicitKey = payload.submissionIdempotencyKey || idempotencyKey;
            const key = String(explicitKey || crypto.randomUUID());
            const txResult = await withTransaction(async (connection) => {
                await assertSessionParticipantOrHost(schoolId, userId, role, sessionId, connection);
                const rows = await executeQuery(
                    `SELECT * FROM classroom_activity_instances WHERE school_id = ? AND session_id = ? AND id = ? LIMIT 1 FOR UPDATE`,
                    [String(schoolId), String(sessionId), String(activityId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Classroom activity not found");
                if (rows[0].activity_status !== "ACTIVE") {
                    throw new ConflictError("Activity is no longer accepting responses", null, "ACTIVITY_NOT_ACTIVE");
                }
                const activityConfig = parseJson(rows[0].activity_config, {});

                const existing = await executeQuery(
                    `SELECT id, public_id AS publicId, submitted_at AS submittedAt
                     FROM classroom_activity_responses
                     WHERE school_id = ? AND activity_instance_id = ? AND student_id = ? AND submission_idempotency_key = ? LIMIT 1`,
                    [String(schoolId), String(activityId), String(userId), key],
                    connection
                );
                if (existing.length > 0) {
                    return { responseId: String(existing[0].id), duplicate: true, submittedAt: existing[0].submittedAt, broadcast: null };
                }

                if (!activityConfig.allowMultiple) {
                    const priorStudentRows = await executeQuery(
                        `SELECT id FROM classroom_activity_responses WHERE school_id = ? AND activity_instance_id = ? AND student_id = ? LIMIT 1`,
                        [String(schoolId), String(activityId), String(userId)],
                        connection
                    );
                    if (priorStudentRows.length > 0) {
                        throw new ConflictError("You have already submitted a response to this activity", null, "DUPLICATE_RESPONSE");
                    }
                }

                const res = await executeMutation(
                    `INSERT INTO classroom_activity_responses (
                        public_id, school_id, activity_instance_id, student_id, submission_idempotency_key, response_payload
                    ) VALUES (?, ?, ?, ?, ?, ?)`,
                    [crypto.randomUUID(), String(schoolId), String(activityId), String(userId), key, JSON.stringify(payload.responsePayload)],
                    connection
                );

                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "ACTIVITY_RESPONSE_RECEIVED",
                    actorUserId: userId,
                    actorRole: role,
                    payload: { activityId: String(activityId), studentId: String(userId) }
                }, connection);

                return { responseId: String(res.insertId), duplicate: false, submittedAt: new Date().toISOString(), broadcast };
            });

            if (txResult.broadcast) txResult.broadcast.afterCommit();
            return {
                responseId: txResult.responseId,
                activityId: String(activityId),
                duplicate: txResult.duplicate,
                submittedAt: txResult.submittedAt
            };
        },

        async closeActivity({ schoolId, teacherId, sessionId, activityId }) {
            const txResult = await withTransaction(async (connection) => {
                await assertSessionHost(schoolId, teacherId, sessionId, connection);
                const rows = await executeQuery(
                    `SELECT * FROM classroom_activity_instances WHERE school_id = ? AND session_id = ? AND id = ? LIMIT 1`,
                    [String(schoolId), String(sessionId), String(activityId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Classroom activity not found");
                await executeMutation(
                    `UPDATE classroom_activity_instances SET activity_status = 'CLOSED', closed_at = CURRENT_TIMESTAMP(3) WHERE school_id = ? AND id = ?`,
                    [String(schoolId), String(activityId)],
                    connection
                );
                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "ACTIVITY_CLOSED",
                    actorUserId: teacherId,
                    actorRole: "TEACHER",
                    payload: { activityId: String(activityId) },
                    newStateValues: { activeActivityInstanceId: null, presentationStatus: "PLAYING" }
                }, connection);
                return { broadcast };
            });
            txResult.broadcast.afterCommit();
            return { activityId: String(activityId), activityStatus: "CLOSED" };
        },

        async getActivityResults({ schoolId, userId, role, sessionId, activityId }) {
            await assertSessionParticipantOrHost(schoolId, userId, role, sessionId);
            const rows = await executeQuery(
                `SELECT * FROM classroom_activity_instances WHERE school_id = ? AND session_id = ? AND id = ? LIMIT 1`,
                [String(schoolId), String(sessionId), String(activityId)]
            );
            if (rows.length === 0) throw new NotFoundError("Classroom activity not found");
            const config = parseJson(rows[0].activity_config, {});
            if (role === "STUDENT" && config.showResultsToStudents === false) {
                throw new ForbiddenError("Activity results are hidden by teacher", "FORBIDDEN");
            }
            const responses = await executeQuery(
                `SELECT student_id AS studentId, response_payload AS responsePayload, submitted_at AS submittedAt
                 FROM classroom_activity_responses
                 WHERE school_id = ? AND activity_instance_id = ?`,
                [String(schoolId), String(activityId)]
            );
            const uniqueStudents = new Set(responses.map((r) => String(r.studentId)));
            return {
                activityId: String(activityId),
                activityStatus: rows[0].activity_status,
                totalResponses: responses.length,
                uniqueParticipantsResponded: uniqueStudents.size,
                responses: role === "TEACHER"
                    ? responses.map((r) => ({ studentId: String(r.studentId), responsePayload: parseJson(r.responsePayload, {}), submittedAt: new Date(r.submittedAt).toISOString() }))
                    : undefined
            };
        },

        async listQuestions({ schoolId, userId, role, sessionId }) {
            await assertSessionParticipantOrHost(schoolId, userId, role, sessionId);
            const rows = await executeQuery(
                `SELECT cq.*, u.name AS studentName
                 FROM classroom_questions cq
                 INNER JOIN users u ON u.id = cq.student_id AND u.school_id = cq.school_id
                 WHERE cq.school_id = ? AND cq.session_id = ?
                 ORDER BY cq.created_at ASC`,
                [String(schoolId), String(sessionId)]
            );
            return rows
                .filter((q) => role === "TEACHER" || q.visibility === "CLASS" || String(q.student_id) === String(userId))
                .map((q) => ({
                    questionId: String(q.id),
                    studentId: String(q.student_id),
                    studentName: q.studentName,
                    questionText: q.question_text,
                    visibility: q.visibility,
                    questionStatus: q.question_status,
                    answerText: q.answer_text ?? null,
                    createdAt: new Date(q.created_at).toISOString()
                }));
        },

        async submitQuestion({ schoolId, userId, role, sessionId, payload }) {
            const txResult = await withTransaction(async (connection) => {
                const { session } = await assertSessionParticipantOrHost(schoolId, userId, role, sessionId, connection);
                if (["COMPLETED", "CANCELLED"].includes(session.session_status)) {
                    throw new ConflictError("Cannot submit question to a closed session", null, "SESSION_ALREADY_COMPLETED");
                }
                const cleanText = sanitizePlainText(payload.questionText);
                if (!cleanText) throw new UnprocessableEntityError("Question text cannot be empty", "VALIDATION_FAILED");
                const res = await executeMutation(
                    `INSERT INTO classroom_questions (
                        public_id, school_id, session_id, student_id, source_stage_id, source_block_id,
                        question_text, visibility, question_status
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SUBMITTED')`,
                    [crypto.randomUUID(), String(schoolId), String(sessionId), String(userId), payload.sourceStageId ?? null, payload.sourceBlockId ?? null, cleanText, payload.visibility],
                    connection
                );
                const qId = String(res.insertId);
                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "QUESTION_SUBMITTED",
                    actorUserId: userId,
                    actorRole: role,
                    payload: { questionId: qId, visibility: payload.visibility }
                }, connection);
                return { questionId: qId, cleanText, broadcast };
            });
            txResult.broadcast.afterCommit();
            return { questionId: txResult.questionId, questionText: txResult.cleanText, questionStatus: "SUBMITTED" };
        },

        async transitionQuestion({ schoolId, teacherId, sessionId, questionId, action, answerText = null }) {
            const statusMap = {
                review: { status: "REVIEWED", event: "QUESTION_REVIEWED" },
                answer: { status: "ANSWERED", event: "QUESTION_ANSWERED" },
                resolve: { status: "RESOLVED", event: "QUESTION_RESOLVED" },
                dismiss: { status: "DISMISSED", event: "QUESTION_DISMISSED" }
            };
            const target = statusMap[action];
            const txResult = await withTransaction(async (connection) => {
                await assertSessionHost(schoolId, teacherId, sessionId, connection);
                const rows = await executeQuery(
                    `SELECT * FROM classroom_questions WHERE school_id = ? AND session_id = ? AND id = ? LIMIT 1`,
                    [String(schoolId), String(sessionId), String(questionId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Classroom question not found");
                const cleanAnswer = answerText ? sanitizePlainText(answerText) : null;
                await executeMutation(
                    `UPDATE classroom_questions
                     SET question_status = ?,
                         answer_text = COALESCE(?, answer_text),
                         answered_by = CASE WHEN ? = 'ANSWERED' THEN ? ELSE answered_by END,
                         answered_at = CASE WHEN ? = 'ANSWERED' THEN CURRENT_TIMESTAMP(3) ELSE answered_at END,
                         resolved_at = CASE WHEN ? = 'RESOLVED' THEN CURRENT_TIMESTAMP(3) ELSE resolved_at END
                     WHERE school_id = ? AND id = ?`,
                    [target.status, cleanAnswer, target.status, String(teacherId), target.status, target.status, String(schoolId), String(questionId)],
                    connection
                );
                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: target.event,
                    actorUserId: teacherId,
                    actorRole: "TEACHER",
                    payload: { questionId: String(questionId), questionStatus: target.status, answerText: cleanAnswer }
                }, connection);
                return { broadcast, cleanAnswer };
            });
            txResult.broadcast.afterCommit();
            return { questionId: String(questionId), questionStatus: target.status, answerText: txResult.cleanAnswer };
        },

        async listChatMessages({ schoolId, userId, role, sessionId, page = 1, limit = 50 }) {
            await assertSessionParticipantOrHost(schoolId, userId, role, sessionId);
            const countRows = await queryCountChat(schoolId, sessionId);
            const offset = (page - 1) * limit;
            const rows = await executeQuery(
                `SELECT ccm.*, u.name AS senderName, u.role AS senderRole
                 FROM classroom_chat_messages ccm
                 INNER JOIN users u ON u.id = ccm.sender_user_id AND u.school_id = ccm.school_id
                 WHERE ccm.school_id = ? AND ccm.session_id = ? AND ccm.message_status = 'ACTIVE'
                 ORDER BY ccm.id ASC
                 LIMIT ? OFFSET ?`,
                [String(schoolId), String(sessionId), Number(limit), Number(offset)]
            );
            return {
                messages: rows.map((m) => ({
                    messageId: String(m.id),
                    senderUserId: String(m.sender_user_id),
                    senderName: m.senderName,
                    senderRole: m.senderRole,
                    messageType: m.message_type,
                    messageText: m.message_text,
                    createdAt: new Date(m.created_at).toISOString()
                })),
                pagination: buildPaginationMeta(page, limit, countRows)
            };
        },

        async sendChatMessage({ schoolId, userId, role, sessionId, payload }) {
            if (payload.messageType === "ANNOUNCEMENT" && role !== "TEACHER") {
                throw new ForbiddenError("Only the teacher can send announcements", "FORBIDDEN");
            }
            const cleanText = sanitizePlainText(payload.messageText);
            if (!cleanText) throw new UnprocessableEntityError("Chat message cannot be empty", "VALIDATION_FAILED");
            const txResult = await withTransaction(async (connection) => {
                const { session } = await assertSessionParticipantOrHost(schoolId, userId, role, sessionId, connection);
                if (["COMPLETED", "CANCELLED"].includes(session.session_status)) {
                    throw new ConflictError("Cannot send chat messages in a closed session", null, "SESSION_ALREADY_COMPLETED");
                }
                const res = await executeMutation(
                    `INSERT INTO classroom_chat_messages (public_id, school_id, session_id, sender_user_id, message_type, message_text, message_status)
                     VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE')`,
                    [crypto.randomUUID(), String(schoolId), String(sessionId), String(userId), payload.messageType, cleanText],
                    connection
                );
                const messageId = String(res.insertId);
                const eventType = payload.messageType === "ANNOUNCEMENT" ? "TEACHER_ANNOUNCEMENT_CREATED" : "CHAT_MESSAGE_CREATED";
                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType,
                    actorUserId: userId,
                    actorRole: role,
                    payload: { messageId, senderUserId: String(userId), messageType: payload.messageType, messageText: cleanText }
                }, connection);
                return { messageId, broadcast };
            });
            txResult.broadcast.afterCommit();
            return { messageId: txResult.messageId, messageType: payload.messageType, messageText: cleanText, messageStatus: "ACTIVE" };
        },

        async removeChatMessage({ schoolId, teacherId, sessionId, messageId, reason = null }) {
            const txResult = await withTransaction(async (connection) => {
                await assertSessionHost(schoolId, teacherId, sessionId, connection);
                const rows = await executeQuery(
                    `SELECT id FROM classroom_chat_messages WHERE school_id = ? AND session_id = ? AND id = ? LIMIT 1`,
                    [String(schoolId), String(sessionId), String(messageId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Chat message not found");
                await executeMutation(
                    `UPDATE classroom_chat_messages SET message_status = 'REMOVED' WHERE school_id = ? AND id = ?`,
                    [String(schoolId), String(messageId)],
                    connection
                );
                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "CHAT_MESSAGE_REMOVED",
                    actorUserId: teacherId,
                    actorRole: "TEACHER",
                    payload: { messageId: String(messageId), reason }
                }, connection);
                await repository.appendAudit({ schoolId, sessionId, actorUserId: teacherId, actionType: "CHAT_MESSAGE_REMOVED", targetType: "CHAT_MESSAGE", targetId: messageId, actionPayload: { reason } }, connection);
                return { broadcast };
            });
            txResult.broadcast.afterCommit();
            return { messageId: String(messageId), messageStatus: "REMOVED" };
        },

        async getSessionSummary({ schoolId, userId, role, sessionId }) {
            const { session } = await assertSessionParticipantOrHost(schoolId, userId, role, sessionId);
            const participants = await repository.listParticipants(schoolId, sessionId);
            const questions = await executeQuery(`SELECT COUNT(*) AS cnt FROM classroom_questions WHERE school_id = ? AND session_id = ?`, [String(schoolId), String(sessionId)]);
            const activities = await executeQuery(`SELECT COUNT(*) AS cnt FROM classroom_activity_instances WHERE school_id = ? AND session_id = ?`, [String(schoolId), String(sessionId)]);
            return {
                session: formatSessionDto(session),
                participantCount: participants.filter((p) => p.participantRole === "STUDENT").length,
                questionCount: Number(questions[0]?.cnt ?? 0),
                activityCount: Number(activities[0]?.cnt ?? 0),
                officialAttendanceStatus: "UNAVAILABLE"
            };
        },

        // Cross-Module Integrations (Mod 01, Mod 03, Mod 07)
        async getTodaySessionMetricsForDashboard(schoolId, teacherId, date) {
            const schoolRows = await executeQuery(`SELECT timezone FROM schools WHERE id = ? LIMIT 1`, [String(schoolId)]);
            const tz = resolveSafeTimezone(schoolRows[0]?.timezone);
            const startUtcIso = localDateTimeToUtcIso(date, "00:00:00", tz);
            const endUtcIso = new Date(Date.parse(localDateTimeToUtcIso(date, "23:59:59", tz)) + 999).toISOString();
            const completedClasses = await repository.getTodayCompletedCountForDashboard(schoolId, teacherId, startUtcIso, endUtcIso);
            return { completedClasses };
        },

        async getSessionOverlaysForTimetable({ schoolId, teacherId, fromDate, toDate }) {
            const schoolRows = await executeQuery(`SELECT timezone FROM schools WHERE id = ? LIMIT 1`, [String(schoolId)]);
            const tz = resolveSafeTimezone(schoolRows[0]?.timezone);
            const startUtcIso = localDateTimeToUtcIso(fromDate, "00:00:00", tz);
            const endUtcIso = new Date(Date.parse(localDateTimeToUtcIso(toDate, "23:59:59", tz)) + 999).toISOString();
            const rows = await repository.getSessionsOverlayForWindow(schoolId, teacherId, startUtcIso, endUtcIso);
            return {
                status: "OK",
                items: rows.map((r) => ({
                    sessionId: String(r.sessionId),
                    timetableOccurrenceId: r.timetableOccurrenceId,
                    sectionId: String(r.sectionId),
                    subjectId: String(r.subjectId),
                    sessionStatus: r.sessionStatus,
                    date: getSchoolDate(tz, new Date(r.refTime))
                }))
            };
        }
    };
    return serviceInstance;
};

async function queryCountChat(schoolId, sessionId) {
    const rows = await executeQuery(
        `SELECT COUNT(*) AS cnt FROM classroom_chat_messages WHERE school_id = ? AND session_id = ? AND message_status = 'ACTIVE'`,
        [String(schoolId), String(sessionId)]
    );
    return Number(rows[0]?.cnt ?? 0);
}

export const liveClassroomService = createLiveClassroomService();
