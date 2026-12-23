import { ApiResponse } from "../../core/http/response.js";
import { liveClassroomService } from "./classroom.service.js";

export const createLiveClassroomController = (service = liveClassroomService) => ({
    async getLaunchOptions(req, res) {
        return ApiResponse.success(res, await service.getLaunchOptions({ schoolId: req.context.schoolId, teacherId: req.user.teacherId }));
    },
    async listSessions(req, res) {
        return ApiResponse.success(res, await service.listSessions({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, query: req.validated.query }));
    },
    async createSession(req, res) {
        return ApiResponse.success(res, await service.createSession({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, payload: req.validated.body }), {}, 201);
    },
    async getSessionDetails(req, res) {
        return ApiResponse.success(res, await service.getSessionDetails({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId }));
    },
    async updateSession(req, res) {
        return ApiResponse.success(res, await service.updateSession({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId, payload: req.validated.body }));
    },
    async getSessionHistory(req, res) {
        return ApiResponse.success(res, await service.getSessionHistory({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId }));
    },
    async openLobby(req, res) {
        return ApiResponse.success(res, await service.transitionSession({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId, action: "open", ...req.validated.body }));
    },
    async startSession(req, res) {
        return ApiResponse.success(res, await service.transitionSession({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId, action: "start", ...req.validated.body }));
    },
    async endSession(req, res) {
        return ApiResponse.success(res, await service.transitionSession({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId, action: "end", ...req.validated.body }));
    },
    async cancelSession(req, res) {
        return ApiResponse.success(res, await service.transitionSession({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId, action: "cancel", ...req.validated.body }));
    },
    async joinSession(req, res) {
        return ApiResponse.success(res, await service.joinSession({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId }));
    },
    async leaveSession(req, res) {
        return ApiResponse.success(res, await service.leaveSession({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId }));
    },
    async listParticipants(req, res) {
        return ApiResponse.success(res, await service.listParticipants({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId }));
    },
    async admitParticipant(req, res) {
        return ApiResponse.success(res, await service.admitOrRemoveParticipant({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, action: "admit" }));
    },
    async removeParticipant(req, res) {
        return ApiResponse.success(res, await service.admitOrRemoveParticipant({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, action: "remove", reason: req.validated.body.reason ?? null }));
    },
    async getSnapshot(req, res) {
        return ApiResponse.success(res, await service.getSessionSnapshot({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId }));
    },
    async reconnectSession(req, res) {
        return ApiResponse.success(res, await service.reconnectSession({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId, lastAppliedSequence: req.validated.body.lastAppliedSequence }));
    },
    presentationCommand(command) {
        return async (req, res) => {
            return ApiResponse.success(res, await service.navigatePresentation({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId, command, payload: req.validated.body }));
        };
    },
    async listActivities(req, res) {
        return ApiResponse.success(res, await service.listActivities({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId }));
    },
    async startActivity(req, res) {
        return ApiResponse.success(res, await service.startActivity({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId, blockId: req.validated.params.blockId, payload: req.validated.body }), {}, 201);
    },
    async submitActivityResponse(req, res) {
        return ApiResponse.success(res, await service.submitActivityResponse({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, ...req.validated.params, payload: req.validated.body, idempotencyKey: req.headers["idempotency-key"] ?? null }), {}, 201);
    },
    async closeActivity(req, res) {
        return ApiResponse.success(res, await service.closeActivity({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params }));
    },
    async getActivityResults(req, res) {
        return ApiResponse.success(res, await service.getActivityResults({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, ...req.validated.params }));
    },
    async listQuestions(req, res) {
        return ApiResponse.success(res, await service.listQuestions({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId }));
    },
    async submitQuestion(req, res) {
        return ApiResponse.success(res, await service.submitQuestion({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId, payload: req.validated.body }), {}, 201);
    },
    questionAction(action) {
        return async (req, res) => {
            return ApiResponse.success(res, await service.transitionQuestion({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, action, answerText: req.validated.body.answerText ?? null }));
        };
    },
    async listChatMessages(req, res) {
        return ApiResponse.success(res, await service.listChatMessages({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId, ...req.validated.query }));
    },
    async sendChatMessage(req, res) {
        return ApiResponse.success(res, await service.sendChatMessage({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId, payload: req.validated.body }), {}, 201);
    },
    async removeChatMessage(req, res) {
        return ApiResponse.success(res, await service.removeChatMessage({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, reason: req.validated.body.reason ?? null }));
    },
    async getSessionSummary(req, res) {
        return ApiResponse.success(res, await service.getSessionSummary({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId }));
    },
    async getProviderConfig(req, res) {
        return ApiResponse.success(res, service.getProviderConfig());
    },
    async issueMediaToken(req, res) {
        return ApiResponse.success(res, await service.issueMediaToken({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId }));
    },
    async rescheduleSession(req, res) {
        return ApiResponse.success(res, await service.rescheduleSession({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId, ...req.validated.body }));
    },
    async setPresentationMode(req, res) {
        return ApiResponse.success(res, await service.setPresentationMode({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId, ...req.validated.body }));
    },
    async attachStudioLesson(req, res) {
        return ApiResponse.success(res, await service.attachStudioLesson({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId, ...req.validated.body }));
    },
    async updateMediaState(req, res) {
        return ApiResponse.success(res, await service.updateMediaState({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId, ...req.validated.body }));
    },
    async setHandState(req, res) {
        return ApiResponse.success(res, await service.setHandState({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId, ...req.validated.body }));
    },
    async muteParticipant(req, res) {
        return ApiResponse.success(res, await service.muteParticipant({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params, ...req.validated.body }));
    },
    async updateSessionPermissions(req, res) {
        return ApiResponse.success(res, await service.updateSessionPermissions({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId, payload: req.validated.body }));
    },
    async getAttendanceReport(req, res) {
        return ApiResponse.success(res, await service.getAttendanceReport({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId }));
    },
    async listRecordings(req, res) {
        return ApiResponse.success(res, await service.listRecordings({ schoolId: req.context.schoolId, userId: req.user.userId, role: req.user.role, sessionId: req.validated.params.sessionId }));
    },
    async startRecording(req, res) {
        return ApiResponse.success(res, await service.startRecording({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, sessionId: req.validated.params.sessionId, ...req.validated.body }), {}, 201);
    },
    async stopRecording(req, res) {
        return ApiResponse.success(res, await service.stopRecording({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params }));
    },
    async publishRecording(req, res) {
        return ApiResponse.success(res, await service.publishRecording({ schoolId: req.context.schoolId, teacherId: req.user.teacherId, ...req.validated.params }));
    }
});

export const liveClassroomController = createLiveClassroomController();
