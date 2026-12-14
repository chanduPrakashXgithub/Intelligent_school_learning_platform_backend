import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { createRateLimiter } from "../../../middlewares/rate-limit.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";

import {
    overviewSchema,
    listConversationsSchema,
    createConversationSchema,
    conversationIdParamSchema,
    updateConversationSchema,
    listMessagesSchema,
    sendMessageSchema,
    markConversationReadSchema,
    createClassMessageSchema,
    listRecipientsSchema,
    reportMessageSchema
} from "../validators/teacher-communication.validator.js";

import { communicationController } from "../controllers/teacher-communication.controller.js";

export function createCommunicationRouter(controller = communicationController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeTeacher = middlewareOverrides.authorizeTeacher ?? authorizeRole(USER_ROLES.TEACHER);
    const sendRateLimiter = middlewareOverrides.sendRateLimiter ?? createRateLimiter({
        windowMs: 60_000,
        maxRequests: 60,
        keyPrefix: "communication-send"
    });

    const teacherGuard = [auth, tenant, authorizeTeacher];

    router.get("/teacher/communication/overview", ...teacherGuard, validate(overviewSchema), controller.getOverview);
    router.get("/teacher/communication/recipients/students", ...teacherGuard, validate(listRecipientsSchema), controller.listRecipients("students"));
    router.get("/teacher/communication/recipients/sections", ...teacherGuard, validate(listRecipientsSchema), controller.listRecipients("sections"));
    router.get("/teacher/communication/recipients/guardians", ...teacherGuard, validate(listRecipientsSchema), controller.listRecipients("guardians"));

    router.get("/teacher/conversations", ...teacherGuard, validate(listConversationsSchema), controller.listConversations);
    router.post("/teacher/conversations", ...teacherGuard, sendRateLimiter, validate(createConversationSchema), controller.createConversation);
    router.get("/teacher/conversations/:conversationId", ...teacherGuard, validate(conversationIdParamSchema), controller.getConversationDetails);
    router.patch("/teacher/conversations/:conversationId", ...teacherGuard, validate(updateConversationSchema), controller.updateConversation);

    router.get("/teacher/conversations/:conversationId/messages", ...teacherGuard, validate(listMessagesSchema), controller.listMessages);
    router.post("/teacher/conversations/:conversationId/messages", ...teacherGuard, sendRateLimiter, validate(sendMessageSchema), controller.sendMessage);
    router.post("/teacher/conversations/:conversationId/read", ...teacherGuard, validate(markConversationReadSchema), controller.markConversationRead);

    router.post("/teacher/class-messages", ...teacherGuard, sendRateLimiter, validate(createClassMessageSchema), controller.createClassMessage);
    router.post("/teacher/messages/:messageId/report", ...teacherGuard, sendRateLimiter, validate(reportMessageSchema), controller.reportMessage);

    return router;
}

export default createCommunicationRouter();
