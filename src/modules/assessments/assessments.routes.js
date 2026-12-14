import { Router } from "express";

import { authenticate } from "../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../middlewares/authorize.middleware.js";
import { validate } from "../../middlewares/validate.middleware.js";
import { createRateLimiter } from "../../middlewares/rate-limit.middleware.js";
import { USER_ROLES } from "../../config/constants.js";
import { env } from "../../config/env.js";

import {
    assessmentIdParamSchema,
    versionParamSchema,
    versionQuestionParamSchema,
    listAssessmentsSchema,
    createAssessmentSchema,
    updateAssessmentSchema,
    duplicateAssessmentSchema,
    createVersionSchema,
    saveWholeVersionSchema,
    publishVersionSchema,
    listQuestionBankSchema,
    questionIdParamSchema,
    createBankQuestionSchema,
    updateBankQuestionSchema,
    createBankQuestionVersionSchema,
    addVersionQuestionSchema,
    updateVersionQuestionSchema,
    reorderVersionQuestionsSchema,
    createRubricSchema,
    listRubricsSchema,
    createAssignmentSchema,
    listAssignmentsSchema,
    assignmentParamSchema,
    updateAssignmentSchema,
    updateAssignmentStudentSchema,
    listSubmissionsSchema,
    attemptParamSchema,
    gradeResponseSchema,
    finalizeGradeSchema,
    regradeAttemptSchema,
    releaseResultsSchema,
    studentListAssessmentsSchema,
    studentSaveResponseSchema,
    studentSubmitAttemptSchema,
    adminMonitoringSchema
} from "./assessments.validator.js";

import { assessmentsController } from "./assessments.controller.js";

