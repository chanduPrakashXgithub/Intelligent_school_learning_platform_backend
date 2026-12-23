import { Router } from "express";
import { z } from "zod";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { createRateLimiter } from "../../../middlewares/rate-limit.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";
import { env } from "../../../config/env.js";
import { ApiResponse } from "../../../core/http/response.js";
import { geminiAiService } from "../../lesson-studio/gemini-ai.service.js";
import { studentLearningService } from "../services/student-learning.service.js";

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

    // Student AI Study Assistant (strictly grounded in the student's authorized PUBLISHED lesson only!)
    const studentAiLimiter = middlewareOverrides.studentAiLimiter ?? createRateLimiter({
        windowMs: 60_000,
        maxRequests: env.NODE_ENV === "production" ? 8 : 100,
        keyPrefix: "student-gemini-ai"
    });
    const studentAiService = middlewareOverrides.geminiAiService ?? geminiAiService;
    router.post(
        "/learning/lessons/:lessonId/ai-assist",
        ...guard,
        studentAiLimiter,
        validate(z.object({
            params: z.object({ lessonId: z.string().regex(/^[1-9]\d*$/) }).strict(),
            query: z.object({}).strict().default({}),
            body: z.object({
                action: z.enum(["EXPLAIN_SIMPLER", "SUMMARIZE", "PRACTICE_QUESTIONS"]),
                question: z.string().trim().max(500).optional()
            }).strict()
        })),
        async (req, res, next) => {
            try {
                const detail = await studentLearningService.getLessonDetail({
                    schoolId: req.context.schoolId,
                    studentId: req.user.userId,
                    lessonId: req.validated.params.lessonId
                });
                const lessonObj = detail?.lesson || detail;
                const stages = detail?.content?.stages || detail?.stages || [];
                const lessonText = stages.flatMap((st) => [
                    `## ${st.title || ""}`,
                    ...(st.blocks || []).map((b) => {
                        const d = b.contentData || {};
                        return String(d.text || d.body || d.content || "");
                    })
                ]).filter(Boolean).join("\n\n");

                const assist = await studentAiService.studentAssist({
                    schoolId: req.context.schoolId,
                    studentId: req.user.userId,
                    subjectId: lessonObj?.subjectId || null,
                    lessonId: req.validated.params.lessonId,
                    lessonTitle: lessonObj?.title || "Lesson",
                    lessonText,
                    action: req.validated.body.action,
                    question: req.validated.body.question || ""
                });
                return ApiResponse.success(res, assist);
            } catch (err) { return next(err); }
        }
    );

    return router;
}

export default createStudentLearningRouter();
