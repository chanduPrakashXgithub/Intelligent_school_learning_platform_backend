import { ApiResponse } from "../../core/http/response.js";
import { assessmentsService } from "./assessments.service.js";

export const createAssessmentsController = (service = assessmentsService) => ({
    async listAssessments(req, res) {
        return ApiResponse.success(res, await service.listAssessments({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        }));
    },
    async createAssessment(req, res) {
        const result = await service.createAssessment({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            payload: req.validated.body,
            idempotencyKey: req.headers["idempotency-key"] ?? null
        });
        return ApiResponse.success(res, result.body, {}, result.statusCode);
    },
    async getAssessmentDetails(req, res) {
        return ApiResponse.success(res, await service.getAssessmentDetails({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            assessmentId: req.validated.params.assessmentId
        }));
    },
    async updateAssessment(req, res) {
        return ApiResponse.success(res, await service.updateAssessment({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            assessmentId: req.validated.params.assessmentId,
            payload: req.validated.body
        }));
    },
    async archiveAssessment(req, res) {
        return ApiResponse.success(res, await service.setAssessmentArchived({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            assessmentId: req.validated.params.assessmentId
        }));
    },
    async duplicateAssessment(req, res) {
        const data = await service.duplicateAssessment({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            assessmentId: req.validated.params.assessmentId,
            payload: req.validated.body
        });
        return ApiResponse.success(res, data, {}, 201);
    },
    async listVersions(req, res) {
        return ApiResponse.success(res, await service.listVersions({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            assessmentId: req.validated.params.assessmentId
        }));
    },
    async createDraftVersion(req, res) {
        const data = await service.createDraftVersion({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            assessmentId: req.validated.params.assessmentId,
            payload: req.validated.body
        });
        return ApiResponse.success(res, data, {}, 201);
    },
    async getVersionDetails(req, res) {
        return ApiResponse.success(res, await service.getVersionDetails({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            ...req.validated.params
        }));
    },
    async saveWholeDraftVersion(req, res) {
        return ApiResponse.success(res, await service.saveWholeDraftVersion({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            ...req.validated.params,
            payload: req.validated.body
        }));
    },
    async validateVersion(req, res) {
        return ApiResponse.success(res, await service.validateVersion({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            ...req.validated.params
        }));
    },
    async previewVersion(req, res) {
        return ApiResponse.success(res, await service.previewVersion({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            ...req.validated.params
        }));
    },
    async publishVersion(req, res) {
        return ApiResponse.success(res, await service.publishVersion({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            ...req.validated.params,
            payload: req.validated.body
        }));
    },
    async listBankQuestions(req, res) {
        return ApiResponse.success(res, await service.listBankQuestions({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        }));
    },
    async createBankQuestion(req, res) {
        const data = await service.createBankQuestion({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            payload: req.validated.body
        });
        return ApiResponse.success(res, data, {}, 201);
    },
    async getBankQuestionDetails(req, res) {
        return ApiResponse.success(res, await service.getBankQuestionDetails({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            questionId: req.validated.params.questionId
        }));
    },
    async updateBankQuestion(req, res) {
        return ApiResponse.success(res, await service.updateBankQuestion({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            questionId: req.validated.params.questionId,
            payload: req.validated.body
        }));
    },
    async createBankQuestionVersion(req, res) {
        const data = await service.createBankQuestionVersion({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            questionId: req.validated.params.questionId,
            payload: req.validated.body
        });
        return ApiResponse.success(res, data, {}, 201);
    },
    async archiveBankQuestion(req, res) {
        return ApiResponse.success(res, await service.archiveBankQuestion({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            questionId: req.validated.params.questionId
        }));
    },
    async listRubrics(req, res) {
        return ApiResponse.success(res, await service.listRubrics({
            schoolId: req.context.schoolId,
            query: req.validated.query
        }));
    },
    async createRubric(req, res) {
        const data = await service.createRubric({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            payload: req.validated.body
        });
        return ApiResponse.success(res, data, {}, 201);
    },
    async addQuestionToVersion(req, res) {
        const data = await service.addQuestionToVersion({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            ...req.validated.params,
            payload: req.validated.body
        });
        return ApiResponse.success(res, data, {}, 201);
    },
    async updateVersionQuestion(req, res) {
        return ApiResponse.success(res, await service.updateVersionQuestion({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            ...req.validated.params,
            payload: req.validated.body
        }));
    },
    async removeVersionQuestion(req, res) {
        return ApiResponse.success(res, await service.removeVersionQuestion({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            ...req.validated.params
        }));
    },
    async reorderVersionQuestions(req, res) {
        return ApiResponse.success(res, await service.reorderVersionQuestions({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            ...req.validated.params,
            payload: req.validated.body
        }));
    },
    async createAssignment(req, res) {
        const data = await service.createAssignment({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            ...req.validated.params,
            payload: req.validated.body
        });
        return ApiResponse.success(res, data, {}, 201);
    },
    async listAssignments(req, res) {
        return ApiResponse.success(res, await service.listAssignments({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        }));
    },
    async getAssignmentDetails(req, res) {
        return ApiResponse.success(res, await service.getAssignmentDetails({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            assignmentId: req.validated.params.assignmentId
        }));
    },
    async updateAssignment(req, res) {
        return ApiResponse.success(res, await service.updateAssignment({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            assignmentId: req.validated.params.assignmentId,
            payload: req.validated.body
        }));
    },
    transitionAssignment(action) {
        return async (req, res) => {
            return ApiResponse.success(res, await service.transitionAssignment({
                schoolId: req.context.schoolId,
                teacherId: req.user.teacherId,
                assignmentId: req.validated.params.assignmentId,
                action
            }));
        };
    },
    async updateAssignmentStudentEligibility(req, res) {
        return ApiResponse.success(res, await service.updateAssignmentStudentEligibility({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            ...req.validated.params,
            payload: req.validated.body
        }));
    },
    async listAssignmentSubmissions(req, res) {
        return ApiResponse.success(res, await service.listAssignmentSubmissions({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            assignmentId: req.validated.params.assignmentId,
            query: req.validated.query
        }));
    },
    async getAttemptReviewForTeacher(req, res) {
        return ApiResponse.success(res, await service.getAttemptReviewForTeacher({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            attemptId: req.validated.params.attemptId
        }));
    },
    async gradeResponse(req, res) {
        return ApiResponse.success(res, await service.gradeResponse({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            responseId: req.validated.params.responseId,
            payload: req.validated.body
        }));
    },
    async finalizeAttemptGrade(req, res) {
        return ApiResponse.success(res, await service.finalizeAttemptGrade({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            attemptId: req.validated.params.attemptId,
            payload: req.validated.body
        }));
    },
    async regradeAttempt(req, res) {
        return ApiResponse.success(res, await service.regradeAttempt({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            attemptId: req.validated.params.attemptId,
            payload: req.validated.body
        }));
    },
    async getAssignmentResults(req, res) {
        return ApiResponse.success(res, await service.getAssignmentResults({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            assignmentId: req.validated.params.assignmentId
        }));
    },
    async releaseAssignmentResults(req, res) {
        return ApiResponse.success(res, await service.releaseAssignmentResults({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            assignmentId: req.validated.params.assignmentId,
            payload: req.validated.body
        }));
    },
    async listStudentAssessments(req, res) {
        return ApiResponse.success(res, await service.listStudentAssessments({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            query: req.validated.query
        }));
    },
    async getStudentAssignmentDetails(req, res) {
        return ApiResponse.success(res, await service.getStudentAssignmentDetails({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            assignmentId: req.validated.params.assignmentId
        }));
    },
    async startStudentAttempt(req, res) {
        const data = await service.startStudentAttempt({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            assignmentId: req.validated.params.assignmentId
        });
        return ApiResponse.success(res, data, {}, 201);
    },
    async resumeStudentAttempt(req, res) {
        return ApiResponse.success(res, await service.resumeStudentAttempt({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            attemptId: req.validated.params.attemptId
        }));
    },
    async saveStudentResponse(req, res) {
        return ApiResponse.success(res, await service.saveStudentResponse({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            attemptId: req.validated.params.attemptId,
            payload: req.validated.body
        }));
    },
    async submitStudentAttempt(req, res) {
        return ApiResponse.success(res, await service.submitStudentAttempt({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            attemptId: req.validated.params.attemptId,
            payload: req.validated.body,
            idempotencyKey: req.headers["idempotency-key"] ?? null
        }));
    },
    async getStudentAttemptSummary(req, res) {
        return ApiResponse.success(res, await service.getStudentAttemptSummary({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            attemptId: req.validated.params.attemptId
        }));
    },
    async listAdminMonitoring(req, res) {
        return ApiResponse.success(res, await service.listAdminMonitoring({
            schoolId: req.context.schoolId,
            query: req.validated.query
        }));
    }
});

export const assessmentsController = createAssessmentsController();
