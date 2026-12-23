import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";

import { authenticate } from "../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../middlewares/authorize.middleware.js";
import { validate } from "../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../config/constants.js";
import { executeMutation, executeQuery } from "../../core/database/query.js";
import { withTransaction } from "../../core/database/transaction.js";
import { ApiResponse } from "../../core/http/response.js";
import { ForbiddenError } from "../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../core/errors/unprocessable-entity.error.js";
import { signResourceDownloadToken } from "../content-ingestion/content-ingestion.service.js";
import { TEACHING_STYLES } from "./ai-lesson.service.js";
import { generateLessonPdfBuffer, generateLessonPptxBuffer } from "./lesson-export.service.js";
import { geminiAiService, GEMINI_TEACHING_STYLES, SECTION_AI_ACTIONS } from "./gemini-ai.service.js";
import { createRateLimiter } from "../../middlewares/rate-limit.middleware.js";
import { env } from "../../config/env.js";

const posId = z.string().regex(/^[1-9]\d*$/);

function parseJson(val, fallback) {
    if (val === null || val === undefined) return fallback;
    if (typeof val === "object") return val;
    try { return JSON.parse(val); } catch { return fallback; }
}

async function getTeacherAssignments(schoolId, teacherId) {
    const rows = await executeQuery(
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
        [String(schoolId), String(teacherId)]
    );
    return rows.map((r) => ({
        subjectId: String(r.subjectId),
        subjectName: r.subjectName,
        subjectCode: r.subjectCode,
        sectionId: String(r.sectionId),
        sectionName: r.sectionName,
        classId: String(r.classId),
        className: r.className,
        academicYearId: String(r.academicYearId),
        academicYearName: r.academicYearName
    }));
}

