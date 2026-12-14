import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { createRateLimiter } from "../../../middlewares/rate-limit.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";
import { env } from "../../../config/env.js";

import {
    listSubjectsSchema,
    listSubjectChaptersSchema,
    listSubjectTopicsSchema,
    listLessonsSchema,
    lessonIdParamSchema,
    recordProgressSchema,
    resumeLearningSchema
} from "../validators/student-learning.validator.js";
import { studentLearningController } from "../controllers/student-learning.controller.js";

export function createStudentLearningRouter(controller = studentLearningController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeStudent = middlewareOverrides.authorizeStudent ?? authorizeRole(USER_ROLES.STUDENT);
    const progressLimiter = middlewareOverrides.progressLimiter ?? createRateLimiter({
        windowMs: 60_000,
        maxRequests: env.NODE_ENV === "production" ? 120 : 1000,
        keyPrefix: "student-learning-progress"
    });

    const guard = [auth, tenant, authorizeStudent];

    router.get("/learning/subjects", ...guard, validate(listSubjectsSchema), controller.listSubjects);
    router.get("/learning/subjects/:subjectId/chapters", ...guard, validate(listSubjectChaptersSchema), controller.listSubjectChapters);
    router.get("/learning/subjects/:subjectId/topics", ...guard, validate(listSubjectTopicsSchema), controller.listSubjectTopics);
    router.get("/learning/lessons", ...guard, validate(listLessonsSchema), controller.listLessons);
    router.get("/learning/resume", ...guard, validate(resumeLearningSchema), controller.getResumeItem);
    router.get("/learning/lessons/:lessonId", ...guard, validate(lessonIdParamSchema), controller.getLessonDetail);
    router.post("/learning/lessons/:lessonId/progress", ...guard, progressLimiter, validate(recordProgressSchema), controller.recordProgress);

    return router;
}

export default createStudentLearningRouter();
