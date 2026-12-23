import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";

import { authenticate } from "../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../middlewares/authorize.middleware.js";
import { validate } from "../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../config/constants.js";
import { executeMutation, executeQuery } from "../../core/database/query.js";
import { ApiResponse } from "../../core/http/response.js";
import { ForbiddenError } from "../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../core/errors/not-found.error.js";
import { aiLessonService, GENERATION_MODES, TEACHING_STYLES } from "./ai-lesson.service.js";
import { videoPipelineService } from "./video-pipeline.service.js";
import { signResourceDownloadToken } from "../content-ingestion/content-ingestion.service.js";

const posId = z.string().regex(/^[1-9]\d*$/);

async function verifyTeacherSubjectAccess(schoolId, teacherId, subjectId) {
    const rows = await executeQuery(
        `SELECT DISTINCT section_id AS sectionId
         FROM teacher_subject_assignments
         WHERE school_id = ? AND teacher_id = ? AND subject_id = ? AND is_active = 1`,
        [String(schoolId), String(teacherId), String(subjectId)]
    );
    return rows.map((r) => String(r.sectionId));
}

export function createLessonStudioRouter() {
    const router = Router();
    const guard = [authenticate, tenantContext, authorizeRole(USER_ROLES.TEACHER)];

    // Public HMAC-signed stream route for rendered videos
    router.get("/videos/stream/:token", async (req, res, next) => {
        try {
            const vid = await videoPipelineService.serveSignedVideo(req.params.token);
            if (!vid) return next(new NotFoundError("Video stream link invalid or expired", "VIDEO_TOKEN_INVALID"));
            res.setHeader("Content-Type", vid.mimeType);
            res.setHeader("X-Content-Type-Options", "nosniff");
            return res.send(vid.buffer);
        } catch (err) { return next(err); }
    });

    // Provider capabilities (honestly reflects env keys & ffmpeg binary)
    router.get("/capabilities", ...guard, async (req, res, next) => {
        try {
            const [ai, video] = await Promise.all([
                Promise.resolve(aiLessonService.getProviderStatus()),
                videoPipelineService.getCapabilities()
            ]);
            return ApiResponse.success(res, {
                ai,
                video,
                teachingStyles: TEACHING_STYLES,
                generationModes: GENERATION_MODES
            });
        } catch (err) { return next(err); }
    });

    // Teacher Curriculum Explorer (strictly scoped to teacher's assigned subjects & sections!)
    router.get("/curriculum-explorer", ...guard, async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const assignments = await executeQuery(
                `SELECT tsa.subject_id AS subjectId, s.name AS subjectName, s.code AS subjectCode,
                        tsa.section_id AS sectionId, sec.name AS sectionName, sec.class_id AS classId, c.name AS className,
                        tsa.academic_year_id AS academicYearId, ay.name AS academicYearName
                 FROM teacher_subject_assignments tsa
                 INNER JOIN subjects s ON s.school_id = tsa.school_id AND s.id = tsa.subject_id
                 INNER JOIN sections sec ON sec.school_id = tsa.school_id AND sec.id = tsa.section_id
                 INNER JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
                 INNER JOIN academic_years ay ON ay.school_id = tsa.school_id AND ay.id = tsa.academic_year_id
                 WHERE tsa.school_id = ? AND tsa.teacher_id = ? AND tsa.is_active = 1
                 ORDER BY c.display_order ASC, s.name ASC, sec.name ASC`,
                [sid, tid]
            );

            const subjectIds = [...new Set(assignments.map((a) => String(a.subjectId)))];
            const classIds = [...new Set(assignments.map((a) => String(a.classId)))];
            let resources = [];
            let topics = [];
            if (subjectIds.length > 0 && classIds.length > 0) {
                const subPh = subjectIds.map(() => "?").join(",");
                const [resRows, topicRows] = await Promise.all([
                    executeQuery(
                        `SELECT r.id, r.subject_id AS subjectId, r.class_id AS classId, r.chapter_id AS chapterId, r.topic_id AS topicId,
                                r.source_method AS sourceMethod, r.title, r.description, r.source_url AS sourceUrl, r.original_filename AS originalFilename,
                                r.current_version AS currentVersion, r.approval_status AS approvalStatus, r.storage_key AS storageKey,
                                (SELECT COUNT(*) FROM extracted_content_chunks ecc WHERE ecc.school_id = r.school_id AND ecc.resource_id = r.id) AS chunkCount
                         FROM curriculum_source_resources r
                         WHERE r.school_id = ? AND r.subject_id IN (${subPh}) AND r.approval_status IN ('APPROVED', 'PUBLISHED')
                         ORDER BY r.updated_at DESC`,
                        [sid, ...subjectIds]
                    ),
                    executeQuery(
                        `SELECT ct.id, ct.title, ct.estimated_minutes AS estimatedMinutes, cc.id AS chapterId, cc.title AS chapterTitle,
                                cc.subject_id AS subjectId, cc.class_id AS classId,
                                (SELECT COUNT(*) FROM lesson_source_references lsr INNER JOIN lessons l ON l.school_id = lsr.school_id AND l.id = lsr.lesson_id WHERE lsr.school_id = ct.school_id AND l.created_by = ? AND lsr.needs_review = 1) AS flaggedUpdates
                         FROM curriculum_topics ct
                         INNER JOIN curriculum_chapters cc ON cc.school_id = ct.school_id AND cc.id = ct.chapter_id
                         WHERE ct.school_id = ? AND cc.subject_id IN (${subPh}) AND ct.is_active = 1
                         ORDER BY cc.display_order ASC, ct.display_order ASC`,
                        [tid, sid, ...subjectIds]
                    )
                ]);
                resources = resRows.map((r) => ({
                    ...r,
                    id: String(r.id),
                    subjectId: String(r.subjectId),
                    classId: r.classId ? String(r.classId) : null,
                    chapterId: r.chapterId ? String(r.chapterId) : null,
                    topicId: r.topicId ? String(r.topicId) : null,
                    chunkCount: Number(r.chunkCount ?? 0),
                    downloadUrl: r.storageKey ? `/api/v1/course-admin/content-library/download/${signResourceDownloadToken({ schoolId: sid, resourceId: r.id, versionNumber: r.currentVersion })}` : null
                }));
                topics = topicRows.map((t) => ({ ...t, id: String(t.id), chapterId: String(t.chapterId), subjectId: String(t.subjectId), classId: String(t.classId) }));
            }

            const flaggedRows = await executeQuery(
                `SELECT lsr.id, lsr.lesson_id AS lessonId, l.title AS lessonTitle, lsr.resource_id AS resourceId, r.title AS resourceTitle
                 FROM lesson_source_references lsr
                 INNER JOIN lessons l ON l.school_id = lsr.school_id AND l.id = lsr.lesson_id
                 INNER JOIN curriculum_source_resources r ON r.school_id = lsr.school_id AND r.id = lsr.resource_id
                 WHERE lsr.school_id = ? AND l.created_by = ? AND lsr.needs_review = 1`,
                [sid, tid]
            );

            return ApiResponse.success(res, {
                assignments: assignments.map((a) => ({
                    ...a,
                    subjectId: String(a.subjectId),
                    sectionId: String(a.sectionId),
                    classId: String(a.classId),
                    academicYearId: String(a.academicYearId)
                })),
                topics,
                approvedResources: resources,
                sourceUpdateAlerts: flaggedRows.map((f) => ({ ...f, id: String(f.id), lessonId: String(f.lessonId), resourceId: String(f.resourceId) }))
            });
        } catch (err) { return next(err); }
    });

    // Source chunk preview for an assigned subject
    router.get("/approved-sources/:resourceId/chunks", ...guard, validate(z.object({
        params: z.object({ resourceId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const rRows = await executeQuery(
                `SELECT id, subject_id AS subjectId, title, current_version AS currentVersion, approval_status AS approvalStatus
                 FROM curriculum_source_resources WHERE school_id = ? AND id = ? AND approval_status IN ('APPROVED', 'PUBLISHED') LIMIT 1`,
                [sid, req.validated.params.resourceId]
            );
            if (!rRows[0]) throw new NotFoundError("Approved source resource not found", "RESOURCE_NOT_FOUND");
            const allowedSections = await verifyTeacherSubjectAccess(sid, tid, rRows[0].subjectId);
            if (allowedSections.length === 0) throw new ForbiddenError("You are not assigned to this subject", "SUBJECT_SCOPE_DENIED");
            const chunks = await executeQuery(
                `SELECT ecc.id, ecc.source_locator AS sourceLocator, ecc.heading, ecc.content_text AS contentText, ecc.structured_json AS structuredJson
                 FROM extracted_content_chunks ecc
                 INNER JOIN curriculum_source_versions csv ON csv.school_id = ecc.school_id AND csv.id = ecc.resource_version_id
                 WHERE ecc.school_id = ? AND ecc.resource_id = ? AND csv.version_number = ?
                 ORDER BY ecc.chunk_index ASC LIMIT 40`,
                [sid, String(rRows[0].id), Number(rRows[0].currentVersion)]
            );
            return ApiResponse.success(res, { resource: rRows[0], chunks: chunks.map((c) => ({ ...c, id: String(c.id), structuredJson: typeof c.structuredJson === "string" ? JSON.parse(c.structuredJson) : c.structuredJson })) });
        } catch (err) { return next(err); }
    });

    // AI Source-Grounded Lesson Generation
    router.post("/generate", ...guard, validate(z.object({
        params: z.object({}).strict().default({}),
        query: z.object({}).strict().default({}),
        body: z.object({
            subjectId: posId,
            topicId: posId.nullable().optional(),
            lessonId: posId.nullable().optional(),
            mode: z.enum(GENERATION_MODES),
            teachingStyle: z.enum(TEACHING_STYLES),
            customInstructions: z.string().trim().max(1000).optional(),
            focusQuery: z.string().trim().max(200).optional()
        }).strict()
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const body = req.validated.body;
            const allowedSections = await verifyTeacherSubjectAccess(sid, tid, body.subjectId);
            if (allowedSections.length === 0) {
                throw new ForbiddenError("You can only generate lessons for subjects assigned to you", "SUBJECT_SCOPE_DENIED");
            }
            const out = await aiLessonService.generateLessonDraft({
                schoolId: sid,
                teacherId: tid,
                subjectId: body.subjectId,
                topicId: body.topicId,
                lessonId: body.lessonId,
                mode: body.mode,
                teachingStyle: body.teachingStyle,
                customization: { customInstructions: body.customInstructions, focusQuery: body.focusQuery }
            });
            return ApiResponse.success(res, out, {}, 201);
        } catch (err) { return next(err); }
    });

    router.get("/generations", ...guard, async (req, res, next) => {
        try {
            return ApiResponse.success(res, { items: await aiLessonService.listTeacherGenerationJobs(req.context.schoolId, req.user.userId) });
        } catch (err) { return next(err); }
    });

    // Animated Educational Video Pipeline
    router.get("/videos", ...guard, async (req, res, next) => {
        try {
            return ApiResponse.success(res, { items: await videoPipelineService.listTeacherJobs(req.context.schoolId, req.user.userId) });
        } catch (err) { return next(err); }
    });

    router.post("/videos", ...guard, validate(z.object({
        params: z.object({}).strict().default({}),
        query: z.object({}).strict().default({}),
        body: z.object({
            subjectId: posId,
            topicId: posId.nullable().optional(),
            lessonId: posId.nullable().optional(),
            title: z.string().trim().min(2).max(255),
            teachingStyle: z.enum(TEACHING_STYLES).default("VISUAL_LEARNING"),
            language: z.string().trim().max(30).default("en"),
            animationStyle: z.string().trim().max(60).default("EXPLAINER_SLIDES"),
            visualTheme: z.enum(["NAVY_CREAM", "CREAM_CORAL"]).default("NAVY_CREAM"),
            scenes: z.array(z.object({
                title: z.string().trim().min(1).max(160),
                narration: z.string().trim().max(1500),
                visualNotes: z.string().trim().max(800).optional(),
                formula: z.string().trim().max(300).optional(),
                durationSeconds: z.coerce.number().int().min(3).max(120).default(10)
            })).min(1).max(20)
        }).strict()
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const allowedSections = await verifyTeacherSubjectAccess(sid, tid, req.validated.body.subjectId);
            if (allowedSections.length === 0) throw new ForbiddenError("Not assigned to this subject", "SUBJECT_SCOPE_DENIED");
            const job = await videoPipelineService.createStoryboardJob({ schoolId: sid, teacherId: tid, body: req.validated.body });
            return ApiResponse.success(res, job, {}, 201);
        } catch (err) { return next(err); }
    });

    router.post("/videos/:jobId/render", ...guard, validate(z.object({
        params: z.object({ jobId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            const job = await videoPipelineService.renderStoryboardWithFfmpeg({
                schoolId: req.context.schoolId,
                teacherId: req.user.userId,
                jobId: req.validated.params.jobId
            });
            return ApiResponse.success(res, job);
        } catch (err) { return next(err); }
    });

    // Live Classroom Attendance & Recordings
    router.get("/live-classroom/sessions/:sessionId/attendance", ...guard, validate(z.object({
        params: z.object({ sessionId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const sessionId = req.validated.params.sessionId;
            const sess = await executeQuery(`SELECT id FROM classroom_sessions WHERE school_id = ? AND id = ? AND teacher_id = ? LIMIT 1`, [sid, sessionId, tid]);
            if (!sess[0]) throw new NotFoundError("Session not found", "SESSION_NOT_FOUND");
            const rows = await executeQuery(
                `SELECT p.user_id AS studentId, u.name AS studentName, u.email AS studentEmail,
                        p.participant_status AS status, p.first_joined_at AS firstJoinedAt,
                        p.last_left_at AS lastLeftAt, p.last_seen_at AS lastSeenAt
                 FROM classroom_session_participants p
                 INNER JOIN users u ON u.school_id = p.school_id AND u.id = p.user_id
                 WHERE p.school_id = ? AND p.session_id = ? AND p.participant_role = 'STUDENT'
                 ORDER BY u.name ASC`,
                [sid, sessionId]
            );
            return ApiResponse.success(res, { sessionId, attendees: rows.map((r) => ({ ...r, studentId: String(r.studentId) })) });
        } catch (err) { return next(err); }
    });

    router.post("/live-classroom/sessions/:sessionId/recordings", ...guard, validate(z.object({
        params: z.object({ sessionId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({
            title: z.string().trim().min(2).max(255),
            externalUrl: z.string().trim().url().max(1000),
            durationSeconds: z.coerce.number().int().min(1).max(36000).optional(),
            consentConfirmed: z.boolean(),
            visibility: z.enum(["TEACHER_ONLY", "SECTION_STUDENTS"]).default("SECTION_STUDENTS")
        }).strict()
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const sessionId = req.validated.params.sessionId;
            if (!req.validated.body.consentConfirmed) {
                throw new ForbiddenError("Recording consent must be confirmed before publishing a class recording", "CONSENT_REQUIRED");
            }
            const sess = await executeQuery(`SELECT id FROM classroom_sessions WHERE school_id = ? AND id = ? AND teacher_id = ? LIMIT 1`, [sid, sessionId, tid]);
            if (!sess[0]) throw new NotFoundError("Session not found", "SESSION_NOT_FOUND");
            const ins = await executeMutation(
                `INSERT INTO classroom_recordings (public_id, school_id, session_id, external_url, title, duration_seconds, consent_confirmed, visibility, status, created_by)
                 VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'READY', ?)`,
                [crypto.randomUUID(), sid, sessionId, req.validated.body.externalUrl, req.validated.body.title, req.validated.body.durationSeconds ?? null, req.validated.body.visibility, tid]
            );
            return ApiResponse.success(res, { id: String(ins.insertId), sessionId, title: req.validated.body.title, visibility: req.validated.body.visibility }, {}, 201);
        } catch (err) { return next(err); }
    });

    router.get("/live-classroom/sessions/:sessionId/recordings", ...guard, validate(z.object({
        params: z.object({ sessionId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const sessionId = req.validated.params.sessionId;
            const sess = await executeQuery(`SELECT id FROM classroom_sessions WHERE school_id = ? AND id = ? AND teacher_id = ? LIMIT 1`, [sid, sessionId, tid]);
            if (!sess[0]) throw new NotFoundError("Session not found", "SESSION_NOT_FOUND");
            const rows = await executeQuery(
                `SELECT id, title, external_url AS externalUrl, duration_seconds AS durationSeconds, visibility, status, created_at AS createdAt
                 FROM classroom_recordings WHERE school_id = ? AND session_id = ? AND status <> 'ARCHIVED' ORDER BY created_at DESC`,
                [sid, sessionId]
            );
            return ApiResponse.success(res, { items: rows.map((r) => ({ ...r, id: String(r.id) })) });
        } catch (err) { return next(err); }
    });

    return router;
}

export default createLessonStudioRouter();
