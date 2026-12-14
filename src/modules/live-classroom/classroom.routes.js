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
    chatMessageParamSchema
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

    // Reconciled routes supporting both /teacher/live-classroom/* and /live-classroom/* and /student/live-classroom/*
    router.get("/teacher/live-classroom/launch-options", ...teacherGuard, controller.getLaunchOptions);
    router.get("/teacher/live-classroom/sessions", ...teacherGuard, validate(listSessionsSchema), controller.listSessions);
    router.get("/teacher/live-classroom/sessions/history", ...teacherGuard, validate(listSessionsSchema), controller.listSessions);
    router.post("/teacher/live-classroom/sessions", ...teacherGuard, validate(createSessionSchema), controller.createSession);

    router.get("/student/live-classroom/sessions", ...participantGuard, validate(listSessionsSchema), controller.listSessions);
    router.post("/student/live-classroom/sessions/:sessionId/join", ...participantGuard, validate(sessionIdParamSchema), controller.joinSession);
    router.get("/student/live-classroom/sessions/:sessionId/summary", ...participantGuard, validate(sessionIdParamSchema), controller.getSessionSummary);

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

    return router;
}

export { createLiveClassroomController };
export default createLiveClassroomRouter();