export function createAssessmentsRouter(controller = assessmentsController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeTeacher = middlewareOverrides.authorizeTeacher ?? authorizeRole(USER_ROLES.TEACHER);
    const authorizeStudent = middlewareOverrides.authorizeStudent ?? authorizeRole(USER_ROLES.STUDENT);
    const authorizeAdmin = middlewareOverrides.authorizeAdmin ?? authorizeRole(USER_ROLES.ADMIN);

    const teacherGuard = [auth, tenant, authorizeTeacher];
    const studentGuard = [auth, tenant, authorizeStudent];
    const adminGuard = [auth, tenant, authorizeAdmin];

    // Teacher Authoring & Versioning (AM-01..AM-08)
    router.get("/teacher/assessments", ...teacherGuard, validate(listAssessmentsSchema), controller.listAssessments);
    router.post("/teacher/assessments", ...teacherGuard, validate(createAssessmentSchema), controller.createAssessment);
    router.get("/assessments/:assessmentId", ...teacherGuard, validate(assessmentIdParamSchema), controller.getAssessmentDetails);
    router.patch("/assessments/:assessmentId", ...teacherGuard, validate(updateAssessmentSchema), controller.updateAssessment);
    router.post("/assessments/:assessmentId/duplicate", ...teacherGuard, validate(duplicateAssessmentSchema), controller.duplicateAssessment);
    router.post("/assessments/:assessmentId/archive", ...teacherGuard, validate(assessmentIdParamSchema), controller.archiveAssessment);

    router.get("/assessments/:assessmentId/versions", ...teacherGuard, validate(assessmentIdParamSchema), controller.listVersions);
    router.post("/assessments/:assessmentId/versions", ...teacherGuard, validate(createVersionSchema), controller.createDraftVersion);
    router.get("/assessments/:assessmentId/versions/:versionId", ...teacherGuard, validate(versionParamSchema), controller.getVersionDetails);
    router.put("/assessments/:assessmentId/versions/:versionId", ...teacherGuard, validate(saveWholeVersionSchema), controller.saveWholeDraftVersion);
    router.post("/assessments/:assessmentId/versions/:versionId/validate", ...teacherGuard, validate(versionParamSchema), controller.validateVersion);
    router.post("/assessments/:assessmentId/versions/:versionId/preview", ...teacherGuard, validate(versionParamSchema), controller.previewVersion);
    router.post("/assessments/:assessmentId/versions/:versionId/publish", ...teacherGuard, validate(publishVersionSchema), controller.publishVersion);

    // Question Bank & Rubrics (AM-04..AM-06)
    router.get("/teacher/question-bank", ...teacherGuard, validate(listQuestionBankSchema), controller.listBankQuestions);
    router.post("/teacher/question-bank", ...teacherGuard, validate(createBankQuestionSchema), controller.createBankQuestion);
    router.get("/question-bank/:questionId", ...teacherGuard, validate(questionIdParamSchema), controller.getBankQuestionDetails);
    router.patch("/question-bank/:questionId", ...teacherGuard, validate(updateBankQuestionSchema), controller.updateBankQuestion);
    router.post("/question-bank/:questionId/versions", ...teacherGuard, validate(createBankQuestionVersionSchema), controller.createBankQuestionVersion);
    router.post("/question-bank/:questionId/archive", ...teacherGuard, validate(questionIdParamSchema), controller.archiveBankQuestion);

    router.get("/teacher/assessment-rubrics", ...teacherGuard, validate(listRubricsSchema), controller.listRubrics);
    router.post("/teacher/assessment-rubrics", ...teacherGuard, validate(createRubricSchema), controller.createRubric);

    // Draft Version Question Management
    router.post("/assessments/:assessmentId/versions/:versionId/questions", ...teacherGuard, validate(addVersionQuestionSchema), controller.addQuestionToVersion);
    router.patch("/assessments/:assessmentId/versions/:versionId/questions/:versionQuestionId", ...teacherGuard, validate(updateVersionQuestionSchema), controller.updateVersionQuestion);
    router.delete("/assessments/:assessmentId/versions/:versionId/questions/:versionQuestionId", ...teacherGuard, validate(versionQuestionParamSchema), controller.removeVersionQuestion);
    router.post("/assessments/:assessmentId/versions/:versionId/questions/reorder", ...teacherGuard, validate(reorderVersionQuestionsSchema), controller.reorderVersionQuestions);

    // Assignments, Submissions, Grading & Results (AM-09..AM-14)
    router.post("/assessments/:assessmentId/versions/:versionId/assignments", ...teacherGuard, validate(createAssignmentSchema), controller.createAssignment);
    router.get("/teacher/assessment-assignments", ...teacherGuard, validate(listAssignmentsSchema), controller.listAssignments);
    router.get("/assessment-assignments/:assignmentId", ...teacherGuard, validate(assignmentParamSchema), controller.getAssignmentDetails);
    router.patch("/assessment-assignments/:assignmentId", ...teacherGuard, validate(updateAssignmentSchema), controller.updateAssignment);
    router.post("/assessment-assignments/:assignmentId/activate", ...teacherGuard, validate(assignmentParamSchema), controller.transitionAssignment("activate"));
    router.post("/assessment-assignments/:assignmentId/close", ...teacherGuard, validate(assignmentParamSchema), controller.transitionAssignment("close"));
    router.post("/assessment-assignments/:assignmentId/cancel", ...teacherGuard, validate(assignmentParamSchema), controller.transitionAssignment("cancel"));
    router.patch("/assessment-assignments/:assignmentId/students/:studentId", ...teacherGuard, validate(updateAssignmentStudentSchema), controller.updateAssignmentStudentEligibility);

    router.get("/teacher/assessment-assignments/:assignmentId/submissions", ...teacherGuard, validate(listSubmissionsSchema), controller.listAssignmentSubmissions);
    router.get("/teacher/assessment-attempts/:attemptId", ...teacherGuard, validate(attemptParamSchema), controller.getAttemptReviewForTeacher);
    router.put("/teacher/assessment-responses/:responseId/grade", ...teacherGuard, validate(gradeResponseSchema), controller.gradeResponse);
    router.post("/teacher/assessment-attempts/:attemptId/finalize-grade", ...teacherGuard, validate(finalizeGradeSchema), controller.finalizeAttemptGrade);
    router.post("/teacher/assessment-attempts/:attemptId/regrade", ...teacherGuard, validate(regradeAttemptSchema), controller.regradeAttempt);
    router.get("/teacher/assessment-assignments/:assignmentId/results", ...teacherGuard, validate(assignmentParamSchema), controller.getAssignmentResults);
    router.post("/teacher/assessment-assignments/:assignmentId/release-results", ...teacherGuard, validate(releaseResultsSchema), controller.releaseAssignmentResults);

    // Student Delivery & Attempt Lifecycle
    const attemptRateLimiter = createRateLimiter({
        windowMs: 60_000,
        maxRequests: env.NODE_ENV === "production" ? 120 : 1000,
        keyPrefix: "student-assessment-attempt"
    });
    router.get("/student/assessments", ...studentGuard, validate(studentListAssessmentsSchema), controller.listStudentAssessments);
    router.get("/student/assessments/:assignmentId", ...studentGuard, validate(assignmentParamSchema), controller.getStudentAssignmentDetails);
    router.post("/student/assessments/:assignmentId/attempts", ...studentGuard, attemptRateLimiter, validate(assignmentParamSchema), controller.startStudentAttempt);
    router.get("/student/attempts/:attemptId/resume", ...studentGuard, validate(attemptParamSchema), controller.resumeStudentAttempt);
    router.put("/student/attempts/:attemptId/responses", ...studentGuard, attemptRateLimiter, validate(studentSaveResponseSchema), controller.saveStudentResponse);
    router.post("/student/attempts/:attemptId/submit", ...studentGuard, attemptRateLimiter, validate(studentSubmitAttemptSchema), controller.submitStudentAttempt);
    router.get("/student/attempts/:attemptId/summary", ...studentGuard, validate(attemptParamSchema), controller.getStudentAttemptSummary);

    // Admin Read-Only Monitoring
    router.get("/admin/assessments/monitoring", ...adminGuard, validate(adminMonitoringSchema), controller.listAdminMonitoring);

    return router;
}

export default createAssessmentsRouter();
