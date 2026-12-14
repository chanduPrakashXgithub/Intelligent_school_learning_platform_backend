import { ApiResponse } from "../../../core/http/response.js";
import { communicationService } from "../services/teacher-communication.service.js";

export const createCommunicationController = (service = communicationService) => ({
    async getOverview(req, res) {
        return ApiResponse.success(res, await service.getOverview({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            teacherId: req.user.teacherId
        }));
    },

    listRecipients(recipientType) {
        return async (req, res) => {
            return ApiResponse.success(res, await service.listRecipients({
                schoolId: req.context.schoolId,
                teacherId: req.user.teacherId,
                recipientType,
                query: req.validated.query
            }));
        };
    },

    async listConversations(req, res) {
        return ApiResponse.success(res, await service.listConversations({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            query: req.validated.query
        }));
    },

    async createConversation(req, res) {
        const result = await service.createConversation({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            teacherId: req.user.teacherId,
            payload: req.validated.body,
            idempotencyKey: req.headers["idempotency-key"] ?? null
        });
        return ApiResponse.success(res, result.body, {}, result.statusCode);
    },

    async getConversationDetails(req, res) {
        return ApiResponse.success(res, await service.getConversationDetails({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            conversationId: req.validated.params.conversationId
        }));
    },

    async updateConversation(req, res) {
        return ApiResponse.success(res, await service.updateConversation({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            conversationId: req.validated.params.conversationId,
            payload: req.validated.body
        }));
    },

    async listMessages(req, res) {
        return ApiResponse.success(res, await service.listMessages({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            conversationId: req.validated.params.conversationId,
            query: req.validated.query
        }));
    },

    async sendMessage(req, res) {
        const result = await service.sendMessage({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            conversationId: req.validated.params.conversationId,
            payload: req.validated.body,
            idempotencyKey: req.headers["idempotency-key"] ?? null
        });
        return ApiResponse.success(res, result.body, {}, result.statusCode);
    },

    async markConversationRead(req, res) {
        return ApiResponse.success(res, await service.markConversationRead({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            conversationId: req.validated.params.conversationId,
            payload: req.validated.body
        }));
    },

    async createClassMessage(req, res) {
        const result = await service.createClassMessage({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            teacherId: req.user.teacherId,
            payload: req.validated.body,
            idempotencyKey: req.headers["idempotency-key"] ?? null
        });
        return ApiResponse.success(res, result.body, {}, result.statusCode);
    },

    async reportMessage(req, res) {
        const data = await service.reportMessage({
            schoolId: req.context.schoolId,
            userId: req.user.userId,
            messageId: req.validated.params.messageId,
            payload: req.validated.body
        });
        return ApiResponse.success(res, data, {}, 201);
    }
});

export const communicationController = createCommunicationController();
