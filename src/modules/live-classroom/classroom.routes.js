import { Router } from "express";

import { authenticate } from "../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../middlewares/authorize.middleware.js";
import { validate } from "../../middlewares/validate.middleware.js";
import { createRateLimiter } from "../../middlewares/rate-limit.middleware.js";
import { USER_ROLES } from "../../config/constants.js";
import { env } from "../../config/env.js";

import {
    createSessionSchema,
    updateSessionSchema,
    listSessionsSchema,
    sessionIdParamSchema,
    sessionCommandRevisionSchema,
    participantActionSchema,
    reconnectSessionSchema,
    presentationCommandSchema,
    startActivitySchema,
    activityParamSchema,
    submitActivityResponseSchema,
    createQuestionSchema,
    questionStatusUpdateSchema,
    chatMessagesQuerySchema,
    sendChatMessageSchema,
    chatMessageParamSchema,
    rescheduleSessionSchema,
    presentationModeSchema,
    attachStudioLessonSchema,
    mediaStateSchema,
    handStateSchema,
    muteParticipantSchema,
    sessionPermissionsSchema,
    recordingStartSchema,
    recordingParamSchema
} from "./classroom.validator.js";

import { liveClassroomController, createLiveClassroomController } from "./classroom.controller.js";

export function createLiveClassroomRouter(controller = liveClassroomController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeTeacher = middlewareOverrides.authorizeTeacher ?? authorizeRole(USER_ROLES.TEACHER);
    const authorizeStudent = middlewareOverrides.authorizeStudent ?? authorizeRole(USER_ROLES.STUDENT);
    const authorizeTeacherOrStudent = middlewareOverrides.authorizeAny ?? authorizeRole(USER_ROLES.TEACHER, USER_ROLES.STUDENT);
    const interactRateLimiter = middlewareOverrides.interactRateLimiter ?? createRateLimiter({
        windowMs: 60_000,
        maxRequests: env.NODE_ENV === "production" ? 60 : 500,
        keyPrefix: "classroom-interact"
    });

    const teacherGuard = [auth, tenant, authorizeTeacher];
    const studentGuard = [auth, tenant, authorizeStudent];
    const participantGuard = [auth, tenant, authorizeTeacherOrStudent];

    // Reconciled routes supporting /teacher/live-classroom/* and /live-classroom/* (/student/live-classroom/* is mounted in student module)
    router.get("/teacher/live-classroom/launch-options", ...teacherGuard, controller.getLaunchOptions);
    router.get("/teacher/live-classroom/sessions", ...teacherGuard, validate(listSessionsSchema), controller.listSessions);
    router.get("/teacher/live-classroom/sessions/history", ...teacherGuard, validate(listSessionsSchema), controller.listSessions);
    router.post("/teacher/live-classroom/sessions", ...teacherGuard, validate(createSessionSchema), controller.createSession);

    router.get("/live-classroom/sessions", ...participantGuard, validate(listSessionsSchema), controller.listSessions);
    router.post("/live-classroom/sessions", ...teacherGuard, validate(createSessionSchema), controller.createSession);
    router.get("/live-classroom/sessions/:sessionId", ...participantGuard, validate(sessionIdParamSchema), controller.getSessionDetails);
    router.patch("/live-classroom/sessions/:sessionId", ...teacherGuard, validate(updateSessionSchema), controller.updateSession);
    router.get("/live-classroom/sessions/:sessionId/history", ...participantGuard, validate(sessionIdParamSchema), controller.getSessionHistory);

    router.post("/live-classroom/sessions/:sessionId/open", ...teacherGuard, validate(sessionCommandRevisionSchema), controller.openLobby);
    router.post("/live-classroom/sessions/:sessionId/open-lobby", ...teacherGuard, validate(sessionCommandRevisionSchema), controller.openLobby);
    router.post("/live-classroom/sessions/:sessionId/start", ...teacherGuard, validate(sessionCommandRevisionSchema), controller.startSession);
    router.post("/live-classroom/sessions/:sessionId/end", ...teacherGuard, validate(sessionCommandRevisionSchema), controller.endSession);
    router.post("/live-classroom/sessions/:sessionId/cancel", ...teacherGuard, validate(sessionCommandRevisionSchema), controller.cancelSession);

    router.post("/live-classroom/sessions/:sessionId/join", ...participantGuard, validate(sessionIdParamSchema), controller.joinSession);
    router.post("/live-classroom/sessions/:sessionId/leave", ...participantGuard, validate(sessionIdParamSchema), controller.leaveSession);
    router.post("/live-classroom/sessions/:sessionId/reconnect", ...participantGuard, validate(reconnectSessionSchema), controller.reconnectSession);
    router.get("/live-classroom/sessions/:sessionId/participants", ...participantGuard, validate(sessionIdParamSchema), controller.listParticipants);
    router.post("/live-classroom/sessions/:sessionId/participants/:participantId/admit", ...teacherGuard, validate(participantActionSchema), controller.admitParticipant);
    router.post("/live-classroom/sessions/:sessionId/participants/:participantId/remove", ...teacherGuard, validate(participantActionSchema), controller.removeParticipant);

    router.get("/live-classroom/sessions/:sessionId/snapshot", ...participantGuard, validate(sessionIdParamSchema), controller.getSnapshot);
    router.get("/live-classroom/sessions/:sessionId/presentation", ...participantGuard, validate(sessionIdParamSchema), controller.getSnapshot);
    router.post("/live-classroom/sessions/:sessionId/presentation/navigate", ...teacherGuard, validate(presentationCommandSchema), controller.presentationCommand("navigate"));
    router.post("/live-classroom/sessions/:sessionId/presentation/goto", ...teacherGuard, validate(presentationCommandSchema), controller.presentationCommand("goto"));
    router.post("/live-classroom/sessions/:sessionId/presentation/next", ...teacherGuard, validate(presentationCommandSchema), controller.presentationCommand("next"));
    router.post("/live-classroom/sessions/:sessionId/presentation/previous", ...teacherGuard, validate(presentationCommandSchema), controller.presentationCommand("previous"));
    router.post("/live-classroom/sessions/:sessionId/presentation/pause", ...teacherGuard, validate(presentationCommandSchema), controller.presentationCommand("pause"));
    router.post("/live-classroom/sessions/:sessionId/presentation/resume", ...teacherGuard, validate(presentationCommandSchema), controller.presentationCommand("resume"));
    router.post("/live-classroom/sessions/:sessionId/presentation/restart", ...teacherGuard, validate(presentationCommandSchema), controller.presentationCommand("restart"));

    router.get("/live-classroom/sessions/:sessionId/activities", ...participantGuard, validate(sessionIdParamSchema), controller.listActivities);
    router.post("/live-classroom/sessions/:sessionId/activities/:blockId/start", ...teacherGuard, validate(startActivitySchema), controller.startActivity);
    router.post("/live-classroom/sessions/:sessionId/activities/:activityId/responses", ...studentGuard, interactRateLimiter, validate(submitActivityResponseSchema), controller.submitActivityResponse);
    router.post("/live-classroom/sessions/:sessionId/activities/:activityId/close", ...teacherGuard, validate(activityParamSchema), controller.closeActivity);
    router.get("/live-classroom/sessions/:sessionId/activities/:activityId/results", ...participantGuard, validate(activityParamSchema), controller.getActivityResults);

    router.get("/live-classroom/sessions/:sessionId/questions", ...participantGuard, validate(sessionIdParamSchema), controller.listQuestions);
    router.post("/live-classroom/sessions/:sessionId/questions", ...participantGuard, interactRateLimiter, validate(createQuestionSchema), controller.submitQuestion);
    router.post("/live-classroom/sessions/:sessionId/questions/:questionId/review", ...teacherGuard, validate(questionStatusUpdateSchema), controller.questionAction("review"));
    router.post("/live-classroom/sessions/:sessionId/questions/:questionId/answer", ...teacherGuard, validate(questionStatusUpdateSchema), controller.questionAction("answer"));
    router.post("/live-classroom/sessions/:sessionId/questions/:questionId/resolve", ...teacherGuard, validate(questionStatusUpdateSchema), controller.questionAction("resolve"));
    router.post("/live-classroom/sessions/:sessionId/questions/:questionId/dismiss", ...teacherGuard, validate(questionStatusUpdateSchema), controller.questionAction("dismiss"));

    router.get("/live-classroom/sessions/:sessionId/messages", ...participantGuard, validate(chatMessagesQuerySchema), controller.listChatMessages);
    router.post("/live-classroom/sessions/:sessionId/messages", ...participantGuard, interactRateLimiter, validate(sendChatMessageSchema), controller.sendChatMessage);
    router.post("/live-classroom/sessions/:sessionId/messages/:messageId/remove", ...teacherGuard, validate(chatMessageParamSchema), controller.removeChatMessage);

    router.get("/live-classroom/sessions/:sessionId/summary", ...participantGuard, validate(sessionIdParamSchema), controller.getSessionSummary);

    // Live Classroom v2: provider config, media access token, scheduling, Teaching Studio sync, media state, hands, mute, attendance & recordings
    router.get("/live-classroom/provider-config", ...participantGuard, controller.getProviderConfig);
    router.post("/live-classroom/sessions/:sessionId/token", ...participantGuard, validate(sessionIdParamSchema), controller.issueMediaToken);
    router.post("/live-classroom/sessions/:sessionId/reschedule", ...teacherGuard, validate(rescheduleSessionSchema), controller.rescheduleSession);
    router.post("/live-classroom/sessions/:sessionId/presentation/mode", ...teacherGuard, validate(presentationModeSchema), controller.setPresentationMode);
    router.post("/live-classroom/sessions/:sessionId/presentation/attach-lesson", ...teacherGuard, validate(attachStudioLessonSchema), controller.attachStudioLesson);
    router.post("/live-classroom/sessions/:sessionId/media-state", ...participantGuard, validate(mediaStateSchema), controller.updateMediaState);
    router.post("/live-classroom/sessions/:sessionId/hand", ...participantGuard, validate(handStateSchema), controller.setHandState);
    router.post("/live-classroom/sessions/:sessionId/participants/:participantId/mute", ...teacherGuard, validate(muteParticipantSchema), controller.muteParticipant);
    router.patch("/live-classroom/sessions/:sessionId/permissions", ...teacherGuard, validate(sessionPermissionsSchema), controller.updateSessionPermissions);
    router.get("/live-classroom/sessions/:sessionId/attendance", ...teacherGuard, validate(sessionIdParamSchema), controller.getAttendanceReport);
    router.get("/live-classroom/sessions/:sessionId/recordings", ...participantGuard, validate(sessionIdParamSchema), controller.listRecordings);
    router.post("/live-classroom/sessions/:sessionId/recordings/start", ...teacherGuard, validate(recordingStartSchema), controller.startRecording);
    router.post("/live-classroom/sessions/:sessionId/recordings/:recordingId/stop", ...teacherGuard, validate(recordingParamSchema), controller.stopRecording);
    router.post("/live-classroom/sessions/:sessionId/recordings/:recordingId/publish", ...teacherGuard, validate(recordingParamSchema), controller.publishRecording);

    return router;
}

export { createLiveClassroomController };
export default createLiveClassroomRouter();
