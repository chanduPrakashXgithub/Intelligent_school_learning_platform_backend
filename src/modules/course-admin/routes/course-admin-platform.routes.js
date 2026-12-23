import crypto from "node:crypto";
import express, { Router } from "express";
import { z } from "zod";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";
import { executeMutation, executeQuery } from "../../../core/database/query.js";
import { withTransaction } from "../../../core/database/transaction.js";
import { ApiResponse } from "../../../core/http/response.js";
import { ConflictError } from "../../../core/errors/conflict.error.js";
import { NotFoundError } from "../../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../../core/errors/unprocessable-entity.error.js";
import { contentIngestionService, MAX_UPLOAD_BYTES } from "../../content-ingestion/content-ingestion.service.js";

const posId = z.string().regex(/^[1-9]\d*$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function dbConflict(err, msg) {
    if (err?.code === "ER_DUP_ENTRY" || err?.errno === 1062) return new ConflictError(msg, "DUPLICATE_RECORD");
    return err;
}

/**
 * Course Admin Platform extensions mounted under `/api/v1/course-admin`:
 *  - Academic Years, Classes, Sections, Class-Subject Mappings
 *  - Curriculum Versions (draft -> publish -> archive)
 *  - Multi-format Content Ingestion Center (Manual, File binary upload, SSRF-safe URL preview/import)
 *  - Content Processing Queue & Retry
 *  - Multi-section Teacher Assignment batch helper
 *  - School-level Live Classes & Recordings oversight
 *  - Enhanced Platform Dashboard stats
 */
export function createCourseAdminPlatformRouter() {
    const router = Router();
    const guard = [authenticate, tenantContext, authorizeRole(USER_ROLES.CONTENT_ADMIN)];

    // Public HMAC-signed download route for curriculum source files (no JWT needed; HMAC verified)
    router.get("/content-library/download/:token", async (req, res, next) => {
        try {
            const file = await contentIngestionService.serveSignedDownload(req.params.token);
            if (!file) return next(new NotFoundError("Download link invalid or expired", "DOWNLOAD_TOKEN_INVALID"));
            res.setHeader("Content-Type", file.mimeType);
            res.setHeader("Content-Disposition", `inline; filename="${file.filename.replace(/"/g, "")}"`);
            res.setHeader("X-Content-Type-Options", "nosniff");
            return res.send(file.buffer);
        } catch (err) {
            return next(err);
        }
    });

    // --- Enhanced Platform Dashboard ---
    router.get("/platform-overview", ...guard, async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const [ay, cls, sec, sub, ch, tp, resStats, tsa, awaiting, liveCount] = await Promise.all([
                executeQuery(`SELECT COUNT(*) AS cnt FROM academic_years WHERE school_id = ?`, [sid]),
                executeQuery(`SELECT COUNT(*) AS cnt FROM classes WHERE school_id = ?`, [sid]),
                executeQuery(`SELECT COUNT(*) AS cnt FROM sections WHERE school_id = ?`, [sid]),
                executeQuery(`SELECT COUNT(*) AS cnt FROM subjects WHERE school_id = ?`, [sid]),
                executeQuery(`SELECT COUNT(*) AS cnt FROM curriculum_chapters WHERE school_id = ? AND is_active = 1`, [sid]),
                executeQuery(`SELECT COUNT(*) AS cnt FROM curriculum_topics WHERE school_id = ? AND is_active = 1`, [sid]),
                executeQuery(
                    `SELECT
                        COUNT(*) AS total,
                        SUM(CASE WHEN processing_status IN ('QUEUED','PROCESSING') THEN 1 ELSE 0 END) AS processing,
                        SUM(CASE WHEN processing_status = 'REVIEW_REQUIRED' OR approval_status = 'REVIEW_REQUIRED' THEN 1 ELSE 0 END) AS reviewRequired,
                        SUM(CASE WHEN approval_status = 'PUBLISHED' THEN 1 ELSE 0 END) AS published,
                        SUM(CASE WHEN processing_status = 'FAILED' THEN 1 ELSE 0 END) AS failed
                     FROM curriculum_source_resources WHERE school_id = ?`,
                    [sid]
                ),
                executeQuery(`SELECT COUNT(DISTINCT teacher_id) AS cnt FROM teacher_subject_assignments WHERE school_id = ? AND is_active = 1`, [sid]),
                executeQuery(
                    `SELECT s.id, s.name, s.code
                     FROM subjects s
                     WHERE s.school_id = ? AND s.status <> 'ARCHIVED'
                       AND NOT EXISTS (SELECT 1 FROM curriculum_chapters cc WHERE cc.school_id = s.school_id AND cc.subject_id = s.id AND cc.is_active = 1)
                     ORDER BY s.name ASC LIMIT 10`,
                    [sid]
                ),
                executeQuery(`SELECT COUNT(*) AS cnt FROM classroom_sessions WHERE school_id = ?`, [sid])
            ]);
            return ApiResponse.success(res, {
                academicYears: Number(ay[0]?.cnt ?? 0),
                classes: Number(cls[0]?.cnt ?? 0),
                sections: Number(sec[0]?.cnt ?? 0),
                subjects: Number(sub[0]?.cnt ?? 0),
                chapters: Number(ch[0]?.cnt ?? 0),
                topics: Number(tp[0]?.cnt ?? 0),
                resourcesTotal: Number(resStats[0]?.total ?? 0),
                resourcesProcessing: Number(resStats[0]?.processing ?? 0),
                resourcesReviewRequired: Number(resStats[0]?.reviewRequired ?? 0),
                resourcesPublished: Number(resStats[0]?.published ?? 0),
                resourcesFailed: Number(resStats[0]?.failed ?? 0),
                assignedTeachers: Number(tsa[0]?.cnt ?? 0),
                liveSessionsTotal: Number(liveCount[0]?.cnt ?? 0),
                subjectsAwaitingCurriculum: awaiting.map((r) => ({ id: String(r.id), name: r.name, code: r.code }))
            });
        } catch (err) {
            return next(err);
        }
    });

    // --- Academic Years ---
    router.get("/academic/years", ...guard, async (req, res, next) => {
        try {
            const rows = await executeQuery(
                `SELECT id, name, start_date AS startDate, end_date AS endDate, is_current AS isCurrent, created_at AS createdAt
                 FROM academic_years WHERE school_id = ? ORDER BY is_current DESC, start_date DESC`,
                [String(req.context.schoolId)]
            );
            return ApiResponse.success(res, { items: rows.map((r) => ({ ...r, id: String(r.id), isCurrent: Number(r.isCurrent) === 1 })) });
        } catch (err) { return next(err); }
    });

    router.post("/academic/years", ...guard, validate(z.object({
        params: z.object({}).strict().default({}),
        query: z.object({}).strict().default({}),
        body: z.object({ name: z.string().trim().min(4).max(50), startDate: isoDate, endDate: isoDate, isCurrent: z.boolean().default(false) }).strict()
    })), async (req, res, next) => {
        try {
            const { name, startDate, endDate, isCurrent } = req.validated.body;
            if (endDate <= startDate) throw new UnprocessableEntityError("End date must be after start date", "INVALID_DATE_RANGE");
            const sid = String(req.context.schoolId);
            const id = await withTransaction(async (conn) => {
                if (isCurrent) await executeMutation(`UPDATE academic_years SET is_current = 0 WHERE school_id = ?`, [sid], conn);
                const ins = await executeMutation(
                    `INSERT INTO academic_years (school_id, name, start_date, end_date, is_current) VALUES (?, ?, ?, ?, ?)`,
                    [sid, name, startDate, endDate, isCurrent ? 1 : 0],
                    conn
                );
                return String(ins.insertId);
            });
            return ApiResponse.success(res, { id, name, startDate, endDate, isCurrent }, {}, 201);
        } catch (err) { return next(dbConflict(err, "Academic year name already exists")); }
    });

    router.post("/academic/years/:yearId/activate", ...guard, validate(z.object({
        params: z.object({ yearId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const yearId = req.validated.params.yearId;
            await withTransaction(async (conn) => {
                const exists = await executeQuery(`SELECT id FROM academic_years WHERE school_id = ? AND id = ? LIMIT 1`, [sid, yearId], conn);
                if (!exists[0]) throw new NotFoundError("Academic year not found", "YEAR_NOT_FOUND");
                await executeMutation(`UPDATE academic_years SET is_current = 0 WHERE school_id = ?`, [sid], conn);
                await executeMutation(`UPDATE academic_years SET is_current = 1 WHERE school_id = ? AND id = ?`, [sid, yearId], conn);
            });
            return ApiResponse.success(res, { id: yearId, isCurrent: true });
        } catch (err) { return next(err); }
    });

    // --- Classes & Sections ---
    router.get("/academic/classes", ...guard, async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const [classes, sections] = await Promise.all([
                executeQuery(`SELECT id, name, display_order AS displayOrder, created_at AS createdAt FROM classes WHERE school_id = ? ORDER BY display_order ASC, id ASC`, [sid]),
                executeQuery(
                    `SELECT sec.id, sec.class_id AS classId, sec.academic_year_id AS academicYearId, sec.name, ay.name AS academicYearName,
                            (SELECT COUNT(*) FROM student_enrollments se WHERE se.school_id = sec.school_id AND se.section_id = sec.id AND se.status = 'ACTIVE') AS activeStudents
                     FROM sections sec
                     INNER JOIN academic_years ay ON ay.school_id = sec.school_id AND ay.id = sec.academic_year_id
                     WHERE sec.school_id = ? ORDER BY sec.name ASC`,
                    [sid]
                )
            ]);
            const byClass = new Map();
            for (const s of sections) {
                const k = String(s.classId);
                if (!byClass.has(k)) byClass.set(k, []);
                byClass.get(k).push({ ...s, id: String(s.id), classId: k, academicYearId: String(s.academicYearId), activeStudents: Number(s.activeStudents ?? 0) });
            }
            return ApiResponse.success(res, {
                items: classes.map((c) => ({ ...c, id: String(c.id), sections: byClass.get(String(c.id)) ?? [] }))
            });
        } catch (err) { return next(err); }
    });

    router.post("/academic/classes", ...guard, validate(z.object({
        params: z.object({}).strict().default({}),
        query: z.object({}).strict().default({}),
        body: z.object({ name: z.string().trim().min(1).max(50), displayOrder: z.coerce.number().int().min(1).max(999) }).strict()
    })), async (req, res, next) => {
        try {
            const { name, displayOrder } = req.validated.body;
            const ins = await executeMutation(`INSERT INTO classes (school_id, name, display_order) VALUES (?, ?, ?)`, [String(req.context.schoolId), name, displayOrder]);
            return ApiResponse.success(res, { id: String(ins.insertId), name, displayOrder }, {}, 201);
        } catch (err) { return next(dbConflict(err, "Class name or display order already exists")); }
    });

    router.post("/academic/sections", ...guard, validate(z.object({
        params: z.object({}).strict().default({}),
        query: z.object({}).strict().default({}),
        body: z.object({ classId: posId, academicYearId: posId, name: z.string().trim().min(1).max(50) }).strict()
    })), async (req, res, next) => {
        try {
            const { classId, academicYearId, name } = req.validated.body;
            const ins = await executeMutation(
                `INSERT INTO sections (school_id, class_id, academic_year_id, name) VALUES (?, ?, ?, ?)`,
                [String(req.context.schoolId), classId, academicYearId, name.toUpperCase()]
            );
            return ApiResponse.success(res, { id: String(ins.insertId), classId, academicYearId, name: name.toUpperCase() }, {}, 201);
        } catch (err) { return next(dbConflict(err, "Section already exists for this class and academic year")); }
    });

    // --- Class-Subject Mappings ---
    router.get("/academic/class-subject-mappings", ...guard, async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const rows = await executeQuery(
                `SELECT m.id, m.academic_year_id AS academicYearId, ay.name AS academicYearName,
                        m.class_id AS classId, c.name AS className,
                        m.subject_id AS subjectId, s.name AS subjectName, s.code AS subjectCode, m.is_active AS isActive
                 FROM class_subject_mappings m
                 INNER JOIN academic_years ay ON ay.school_id = m.school_id AND ay.id = m.academic_year_id
                 INNER JOIN classes c ON c.school_id = m.school_id AND c.id = m.class_id
                 INNER JOIN subjects s ON s.school_id = m.school_id AND s.id = m.subject_id
                 WHERE m.school_id = ?
                 ORDER BY c.display_order ASC, s.name ASC`,
                [sid]
            );
            return ApiResponse.success(res, { items: rows.map((r) => ({ ...r, id: String(r.id), academicYearId: String(r.academicYearId), classId: String(r.classId), subjectId: String(r.subjectId), isActive: Number(r.isActive) === 1 })) });
        } catch (err) { return next(err); }
    });

    router.post("/academic/class-subject-mappings", ...guard, validate(z.object({
        params: z.object({}).strict().default({}),
        query: z.object({}).strict().default({}),
        body: z.object({ academicYearId: posId, classId: posId, subjectId: posId }).strict()
    })), async (req, res, next) => {
        try {
            const { academicYearId, classId, subjectId } = req.validated.body;
            const ins = await executeMutation(
                `INSERT INTO class_subject_mappings (school_id, academic_year_id, class_id, subject_id, is_active) VALUES (?, ?, ?, ?, 1)`,
                [String(req.context.schoolId), academicYearId, classId, subjectId]
            );
            return ApiResponse.success(res, { id: String(ins.insertId), academicYearId, classId, subjectId, isActive: true }, {}, 201);
        } catch (err) { return next(dbConflict(err, "Subject is already mapped to this class and academic year")); }
    });

    router.delete("/academic/class-subject-mappings/:mappingId", ...guard, validate(z.object({
        params: z.object({ mappingId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            await executeMutation(`DELETE FROM class_subject_mappings WHERE school_id = ? AND id = ?`, [String(req.context.schoolId), req.validated.params.mappingId]);
            return ApiResponse.success(res, { deleted: true });
        } catch (err) { return next(err); }
    });

    // --- Curriculum Versions ---
    router.get("/curriculum/versions", ...guard, async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const where = ["cv.school_id = ?"];
            const params = [sid];
            if (req.query.subjectId) { where.push("cv.subject_id = ?"); params.push(String(req.query.subjectId)); }
            if (req.query.classId) { where.push("cv.class_id = ?"); params.push(String(req.query.classId)); }
            const rows = await executeQuery(
                `SELECT cv.id, cv.public_id AS publicId, cv.academic_year_id AS academicYearId, ay.name AS academicYearName,
                        cv.class_id AS classId, c.name AS className, cv.subject_id AS subjectId, s.name AS subjectName,
                        cv.version_number AS versionNumber, cv.status, cv.summary, cv.published_at AS publishedAt, u.name AS createdByName
                 FROM curriculum_versions cv
                 INNER JOIN academic_years ay ON ay.school_id = cv.school_id AND ay.id = cv.academic_year_id
                 INNER JOIN classes c ON c.school_id = cv.school_id AND c.id = cv.class_id
                 INNER JOIN subjects s ON s.school_id = cv.school_id AND s.id = cv.subject_id
                 INNER JOIN users u ON u.school_id = cv.school_id AND u.id = cv.created_by
                 WHERE ${where.join(" AND ")}
                 ORDER BY cv.version_number DESC, cv.created_at DESC`,
                params
            );
            return ApiResponse.success(res, { items: rows.map((r) => ({ ...r, id: String(r.id) })) });
        } catch (err) { return next(err); }
    });

    router.post("/curriculum/versions/publish", ...guard, validate(z.object({
        params: z.object({}).strict().default({}),
        query: z.object({}).strict().default({}),
        body: z.object({ academicYearId: posId, classId: posId, subjectId: posId, summary: z.string().trim().max(500).optional() }).strict()
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const { academicYearId, classId, subjectId, summary } = req.validated.body;
            const result = await withTransaction(async (conn) => {
                const maxRows = await executeQuery(
                    `SELECT COALESCE(MAX(version_number), 0) AS maxVer FROM curriculum_versions WHERE school_id = ? AND academic_year_id = ? AND class_id = ? AND subject_id = ?`,
                    [sid, academicYearId, classId, subjectId],
                    conn
                );
                const nextVer = Number(maxRows[0]?.maxVer ?? 0) + 1;
                await executeMutation(
                    `UPDATE curriculum_versions SET status = 'ARCHIVED' WHERE school_id = ? AND academic_year_id = ? AND class_id = ? AND subject_id = ? AND status = 'PUBLISHED'`,
                    [sid, academicYearId, classId, subjectId],
                    conn
                );
                const ins = await executeMutation(
                    `INSERT INTO curriculum_versions (public_id, school_id, academic_year_id, class_id, subject_id, version_number, status, summary, created_by, published_by, published_at)
                     VALUES (?, ?, ?, ?, ?, ?, 'PUBLISHED', ?, ?, ?, UTC_TIMESTAMP(3))`,
                    [crypto.randomUUID(), sid, academicYearId, classId, subjectId, nextVer, summary ?? `Published curriculum v${nextVer}`, req.user.userId, req.user.userId],
                    conn
                );
                return { id: String(ins.insertId), versionNumber: nextVer, status: "PUBLISHED" };
            });
            return ApiResponse.success(res, result, {}, 201);
        } catch (err) { return next(err); }
    });

    // --- Multi-Section Teacher Assignment Batch ---
    router.post("/teacher-assignments/bulk", ...guard, validate(z.object({
        params: z.object({}).strict().default({}),
        query: z.object({}).strict().default({}),
        body: z.object({
            teacherId: posId,
            courseId: posId,
            sectionIds: z.array(posId).min(1).max(30),
            startDate: isoDate.nullable().optional(),
            endDate: isoDate.nullable().optional()
        }).strict()
    })), async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const { teacherId, courseId, sectionIds, startDate, endDate } = req.validated.body;
            const created = [];
            const skipped = [];
            await withTransaction(async (conn) => {
                for (const sectionId of [...new Set(sectionIds)]) {
                    const secRows = await executeQuery(`SELECT id, academic_year_id AS ayId FROM sections WHERE school_id = ? AND id = ? LIMIT 1`, [sid, sectionId], conn);
                    if (!secRows[0]) { skipped.push({ sectionId, reason: "SECTION_NOT_FOUND" }); continue; }
                    await executeMutation(
                        `INSERT INTO teacher_assignments (school_id, teacher_id, section_id, is_active, start_date, end_date)
                         VALUES (?, ?, ?, 1, ?, ?) ON DUPLICATE KEY UPDATE is_active = 1`,
                        [sid, teacherId, sectionId, startDate ?? null, endDate ?? null],
                        conn
                    );
                    const existing = await executeQuery(
                        `SELECT id FROM teacher_subject_assignments WHERE school_id = ? AND teacher_id = ? AND section_id = ? AND subject_id = ? LIMIT 1`,
                        [sid, teacherId, sectionId, courseId],
                        conn
                    );
                    if (existing[0]) {
                        await executeMutation(`UPDATE teacher_subject_assignments SET is_active = 1 WHERE school_id = ? AND id = ?`, [sid, String(existing[0].id)], conn);
                        skipped.push({ sectionId, reason: "ALREADY_ASSIGNED_REACTIVATED" });
                    } else {
                        const ins = await executeMutation(
                            `INSERT INTO teacher_subject_assignments (school_id, teacher_id, section_id, subject_id, academic_year_id, is_active, start_date, end_date)
                             VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
                            [sid, teacherId, sectionId, courseId, String(secRows[0].ayId), startDate ?? null, endDate ?? null],
                            conn
                        );
                        created.push({ id: String(ins.insertId), sectionId });
                    }
                }
            });
            return ApiResponse.success(res, { created, skipped }, {}, 201);
        } catch (err) { return next(err); }
    });

    // --- Content Ingestion Center ---
    router.get("/content-library", ...guard, async (req, res, next) => {
        try {
            return ApiResponse.success(res, await contentIngestionService.listResources({ schoolId: req.context.schoolId, query: req.query }));
        } catch (err) { return next(err); }
    });

    router.get("/content-library/:resourceId", ...guard, validate(z.object({
        params: z.object({ resourceId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            return ApiResponse.success(res, await contentIngestionService.getResourceDetail({ schoolId: req.context.schoolId, resourceId: req.validated.params.resourceId }));
        } catch (err) { return next(err); }
    });

    router.post("/content-ingestion/manual", ...guard, validate(z.object({
        params: z.object({}).strict().default({}),
        query: z.object({}).strict().default({}),
        body: z.object({
            subjectId: posId,
            academicYearId: posId.nullable().optional(),
            classId: posId.nullable().optional(),
            chapterId: posId.nullable().optional(),
            topicId: posId.nullable().optional(),
            title: z.string().trim().min(2).max(255),
            description: z.string().trim().max(2000).nullable().optional(),
            contentText: z.string().trim().min(10).max(100000),
            formulas: z.array(z.string().max(500)).max(50).optional(),
            tables: z.array(z.unknown()).max(20).optional(),
            autoPublish: z.boolean().optional()
        }).strict()
    })), async (req, res, next) => {
        try {
            const data = await contentIngestionService.createManualResource({ schoolId: req.context.schoolId, userId: req.user.userId, body: req.validated.body });
            return ApiResponse.success(res, data, {}, 201);
        } catch (err) { return next(err); }
    });

    // Binary file upload (base64 metadata headers OR raw body with query params) — avoids adding multer!
    router.post(
        "/content-ingestion/upload",
        ...guard,
        express.raw({ type: "*/*", limit: `${Math.ceil(MAX_UPLOAD_BYTES / (1024 * 1024)) + 2}mb` }),
        async (req, res, next) => {
            try {
                const fileBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
                const meta = {
                    subjectId: String(req.headers["x-subject-id"] || req.query.subjectId || ""),
                    academicYearId: req.headers["x-academic-year-id"] || req.query.academicYearId || null,
                    classId: req.headers["x-class-id"] || req.query.classId || null,
                    chapterId: req.headers["x-chapter-id"] || req.query.chapterId || null,
                    topicId: req.headers["x-topic-id"] || req.query.topicId || null,
                    title: String(req.headers["x-resource-title"] || req.query.title || "Uploaded Resource").trim(),
                    description: req.headers["x-resource-description"] ? String(req.headers["x-resource-description"]) : null,
                    replaceResourceId: req.headers["x-replace-resource-id"] || req.query.replaceResourceId || null,
                    changeSummary: req.headers["x-change-summary"] ? String(req.headers["x-change-summary"]) : null,
                    autoPublish: String(req.headers["x-auto-publish"] || req.query.autoPublish || "") === "true"
                };
                if (!/^[1-9]\d*$/.test(meta.subjectId)) {
                    throw new UnprocessableEntityError("Valid x-subject-id header or subjectId query parameter is required", "SUBJECT_REQUIRED");
                }
                const originalFilename = decodeURIComponent(String(req.headers["x-filename"] || req.query.filename || "upload.txt"));
                const declaredMime = String(req.headers["content-type"] || "application/octet-stream").split(";")[0].trim();
                const processInline = String(req.query.inline || "") === "true";

                const out = await contentIngestionService.uploadFileResource({
                    schoolId: req.context.schoolId,
                    userId: req.user.userId,
                    meta,
                    fileBuffer,
                    originalFilename,
                    declaredMime,
                    processInline
                });
                return ApiResponse.success(res, out, {}, 201);
            } catch (err) { return next(err); }
        }
    );

    router.post("/content-ingestion/url/preview", ...guard, validate(z.object({
        params: z.object({}).strict().default({}),
        query: z.object({}).strict().default({}),
        body: z.object({ url: z.string().trim().min(8).max(1000) }).strict()
    })), async (req, res, next) => {
        try {
            const preview = await contentIngestionService.previewWebsiteUrl(req.validated.body.url);
            return ApiResponse.success(res, preview);
        } catch (err) {
            return res.status(err.statusCode || 422).json({
                success: false,
                data: null,
                meta: { requestId: res.locals.requestId },
                error: { code: err.code || "URL_PREVIEW_FAILED", message: err.message, details: null }
            });
        }
    });

    router.post("/content-ingestion/url/import", ...guard, validate(z.object({
        params: z.object({}).strict().default({}),
        query: z.object({}).strict().default({}),
        body: z.object({
            subjectId: posId,
            academicYearId: posId.nullable().optional(),
            classId: posId.nullable().optional(),
            chapterId: posId.nullable().optional(),
            topicId: posId.nullable().optional(),
            sourceUrl: z.string().trim().url().max(1000),
            title: z.string().trim().min(2).max(255),
            description: z.string().trim().max(2000).nullable().optional(),
            selectedSections: z.array(z.object({
                sourceLocator: z.string().max(120).optional(),
                heading: z.string().max(255).optional(),
                contentText: z.string().min(1).max(10000)
            })).min(1).max(40)
        }).strict()
    })), async (req, res, next) => {
        try {
            const data = await contentIngestionService.importWebsiteResource({ schoolId: req.context.schoolId, userId: req.user.userId, body: req.validated.body });
            return ApiResponse.success(res, data, {}, 201);
        } catch (err) { return next(err); }
    });

    router.post("/content-library/:resourceId/:action", ...guard, validate(z.object({
        params: z.object({ resourceId: posId, action: z.enum(["approve", "publish", "reject", "archive"]) }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            const data = await contentIngestionService.transitionResourceStatus({
                schoolId: req.context.schoolId,
                userId: req.user.userId,
                resourceId: req.validated.params.resourceId,
                action: req.validated.params.action
            });
            return ApiResponse.success(res, data);
        } catch (err) { return next(err); }
    });

    // --- Processing Queue ---
    router.get("/processing-queue", ...guard, async (req, res, next) => {
        try {
            const items = await contentIngestionService.listProcessingJobs({ schoolId: req.context.schoolId, status: String(req.query.status || "ALL") });
            return ApiResponse.success(res, { items });
        } catch (err) { return next(err); }
    });

    router.post("/processing-queue/:jobId/retry", ...guard, validate(z.object({
        params: z.object({ jobId: posId }).strict(),
        query: z.object({}).strict().default({}),
        body: z.object({}).strict().default({})
    })), async (req, res, next) => {
        try {
            return ApiResponse.success(res, await contentIngestionService.retryProcessingJob({ schoolId: req.context.schoolId, jobId: req.validated.params.jobId }));
        } catch (err) { return next(err); }
    });

    // --- School-Level Live Classes Oversight ---
    router.get("/live-classes", ...guard, async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const rows = await executeQuery(
                `SELECT cs.id, cs.session_title AS sessionTitle, cs.session_status AS sessionStatus,
                        cs.scheduled_start_at AS scheduledStartAt, cs.actual_started_at AS actualStartedAt, cs.actual_ended_at AS actualEndedAt,
                        u.name AS teacherName, s.name AS subjectName, c.name AS className, sec.name AS sectionName,
                        (SELECT COUNT(*) FROM classroom_session_participants p WHERE p.school_id = cs.school_id AND p.session_id = cs.id AND p.participant_role = 'STUDENT') AS studentParticipants,
                        (SELECT COUNT(*) FROM classroom_recordings cr WHERE cr.school_id = cs.school_id AND cr.session_id = cs.id AND cr.status <> 'ARCHIVED') AS recordingsCount
                 FROM classroom_sessions cs
                 INNER JOIN users u ON u.school_id = cs.school_id AND u.id = cs.teacher_id
                 INNER JOIN subjects s ON s.school_id = cs.school_id AND s.id = cs.subject_id
                 INNER JOIN classes c ON c.school_id = cs.school_id AND c.id = cs.class_id
                 INNER JOIN sections sec ON sec.school_id = cs.school_id AND sec.id = cs.section_id
                 WHERE cs.school_id = ?
                 ORDER BY cs.created_at DESC LIMIT 50`,
                [sid]
            );
            return ApiResponse.success(res, { items: rows.map((r) => ({ ...r, id: String(r.id), studentParticipants: Number(r.studentParticipants ?? 0), recordingsCount: Number(r.recordingsCount ?? 0) })) });
        } catch (err) { return next(err); }
    });

    return router;
}

export default createCourseAdminPlatformRouter();
