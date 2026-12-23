import crypto from "node:crypto";
import { withTransaction } from "../../core/database/transaction.js";
import { executeMutation, executeQuery } from "../../core/database/query.js";
import { liveClassroomRepository } from "./classroom.repository.js";
import { studioService } from "../teacher/services/teaching-studio.service.js";
import { teacherClassesService } from "../teacher/services/teacher-classes.service.js";
import { websocketGateway } from "../../core/realtime/websocket-gateway.js";
import { videoProviderService } from "./video-provider.service.js";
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
    videoProvider = videoProviderService,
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
        description: s.description ?? null,
        meetingInstructions: s.meeting_instructions ?? null,
        sessionStatus: s.session_status,
        classId: String(s.class_id),
        className: s.className ?? null,
        sectionId: String(s.section_id),
        sectionName: s.sectionName ?? null,
        subjectId: String(s.subject_id),
        subjectName: s.subjectName ?? null,
        topicId: s.topic_id ? String(s.topic_id) : null,
        topicTitle: s.topicTitle ?? null,
        teacherId: String(s.teacher_id),
        teacherName: s.teacherName ?? null,
        lessonId: s.lesson_id ? String(s.lesson_id) : null,
        lessonTitle: s.lessonTitle ?? null,
        lessonVersionId: s.lesson_version_id ? String(s.lesson_version_id) : null,
        lessonScheduleId: s.lesson_schedule_id ? String(s.lesson_schedule_id) : null,
        timetableOccurrenceId: s.timetable_occurrence_id ?? null,
        waitingRoomEnabled: Boolean(s.waiting_room_enabled),
        videoProvider: s.video_provider || videoProvider.getProviderInfo().provider,
        providerRoomName: s.provider_room_name || videoProvider.buildRoomName({ schoolId: s.school_id, sessionId: s.id }),
        recordingEnabled: Boolean(s.recording_enabled),
        allowStudentMic: s.allow_student_mic === undefined ? true : Boolean(s.allow_student_mic),
        allowStudentCamera: s.allow_student_camera === undefined ? true : Boolean(s.allow_student_camera),
        allowStudentScreenShare: Boolean(s.allow_student_screen_share),
        expectedDurationMinutes: Number(s.expected_duration_minutes ?? 45),
        controlRevision: Number(s.control_revision ?? 0),
        timezone: s.timezone,
        scheduledStartAt: s.scheduled_start_at ? new Date(s.scheduled_start_at).toISOString() : null,
        actualStartedAt: s.actual_started_at ? new Date(s.actual_started_at).toISOString() : null,
        actualEndedAt: s.actual_ended_at ? new Date(s.actual_ended_at).toISOString() : null
    });

    const notifySectionStudents = async ({ schoolId, sectionId, academicYearId, sessionId, title, body, category }) => {
        try {
            const students = await executeQuery(
                `SELECT student_id AS studentId FROM student_enrollments
                 WHERE school_id = ? AND section_id = ? AND academic_year_id = ? AND status = 'ACTIVE'`,
                [String(schoolId), String(sectionId), String(academicYearId)]
            );
            for (const st of students) {
                await executeMutation(
                    `INSERT INTO notifications (
                        public_id, school_id, recipient_user_id, category, title, message,
                        priority, action_path, source_module, is_read
                    ) VALUES (?, ?, ?, ?, ?, ?, 'HIGH', ?, 'LIVE_CLASSROOM', 0)`,
                    [
                        crypto.randomUUID(),
                        String(schoolId),
                        String(st.studentId),
                        category,
                        title,
                        body,
                        `/student/live-classroom?sessionId=${sessionId}`
                    ]
                ).catch(() => {});
            }
        } catch {
            // Notifications are best-effort and must not block session transitions
        }
    };

    const getStudioSectionsForLesson = async (schoolId, lessonId) => {
        if (!lessonId) return [];
        const rows = await executeQuery(
            `SELECT id, public_id AS publicId, section_type AS sectionType, title,
                    content_text AS contentText, origin, source_locator AS sourceLocator, sort_order AS sortOrder
             FROM teacher_lesson_sections
             WHERE school_id = ? AND lesson_id = ?
             ORDER BY sort_order ASC, id ASC`,
            [String(schoolId), String(lessonId)]
        );
        return rows.map((r) => ({
            id: String(r.id),
            publicId: r.publicId,
            sectionType: r.sectionType,
            title: r.title,
            contentText: r.contentText,
            origin: r.origin,
            sourceLocator: r.sourceLocator ?? null,
            sortOrder: Number(r.sortOrder)
        }));
    };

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
                 presentation_mode = COALESCE(?, presentation_mode),
                 current_stage_id = CASE WHEN ? THEN ? ELSE current_stage_id END,
                 current_block_id = CASE WHEN ? THEN ? ELSE current_block_id END,
                 current_slide_id = CASE WHEN ? THEN ? ELSE current_slide_id END,
                 active_section_index = COALESCE(?, active_section_index),
                 active_presenter_user_id = CASE WHEN ? THEN ? ELSE active_presenter_user_id END,
                 screen_sharing_user_id = CASE WHEN ? THEN ? ELSE screen_sharing_user_id END,
                 zoom_level = COALESCE(?, zoom_level),
                 active_activity_instance_id = CASE WHEN ? THEN ? ELSE active_activity_instance_id END,
                 playback_position_ms = COALESCE(?, playback_position_ms),
                 state_revision = ?,
                 last_sequence_number = ?
             WHERE school_id = ? AND session_id = ?`,
            [
                newStateValues?.presentationStatus ?? null,
                newStateValues?.presentationMode ?? null,
                newStateValues && "stageId" in newStateValues ? 1 : 0, newStateValues?.stageId ?? null,
                newStateValues && "blockId" in newStateValues ? 1 : 0, newStateValues?.blockId ?? null,
                newStateValues && "slideId" in newStateValues ? 1 : 0, newStateValues?.slideId ?? null,
                newStateValues?.activeSectionIndex ?? null,
                newStateValues && "activePresenterUserId" in newStateValues ? 1 : 0, newStateValues?.activePresenterUserId ?? null,
                newStateValues && "screenSharingUserId" in newStateValues ? 1 : 0, newStateValues?.screenSharingUserId ?? null,
                newStateValues?.zoomLevel ?? null,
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
            }).catch(() => null);
            lessonTree = sanitizePresentationTreeForRole(rawTree, role);
        }
        const studioSections = session.lesson_id
            ? await getStudioSectionsForLesson(schoolId, session.lesson_id)
            : [];
        return {
            session: formatSessionDto(session),
            provider: videoProvider.getProviderInfo(),
            presentationState: {
                presentationStatus: state?.presentation_status ?? "IDLE",
                presentationMode: state?.presentation_mode ?? "CAMERA",
                activeSectionIndex: Number(state?.active_section_index ?? 0),
                activePresenterUserId: state?.active_presenter_user_id ? String(state.active_presenter_user_id) : null,
                screenSharingUserId: state?.screen_sharing_user_id ? String(state.screen_sharing_user_id) : null,
                zoomLevel: Number(state?.zoom_level ?? 100),
                currentStageId: state?.current_stage_id ? String(state.current_stage_id) : null,
                currentBlockId: state?.current_block_id ? String(state.current_block_id) : null,
                currentSlideId: state?.current_slide_id ? String(state.current_slide_id) : null,
                activeActivityInstanceId: state?.active_activity_instance_id ? String(state.active_activity_instance_id) : null,
                playbackPositionMs: Number(state?.playback_position_ms ?? 0),
                stateRevision: Number(state?.state_revision ?? 0),
                lastSequenceNumber: Number(state?.last_sequence_number ?? 0)
            },
            lesson: lessonTree,
            studioSections
        };
    };

    let serviceInstance;

    // Register /ws/live-classroom WebSocket handler (state sync + WebRTC signaling + presence)
    wsGateway.registerNamespace("/ws/live-classroom", {
        async authorizeUpgrade({ user, url }) {
            const sessionId = url.searchParams.get("sessionId");
            if (!sessionId || !/^[1-9]\d*$/.test(sessionId)) {
                return null;
            }
            await assertSessionParticipantOrHost(user.schoolId, user.userId, user.role, sessionId);
            const uRows = await executeQuery(`SELECT name FROM users WHERE school_id = ? AND id = ? LIMIT 1`, [String(user.schoolId), String(user.userId)]);
            return {
                roomKey: `school:${user.schoolId}:session:${sessionId}`,
                sessionId: String(sessionId),
                role: user.role,
                userName: uRows[0]?.name || user.role
            };
        },
        async onConnect(client) {
            const roomKey = client.channelMeta.roomKey;
            const sessionId = client.channelMeta.sessionId;
            await executeMutation(
                `UPDATE classroom_session_participants
                 SET connection_status = 'CONNECTED', last_seen_at = CURRENT_TIMESTAMP(3)
                 WHERE school_id = ? AND session_id = ? AND user_id = ?`,
                [String(client.user.schoolId), String(sessionId), String(client.user.userId)]
            ).catch(() => {});

            const snap = await serviceInstance.getSessionSnapshot({
                schoolId: client.user.schoolId,
                userId: client.user.userId,
                role: client.user.role,
                sessionId
            }).catch(() => null);
            client.send({
                eventType: "SYNC.SNAPSHOT",
                type: "SYNC.SNAPSHOT",
                sessionId,
                payload: snap
            });

            const peers = wsGateway.getRoomPeers ? wsGateway.getRoomPeers(roomKey) : [];
            client.send({
                eventType: "PRESENCE.LIST",
                type: "PRESENCE.LIST",
                sessionId,
                payload: { peers }
            });
            wsGateway.broadcastToRoom(roomKey, {
                eventType: "PRESENCE.JOINED",
                type: "PRESENCE.JOINED",
                sessionId,
                payload: {
                    userId: String(client.user.userId),
                    role: client.user.role,
                    name: client.channelMeta.userName
                }
            }, { filter: (c) => c.id !== client.id });
        },
        async onMessage(client, msg) {
            const sessionId = client.channelMeta.sessionId;
            const roomKey = client.channelMeta.roomKey;
            const type = msg?.type;

            if (type === "SYNC.RESUME") {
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
                return;
            }

            // Authenticated WebRTC signaling relay (strictly scoped to same school + session room!)
            if (["RTC.OFFER", "RTC.ANSWER", "RTC.ICE_CANDIDATE"].includes(type)) {
                const targetUserId = msg?.targetUserId ? String(msg.targetUserId) : null;
                if (!targetUserId || !/^[1-9]\d*$/.test(targetUserId)) return;
                if (typeof wsGateway.sendToUserInRoom === "function") {
                    wsGateway.sendToUserInRoom(roomKey, targetUserId, {
                        eventType: type,
                        type,
                        sessionId,
                        fromUserId: String(client.user.userId),
                        fromRole: client.user.role,
                        fromName: client.channelMeta.userName,
                        payload: msg.payload ?? null
                    });
                }
                return;
            }

            if (type === "RTC.PEER_READY") {
                wsGateway.broadcastToRoom(roomKey, {
                    eventType: "RTC.PEER_READY",
                    type: "RTC.PEER_READY",
                    sessionId,
                    fromUserId: String(client.user.userId),
                    fromRole: client.user.role,
                    fromName: client.channelMeta.userName
                }, { filter: (c) => c.id !== client.id });
                return;
            }

            // Broadcast track metadata (cameraStreamId, screenStreamId, mute/cam/screen flags)
            // strictly to authorized peers in the same school+session room.
            if (type === "RTC.TRACK_META") {
                const payload = msg?.payload && typeof msg.payload === "object" ? msg.payload : {};
                const sanitized = {
                    cameraStreamId: typeof payload.cameraStreamId === "string" ? payload.cameraStreamId.slice(0, 128) : null,
                    screenStreamId: typeof payload.screenStreamId === "string" ? payload.screenStreamId.slice(0, 128) : null,
                    micEnabled: Boolean(payload.micEnabled),
                    cameraEnabled: Boolean(payload.cameraEnabled),
                    screenEnabled: Boolean(payload.screenEnabled)
                };
                const targetUserId = msg?.targetUserId ? String(msg.targetUserId) : null;
                const envelope = {
                    eventType: "RTC.TRACK_META",
                    type: "RTC.TRACK_META",
                    sessionId,
                    fromUserId: String(client.user.userId),
                    fromRole: client.user.role,
                    fromName: client.channelMeta.userName,
                    payload: sanitized
                };
                if (targetUserId && /^[1-9]\d*$/.test(targetUserId) && typeof wsGateway.sendToUserInRoom === "function") {
                    wsGateway.sendToUserInRoom(roomKey, targetUserId, envelope);
                } else {
                    wsGateway.broadcastToRoom(roomKey, envelope, { filter: (c) => c.id !== client.id });
                }
                return;
            }
        },
        async onDisconnect(client) {
            const roomKey = client.channelMeta.roomKey;
            const sessionId = client.channelMeta.sessionId;
            await executeMutation(
                `UPDATE classroom_session_participants
                 SET connection_status = 'DISCONNECTED', last_seen_at = CURRENT_TIMESTAMP(3)
                 WHERE school_id = ? AND session_id = ? AND user_id = ?`,
                [String(client.user.schoolId), String(sessionId), String(client.user.userId)]
            ).catch(() => {});
            wsGateway.broadcastToRoom(roomKey, {
                eventType: "PRESENCE.LEFT",
                type: "PRESENCE.LEFT",
                sessionId,
                payload: { userId: String(client.user.userId) }
            });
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
            const studioLessonRows = await executeQuery(
                `SELECT l.id AS lessonId, l.title, l.class_id AS classId, c.name AS className,
                        l.subject_id AS subjectId, s.name AS subjectName,
                        l.current_published_version_id AS currentPublishedVersionId,
                        l.updated_at AS updatedAt,
                        (SELECT COUNT(*) FROM teacher_lesson_sections tls WHERE tls.school_id = l.school_id AND tls.lesson_id = l.id) AS sectionCount
                 FROM lessons l
                 INNER JOIN classes c ON c.school_id = l.school_id AND c.id = l.class_id
                 INNER JOIN subjects s ON s.school_id = l.school_id AND s.id = l.subject_id
                 WHERE l.school_id = ? AND l.created_by = ? AND l.status = 'ACTIVE'
                 ORDER BY l.updated_at DESC
                 LIMIT 100`,
                [String(schoolId), String(teacherId)]
            );
            return {
                classes: classesList,
                publishedLessons: lessonsData.lessons,
                studioLessons: studioLessonRows.map((r) => ({
                    lessonId: String(r.lessonId),
                    title: r.title,
                    classId: String(r.classId),
                    className: r.className,
                    subjectId: String(r.subjectId),
                    subjectName: r.subjectName,
                    currentPublishedVersionId: r.currentPublishedVersionId ? String(r.currentPublishedVersionId) : null,
                    sectionCount: Number(r.sectionCount ?? 0),
                    updatedAt: r.updatedAt
                })),
                videoProvider: videoProvider.getProviderInfo()
            };
        },

        getProviderConfig() {
            return {
                ...videoProvider.getProviderInfo(),
                iceServers: videoProvider.getIceServers()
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

            if (payload.scheduledStartAt) {
                const overlap = await repository.findOverlappingSession({
                    schoolId,
                    teacherId,
                    sectionId: payload.sectionId,
                    scheduledStartAt: payload.scheduledStartAt,
                    durationMinutes: payload.expectedDurationMinutes ?? 45
                });
                if (overlap) {
                    throw new ConflictError(
                        `Scheduling conflict with "${overlap.sessionTitle}"`,
                        { conflictingSessionId: String(overlap.id), scheduledStartAt: overlap.scheduledStartAt },
                        "SCHEDULE_CONFLICT"
                    );
                }
            }

            const providerInfo = videoProvider.getProviderInfo();
            const session = await withTransaction(async (connection) => {
                const created = await repository.createSession({
                    schoolId,
                    academicYearId: secRows[0].academicYearId,
                    classId: secRows[0].classId,
                    sectionId: payload.sectionId,
                    subjectId: payload.subjectId,
                    topicId: payload.topicId ?? null,
                    teacherId,
                    lessonId: payload.lessonId ?? null,
                    lessonVersionId: payload.lessonVersionId ?? null,
                    lessonScheduleId: payload.lessonScheduleId ?? null,
                    timetableOccurrenceId: payload.timetableOccurrenceId ?? null,
                    sessionTitle: payload.sessionTitle,
                    description: payload.description ?? null,
                    meetingInstructions: payload.meetingInstructions ?? null,
                    waitingRoomEnabled: payload.waitingRoomEnabled,
                    scheduledStartAt: payload.scheduledStartAt ?? null,
                    expectedDurationMinutes: payload.expectedDurationMinutes ?? 45,
                    timezone: resolveSafeTimezone(secRows[0].timezone),
                    videoProvider: providerInfo.provider,
                    recordingEnabled: Boolean(payload.recordingEnabled && providerInfo.supportsRecording),
                    allowStudentMic: payload.allowStudentMic ?? true,
                    allowStudentCamera: payload.allowStudentCamera ?? true,
                    allowStudentScreenShare: payload.allowStudentScreenShare ?? false,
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

            if (payload.scheduledStartAt) {
                notifySectionStudents({
                    schoolId,
                    sectionId: payload.sectionId,
                    academicYearId: secRows[0].academicYearId,
                    sessionId: String(session.id),
                    title: `Live Class Scheduled: ${session.session_title}`,
                    body: `A live class is scheduled for ${new Date(payload.scheduledStartAt).toLocaleString()}.`,
                    category: "LIVE_CLASS_SCHEDULED"
                }).catch(() => {});
            }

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
                         description = CASE WHEN ? THEN ? ELSE description END,
                         meeting_instructions = CASE WHEN ? THEN ? ELSE meeting_instructions END,
                         waiting_room_enabled = COALESCE(?, waiting_room_enabled),
                         scheduled_start_at = CASE WHEN ? THEN ? ELSE scheduled_start_at END,
                         expected_duration_minutes = COALESCE(?, expected_duration_minutes),
                         recording_enabled = COALESCE(?, recording_enabled),
                         allow_student_mic = COALESCE(?, allow_student_mic),
                         allow_student_camera = COALESCE(?, allow_student_camera),
                         allow_student_screen_share = COALESCE(?, allow_student_screen_share)
                     WHERE school_id = ? AND id = ?`,
                    [
                        cleanTitle,
                        payload.description !== undefined ? 1 : 0, payload.description ?? null,
                        payload.meetingInstructions !== undefined ? 1 : 0, payload.meetingInstructions ?? null,
                        payload.waitingRoomEnabled !== undefined ? (payload.waitingRoomEnabled ? 1 : 0) : null,
                        payload.scheduledStartAt !== undefined ? 1 : 0,
                        payload.scheduledStartAt ? toMysqlDatetime3(payload.scheduledStartAt) : null,
                        payload.expectedDurationMinutes ?? null,
                        payload.recordingEnabled !== undefined ? (payload.recordingEnabled ? 1 : 0) : null,
                        payload.allowStudentMic !== undefined ? (payload.allowStudentMic ? 1 : 0) : null,
                        payload.allowStudentCamera !== undefined ? (payload.allowStudentCamera ? 1 : 0) : null,
                        payload.allowStudentScreenShare !== undefined ? (payload.allowStudentScreenShare ? 1 : 0) : null,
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
                return { dto: formatSessionDto(updated), rawAcademicYearId: updated.academic_year_id, broadcast };
            });

            txResult.broadcast.afterCommit();
            if (action === "start") {
                notifySectionStudents({
                    schoolId,
                    sectionId: txResult.dto.sectionId,
                    academicYearId: txResult.rawAcademicYearId,
                    sessionId: String(sessionId),
                    title: `Live Class Started: ${txResult.dto.sessionTitle}`,
                    body: "Your teacher has started the live classroom. Join now!",
                    category: "LIVE_CLASS_STARTED"
                }).catch(() => {});
            }
            if (action === "end") {
                // Finalize participant attendance durations & status
                const parts = await executeQuery(
                    `SELECT id, user_id AS userId, participant_status AS participantStatus, last_joined_at AS lastJoinedAt, total_duration_seconds AS totalDurationSeconds
                     FROM classroom_session_participants WHERE school_id = ? AND session_id = ? AND participant_role = 'STUDENT'`,
                    [String(schoolId), String(sessionId)]
                );
                const expectedMin = Number(txResult.dto.expectedDurationMinutes || 45);
                const presentThresholdSec = Math.max(60, Math.round(expectedMin * 60 * 0.5));
                for (const p of parts) {
                    let finalSec = Number(p.totalDurationSeconds || 0);
                    if (p.participantStatus === "JOINED" && p.lastJoinedAt) {
                        finalSec += Math.max(0, Math.round((Date.now() - new Date(p.lastJoinedAt).getTime()) / 1000));
                    }
                    const attStatus = finalSec >= presentThresholdSec ? "PRESENT" : (finalSec > 0 ? "PARTIAL" : "ABSENT");
                    await executeMutation(
                        `UPDATE classroom_session_participants
                         SET total_duration_seconds = ?, attendance_status = ?,
                             connection_status = 'DISCONNECTED',
                             last_left_at = CASE WHEN participant_status = 'JOINED' THEN CURRENT_TIMESTAMP(3) ELSE last_left_at END
                         WHERE school_id = ? AND id = ?`,
                        [finalSec, attStatus, String(schoolId), String(p.id)]
                    ).catch(() => {});
                    await repository.recordAttendanceEvent({
                        schoolId,
                        sessionId,
                        participantId: p.id,
                        userId: p.userId,
                        eventType: "SESSION_END",
                        metadata: { totalDurationSeconds: finalSec, attendanceStatus: attStatus }
                    }).catch(() => {});
                }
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

                let attendanceEvtType = "JOIN";
                if (existing) {
                    const isRejoin = existing.participant_status === "LEFT" || existing.connection_status === "DISCONNECTED";
                    attendanceEvtType = isRejoin ? "REJOIN" : "JOIN";
                    await executeMutation(
                        `UPDATE classroom_session_participants
                         SET participant_status = ?, connection_status = 'CONNECTED',
                             rejoin_count = rejoin_count + ?,
                             first_joined_at = COALESCE(first_joined_at, CURRENT_TIMESTAMP(3)),
                             last_joined_at = CURRENT_TIMESTAMP(3), last_seen_at = CURRENT_TIMESTAMP(3)
                         WHERE school_id = ? AND id = ?`,
                        [targetParticipantStatus, isRejoin ? 1 : 0, String(schoolId), String(existing.id)],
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

                const updatedPart = await repository.findParticipant(schoolId, sessionId, userId, connection);
                await repository.recordAttendanceEvent({
                    schoolId,
                    sessionId,
                    participantId: updatedPart.id,
                    userId,
                    eventType: attendanceEvtType
                }, connection).catch(() => {});

                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "PARTICIPANT_JOINED",
                    actorUserId: userId,
                    actorRole: role,
                    payload: { userId: String(userId), participantRole: role, participantStatus: targetParticipantStatus }
                }, connection);

                return { participant: updatedPart, session, broadcast };
            });

            txResult.broadcast.afterCommit();
            const uRows = await executeQuery(`SELECT name FROM users WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(userId)]);
            const mediaToken = videoProvider.createParticipantToken({
                schoolId,
                sessionId,
                roomName: txResult.session.provider_room_name,
                userId,
                userName: uRows[0]?.name || role,
                role,
                permissions: {
                    allowStudentMic: Boolean(txResult.session.allow_student_mic),
                    allowStudentCamera: Boolean(txResult.session.allow_student_camera),
                    allowStudentScreenShare: Boolean(txResult.session.allow_student_screen_share)
                }
            });
            return {
                sessionId: String(sessionId),
                participantId: String(txResult.participant.id),
                participantStatus: txResult.participant.participant_status,
                connectionStatus: txResult.participant.connection_status,
                wsPath: `/ws/live-classroom?sessionId=${sessionId}`,
                mediaToken
            };
        },

        async leaveSession({ schoolId, userId, role, sessionId }) {
            const txResult = await withTransaction(async (connection) => {
                const { participant } = await assertSessionParticipantOrHost(schoolId, userId, role, sessionId, connection, { allowWaiting: true });
                if (!participant) throw new NotFoundError("Participant record not found");
                const deltaSec = participant.last_joined_at
                    ? Math.max(0, Math.round((Date.now() - new Date(participant.last_joined_at).getTime()) / 1000))
                    : 0;
                await executeMutation(
                    `UPDATE classroom_session_participants
                     SET participant_status = 'LEFT', connection_status = 'DISCONNECTED',
                         is_hand_raised = 0, total_duration_seconds = total_duration_seconds + ?,
                         last_left_at = CURRENT_TIMESTAMP(3)
                     WHERE school_id = ? AND id = ?`,
                    [deltaSec, String(schoolId), String(participant.id)],
                    connection
                );
                await repository.recordAttendanceEvent({
                    schoolId,
                    sessionId,
                    participantId: participant.id,
                    userId,
                    eventType: "LEAVE",
                    metadata: { sessionSegmentSeconds: deltaSec }
                }, connection).catch(() => {});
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

        // --- Live Classroom v2: Provider Token, Reschedule, Studio Presentation, Media State, Hand Raise, Mute, Attendance, Recordings ---
        async issueMediaToken({ schoolId, userId, role, sessionId }) {
            const { session } = await assertSessionParticipantOrHost(schoolId, userId, role, sessionId);
            const uRows = await executeQuery(`SELECT name FROM users WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(userId)]);
            return videoProvider.createParticipantToken({
                schoolId,
                sessionId,
                roomName: session.provider_room_name,
                userId,
                userName: uRows[0]?.name || role,
                role,
                permissions: {
                    allowStudentMic: Boolean(session.allow_student_mic),
                    allowStudentCamera: Boolean(session.allow_student_camera),
                    allowStudentScreenShare: Boolean(session.allow_student_screen_share)
                }
            });
        },

        async rescheduleSession({ schoolId, teacherId, sessionId, scheduledStartAt, expectedDurationMinutes }) {
            const session = await assertSessionHost(schoolId, teacherId, sessionId);
            if (!["CREATED", "WAITING"].includes(session.session_status)) {
                throw new ConflictError("Only scheduled or waiting sessions can be rescheduled", null, "SESSION_ALREADY_STARTED");
            }
            const dur = expectedDurationMinutes ?? Number(session.expected_duration_minutes ?? 45);
            const overlap = await repository.findOverlappingSession({
                schoolId, teacherId, sectionId: session.section_id,
                scheduledStartAt, durationMinutes: dur, excludeSessionId: sessionId
            });
            if (overlap) {
                throw new ConflictError(`Scheduling conflict with "${overlap.sessionTitle}"`, { conflictingSessionId: String(overlap.id) }, "SCHEDULE_CONFLICT");
            }
            await executeMutation(
                `UPDATE classroom_sessions SET scheduled_start_at = ?, expected_duration_minutes = ? WHERE school_id = ? AND id = ?`,
                [toMysqlDatetime3(scheduledStartAt), dur, String(schoolId), String(sessionId)]
            );
            const updated = await repository.findSessionInSchool(schoolId, sessionId);
            return formatSessionDto(updated);
        },

        async setPresentationMode({ schoolId, teacherId, sessionId, mode, activeSectionIndex, zoomLevel }) {
            const txResult = await withTransaction(async (connection) => {
                await assertSessionHost(schoolId, teacherId, sessionId, connection, true);
                const newStateValues = {
                    presentationMode: mode,
                    activePresenterUserId: mode === "CAMERA" ? null : String(teacherId),
                    screenSharingUserId: mode === "SCREEN_SHARE" ? String(teacherId) : null
                };
                if (activeSectionIndex !== undefined) newStateValues.activeSectionIndex = Number(activeSectionIndex);
                if (zoomLevel !== undefined) newStateValues.zoomLevel = Number(zoomLevel);

                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "PRESENTATION_MODE_CHANGED",
                    actorUserId: teacherId,
                    actorRole: "TEACHER",
                    payload: {
                        presentationMode: mode,
                        activeSectionIndex: activeSectionIndex !== undefined ? Number(activeSectionIndex) : undefined,
                        zoomLevel: zoomLevel !== undefined ? Number(zoomLevel) : undefined,
                        screenSharingUserId: newStateValues.screenSharingUserId
                    },
                    newStateValues,
                    isPresentationMutation: true
                }, connection);
                return { broadcast };
            });
            txResult.broadcast.afterCommit();
            return { sessionId: String(sessionId), presentationMode: mode, activeSectionIndex, zoomLevel, stateRevision: txResult.broadcast.stateRevision };
        },

        async attachStudioLesson({ schoolId, teacherId, sessionId, lessonId, lessonVersionId = null, startPresenting = true }) {
            const txResult = await withTransaction(async (connection) => {
                await assertSessionHost(schoolId, teacherId, sessionId, connection, true);
                const lRows = await executeQuery(
                    `SELECT id, title, created_by AS createdBy, current_published_version_id AS pubVerId FROM lessons WHERE school_id = ? AND id = ? LIMIT 1`,
                    [String(schoolId), String(lessonId)],
                    connection
                );
                const lesson = lRows[0];
                if (!lesson) throw new NotFoundError("Lesson not found");
                if (String(lesson.createdBy) !== String(teacherId)) {
                    throw new ForbiddenError("You can only present lessons you own", "LESSON_OWNERSHIP_DENIED");
                }
                const resolvedVerId = lessonVersionId || (lesson.pubVerId ? String(lesson.pubVerId) : null);
                await executeMutation(
                    `UPDATE classroom_sessions SET lesson_id = ?, lesson_version_id = ? WHERE school_id = ? AND id = ?`,
                    [String(lessonId), resolvedVerId, String(schoolId), String(sessionId)],
                    connection
                );
                const studioSections = await getStudioSectionsForLesson(schoolId, lessonId);
                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "PRESENTATION_LESSON_ATTACHED",
                    actorUserId: teacherId,
                    actorRole: "TEACHER",
                    payload: {
                        lessonId: String(lessonId),
                        lessonTitle: lesson.title,
                        lessonVersionId: resolvedVerId,
                        presentationMode: startPresenting ? "LESSON_STUDIO" : undefined,
                        activeSectionIndex: 0
                    },
                    newStateValues: {
                        ...(startPresenting ? { presentationMode: "LESSON_STUDIO", activePresenterUserId: String(teacherId), screenSharingUserId: null } : {}),
                        activeSectionIndex: 0
                    },
                    isPresentationMutation: true
                }, connection);
                return { lessonTitle: lesson.title, studioSections, broadcast };
            });
            txResult.broadcast.afterCommit();
            return {
                sessionId: String(sessionId),
                lessonId: String(lessonId),
                lessonTitle: txResult.lessonTitle,
                studioSections: txResult.studioSections,
                presentationMode: startPresenting ? "LESSON_STUDIO" : undefined
            };
        },

        async updateMediaState({ schoolId, userId, role, sessionId, isMicMuted, isCameraOff }) {
            const txResult = await withTransaction(async (connection) => {
                const { participant } = await assertSessionParticipantOrHost(schoolId, userId, role, sessionId, connection);
                if (!participant) throw new NotFoundError("Participant record not found");
                if (role === "STUDENT" && isMicMuted === false && Number(participant.can_speak) === 0) {
                    throw new ForbiddenError("Your microphone is muted by the teacher", "MIC_MUTED_BY_HOST");
                }
                const nextMic = isMicMuted !== undefined ? (isMicMuted ? 1 : 0) : participant.is_mic_muted;
                const nextCam = isCameraOff !== undefined ? (isCameraOff ? 1 : 0) : participant.is_camera_off;
                await executeMutation(
                    `UPDATE classroom_session_participants SET is_mic_muted = ?, is_camera_off = ?, last_seen_at = CURRENT_TIMESTAMP(3) WHERE school_id = ? AND id = ?`,
                    [nextMic, nextCam, String(schoolId), String(participant.id)],
                    connection
                );
                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "MEDIA_STATE_UPDATED",
                    actorUserId: userId,
                    actorRole: role,
                    payload: { userId: String(userId), isMicMuted: Boolean(nextMic), isCameraOff: Boolean(nextCam) }
                }, connection);
                return { isMicMuted: Boolean(nextMic), isCameraOff: Boolean(nextCam), broadcast };
            });
            txResult.broadcast.afterCommit();
            return { userId: String(userId), isMicMuted: txResult.isMicMuted, isCameraOff: txResult.isCameraOff };
        },

        async setHandState({ schoolId, userId, role, sessionId, raised, targetUserId = null }) {
            const txResult = await withTransaction(async (connection) => {
                await assertSessionParticipantOrHost(schoolId, userId, role, sessionId, connection);
                const resolvedUserId = (role === "TEACHER" && targetUserId) ? String(targetUserId) : String(userId);
                if (role === "STUDENT" && targetUserId && String(targetUserId) !== String(userId)) {
                    throw new ForbiddenError("Students can only raise or lower their own hand", "FORBIDDEN");
                }
                await executeMutation(
                    `UPDATE classroom_session_participants
                     SET is_hand_raised = ?, hand_raised_at = CASE WHEN ? THEN CURRENT_TIMESTAMP(3) ELSE NULL END
                     WHERE school_id = ? AND session_id = ? AND user_id = ?`,
                    [raised ? 1 : 0, raised ? 1 : 0, String(schoolId), String(sessionId), resolvedUserId],
                    connection
                );
                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: raised ? "HAND_RAISED" : "HAND_LOWERED",
                    actorUserId: userId,
                    actorRole: role,
                    payload: { userId: resolvedUserId, isHandRaised: Boolean(raised) }
                }, connection);
                return { userId: resolvedUserId, isHandRaised: Boolean(raised), broadcast };
            });
            txResult.broadcast.afterCommit();
            return { userId: txResult.userId, isHandRaised: txResult.isHandRaised };
        },

        async muteParticipant({ schoolId, teacherId, sessionId, participantId, canSpeak = false, muteMic = true }) {
            const txResult = await withTransaction(async (connection) => {
                await assertSessionHost(schoolId, teacherId, sessionId, connection);
                const rows = await executeQuery(
                    `SELECT * FROM classroom_session_participants WHERE school_id = ? AND session_id = ? AND (id = ? OR user_id = ?) LIMIT 1`,
                    [String(schoolId), String(sessionId), String(participantId), String(participantId)],
                    connection
                );
                if (!rows[0]) throw new NotFoundError("Participant not found");
                if (String(rows[0].user_id) === String(teacherId)) {
                    throw new UnprocessableEntityError("Cannot mute host via participant moderation", "VALIDATION_FAILED");
                }
                // Note: Teacher can ONLY mute or revoke/grant permission; never silently force a student's mic/camera ON.
                await executeMutation(
                    `UPDATE classroom_session_participants
                     SET can_speak = ?, is_mic_muted = CASE WHEN ? THEN 1 ELSE is_mic_muted END
                     WHERE school_id = ? AND id = ?`,
                    [canSpeak ? 1 : 0, muteMic ? 1 : 0, String(schoolId), String(rows[0].id)],
                    connection
                );
                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "PARTICIPANT_MUTED_BY_HOST",
                    actorUserId: teacherId,
                    actorRole: "TEACHER",
                    payload: { userId: String(rows[0].user_id), participantId: String(rows[0].id), canSpeak: Boolean(canSpeak), muteMic: Boolean(muteMic) }
                }, connection);
                return { userId: String(rows[0].user_id), broadcast };
            });
            txResult.broadcast.afterCommit();
            return { participantId: String(participantId), userId: txResult.userId, canSpeak: Boolean(canSpeak), isMicMuted: Boolean(muteMic) };
        },

        async updateSessionPermissions({ schoolId, teacherId, sessionId, payload }) {
            const txResult = await withTransaction(async (connection) => {
                await assertSessionHost(schoolId, teacherId, sessionId, connection, true);
                await executeMutation(
                    `UPDATE classroom_sessions
                     SET allow_student_mic = COALESCE(?, allow_student_mic),
                         allow_student_camera = COALESCE(?, allow_student_camera),
                         allow_student_screen_share = COALESCE(?, allow_student_screen_share),
                         recording_enabled = COALESCE(?, recording_enabled)
                     WHERE school_id = ? AND id = ?`,
                    [
                        payload.allowStudentMic !== undefined ? (payload.allowStudentMic ? 1 : 0) : null,
                        payload.allowStudentCamera !== undefined ? (payload.allowStudentCamera ? 1 : 0) : null,
                        payload.allowStudentScreenShare !== undefined ? (payload.allowStudentScreenShare ? 1 : 0) : null,
                        payload.recordingEnabled !== undefined ? (payload.recordingEnabled ? 1 : 0) : null,
                        String(schoolId), String(sessionId)
                    ],
                    connection
                );
                const updated = await repository.findSessionInSchool(schoolId, sessionId, connection);
                const broadcast = await recordAndBroadcast({
                    schoolId,
                    sessionId,
                    eventType: "SESSION_PERMISSIONS_UPDATED",
                    actorUserId: teacherId,
                    actorRole: "TEACHER",
                    payload: {
                        allowStudentMic: Boolean(updated.allow_student_mic),
                        allowStudentCamera: Boolean(updated.allow_student_camera),
                        allowStudentScreenShare: Boolean(updated.allow_student_screen_share),
                        recordingEnabled: Boolean(updated.recording_enabled)
                    }
                }, connection);
                return { dto: formatSessionDto(updated), broadcast };
            });
            txResult.broadcast.afterCommit();
            return txResult.dto;
        },

        async getAttendanceReport({ schoolId, teacherId, sessionId }) {
            const session = await assertSessionHost(schoolId, teacherId, sessionId);
            const [participants, events] = await Promise.all([
                repository.listParticipants(schoolId, sessionId),
                repository.listAttendanceEvents(schoolId, sessionId)
            ]);
            const enrolled = await executeQuery(
                `SELECT u.id AS userId, u.name, u.email
                 FROM student_enrollments se
                 INNER JOIN users u ON u.school_id = se.school_id AND u.id = se.student_id
                 WHERE se.school_id = ? AND se.section_id = ? AND se.academic_year_id = ? AND se.status = 'ACTIVE'
                 ORDER BY u.name ASC`,
                [String(schoolId), String(session.section_id), String(session.academic_year_id)]
            );
            const byUser = new Map(participants.map((p) => [String(p.userId), p]));
            const roster = enrolled.map((st) => {
                const p = byUser.get(String(st.userId));
                let liveDurationSec = Number(p?.totalDurationSeconds ?? 0);
                if (p && p.participantStatus === "JOINED" && p.lastJoinedAt && session.session_status !== "COMPLETED") {
                    liveDurationSec += Math.max(0, Math.round((Date.now() - new Date(p.lastJoinedAt).getTime()) / 1000));
                }
                return {
                    userId: String(st.userId),
                    name: st.name,
                    email: st.email,
                    joined: Boolean(p),
                    participantStatus: p?.participantStatus ?? "NOT_JOINED",
                    firstJoinedAt: p?.firstJoinedAt ? new Date(p.firstJoinedAt).toISOString() : null,
                    lastLeftAt: p?.lastLeftAt ? new Date(p.lastLeftAt).toISOString() : null,
                    rejoinCount: Number(p?.rejoinCount ?? 0),
                    totalDurationSeconds: liveDurationSec,
                    attendanceStatus: p?.attendanceStatus ?? (p ? "PARTIAL" : "ABSENT")
                };
            });
            return {
                session: formatSessionDto(session),
                summary: {
                    totalEnrolled: roster.length,
                    totalJoined: roster.filter((r) => r.joined).length,
                    presentCount: roster.filter((r) => r.attendanceStatus === "PRESENT").length,
                    partialCount: roster.filter((r) => r.attendanceStatus === "PARTIAL").length,
                    absentCount: roster.filter((r) => r.attendanceStatus === "ABSENT").length
                },
                roster,
                events: events.map((e) => ({
                    id: String(e.id),
                    userId: String(e.userId),
                    eventType: e.eventType,
                    occurredAt: new Date(e.occurredAt).toISOString(),
                    metadata: parseJson(e.metadata, null)
                }))
            };
        },

        async listRecordings({ schoolId, userId, role, sessionId }) {
            await assertSessionParticipantOrHost(schoolId, userId, role, sessionId);
            const items = await repository.listRecordingsForSession(schoolId, sessionId, role);
            return {
                provider: videoProvider.getProviderInfo(),
                items: items.map((r) => ({ ...r, id: String(r.id), sessionId: String(r.sessionId), consentConfirmed: Boolean(r.consentConfirmed) }))
            };
        },

        async startRecording({ schoolId, teacherId, sessionId, title, consentConfirmed }) {
            const session = await assertSessionHost(schoolId, teacherId, sessionId);
            if (!consentConfirmed) {
                throw new UnprocessableEntityError("Explicit recording consent confirmation is required", "CONSENT_REQUIRED");
            }
            const recTitle = title || `${session.session_title} — Recording`;
            const started = await videoProvider.startRecording({
                roomName: session.provider_room_name || videoProvider.buildRoomName({ schoolId, sessionId }),
                title: recTitle
            });
            if (!started.supported || started.status !== "RECORDING") {
                throw new UnprocessableEntityError(
                    started.message || "Server-side recording provider is unavailable",
                    "RECORDING_PROVIDER_UNAVAILABLE"
                );
            }
            const res = await executeMutation(
                `INSERT INTO classroom_recordings (public_id, school_id, session_id, title, provider_egress_id, consent_confirmed, visibility, status, created_by)
                 VALUES (?, ?, ?, ?, ?, 1, 'TEACHER_ONLY', 'RECORDING', ?)`,
                [crypto.randomUUID(), String(schoolId), String(sessionId), recTitle, started.egressId ?? null, String(teacherId)]
            );
            wsGateway.broadcastToRoom(`school:${schoolId}:session:${sessionId}`, {
                eventType: "RECORDING_STATUS_CHANGED",
                type: "RECORDING_STATUS_CHANGED",
                sessionId: String(sessionId),
                payload: { recordingId: String(res.insertId), status: "RECORDING" }
            });
            return { recordingId: String(res.insertId), status: "RECORDING", egressId: started.egressId ?? null };
        },

        async stopRecording({ schoolId, teacherId, sessionId, recordingId }) {
            await assertSessionHost(schoolId, teacherId, sessionId);
            const rows = await executeQuery(
                `SELECT * FROM classroom_recordings WHERE school_id = ? AND session_id = ? AND id = ? LIMIT 1`,
                [String(schoolId), String(sessionId), String(recordingId)]
            );
            if (!rows[0]) throw new NotFoundError("Recording not found");
            const stopped = await videoProvider.stopRecording({ egressId: rows[0].provider_egress_id });
            const nextStatus = stopped.status === "READY" ? "READY" : "READY";
            await executeMutation(
                `UPDATE classroom_recordings SET status = ?, error_message = ? WHERE school_id = ? AND id = ?`,
                [nextStatus, stopped.message ?? null, String(schoolId), String(recordingId)]
            );
            return { recordingId: String(recordingId), status: nextStatus, warning: stopped.message ?? null };
        },

        async publishRecording({ schoolId, teacherId, sessionId, recordingId }) {
            await assertSessionHost(schoolId, teacherId, sessionId);
            const rows = await executeQuery(
                `SELECT id, status FROM classroom_recordings WHERE school_id = ? AND session_id = ? AND id = ? LIMIT 1`,
                [String(schoolId), String(sessionId), String(recordingId)]
            );
            if (!rows[0]) throw new NotFoundError("Recording not found");
            if (rows[0].status !== "READY") {
                throw new ConflictError("Only READY recordings can be published to students", null, "RECORDING_NOT_READY");
            }
            await executeMutation(
                `UPDATE classroom_recordings SET visibility = 'SECTION_STUDENTS' WHERE school_id = ? AND id = ?`,
                [String(schoolId), String(recordingId)]
            );
            return { recordingId: String(recordingId), visibility: "SECTION_STUDENTS" };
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