export function createTeacherWorkspaceRouter(deps = {}) {
    const router = Router();
    const guard = [authenticate, tenantContext, authorizeRole(USER_ROLES.TEACHER)];
    const aiService = deps.geminiAiService || geminiAiService;
    const aiRateLimiter = createRateLimiter({
        windowMs: 60_000,
        maxRequests: env.NODE_ENV === "production" ? 10 : 120,
        keyPrefix: "teacher-gemini-ai"
    });

    // --- 1. MY COURSES (Grouped Academic Assignments with Counts) ---
    router.get("/my-courses", ...guard, async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const assignments = await getTeacherAssignments(sid, tid);

            const courseMap = new Map();
            for (const a of assignments) {
                const key = `${a.academicYearId}:${a.classId}:${a.subjectId}`;
                if (!courseMap.has(key)) {
                    courseMap.set(key, {
                        courseKey: key,
                        academicYearId: a.academicYearId,
                        academicYearName: a.academicYearName,
                        classId: a.classId,
                        className: a.className,
                        subjectId: a.subjectId,
                        subjectName: a.subjectName,
                        subjectCode: a.subjectCode,
                        sections: []
                    });
                }
                courseMap.get(key).sections.push({ sectionId: a.sectionId, sectionName: a.sectionName });
            }

            const courses = [];
            for (const c of courseMap.values()) {
                const [chCnt, tpCnt, resCnt, lessonCnt] = await Promise.all([
                    executeQuery(`SELECT COUNT(*) AS cnt FROM curriculum_chapters WHERE school_id = ? AND class_id = ? AND subject_id = ? AND is_active = 1`, [sid, c.classId, c.subjectId]),
                    executeQuery(`SELECT COUNT(*) AS cnt FROM curriculum_topics ct INNER JOIN curriculum_chapters cc ON cc.school_id = ct.school_id AND cc.id = ct.chapter_id WHERE ct.school_id = ? AND cc.class_id = ? AND cc.subject_id = ? AND ct.is_active = 1`, [sid, c.classId, c.subjectId]),
                    executeQuery(`SELECT COUNT(*) AS cnt FROM curriculum_source_resources WHERE school_id = ? AND subject_id = ? AND (class_id = ? OR class_id IS NULL) AND approval_status IN ('APPROVED','PUBLISHED')`, [sid, c.subjectId, c.classId]),
                    executeQuery(
                        `SELECT COUNT(*) AS total,
                                SUM(CASE WHEN current_published_version_id IS NOT NULL THEN 1 ELSE 0 END) AS published,
                                SUM(CASE WHEN current_published_version_id IS NULL THEN 1 ELSE 0 END) AS draft
                         FROM lessons WHERE school_id = ? AND created_by = ? AND class_id = ? AND subject_id = ? AND status = 'ACTIVE'`,
                        [sid, tid, c.classId, c.subjectId]
                    )
                ]);
                courses.push({
                    ...c,
                    chapterCount: Number(chCnt[0]?.cnt ?? 0),
                    topicCount: Number(tpCnt[0]?.cnt ?? 0),
                    approvedResourceCount: Number(resCnt[0]?.cnt ?? 0),
                    preparedLessonCount: Number(lessonCnt[0]?.total ?? 0),
                    publishedLessonCount: Number(lessonCnt[0]?.published ?? 0),
                    draftLessonCount: Number(lessonCnt[0]?.draft ?? 0)
                });
            }

            const flaggedRows = await executeQuery(
                `SELECT COUNT(DISTINCT lsr.lesson_id) AS cnt
                 FROM lesson_source_references lsr
                 INNER JOIN lessons l ON l.school_id = lsr.school_id AND l.id = lsr.lesson_id
                 WHERE lsr.school_id = ? AND l.created_by = ? AND lsr.needs_review = 1`,
                [sid, tid]
            );

            return ApiResponse.success(res, {
                courses,
                summary: {
                    totalCourses: courses.length,
                    totalSections: assignments.length,
                    totalApprovedResources: courses.reduce((s, c) => s + c.approvedResourceCount, 0),
                    totalPreparedLessons: courses.reduce((s, c) => s + c.preparedLessonCount, 0),
                    totalPublishedLessons: courses.reduce((s, c) => s + c.publishedLessonCount, 0),
                    totalDraftLessons: courses.reduce((s, c) => s + c.draftLessonCount, 0),
                    lessonsNeedingReview: Number(flaggedRows[0]?.cnt ?? 0)
                }
            });
        } catch (err) { return next(err); }
    });

    // --- 2. TEACHING RESOURCES EXPLORER (Approved Course Admin Sources Only!) ---
    router.get("/teaching-resources", ...guard, async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const assignments = await getTeacherAssignments(sid, tid);
            const allowedSubjectIds = [...new Set(assignments.map((a) => a.subjectId))];

            if (allowedSubjectIds.length === 0) {
                return ApiResponse.success(res, { assignments: [], curriculumTree: [], resources: [], updatesCount: 0 });
            }

            const qSubjectId = req.query.subjectId ? String(req.query.subjectId) : null;
            if (qSubjectId && !allowedSubjectIds.includes(qSubjectId)) {
                throw new ForbiddenError("You are not assigned to this subject", "SUBJECT_SCOPE_DENIED");
            }
            const targetSubjects = qSubjectId ? [qSubjectId] : allowedSubjectIds;
            const subPh = targetSubjects.map(() => "?").join(",");

            const where = ["r.school_id = ?", `r.subject_id IN (${subPh})`, "r.approval_status IN ('APPROVED', 'PUBLISHED')"];
            const params = [sid, ...targetSubjects];

            if (req.query.classId) {
                where.push("(r.class_id = ? OR r.class_id IS NULL)");
                params.push(String(req.query.classId));
            }
            if (req.query.chapterId) { where.push("r.chapter_id = ?"); params.push(String(req.query.chapterId)); }
            if (req.query.topicId) { where.push("r.topic_id = ?"); params.push(String(req.query.topicId)); }
            if (req.query.sourceMethod && req.query.sourceMethod !== "ALL") { where.push("r.source_method = ?"); params.push(String(req.query.sourceMethod)); }
            if (req.query.search) {
                const like = `%${String(req.query.search).replace(/[\\%_]/g, "\\$&")}%`;
                where.push("(r.title LIKE ? ESCAPE '\\\\' OR COALESCE(r.description, '') LIKE ? ESCAPE '\\\\' OR COALESCE(r.original_filename, '') LIKE ? ESCAPE '\\\\')");
                params.push(like, like, like);
            }

            const sortMap = { newest: "r.created_at DESC", updated: "r.updated_at DESC", title: "r.title ASC" };
            const orderSql = sortMap[String(req.query.sort || "updated")] || "r.updated_at DESC";

            const [resources, chapters, topics, objectives] = await Promise.all([
                executeQuery(
                    `SELECT r.id, r.public_id AS publicId, r.academic_year_id AS academicYearId, r.class_id AS classId, c.name AS className,
                            r.subject_id AS subjectId, s.name AS subjectName, s.code AS subjectCode,
                            r.chapter_id AS chapterId, ch.title AS chapterTitle, r.topic_id AS topicId, ct.title AS topicTitle,
                            r.source_method AS sourceMethod, r.title, r.description, r.source_url AS sourceUrl,
                            r.original_filename AS originalFilename, r.mime_type AS mimeType, r.byte_size AS byteSize,
                            r.current_version AS currentVersion, r.processing_status AS processingStatus, r.approval_status AS approvalStatus,
                            r.storage_key AS storageKey, r.published_at AS publishedAt, r.created_at AS createdAt, r.updated_at AS updatedAt,
                            u.name AS uploadedByName,
                            (SELECT COUNT(*) FROM extracted_content_chunks ecc WHERE ecc.school_id = r.school_id AND ecc.resource_id = r.id) AS chunkCount,
                            trn.note_text AS privateNote
                     FROM curriculum_source_resources r
                     INNER JOIN subjects s ON s.school_id = r.school_id AND s.id = r.subject_id
                     INNER JOIN users u ON u.school_id = r.school_id AND u.id = r.created_by
                     LEFT JOIN classes c ON c.school_id = r.school_id AND c.id = r.class_id
                     LEFT JOIN curriculum_chapters ch ON ch.school_id = r.school_id AND ch.id = r.chapter_id
                     LEFT JOIN curriculum_topics ct ON ct.school_id = r.school_id AND ct.id = r.topic_id
                     LEFT JOIN teacher_resource_notes trn ON trn.school_id = r.school_id AND trn.resource_id = r.id AND trn.teacher_id = ?
                     WHERE ${where.join(" AND ")}
                     ORDER BY ${orderSql} LIMIT 100`,
                    [tid, ...params]
                ),
                executeQuery(
                    `SELECT cc.id, cc.subject_id AS subjectId, cc.class_id AS classId, cc.title, cc.display_order AS displayOrder
                     FROM curriculum_chapters cc WHERE cc.school_id = ? AND cc.subject_id IN (${subPh}) AND cc.is_active = 1
                     ORDER BY cc.display_order ASC, cc.id ASC`,
                    [sid, ...targetSubjects]
                ),
                executeQuery(
                    `SELECT ct.id, ct.chapter_id AS chapterId, ct.title, ct.estimated_minutes AS estimatedMinutes, ct.display_order AS displayOrder
                     FROM curriculum_topics ct
                     INNER JOIN curriculum_chapters cc ON cc.school_id = ct.school_id AND cc.id = ct.chapter_id
                     WHERE ct.school_id = ? AND cc.subject_id IN (${subPh}) AND ct.is_active = 1
                     ORDER BY ct.display_order ASC, ct.id ASC`,
                    [sid, ...targetSubjects]
                ),
                executeQuery(
                    `SELECT lo.id, lo.topic_id AS topicId, lo.code, lo.objective_text AS objectiveText
                     FROM learning_objectives lo
                     INNER JOIN curriculum_topics ct ON ct.school_id = lo.school_id AND ct.id = lo.topic_id
                     INNER JOIN curriculum_chapters cc ON cc.school_id = ct.school_id AND cc.id = ct.chapter_id
                     WHERE lo.school_id = ? AND cc.subject_id IN (${subPh})
                     ORDER BY lo.display_order ASC`,
                    [sid, ...targetSubjects]
                )
            ]);

            const objByTopic = new Map();
            for (const o of objectives) {
                const k = String(o.topicId);
                if (!objByTopic.has(k)) objByTopic.set(k, []);
                objByTopic.get(k).push({ id: String(o.id), code: o.code, objectiveText: o.objectiveText });
            }
            const topicsByCh = new Map();
            for (const t of topics) {
                const k = String(t.chapterId);
                if (!topicsByCh.has(k)) topicsByCh.set(k, []);
                topicsByCh.get(k).push({ id: String(t.id), title: t.title, estimatedMinutes: Number(t.estimatedMinutes ?? 45), objectives: objByTopic.get(String(t.id)) ?? [] });
            }
            const curriculumTree = chapters.map((ch) => ({
                id: String(ch.id),
                subjectId: String(ch.subjectId),
                classId: String(ch.classId),
                title: ch.title,
                topics: topicsByCh.get(String(ch.id)) ?? []
            }));

            const pendingRows = await executeQuery(
                `SELECT COUNT(*) AS cnt
                 FROM curriculum_source_resources r
                 WHERE r.school_id = ?
                   AND r.subject_id IN (${subPh})
                   AND r.approval_status IN ('DRAFT', 'REVIEW_REQUIRED')
                   AND r.processing_status <> 'ARCHIVED'`,
                [sid, ...targetSubjects]
            );

            return ApiResponse.success(res, {
                assignments,
                curriculumTree,
                pendingApprovalCount: Number(pendingRows[0]?.cnt ?? 0),
                resources: resources.map((r) => ({
                    ...r,
                    id: String(r.id),
                    subjectId: String(r.subjectId),
                    classId: r.classId ? String(r.classId) : null,
                    chapterId: r.chapterId ? String(r.chapterId) : null,
                    topicId: r.topicId ? String(r.topicId) : null,
                    currentVersion: Number(r.currentVersion),
                    byteSize: r.byteSize ? Number(r.byteSize) : null,
                    chunkCount: Number(r.chunkCount ?? 0),
                    downloadUrl: r.storageKey ? `/api/v1/course-admin/content-library/download/${signResourceDownloadToken({ schoolId: sid, resourceId: r.id, versionNumber: r.currentVersion })}` : null
                }))
            });
        } catch (err) { return next(err); }
    });

    // Full Resource Preview (complete extracted chunks, tables, metadata, version history, private teacher note)
    router.get("/teaching-resources/:resourceId/preview", ...guard, validate(z.object({
        params: z.object({ resourceId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const resourceId = req.validated.params.resourceId;
            const rows = await executeQuery(
                `SELECT r.*, s.name AS subjectName, c.name AS className, ch.title AS chapterTitle, ct.title AS topicTitle, u.name AS uploadedByName,
                        trn.note_text AS privateNote
                 FROM curriculum_source_resources r
                 INNER JOIN subjects s ON s.school_id = r.school_id AND s.id = r.subject_id
                 INNER JOIN users u ON u.school_id = r.school_id AND u.id = r.created_by
                 LEFT JOIN classes c ON c.school_id = r.school_id AND c.id = r.class_id
                 LEFT JOIN curriculum_chapters ch ON ch.school_id = r.school_id AND ch.id = r.chapter_id
                 LEFT JOIN curriculum_topics ct ON ct.school_id = r.school_id AND ct.id = r.topic_id
                 LEFT JOIN teacher_resource_notes trn ON trn.school_id = r.school_id AND trn.resource_id = r.id AND trn.teacher_id = ?
                 WHERE r.school_id = ? AND r.id = ? AND r.approval_status IN ('APPROVED', 'PUBLISHED') LIMIT 1`,
                [tid, sid, resourceId]
            );
            const r = rows[0];
            if (!r) throw new NotFoundError("Approved teaching resource not found", "RESOURCE_NOT_FOUND");

            const assignments = await getTeacherAssignments(sid, tid);
            if (!assignments.some((a) => a.subjectId === String(r.subject_id))) {
                throw new ForbiddenError("You are not authorized to access this subject's resources", "RESOURCE_ACCESS_DENIED");
            }

            const [versions, chunks] = await Promise.all([
                executeQuery(`SELECT id, version_number AS versionNumber, original_filename AS originalFilename, byte_size AS byteSize, processing_status AS processingStatus, change_summary AS changeSummary, created_at AS createdAt FROM curriculum_source_versions WHERE school_id = ? AND resource_id = ? ORDER BY version_number DESC`, [sid, resourceId]),
                executeQuery(
                    `SELECT ecc.id, ecc.chunk_index AS chunkIndex, ecc.source_locator AS sourceLocator, ecc.heading, ecc.content_text AS contentText, ecc.structured_json AS structuredJson, ecc.token_estimate AS tokenEstimate
                     FROM extracted_content_chunks ecc
                     INNER JOIN curriculum_source_versions csv ON csv.school_id = ecc.school_id AND csv.id = ecc.resource_version_id
                     WHERE ecc.school_id = ? AND ecc.resource_id = ? AND csv.version_number = ?
                     ORDER BY ecc.chunk_index ASC LIMIT 100`,
                    [sid, resourceId, Number(r.current_version)]
                )
            ]);

            return ApiResponse.success(res, {
                resource: {
                    id: String(r.id),
                    subjectId: String(r.subject_id),
                    subjectName: r.subjectName,
                    classId: r.class_id ? String(r.class_id) : null,
                    className: r.className,
                    chapterId: r.chapter_id ? String(r.chapter_id) : null,
                    chapterTitle: r.chapterTitle,
                    topicId: r.topic_id ? String(r.topic_id) : null,
                    topicTitle: r.topicTitle,
                    sourceMethod: r.source_method,
                    title: r.title,
                    description: r.description,
                    sourceUrl: r.source_url,
                    originalFilename: r.original_filename,
                    mimeType: r.mime_type,
                    byteSize: r.byte_size ? Number(r.byte_size) : null,
                    currentVersion: Number(r.current_version),
                    processingStatus: r.processing_status,
                    approvalStatus: r.approval_status,
                    metadata: parseJson(r.metadata_json, {}),
                    uploadedByName: r.uploadedByName,
                    publishedAt: r.published_at,
                    updatedAt: r.updated_at,
                    privateNote: r.privateNote || "",
                    downloadUrl: r.storage_key ? `/api/v1/course-admin/content-library/download/${signResourceDownloadToken({ schoolId: sid, resourceId: r.id, versionNumber: r.current_version })}` : null
                },
                versions: versions.map((v) => ({ ...v, id: String(v.id) })),
                chunks: chunks.map((c) => ({ ...c, id: String(c.id), structuredJson: parseJson(c.structuredJson, null) }))
            });
        } catch (err) { return next(err); }
    });

    // Private Teacher Notes (strictly owner-scoped, never alters Course Admin source)
    router.put("/teaching-resources/:resourceId/note", ...guard, validate(z.object({
        params: z.object({ resourceId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({ noteText: z.string().max(4000) }).strict()
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const resourceId = req.validated.params.resourceId;
            await executeMutation(
                `INSERT INTO teacher_resource_notes (school_id, teacher_id, resource_id, note_text)
                 VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE note_text = VALUES(note_text)`,
                [sid, tid, resourceId, req.validated.body.noteText]
            );
            return ApiResponse.success(res, { resourceId, noteText: req.validated.body.noteText, saved: true });
        } catch (err) { return next(err); }
    });

    // --- 3. TEACHER STUDIO WORKSPACE (Lessons Owned Strictly by Teacher!) ---
    router.get("/lessons", ...guard, async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const where = ["l.school_id = ?", "l.created_by = ?", "l.status <> 'ARCHIVED'"];
            const params = [sid, tid];
            if (req.query.subjectId) { where.push("l.subject_id = ?"); params.push(String(req.query.subjectId)); }
            if (req.query.classId) { where.push("l.class_id = ?"); params.push(String(req.query.classId)); }
            if (req.query.status === "PUBLISHED") where.push("l.current_published_version_id IS NOT NULL");
            if (req.query.status === "DRAFT") where.push("l.current_published_version_id IS NULL");
            if (req.query.search) {
                const like = `%${String(req.query.search).replace(/[\\%_]/g, "\\$&")}%`;
                where.push("(l.title LIKE ? ESCAPE '\\\\' OR COALESCE(l.description, '') LIKE ? ESCAPE '\\\\')");
                params.push(like, like);
            }
            const rows = await executeQuery(
                `SELECT l.id, l.public_id AS publicId, l.title, l.description, l.status,
                        l.academic_year_id AS academicYearId, l.class_id AS classId, c.name AS className,
                        l.subject_id AS subjectId, s.name AS subjectName, s.code AS subjectCode,
                        l.primary_topic_id AS primaryTopicId, ct.title AS topicTitle,
                        l.current_draft_version_id AS currentDraftVersionId,
                        l.current_published_version_id AS currentPublishedVersionId,
                        tlp.teaching_style AS teachingStyle, tlp.workflow_status AS workflowStatus, tlp.autosave_revision AS autosaveRevision,
                        tlp.last_autosaved_at AS lastAutosavedAt, l.updated_at AS updatedAt,
                        (SELECT COUNT(*) FROM teacher_lesson_sections tls WHERE tls.school_id = l.school_id AND tls.lesson_id = l.id) AS sectionCount,
                        (SELECT COUNT(*) FROM lesson_source_references lsr WHERE lsr.school_id = l.school_id AND lsr.lesson_id = l.id) AS sourceCount,
                        (SELECT COUNT(*) FROM lesson_source_references lsr WHERE lsr.school_id = l.school_id AND lsr.lesson_id = l.id AND lsr.needs_review = 1) AS needsReviewCount,
                        (SELECT GROUP_CONCAT(sec.name ORDER BY sec.name SEPARATOR ', ') FROM lesson_publications lp INNER JOIN sections sec ON sec.school_id = lp.school_id AND sec.id = lp.section_id WHERE lp.school_id = l.school_id AND lp.lesson_id = l.id AND lp.status = 'PUBLISHED') AS publishedSections
                 FROM lessons l
                 INNER JOIN classes c ON c.school_id = l.school_id AND c.id = l.class_id
                 INNER JOIN subjects s ON s.school_id = l.school_id AND s.id = l.subject_id
                 LEFT JOIN curriculum_topics ct ON ct.school_id = l.school_id AND ct.id = l.primary_topic_id
                 LEFT JOIN teacher_lesson_profiles tlp ON tlp.school_id = l.school_id AND tlp.lesson_id = l.id
                 WHERE ${where.join(" AND ")}
                 ORDER BY l.updated_at DESC LIMIT 60`,
                params
            );
            return ApiResponse.success(res, {
                items: rows.map((r) => ({
                    ...r,
                    id: String(r.id),
                    classId: String(r.classId),
                    subjectId: String(r.subjectId),
                    academicYearId: String(r.academicYearId),
                    primaryTopicId: r.primaryTopicId ? String(r.primaryTopicId) : null,
                    isPublished: Boolean(r.currentPublishedVersionId),
                    needsSourceReview: Number(r.needsReviewCount ?? 0) > 0,
                    sectionCount: Number(r.sectionCount ?? 0),
                    sourceCount: Number(r.sourceCount ?? 0),
                    autosaveRevision: Number(r.autosaveRevision ?? 1)
                }))
            });
        } catch (err) { return next(err); }
    });

    router.post("/lessons", ...guard, validate(z.object({
        params: z.object({}).strict().default({}),
        query: z.object({}).strict().default({}),
        body: z.object({
            subjectId: posId,
            classId: posId,
            topicId: posId.nullable().optional(),
            title: z.string().trim().min(2).max(255),
            description: z.string().trim().max(2000).nullable().optional(),
            teachingStyle: z.enum(TEACHING_STYLES).default("STEP_BY_STEP"),
            explanationDepth: z.enum(["SIMPLE", "STANDARD", "DEEP"]).default("STANDARD"),
            language: z.string().trim().max(30).default("en"),
            teachingTone: z.string().trim().max(60).default("ENCOURAGING"),
            durationMinutes: z.coerce.number().int().min(5).max(300).default(45),
            sourceResourceIds: z.array(posId).max(20).default([])
        }).strict()
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const b = req.validated.body;
            const assignments = await getTeacherAssignments(sid, tid);
            const match = assignments.find((a) => a.subjectId === b.subjectId && a.classId === b.classId);
            if (!match) {
                throw new ForbiddenError("You are not assigned to teach this class and subject", "ASSIGNMENT_REQUIRED");
            }

            // Validate every selected source resource is approved/published & in this subject!
            const validResources = [];
            for (const rid of [...new Set(b.sourceResourceIds)]) {
                const rr = await executeQuery(
                    `SELECT id, title, current_version AS currentVersion FROM curriculum_source_resources WHERE school_id = ? AND id = ? AND subject_id = ? AND approval_status IN ('APPROVED','PUBLISHED') LIMIT 1`,
                    [sid, rid, b.subjectId]
                );
                if (!rr[0]) throw new ForbiddenError(`Source resource #${rid} is not approved or not accessible for this subject`, "RESOURCE_ACCESS_DENIED");
                validResources.push({ id: String(rr[0].id), title: rr[0].title, version: Number(rr[0].currentVersion) });
            }

            const lessonId = await withTransaction(async (conn) => {
                const lIns = await executeMutation(
                    `INSERT INTO lessons (public_id, school_id, academic_year_id, created_by, class_id, subject_id, primary_topic_id, title, description, status)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')`,
                    [crypto.randomUUID(), sid, match.academicYearId, tid, b.classId, b.subjectId, b.topicId ?? null, b.title, b.description ?? null],
                    conn
                );
                const lid = String(lIns.insertId);
                const vIns = await executeMutation(
                    `INSERT INTO lesson_versions (public_id, school_id, lesson_id, version_number, revision_number, version_status, title_snapshot, description_snapshot, duration_minutes, created_by)
                     VALUES (?, ?, ?, 1, 1, 'DRAFT', ?, ?, ?, ?)`,
                    [crypto.randomUUID(), sid, lid, b.title, b.description ?? null, b.durationMinutes, tid],
                    conn
                );
                await executeMutation(`UPDATE lessons SET current_draft_version_id = ? WHERE school_id = ? AND id = ?`, [String(vIns.insertId), sid, lid], conn);
                await executeMutation(
                    `INSERT INTO teacher_lesson_profiles (school_id, lesson_id, teacher_id, teaching_style, explanation_depth, language, teaching_tone, lesson_duration_minutes, workflow_status)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT')`,
                    [sid, lid, tid, b.teachingStyle, b.explanationDepth, b.language, b.teachingTone, b.durationMinutes],
                    conn
                );
                for (const vr of validResources) {
                    await executeMutation(
                        `INSERT INTO lesson_source_references (school_id, lesson_id, resource_id, usage_note)
                         VALUES (?, ?, ?, ?)`,
                        [sid, lid, vr.id, `Attached at lesson creation (v${vr.version})`] ,
                        conn
                    );
                }
                // Starter structured sections
                const starter = [
                    { type: "INTRODUCTION", title: "Introduction & Hook", text: "" },
                    { type: "OBJECTIVES", title: "Learning Objectives", text: "" },
                    { type: "EXPLANATION", title: "Core Concept Explanation", text: "" },
                    { type: "SUMMARY", title: "Summary & Key Takeaways", text: "" }
                ];
                for (let i = 0; i < starter.length; i += 1) {
                    await executeMutation(
                        `INSERT INTO teacher_lesson_sections (public_id, school_id, lesson_id, section_type, title, content_text, origin, sort_order)
                         VALUES (?, ?, ?, ?, ?, ?, 'TEACHER_AUTHORED', ?)`,
                        [crypto.randomUUID(), sid, lid, starter[i].type, starter[i].title, starter[i].text, i + 1],
                        conn
                    );
                }
                return lid;
            });

            return ApiResponse.success(res, { id: lessonId }, {}, 201);
        } catch (err) { return next(err); }
    });

    router.get("/lessons/:lessonId", ...guard, validate(z.object({
        params: z.object({ lessonId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const lessonId = req.validated.params.lessonId;
            const rows = await executeQuery(
                `SELECT l.*, c.name AS className, s.name AS subjectName, s.code AS subjectCode, ct.title AS topicTitle,
                        tlp.teaching_style AS teachingStyle, tlp.explanation_depth AS explanationDepth,
                        tlp.language, tlp.teaching_tone AS teachingTone, tlp.lesson_duration_minutes AS durationMinutes,
                        tlp.workflow_status AS workflowStatus, tlp.autosave_revision AS autosaveRevision,
                        tlp.last_autosaved_at AS lastAutosavedAt
                 FROM lessons l
                 INNER JOIN classes c ON c.school_id = l.school_id AND c.id = l.class_id
                 INNER JOIN subjects s ON s.school_id = l.school_id AND s.id = l.subject_id
                 LEFT JOIN curriculum_topics ct ON ct.school_id = l.school_id AND ct.id = l.primary_topic_id
                 LEFT JOIN teacher_lesson_profiles tlp ON tlp.school_id = l.school_id AND tlp.lesson_id = l.id
                 WHERE l.school_id = ? AND l.id = ? LIMIT 1`,
                [sid, lessonId]
            );
            const lesson = rows[0];
            if (!lesson) throw new NotFoundError("Lesson not found", "LESSON_NOT_FOUND");
            if (String(lesson.created_by) !== tid) {
                throw new ForbiddenError("You cannot access another teacher's private lesson", "LESSON_OWNERSHIP_DENIED");
            }
            const [sections, sources, publications, assignments] = await Promise.all([
                executeQuery(
                    `SELECT id, public_id AS publicId, section_type AS sectionType, title, content_text AS contentText,
                            origin, source_resource_id AS sourceResourceId, source_version_number AS sourceVersionNumber,
                            source_locator AS sourceLocator, sort_order AS sortOrder
                     FROM teacher_lesson_sections WHERE school_id = ? AND lesson_id = ? ORDER BY sort_order ASC, id ASC`,
                    [sid, lessonId]
                ),
                executeQuery(
                    `SELECT lsr.id, lsr.resource_id AS resourceId, r.title AS resourceTitle, r.source_method AS sourceMethod,
                            r.current_version AS currentVersion, lsr.source_locator AS sourceLocator, lsr.needs_review AS needsReview
                     FROM lesson_source_references lsr
                     INNER JOIN curriculum_source_resources r ON r.school_id = lsr.school_id AND r.id = lsr.resource_id
                     WHERE lsr.school_id = ? AND lsr.lesson_id = ?`,
                    [sid, lessonId]
                ),
                executeQuery(
                    `SELECT lp.section_id AS sectionId, sec.name AS sectionName, lp.status, lp.published_at AS publishedAt
                     FROM lesson_publications lp
                     INNER JOIN sections sec ON sec.school_id = lp.school_id AND sec.id = lp.section_id
                     WHERE lp.school_id = ? AND lp.lesson_id = ?`,
                    [sid, lessonId]
                ),
                getTeacherAssignments(sid, tid)
            ]);

            const eligibleSections = assignments.filter((a) => a.classId === String(lesson.class_id) && a.subjectId === String(lesson.subject_id));

            return ApiResponse.success(res, {
                lesson: {
                    id: String(lesson.id),
                    title: lesson.title,
                    description: lesson.description,
                    classId: String(lesson.class_id),
                    className: lesson.className,
                    subjectId: String(lesson.subject_id),
                    subjectName: lesson.subjectName,
                    subjectCode: lesson.subjectCode,
                    primaryTopicId: lesson.primary_topic_id ? String(lesson.primary_topic_id) : null,
                    topicTitle: lesson.topicTitle,
                    teachingStyle: lesson.teachingStyle || "STEP_BY_STEP",
                    explanationDepth: lesson.explanationDepth || "STANDARD",
                    language: lesson.language || "en",
                    teachingTone: lesson.teachingTone || "ENCOURAGING",
                    durationMinutes: Number(lesson.durationMinutes ?? 45),
                    workflowStatus: lesson.workflowStatus || (lesson.current_published_version_id ? "PUBLISHED" : "DRAFT"),
                    autosaveRevision: Number(lesson.autosaveRevision ?? 1),
                    lastAutosavedAt: lesson.lastAutosavedAt,
                    isPublished: Boolean(lesson.current_published_version_id)
                },
                sections: sections.map((s) => ({ ...s, id: String(s.id), sourceResourceId: s.sourceResourceId ? String(s.sourceResourceId) : null })),
                sources: sources.map((s) => ({ ...s, id: String(s.id), resourceId: String(s.resourceId), needsReview: Number(s.needsReview) === 1 })),
                publications: publications.map((p) => ({ ...p, sectionId: String(p.sectionId) })),
                eligibleSections: eligibleSections.map((a) => ({ sectionId: a.sectionId, sectionName: a.sectionName }))
            });
        } catch (err) { return next(err); }
    });

    // Autosave / Save structured lesson + style settings + sections atomically
    router.put("/lessons/:lessonId/autosave", ...guard, validate(z.object({
        params: z.object({ lessonId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({
            title: z.string().trim().min(2).max(255).optional(),
            description: z.string().trim().max(2000).nullable().optional(),
            teachingStyle: z.enum(TEACHING_STYLES).optional(),
            explanationDepth: z.enum(["SIMPLE", "STANDARD", "DEEP"]).optional(),
            language: z.string().trim().max(30).optional(),
            teachingTone: z.string().trim().max(60).optional(),
            durationMinutes: z.coerce.number().int().min(5).max(300).optional(),
            sections: z.array(z.object({
                sectionType: z.string().trim().min(2).max(50),
                title: z.string().trim().min(1).max(255),
                contentText: z.string().max(50000),
                origin: z.enum(["SOURCE_DERIVED", "AI_GENERATED", "TEACHER_AUTHORED"]).default("TEACHER_AUTHORED"),
                sourceResourceId: posId.nullable().optional(),
                sourceVersionNumber: z.coerce.number().int().min(1).nullable().optional(),
                sourceLocator: z.string().max(120).nullable().optional()
            })).max(40).optional()
        }).strict()
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const lessonId = req.validated.params.lessonId;
            const b = req.validated.body;

            const existing = await executeQuery(`SELECT id, created_by AS createdBy FROM lessons WHERE school_id = ? AND id = ? LIMIT 1`, [sid, lessonId]);
            if (!existing[0]) throw new NotFoundError("Lesson not found", "LESSON_NOT_FOUND");
            if (String(existing[0].createdBy) !== tid) throw new ForbiddenError("Cannot edit another teacher's lesson", "LESSON_OWNERSHIP_DENIED");

            const rev = await withTransaction(async (conn) => {
                if (b.title !== undefined || b.description !== undefined) {
                    const sets = []; const params = [];
                    if (b.title !== undefined) { sets.push("title = ?"); params.push(b.title); }
                    if (b.description !== undefined) { sets.push("description = ?"); params.push(b.description); }
                    await executeMutation(`UPDATE lessons SET ${sets.join(", ")} WHERE school_id = ? AND id = ?`, [...params, sid, lessonId], conn);
                }

                await executeMutation(
                    `INSERT INTO teacher_lesson_profiles (school_id, lesson_id, teacher_id, teaching_style, explanation_depth, language, teaching_tone, lesson_duration_minutes, autosave_revision, last_autosaved_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 2, UTC_TIMESTAMP(3))
                     ON DUPLICATE KEY UPDATE
                        teaching_style = COALESCE(VALUES(teaching_style), teaching_style),
                        explanation_depth = COALESCE(VALUES(explanation_depth), explanation_depth),
                        language = COALESCE(VALUES(language), language),
                        teaching_tone = COALESCE(VALUES(teaching_tone), teaching_tone),
                        lesson_duration_minutes = COALESCE(VALUES(lesson_duration_minutes), lesson_duration_minutes),
                        autosave_revision = autosave_revision + 1,
                        last_autosaved_at = UTC_TIMESTAMP(3)`,
                    [
                        sid, lessonId, tid,
                        b.teachingStyle ?? "STEP_BY_STEP",
                        b.explanationDepth ?? "STANDARD",
                        b.language ?? "en",
                        b.teachingTone ?? "ENCOURAGING",
                        b.durationMinutes ?? 45
                    ],
                    conn
                );

                if (b.sections) {
                    await executeMutation(`DELETE FROM teacher_lesson_sections WHERE school_id = ? AND lesson_id = ?`, [sid, lessonId], conn);
                    for (let i = 0; i < b.sections.length; i += 1) {
                        const sec = b.sections[i];
                        await executeMutation(
                            `INSERT INTO teacher_lesson_sections (public_id, school_id, lesson_id, section_type, title, content_text, origin, source_resource_id, source_version_number, source_locator, sort_order)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                            [crypto.randomUUID(), sid, lessonId, sec.sectionType, sec.title, sec.contentText, sec.origin, sec.sourceResourceId ?? null, sec.sourceVersionNumber ?? null, sec.sourceLocator ?? null, i + 1],
                            conn
                        );
                    }
                }

                const pRows = await executeQuery(`SELECT autosave_revision AS rev FROM teacher_lesson_profiles WHERE school_id = ? AND lesson_id = ? LIMIT 1`, [sid, lessonId], conn);
                return Number(pRows[0]?.rev ?? 1);
            });

            return ApiResponse.success(res, { lessonId, autosaveRevision: rev, savedAt: new Date().toISOString() });
        } catch (err) { return next(err); }
    });

    // Publish Lesson to STRICTLY AUTHORIZED teacher sections (creates published version + synced lesson_stages/blocks so Student LessonPlayer displays it immediately!)
    router.post("/lessons/:lessonId/publish-sections", ...guard, validate(z.object({
        params: z.object({ lessonId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({
            sectionIds: z.array(posId).min(1).max(30)
        }).strict()
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const lessonId = req.validated.params.lessonId;
            const requestedSections = [...new Set(req.validated.body.sectionIds)];

            const lRows = await executeQuery(`SELECT * FROM lessons WHERE school_id = ? AND id = ? LIMIT 1`, [sid, lessonId]);
            const lesson = lRows[0];
            if (!lesson) throw new NotFoundError("Lesson not found", "LESSON_NOT_FOUND");
            if (String(lesson.created_by) !== tid) throw new ForbiddenError("Cannot publish another teacher's lesson", "LESSON_OWNERSHIP_DENIED");

            const assignments = await getTeacherAssignments(sid, tid);
            const allowedSet = new Set(
                assignments
                    .filter((a) => a.classId === String(lesson.class_id) && a.subjectId === String(lesson.subject_id))
                    .map((a) => a.sectionId)
            );
            for (const secId of requestedSections) {
                if (!allowedSet.has(secId)) {
                    throw new ForbiddenError(`You are not authorized to publish to section #${secId}`, "SECTION_PUBLISH_DENIED");
                }
            }

            const result = await withTransaction(async (conn) => {
                const maxVerRows = await executeQuery(`SELECT COALESCE(MAX(version_number), 0) AS maxVer FROM lesson_versions WHERE school_id = ? AND lesson_id = ?`, [sid, lessonId], conn);
                const nextVer = Number(maxVerRows[0]?.maxVer ?? 0) + 1;

                await executeMutation(`UPDATE lesson_versions SET version_status = 'ARCHIVED' WHERE school_id = ? AND lesson_id = ? AND version_status = 'PUBLISHED'`, [sid, lessonId], conn);

                const vIns = await executeMutation(
                    `INSERT INTO lesson_versions (public_id, school_id, lesson_id, version_number, revision_number, version_status, title_snapshot, description_snapshot, duration_minutes, created_by, published_by, published_at)
                     VALUES (?, ?, ?, ?, 1, 'PUBLISHED', ?, ?, 45, ?, ?, UTC_TIMESTAMP(3))`,
                    [crypto.randomUUID(), sid, lessonId, nextVer, lesson.title, lesson.description, tid, tid],
                    conn
                );
                const publishedVersionId = String(vIns.insertId);

                // Sync teacher_lesson_sections -> lesson_stages & lesson_blocks so Student LessonPlayer reads real content!
                const tSections = await executeQuery(`SELECT * FROM teacher_lesson_sections WHERE school_id = ? AND lesson_id = ? ORDER BY sort_order ASC, id ASC`, [sid, lessonId], conn);
                if (tSections.length === 0) {
                    throw new UnprocessableEntityError("Add at least one lesson section before publishing", "EMPTY_LESSON");
                }
                for (let i = 0; i < tSections.length; i += 1) {
                    const ts = tSections[i];
                    const stIns = await executeMutation(
                        `INSERT INTO lesson_stages (public_id, school_id, lesson_version_id, stage_type, title, sort_order, estimated_duration_minutes)
                         VALUES (?, ?, ?, ?, ?, ?, 10)`,
                        [crypto.randomUUID(), sid, publishedVersionId, ts.section_type, ts.title, i + 1],
                        conn
                    );
                    await executeMutation(
                        `INSERT INTO lesson_blocks (public_id, school_id, lesson_stage_id, block_type, title, visibility, sort_order, duration_minutes, content_data)
                         VALUES (?, ?, ?, 'TEXT', ?, 'ALL', 1, 10, ?)`,
                        [
                            crypto.randomUUID(), sid, String(stIns.insertId), ts.title,
                            JSON.stringify({
                                text: ts.content_text,
                                origin: ts.origin,
                                sourceLocator: ts.source_locator
                            })
                        ],
                        conn
                    );
                }

                await executeMutation(`UPDATE lessons SET current_published_version_id = ?, current_draft_version_id = NULL, status = 'ACTIVE' WHERE school_id = ? AND id = ?`, [publishedVersionId, sid, lessonId], conn);
                await executeMutation(`UPDATE teacher_lesson_profiles SET workflow_status = 'PUBLISHED' WHERE school_id = ? AND lesson_id = ?`, [sid, lessonId], conn);

                // Explicit section-level publications (replace previous active list with newly selected authorized sections)
                await executeMutation(`UPDATE lesson_publications SET status = 'UNPUBLISHED' WHERE school_id = ? AND lesson_id = ?`, [sid, lessonId], conn);
                for (const secId of requestedSections) {
                    await executeMutation(
                        `INSERT INTO lesson_publications (school_id, lesson_id, lesson_version_id, section_id, teacher_id, status, published_at)
                         VALUES (?, ?, ?, ?, ?, 'PUBLISHED', UTC_TIMESTAMP(3))
                         ON DUPLICATE KEY UPDATE lesson_version_id = VALUES(lesson_version_id), status = 'PUBLISHED', published_at = UTC_TIMESTAMP(3)`,
                        [sid, lessonId, publishedVersionId, secId, tid],
                        conn
                    );
                }

                return { lessonId, publishedVersionId, versionNumber: nextVer, publishedSectionIds: requestedSections };
            });

            return ApiResponse.success(res, result);
        } catch (err) { return next(err); }
    });

    // Export Teacher Lesson as PDF or PPTX for offline use & screen-share presentation
    router.get("/lessons/:lessonId/export", ...guard, validate(z.object({
        params: z.object({ lessonId: posId }).strict(),
        query: z.object({ format: z.enum(["pdf", "pptx"]).default("pdf") }).strict(),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const lessonId = req.validated.params.lessonId;
            const format = req.validated.query.format;

            const rows = await executeQuery(
                `SELECT l.*, c.name AS className, s.name AS subjectName, ct.title AS topicTitle,
                        u.name AS teacherName,
                        tlp.teaching_style AS teachingStyle, tlp.lesson_duration_minutes AS durationMinutes
                 FROM lessons l
                 INNER JOIN classes c ON c.school_id = l.school_id AND c.id = l.class_id
                 INNER JOIN subjects s ON s.school_id = l.school_id AND s.id = l.subject_id
                 INNER JOIN users u ON u.school_id = l.school_id AND u.id = l.created_by
                 LEFT JOIN curriculum_topics ct ON ct.school_id = l.school_id AND ct.id = l.primary_topic_id
                 LEFT JOIN teacher_lesson_profiles tlp ON tlp.school_id = l.school_id AND tlp.lesson_id = l.id
                 WHERE l.school_id = ? AND l.id = ? LIMIT 1`,
                [sid, lessonId]
            );
            const lesson = rows[0];
            if (!lesson) throw new NotFoundError("Lesson not found", "LESSON_NOT_FOUND");
            if (String(lesson.created_by) !== tid) {
                throw new ForbiddenError("You cannot export another teacher's private lesson", "LESSON_OWNERSHIP_DENIED");
            }

            const [sections, sources] = await Promise.all([
                executeQuery(
                    `SELECT section_type AS sectionType, title, content_text AS contentText,
                            origin, source_locator AS sourceLocator
                     FROM teacher_lesson_sections WHERE school_id = ? AND lesson_id = ? ORDER BY sort_order ASC, id ASC`,
                    [sid, lessonId]
                ),
                executeQuery(
                    `SELECT r.title AS resourceTitle, r.current_version AS currentVersion, lsr.source_locator AS sourceLocator
                     FROM lesson_source_references lsr
                     INNER JOIN curriculum_source_resources r ON r.school_id = lsr.school_id AND r.id = lsr.resource_id
                     WHERE lsr.school_id = ? AND lsr.lesson_id = ?`,
                    [sid, lessonId]
                )
            ]);

            // Fallback to published lesson_stages/blocks if authored via Classic Studio
            let exportSections = sections;
            if (exportSections.length === 0 && (lesson.current_published_version_id || lesson.current_draft_version_id)) {
                const verId = lesson.current_published_version_id || lesson.current_draft_version_id;
                const classicRows = await executeQuery(
                    `SELECT ls.stage_type AS sectionType, ls.title, lb.content_data AS contentData
                     FROM lesson_stages ls
                     LEFT JOIN lesson_blocks lb ON lb.school_id = ls.school_id AND lb.lesson_stage_id = ls.id
                     WHERE ls.school_id = ? AND ls.lesson_version_id = ?
                     ORDER BY ls.sort_order ASC, lb.sort_order ASC`,
                    [sid, String(verId)]
                );
                exportSections = classicRows.map((cr) => {
                    const data = parseJson(cr.contentData, {});
                    return {
                        sectionType: cr.sectionType || "STAGE",
                        title: cr.title,
                        contentText: String(data?.text || data?.body || data?.notes || ""),
                        origin: "TEACHER_AUTHORED",
                        sourceLocator: data?.sourceLocator || null
                    };
                });
            }

            const result = format === "pptx"
                ? await generateLessonPptxBuffer({ lesson, sections: exportSections, sources })
                : await generateLessonPdfBuffer({ lesson, sections: exportSections, sources });

            res.setHeader("Content-Type", result.mimeType);
            res.setHeader("Content-Disposition", `attachment; filename="${result.filename}"`);
            res.setHeader("Cache-Control", "no-store");
            return res.status(200).send(result.buffer);
        } catch (err) { return next(err); }
    });

    // --- 4. GEMINI AI-POWERED LESSON GENERATION (Real Google GenAI SDK) ---
    router.get("/ai/status", ...guard, async (req, res, next) => {
        try {
            const status = await aiService.getStatus({
                schoolId: req.context.schoolId,
                userId: req.user.userId,
                userRole: "TEACHER"
            });
            return ApiResponse.success(res, status);
        } catch (err) { return next(err); }
    });

    router.get("/ai/usage", ...guard, async (req, res, next) => {
        try {
            const [status, summary] = await Promise.all([
                aiService.getStatus({ schoolId: req.context.schoolId, userId: req.user.userId, userRole: "TEACHER" }),
                aiService.getUserUsageSummary({ schoolId: req.context.schoolId, userId: req.user.userId })
            ]);
            return ApiResponse.success(res, { status, summary });
        } catch (err) { return next(err); }
    });

    router.post("/lessons/:lessonId/ai/generate", ...guard, aiRateLimiter, validate(z.object({
        params: z.object({ lessonId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({
            lessonTitle: z.string().trim().max(255).optional(),
            chapterTitle: z.string().trim().max(255).optional(),
            topicTitle: z.string().trim().max(255).optional(),
            learningObjectives: z.string().trim().max(2000).optional(),
            knowledgeLevel: z.string().trim().max(200).optional(),
            durationMinutes: z.coerce.number().int().min(5).max(300).optional().default(45),
            explanationDepth: z.enum(["SIMPLE", "STANDARD", "DEEP"]).optional().default("STANDARD"),
            teachingStyle: z.enum(GEMINI_TEACHING_STYLES).optional().default("STEP_BY_STEP"),
            difficulty: z.enum(["BEGINNER", "INTERMEDIATE", "ADVANCED"]).optional().default("INTERMEDIATE"),
            language: z.string().trim().min(2).max(50).optional().default("English"),
            additionalInstructions: z.string().trim().max(2000).optional(),
            sourceResourceIds: z.array(posId).max(15).optional().default([]),
            replaceExistingAiSections: z.boolean().optional().default(false)
        }).strict()
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const lessonId = req.validated.params.lessonId;
            const b = req.validated.body;

            const lRows = await executeQuery(
                `SELECT l.id, l.created_by AS createdBy, l.title, l.subject_id AS subjectId, l.class_id AS classId,
                        l.primary_topic_id AS topicId, s.name AS subjectName, c.name AS className,
                        ct.title AS topicTitle
                 FROM lessons l
                 INNER JOIN subjects s ON s.school_id = l.school_id AND s.id = l.subject_id
                 INNER JOIN classes c ON c.school_id = l.school_id AND c.id = l.class_id
                 LEFT JOIN curriculum_topics ct ON ct.school_id = l.school_id AND ct.id = l.primary_topic_id
                 WHERE l.school_id = ? AND l.id = ? LIMIT 1`,
                [sid, lessonId]
            );
            const lesson = lRows[0];
            if (!lesson) throw new NotFoundError("Lesson not found", "LESSON_NOT_FOUND");
            if (String(lesson.createdBy) !== tid) {
                throw new ForbiddenError("You cannot generate AI content for another teacher's lesson", "LESSON_OWNERSHIP_DENIED");
            }

            // Verify teacher is assigned to this subject & class
            const assignments = await getTeacherAssignments(sid, tid);
            if (!assignments.some((a) => a.subjectId === String(lesson.subjectId) && a.classId === String(lesson.classId))) {
                throw new ForbiddenError("You are not assigned to this class and subject", "ASSIGNMENT_REQUIRED");
            }

            // Verify EVERY requested source resource is APPROVED/PUBLISHED & in teacher's assigned subject
            const selectedIds = [...new Set(b.sourceResourceIds)];
            let sourceChunks = [];
            const verifiedResources = [];
            if (selectedIds.length > 0) {
                const ph = selectedIds.map(() => "?").join(",");
                const resRows = await executeQuery(
                    `SELECT id, title, current_version AS currentVersion, subject_id AS subjectId
                     FROM curriculum_source_resources
                     WHERE school_id = ? AND id IN (${ph}) AND subject_id = ? AND approval_status IN ('APPROVED', 'PUBLISHED')`,
                    [sid, ...selectedIds, String(lesson.subjectId)]
                );
                if (resRows.length !== selectedIds.length) {
                    throw new ForbiddenError("One or more selected source resources are not approved or not accessible for this subject", "RESOURCE_ACCESS_DENIED");
                }
                verifiedResources.push(...resRows.map((r) => ({ id: String(r.id), title: r.title, version: Number(r.currentVersion) })));

                sourceChunks = await executeQuery(
                    `SELECT ecc.id AS chunkId, ecc.resource_id AS resourceId, r.title AS resourceTitle,
                            r.current_version AS versionNumber, ecc.source_locator AS sourceLocator,
                            ecc.heading, ecc.content_text AS contentText
                     FROM extracted_content_chunks ecc
                     INNER JOIN curriculum_source_versions csv ON csv.school_id = ecc.school_id AND csv.id = ecc.resource_version_id
                     INNER JOIN curriculum_source_resources r ON r.school_id = ecc.school_id AND r.id = ecc.resource_id AND csv.version_number = r.current_version
                     WHERE ecc.school_id = ? AND ecc.resource_id IN (${ph})
                     ORDER BY ecc.resource_id ASC, ecc.chunk_index ASC
                     LIMIT 24`,
                    [sid, ...selectedIds]
                );
            }

            // Call Gemini BEFORE modifying DB so any failure preserves existing teacher content untouched!
            const generated = await aiService.generateCompleteLesson({
                schoolId: sid,
                teacherId: tid,
                subjectId: String(lesson.subjectId),
                lessonId,
                topicId: lesson.topicId ? String(lesson.topicId) : null,
                className: lesson.className,
                subjectName: lesson.subjectName,
                chapterTitle: b.chapterTitle || "",
                topicTitle: b.topicTitle || lesson.topicTitle || "",
                lessonTitle: b.lessonTitle || lesson.title,
                learningObjectives: b.learningObjectives || "",
                knowledgeLevel: b.knowledgeLevel || `${lesson.className} level`,
                durationMinutes: b.durationMinutes,
                explanationDepth: b.explanationDepth,
                teachingStyle: b.teachingStyle,
                difficulty: b.difficulty,
                language: b.language,
                additionalInstructions: b.additionalInstructions || "",
                sourceChunks
            });

            // Save draft sections atomically (NEVER auto-publish; preserve teacher-authored sections!)
            const saved = await withTransaction(async (conn) => {
                // Keep teacher-authored sections intact!
                if (b.replaceExistingAiSections) {
                    await executeMutation(
                        `DELETE FROM teacher_lesson_sections WHERE school_id = ? AND lesson_id = ? AND origin IN ('AI_GENERATED', 'SOURCE_DERIVED')`,
                        [sid, lessonId],
                        conn
                    );
                }

                const existingMaxRows = await executeQuery(
                    `SELECT COALESCE(MAX(sort_order), 0) AS maxOrder FROM teacher_lesson_sections WHERE school_id = ? AND lesson_id = ?`,
                    [sid, lessonId],
                    conn
                );
                let sortOrder = Number(existingMaxRows[0]?.maxOrder ?? 0);

                for (const sec of generated.sections) {
                    sortOrder += 1;
                    await executeMutation(
                        `INSERT INTO teacher_lesson_sections (
                            public_id, school_id, lesson_id, section_type, title, content_text,
                            origin, source_locator, sort_order
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [
                            crypto.randomUUID(), sid, lessonId, sec.sectionType, sec.title, sec.contentText,
                            sec.origin, sec.sourceLocator ?? null, sortOrder
                        ],
                        conn
                    );
                }

                // Update lesson title if teacher explicitly requested a new one and record draft profile update
                if (generated.lessonTitle) {
                    await executeMutation(
                        `UPDATE teacher_lesson_profiles
                         SET teaching_style = ?, explanation_depth = ?, language = ?, lesson_duration_minutes = ?,
                             autosave_revision = autosave_revision + 1, last_autosaved_at = UTC_TIMESTAMP(3)
                         WHERE school_id = ? AND lesson_id = ?`,
                        [
                            TEACHING_STYLES.includes(b.teachingStyle) ? b.teachingStyle : "STEP_BY_STEP",
                            b.explanationDepth, b.language.slice(0, 30), b.durationMinutes,
                            sid, lessonId
                        ],
                        conn
                    );
                }

                // Record verified source references for traceability
                for (const vr of verifiedResources) {
                    const dup = await executeQuery(
                        `SELECT id FROM lesson_source_references WHERE school_id = ? AND lesson_id = ? AND resource_id = ? LIMIT 1`,
                        [sid, lessonId, vr.id],
                        conn
                    );
                    if (!dup[0]) {
                        await executeMutation(
                            `INSERT INTO lesson_source_references (school_id, lesson_id, resource_id, usage_note)
                             VALUES (?, ?, ?, ?)`,
                            [sid, lessonId, vr.id, `Gemini AI generation (v${vr.version})`],
                            conn
                        );
                    }
                }

                await executeMutation(
                    `INSERT INTO lesson_generation_jobs (
                        public_id, school_id, teacher_id, lesson_id, subject_id, topic_id, mode, teaching_style,
                        customization_json, provider_name, status, source_chunk_ids_json, output_json,
                        provenance_json, insufficient_source_flags_json, completed_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 'COMPLETE_LESSON', ?, ?, 'GEMINI', 'COMPLETED', ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
                    [
                        crypto.randomUUID(), sid, tid, lessonId, String(lesson.subjectId),
                        lesson.topicId ? String(lesson.topicId) : null, b.teachingStyle,
                        JSON.stringify({ difficulty: b.difficulty, language: b.language, durationMinutes: b.durationMinutes, model: generated.model }),
                        JSON.stringify(sourceChunks.map((c) => String(c.chunkId))),
                        JSON.stringify({ lessonTitle: generated.lessonTitle, sectionCount: generated.sections.length, unverifiedGeneral: generated.unverifiedGeneral }),
                        JSON.stringify(verifiedResources),
                        JSON.stringify(generated.missingInfoNotes || [])
                    ],
                    conn
                );

                return executeQuery(
                    `SELECT id, public_id AS publicId, section_type AS sectionType, title, content_text AS contentText,
                            origin, source_resource_id AS sourceResourceId, source_version_number AS sourceVersionNumber,
                            source_locator AS sourceLocator, sort_order AS sortOrder
                     FROM teacher_lesson_sections WHERE school_id = ? AND lesson_id = ? ORDER BY sort_order ASC, id ASC`,
                    [sid, lessonId],
                    conn
                );
            });

            return ApiResponse.success(res, {
                lessonId,
                generatedTitle: generated.lessonTitle,
                summaryLine: generated.summaryLine,
                unverifiedGeneral: generated.unverifiedGeneral,
                insufficientSource: generated.insufficientSource,
                missingInfoNotes: generated.missingInfoNotes,
                addedSectionCount: generated.sections.length,
                model: generated.model,
                usage: generated.usage,
                isPublished: false,
                sections: saved.map((s) => ({ ...s, id: String(s.id), sourceResourceId: s.sourceResourceId ? String(s.sourceResourceId) : null }))
            }, {}, 201);
        } catch (err) { return next(err); }
    });

    router.post("/lessons/:lessonId/ai/section-action", ...guard, aiRateLimiter, validate(z.object({
        params: z.object({ lessonId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({
            action: z.enum(SECTION_AI_ACTIONS),
            sectionId: posId.nullable().optional(),
            sectionType: z.string().trim().max(50).optional(),
            title: z.string().trim().max(255).optional(),
            contentText: z.string().max(20000).optional(),
            teachingStyle: z.enum(GEMINI_TEACHING_STYLES).optional().default("STEP_BY_STEP"),
            language: z.string().trim().min(2).max(50).optional().default("English"),
            customInstructions: z.string().trim().max(1500).optional(),
            sourceResourceIds: z.array(posId).max(10).optional().default([])
        }).strict()
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const lessonId = req.validated.params.lessonId;
            const b = req.validated.body;

            const lRows = await executeQuery(
                `SELECT l.id, l.created_by AS createdBy, l.title, l.subject_id AS subjectId, l.class_id AS classId,
                        l.primary_topic_id AS topicId, s.name AS subjectName, c.name AS className
                 FROM lessons l
                 INNER JOIN subjects s ON s.school_id = l.school_id AND s.id = l.subject_id
                 INNER JOIN classes c ON c.school_id = l.school_id AND c.id = l.class_id
                 WHERE l.school_id = ? AND l.id = ? LIMIT 1`,
                [sid, lessonId]
            );
            const lesson = lRows[0];
            if (!lesson) throw new NotFoundError("Lesson not found", "LESSON_NOT_FOUND");
            if (String(lesson.createdBy) !== tid) {
                throw new ForbiddenError("You cannot modify another teacher's lesson", "LESSON_OWNERSHIP_DENIED");
            }

            let sourceChunks = [];
            if (b.sourceResourceIds.length > 0) {
                const ids = [...new Set(b.sourceResourceIds)];
                const ph = ids.map(() => "?").join(",");
                const rRows = await executeQuery(
                    `SELECT id FROM curriculum_source_resources WHERE school_id = ? AND id IN (${ph}) AND subject_id = ? AND approval_status IN ('APPROVED', 'PUBLISHED')`,
                    [sid, ...ids, String(lesson.subjectId)]
                );
                if (rRows.length !== ids.length) {
                    throw new ForbiddenError("One or more selected source resources are not approved or not accessible", "RESOURCE_ACCESS_DENIED");
                }
                sourceChunks = await executeQuery(
                    `SELECT ecc.id AS chunkId, ecc.resource_id AS resourceId, r.title AS resourceTitle,
                            r.current_version AS versionNumber, ecc.source_locator AS sourceLocator,
                            ecc.heading, ecc.content_text AS contentText
                     FROM extracted_content_chunks ecc
                     INNER JOIN curriculum_source_versions csv ON csv.school_id = ecc.school_id AND csv.id = ecc.resource_version_id
                     INNER JOIN curriculum_source_resources r ON r.school_id = ecc.school_id AND r.id = ecc.resource_id AND csv.version_number = r.current_version
                     WHERE ecc.school_id = ? AND ecc.resource_id IN (${ph})
                     ORDER BY ecc.chunk_index ASC LIMIT 12`,
                    [sid, ...ids]
                );
            }

            const result = await aiService.runSectionAction({
                schoolId: sid,
                teacherId: tid,
                subjectId: String(lesson.subjectId),
                lessonId,
                topicId: lesson.topicId ? String(lesson.topicId) : null,
                action: b.action,
                className: lesson.className,
                subjectName: lesson.subjectName,
                lessonTitle: lesson.title,
                teachingStyle: b.teachingStyle,
                language: b.language,
                targetSection: {
                    sectionType: b.sectionType || "EXPLANATION",
                    title: b.title || "Lesson Section",
                    contentText: b.contentText || ""
                },
                customInstructions: b.customInstructions || "",
                sourceChunks
            });

            return ApiResponse.success(res, {
                lessonId,
                action: b.action,
                section: {
                    sectionType: result.sectionType,
                    title: result.title,
                    contentText: result.contentText,
                    origin: result.origin,
                    sourceLocator: result.sourceLocator ?? null
                },
                unverifiedGeneral: result.unverifiedGeneral,
                insufficientSource: result.insufficientSource,
                note: result.note,
                model: result.model,
                usage: result.usage
            });
        } catch (err) { return next(err); }
    });

    // Clear needs_review alert after teacher inspects source updates
    router.post("/lessons/:lessonId/acknowledge-source-update", ...guard, validate(z.object({
        params: z.object({ lessonId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const tid = String(req.user.userId);
            const lessonId = req.validated.params.lessonId;
            const rows = await executeQuery(`SELECT created_by AS createdBy FROM lessons WHERE school_id = ? AND id = ? LIMIT 1`, [sid, lessonId]);
            if (!rows[0] || String(rows[0].createdBy) !== tid) throw new ForbiddenError("Lesson ownership denied", "LESSON_OWNERSHIP_DENIED");
            await executeMutation(`UPDATE lesson_source_references SET needs_review = 0 WHERE school_id = ? AND lesson_id = ?`, [sid, lessonId]);
            return ApiResponse.success(res, { lessonId, acknowledged: true });
        } catch (err) { return next(err); }
    });

    return router;
}

export default createTeacherWorkspaceRouter();
