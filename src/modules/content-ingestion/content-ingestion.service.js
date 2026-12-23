import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { env } from "../../config/env.js";
import { executeMutation, executeQuery } from "../../core/database/query.js";
import { withTransaction } from "../../core/database/transaction.js";
import { ConflictError } from "../../core/errors/conflict.error.js";
import { NotFoundError } from "../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../core/errors/unprocessable-entity.error.js";
import { notificationsService } from "../notifications/notifications.service.js";
import {
    extractCsvTables,
    extractDocxContent,
    extractPdfContent,
    extractPlainTextChunks,
    extractPptxContent,
    extractXlsxContent,
    probeVideoMetadataWithFfprobe
} from "./utils/extractors.js";
import { fetchSafeExternalWebContent } from "./utils/ssrf-guard.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STORAGE_ROOT = path.resolve(__dirname, "../../../storage/curriculum");

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

export const SUPPORTED_EXTENSIONS = new Map([
    [".pdf", { method: "PDF", mime: "application/pdf" }],
    [".docx", { method: "DOCUMENT", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }],
    [".doc", { method: "DOCUMENT", mime: "application/msword" }],
    [".txt", { method: "DOCUMENT", mime: "text/plain" }],
    [".md", { method: "DOCUMENT", mime: "text/markdown" }],
    [".pptx", { method: "POWERPOINT", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" }],
    [".ppt", { method: "POWERPOINT", mime: "application/vnd.ms-powerpoint" }],
    [".xlsx", { method: "EXCEL", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }],
    [".xls", { method: "EXCEL", mime: "application/vnd.ms-excel" }],
    [".csv", { method: "EXCEL", mime: "text/csv" }],
    [".mp4", { method: "VIDEO", mime: "video/mp4" }],
    [".webm", { method: "VIDEO", mime: "video/webm" }],
    [".png", { method: "IMAGE", mime: "image/png" }],
    [".jpg", { method: "IMAGE", mime: "image/jpeg" }],
    [".jpeg", { method: "IMAGE", mime: "image/jpeg" }],
    [".webp", { method: "IMAGE", mime: "image/webp" }]
]);

function safeFilename(name) {
    return String(name || "resource").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
}

function parseJson(val, fallback) {
    if (val === null || val === undefined) return fallback;
    if (typeof val === "object") return val;
    try { return JSON.parse(val); } catch { return fallback; }
}

export function signResourceDownloadToken({ schoolId, resourceId, versionNumber, expiresInSec = 900 }) {
    const exp = Math.floor(Date.now() / 1000) + expiresInSec;
    const payload = Buffer.from(JSON.stringify({ schoolId: String(schoolId), resourceId: String(resourceId), versionNumber: Number(versionNumber), exp })).toString("base64url");
    const sig = crypto.createHmac("sha256", env.JWT_SECRET).update(payload).digest("base64url");
    return `${payload}.${sig}`;
}

export function verifyResourceDownloadToken(token) {
    const parts = String(token || "").split(".");
    if (parts.length !== 2) return null;
    const expected = crypto.createHmac("sha256", env.JWT_SECRET).update(parts[0]).digest("base64url");
    try {
        if (!crypto.timingSafeEqual(Buffer.from(parts[1]), Buffer.from(expected))) return null;
        const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
        if (!payload?.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
        return payload;
    } catch {
        return null;
    }
}

export function createContentIngestionService({
    query = executeQuery,
    mutate = executeMutation,
    notifier = notificationsService,
    storageRoot = STORAGE_ROOT,
    fetchWebFn = fetchSafeExternalWebContent
} = {}) {
    async function savePrivateFile({ schoolId, resourceId, versionNumber, originalFilename, buffer }) {
        const dir = path.join(storageRoot, `school_${schoolId}`, `res_${resourceId}`);
        await fs.mkdir(dir, { recursive: true });
        const key = `school_${schoolId}/res_${resourceId}/v${versionNumber}_${crypto.randomUUID().slice(0, 8)}_${safeFilename(originalFilename)}`;
        const absPath = path.join(storageRoot, key);
        await fs.writeFile(absPath, buffer);
        const checksum = crypto.createHash("sha256").update(buffer).digest("hex");
        return { storageKey: key, absPath, checksum };
    }

    async function runExtractionForVersion({ schoolId, resourceId, resourceVersionId, jobId }) {
        await mutate(
            `UPDATE content_processing_jobs SET status = 'PROCESSING', attempt_count = attempt_count + 1, started_at = UTC_TIMESTAMP(3), error_message = NULL WHERE school_id = ? AND id = ?`,
            [String(schoolId), String(jobId)]
        );
        await mutate(
            `UPDATE curriculum_source_resources SET processing_status = 'PROCESSING', error_message = NULL WHERE school_id = ? AND id = ?`,
            [String(schoolId), String(resourceId)]
        );

        try {
            const [resRows, verRows] = await Promise.all([
                query(`SELECT * FROM curriculum_source_resources WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(resourceId)]),
                query(`SELECT * FROM curriculum_source_versions WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(resourceVersionId)])
            ]);
            const resource = resRows[0];
            const version = verRows[0];
            if (!resource || !version) throw new Error("Resource or version record missing");

            let chunks = [];
            let metadata = parseJson(resource.metadata_json, {});
            let nextStatus = "EXTRACTION_COMPLETED";

            if (resource.source_method === "MANUAL" || resource.source_method === "WEBSITE_URL") {
                // Chunks already seeded at import/create time; normalize status
                const existing = await query(`SELECT COUNT(*) AS cnt FROM extracted_content_chunks WHERE school_id = ? AND resource_version_id = ?`, [String(schoolId), String(resourceVersionId)]);
                if (Number(existing[0]?.cnt ?? 0) === 0 && resource.description) {
                    const ext = extractPlainTextChunks(resource.description, resource.title);
                    chunks = ext.chunks;
                    metadata = { ...metadata, ...ext.metadata };
                }
            } else {
                const absPath = path.join(storageRoot, version.storage_key);
                const ext = path.extname(version.original_filename || "").toLowerCase();
                if (resource.source_method === "VIDEO") {
                    const probe = await probeVideoMetadataWithFfprobe(absPath);
                    metadata = { ...metadata, videoProbe: probe };
                    chunks = [{
                        chunkIndex: 0,
                        sourceLocator: "Video Metadata",
                        heading: resource.title,
                        contentText: resource.description || `Video file: ${version.original_filename}. Duration: ${probe.durationSeconds ?? "unknown"}s. Transcript requires an external transcription provider.`,
                        structuredJson: probe,
                        tokenEstimate: 30
                    }];
                    nextStatus = "REVIEW_REQUIRED";
                } else if (resource.source_method === "IMAGE") {
                    chunks = [{
                        chunkIndex: 0,
                        sourceLocator: "Image Asset",
                        heading: resource.title,
                        contentText: resource.description || `Image asset: ${version.original_filename}. OCR extraction requires an external OCR provider.`,
                        structuredJson: { mimeType: version.mime_type, byteSize: version.byte_size, ocrStatus: "OCR_PROVIDER_NOT_CONFIGURED" },
                        tokenEstimate: 20
                    }];
                    nextStatus = "REVIEW_REQUIRED";
                } else {
                    const buffer = await fs.readFile(absPath);
                    if (ext === ".csv") {
                        const out = extractCsvTables(buffer, resource.title);
                        chunks = out.chunks;
                        metadata = { ...metadata, ...out.metadata };
                    } else if (ext === ".xlsx") {
                        const out = extractXlsxContent(buffer);
                        chunks = out.chunks;
                        metadata = { ...metadata, ...out.metadata };
                    } else if (ext === ".docx") {
                        const out = extractDocxContent(buffer);
                        chunks = out.chunks;
                        metadata = { ...metadata, ...out.metadata };
                    } else if (ext === ".pptx") {
                        const out = extractPptxContent(buffer);
                        chunks = out.chunks;
                        metadata = { ...metadata, ...out.metadata };
                    } else if (ext === ".pdf") {
                        const out = extractPdfContent(buffer);
                        chunks = out.chunks;
                        metadata = { ...metadata, ...out.metadata, warnings: out.warnings || [] };
                        if (out.requiresOcr) nextStatus = "REVIEW_REQUIRED";
                    } else if (ext === ".txt" || ext === ".md") {
                        const out = extractPlainTextChunks(buffer.toString("utf8"), resource.title);
                        chunks = out.chunks;
                        metadata = { ...metadata, ...out.metadata };
                    } else {
                        chunks = [{
                            chunkIndex: 0,
                            sourceLocator: "Binary File",
                            heading: resource.title,
                            contentText: resource.description || `Legacy format ${ext} stored safely. Automatic extraction requires LibreOffice or external document parser.`,
                            structuredJson: { legacyExtension: ext, parserStatus: "EXTERNAL_PARSER_REQUIRED" },
                            tokenEstimate: 20
                        }];
                        nextStatus = "REVIEW_REQUIRED";
                    }
                }
            }

            if (chunks.length > 0) {
                await mutate(`DELETE FROM extracted_content_chunks WHERE school_id = ? AND resource_version_id = ?`, [String(schoolId), String(resourceVersionId)]);
                for (const ch of chunks) {
                    await mutate(
                        `INSERT INTO extracted_content_chunks (school_id, resource_id, resource_version_id, chunk_index, source_locator, heading, content_text, structured_json, token_estimate)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [
                            String(schoolId), String(resourceId), String(resourceVersionId),
                            ch.chunkIndex, ch.sourceLocator.slice(0, 120), ch.heading ? ch.heading.slice(0, 255) : null,
                            ch.contentText, ch.structuredJson ? JSON.stringify(ch.structuredJson) : null, ch.tokenEstimate
                        ]
                    );
                }
            }

            await mutate(
                `UPDATE content_processing_jobs SET status = 'COMPLETED', completed_at = UTC_TIMESTAMP(3), metadata_json = ? WHERE school_id = ? AND id = ?`,
                [JSON.stringify({ chunkCount: chunks.length, nextStatus }), String(schoolId), String(jobId)]
            );
            await mutate(
                `UPDATE curriculum_source_versions SET processing_status = ? WHERE school_id = ? AND id = ?`,
                [nextStatus, String(schoolId), String(resourceVersionId)]
            );
            await mutate(
                `UPDATE curriculum_source_resources SET processing_status = ?, approval_status = CASE WHEN approval_status = 'DRAFT' THEN 'REVIEW_REQUIRED' ELSE approval_status END, metadata_json = ? WHERE school_id = ? AND id = ?`,
                [nextStatus, JSON.stringify(metadata), String(schoolId), String(resourceId)]
            );

            return { status: "COMPLETED", processingStatus: nextStatus, chunkCount: chunks.length, metadata };
        } catch (err) {
            const msg = String(err?.message || "Extraction failed").slice(0, 950);
            await mutate(
                `UPDATE content_processing_jobs SET status = 'FAILED', error_message = ?, completed_at = UTC_TIMESTAMP(3) WHERE school_id = ? AND id = ?`,
                [msg, String(schoolId), String(jobId)]
            );
            await mutate(
                `UPDATE curriculum_source_resources SET processing_status = 'FAILED', error_message = ? WHERE school_id = ? AND id = ?`,
                [msg, String(schoolId), String(resourceId)]
            );
            return { status: "FAILED", error: msg };
        }
    }

    async function flagAffectedTeacherLessons({ schoolId, resourceId, newVersionNumber, resourceTitle }) {
        const refs = await query(
            `SELECT DISTINCT lsr.lesson_id AS lessonId, l.created_by AS teacherId, l.title AS lessonTitle
             FROM lesson_source_references lsr
             INNER JOIN lessons l ON l.school_id = lsr.school_id AND l.id = lsr.lesson_id
             WHERE lsr.school_id = ? AND lsr.resource_id = ?`,
            [String(schoolId), String(resourceId)]
        );
        if (refs.length === 0) return { impactedLessons: 0 };

        await mutate(
            `UPDATE lesson_source_references SET needs_review = 1 WHERE school_id = ? AND resource_id = ?`,
            [String(schoolId), String(resourceId)]
        );

        const teacherIds = [...new Set(refs.map((r) => String(r.teacherId)))];
        await notifier.createAndDispatchNotification({
            schoolId,
            recipientUserIds: teacherIds,
            category: "RESOURCE",
            eventType: "SOURCE_MATERIAL_UPDATED",
            title: `Approved source updated: ${resourceTitle} (v${newVersionNumber})`,
            body: `A curriculum source referenced by ${refs.length} lesson(s) was updated. Please review your lesson materials.`,
            sourceType: "CURRICULUM_RESOURCE",
            sourceId: String(resourceId),
            actionPath: "/teacher/studio",
            sourceEventId: `csr-update:${resourceId}:v${newVersionNumber}`
        }).catch(() => {});

        return { impactedLessons: refs.length, notifiedTeachers: teacherIds.length };
    }

    return {
        async createManualResource({ schoolId, userId, body }) {
            const { chunks, metadata } = extractPlainTextChunks(body.contentText, body.title);
            if (chunks.length === 0) {
                throw new UnprocessableEntityError("Manual content cannot be empty", "EMPTY_CONTENT");
            }
            const autoPublish = Boolean(body.autoPublish);
            const nextApproval = autoPublish ? "PUBLISHED" : "REVIEW_REQUIRED";
            const nextProc = autoPublish ? "PUBLISHED" : "EXTRACTION_COMPLETED";
            const created = await withTransaction(async (conn) => {
                const res = await mutate(
                    `INSERT INTO curriculum_source_resources (public_id, school_id, academic_year_id, class_id, subject_id, chapter_id, topic_id, source_method, title, description, current_version, processing_status, approval_status, metadata_json, created_by, approved_by, approved_at, published_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 'MANUAL', ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        crypto.randomUUID(), String(schoolId),
                        body.academicYearId ? String(body.academicYearId) : null,
                        body.classId ? String(body.classId) : null,
                        String(body.subjectId),
                        body.chapterId ? String(body.chapterId) : null,
                        body.topicId ? String(body.topicId) : null,
                        body.title, body.description ?? null,
                        nextProc, nextApproval,
                        JSON.stringify({ ...metadata, formulas: body.formulas ?? [], tables: body.tables ?? [] }),
                        String(userId),
                        autoPublish ? String(userId) : null,
                        autoPublish ? new Date() : null,
                        autoPublish ? new Date() : null
                    ],
                    conn
                );
                const resourceId = String(res.insertId);
                const verRes = await mutate(
                    `INSERT INTO curriculum_source_versions (school_id, resource_id, version_number, change_summary, processing_status, created_by)
                     VALUES (?, ?, 1, 'Manual curriculum content created', ?, ?)`,
                    [String(schoolId), resourceId, nextProc, String(userId)],
                    conn
                );
                const versionId = String(verRes.insertId);
                for (const ch of chunks) {
                    await mutate(
                        `INSERT INTO extracted_content_chunks (school_id, resource_id, resource_version_id, chunk_index, source_locator, heading, content_text, structured_json, token_estimate)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [String(schoolId), resourceId, versionId, ch.chunkIndex, ch.sourceLocator, ch.heading, ch.contentText, ch.structuredJson ? JSON.stringify(ch.structuredJson) : null, ch.tokenEstimate],
                        conn
                    );
                }
                return { resourceId, versionId };
            });
            if (autoPublish) {
                await this.notifyAssignedTeachersOnPublish({ schoolId, resourceId: created.resourceId }).catch(() => {});
            }
            return this.getResourceDetail({ schoolId, resourceId: created.resourceId });
        },

        async uploadFileResource({ schoolId, userId, meta, fileBuffer, originalFilename, declaredMime, processInline = false }) {
            if (!Buffer.isBuffer(fileBuffer) || fileBuffer.length === 0) {
                throw new UnprocessableEntityError("Uploaded file is empty", "EMPTY_FILE");
            }
            if (fileBuffer.length > MAX_UPLOAD_BYTES) {
                throw new UnprocessableEntityError("File exceeds maximum allowed size (50 MB)", "FILE_TOO_LARGE");
            }
            const ext = path.extname(String(originalFilename || "")).toLowerCase();
            const rule = SUPPORTED_EXTENSIONS.get(ext);
            if (!rule) {
                throw new UnprocessableEntityError(`Unsupported file extension "${ext}". Supported: ${[...SUPPORTED_EXTENSIONS.keys()].join(", ")}`, "UNSUPPORTED_FILE_TYPE");
            }

            const existingResourceId = meta.replaceResourceId ? String(meta.replaceResourceId) : null;
            let versionNumber = 1;
            let resourceId = existingResourceId;
            let resourceTitle = meta.title;

            if (existingResourceId) {
                const rows = await query(`SELECT id, title, current_version AS currentVersion FROM curriculum_source_resources WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), existingResourceId]);
                if (!rows[0]) throw new NotFoundError("Source resource not found for replacement", "RESOURCE_NOT_FOUND");
                versionNumber = Number(rows[0].currentVersion) + 1;
                resourceTitle = meta.title || rows[0].title;
            } else {
                const res = await mutate(
                    `INSERT INTO curriculum_source_resources (public_id, school_id, academic_year_id, class_id, subject_id, chapter_id, topic_id, source_method, title, description, original_filename, mime_type, byte_size, current_version, processing_status, approval_status, created_by)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'QUEUED', 'DRAFT', ?)`,
                    [
                        crypto.randomUUID(), String(schoolId),
                        meta.academicYearId ? String(meta.academicYearId) : null,
                        meta.classId ? String(meta.classId) : null,
                        String(meta.subjectId),
                        meta.chapterId ? String(meta.chapterId) : null,
                        meta.topicId ? String(meta.topicId) : null,
                        rule.method, meta.title, meta.description ?? null,
                        safeFilename(originalFilename), declaredMime || rule.mime, fileBuffer.length,
                        String(userId)
                    ]
                );
                resourceId = String(res.insertId);
            }

            const { storageKey, checksum } = await savePrivateFile({ schoolId, resourceId, versionNumber, originalFilename, buffer: fileBuffer });

            const verRes = await mutate(
                `INSERT INTO curriculum_source_versions (school_id, resource_id, version_number, storage_key, original_filename, mime_type, byte_size, checksum_sha256, change_summary, processing_status, created_by)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?)`,
                [String(schoolId), resourceId, versionNumber, storageKey, safeFilename(originalFilename), declaredMime || rule.mime, fileBuffer.length, checksum, meta.changeSummary ?? `Uploaded v${versionNumber}`, String(userId)]
            );
            const versionId = String(verRes.insertId);

            if (existingResourceId) {
                await mutate(
                    `UPDATE curriculum_source_resources SET current_version = ?, storage_key = ?, original_filename = ?, mime_type = ?, byte_size = ?, checksum_sha256 = ?, processing_status = 'QUEUED', approval_status = 'REVIEW_REQUIRED' WHERE school_id = ? AND id = ?`,
                    [versionNumber, storageKey, safeFilename(originalFilename), declaredMime || rule.mime, fileBuffer.length, checksum, String(schoolId), resourceId]
                );
                await flagAffectedTeacherLessons({ schoolId, resourceId, newVersionNumber: versionNumber, resourceTitle });
            } else {
                await mutate(
                    `UPDATE curriculum_source_resources SET storage_key = ?, checksum_sha256 = ? WHERE school_id = ? AND id = ?`,
                    [storageKey, checksum, String(schoolId), resourceId]
                );
            }

            const jobRes = await mutate(
                `INSERT INTO content_processing_jobs (public_id, school_id, resource_id, resource_version_id, job_type, status)
                 VALUES (?, ?, ?, ?, ?, 'QUEUED')`,
                [crypto.randomUUID(), String(schoolId), resourceId, versionId, `EXTRACT_${rule.method}`]
            );
            const jobId = String(jobRes.insertId);

            if (processInline) {
                await runExtractionForVersion({ schoolId, resourceId, resourceVersionId: versionId, jobId });
                if (meta.autoPublish) {
                    await this.transitionResourceStatus({ schoolId, userId, resourceId, action: "publish" });
                }
            } else {
                setImmediate(() => {
                    runExtractionForVersion({ schoolId, resourceId, resourceVersionId: versionId, jobId })
                        .then((r) => {
                            if (meta.autoPublish && r.status === "COMPLETED") {
                                return this.transitionResourceStatus({ schoolId, userId, resourceId, action: "publish" });
                            }
                            return null;
                        })
                        .catch(() => {});
                });
            }

            return {
                resource: await this.getResourceDetail({ schoolId, resourceId }),
                jobId,
                versionNumber
            };
        },

        async previewWebsiteUrl(url) {
            return fetchWebFn(url);
        },

        async importWebsiteResource({ schoolId, userId, body }) {
            const selectedSections = body.selectedSections ?? [];
            if (selectedSections.length === 0) {
                throw new UnprocessableEntityError("Select at least one extracted section to import", "NO_SECTIONS_SELECTED");
            }
            const created = await withTransaction(async (conn) => {
                const res = await mutate(
                    `INSERT INTO curriculum_source_resources (public_id, school_id, academic_year_id, class_id, subject_id, chapter_id, topic_id, source_method, title, description, source_url, current_version, processing_status, approval_status, metadata_json, created_by)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 'WEBSITE_URL', ?, ?, ?, 1, 'EXTRACTION_COMPLETED', 'REVIEW_REQUIRED', ?, ?)`,
                    [
                        crypto.randomUUID(), String(schoolId),
                        body.academicYearId ? String(body.academicYearId) : null,
                        body.classId ? String(body.classId) : null,
                        String(body.subjectId),
                        body.chapterId ? String(body.chapterId) : null,
                        body.topicId ? String(body.topicId) : null,
                        body.title, body.description ?? null, body.sourceUrl,
                        JSON.stringify({ sourceUrl: body.sourceUrl, importedSectionCount: selectedSections.length }),
                        String(userId)
                    ],
                    conn
                );
                const resourceId = String(res.insertId);
                const verRes = await mutate(
                    `INSERT INTO curriculum_source_versions (school_id, resource_id, version_number, source_url, change_summary, processing_status, created_by)
                     VALUES (?, ?, 1, ?, 'Imported approved website sections', 'EXTRACTION_COMPLETED', ?)`,
                    [String(schoolId), resourceId, body.sourceUrl, String(userId)],
                    conn
                );
                const versionId = String(verRes.insertId);
                for (let i = 0; i < selectedSections.length; i += 1) {
                    const sec = selectedSections[i];
                    await mutate(
                        `INSERT INTO extracted_content_chunks (school_id, resource_id, resource_version_id, chunk_index, source_locator, heading, content_text, token_estimate)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                        [String(schoolId), resourceId, versionId, i, sec.sourceLocator || `Section ${i + 1}`, sec.heading || body.title, sec.contentText, Math.max(1, Math.round(sec.contentText.split(/\s+/).length * 1.3))],
                        conn
                    );
                }
                return resourceId;
            });
            return this.getResourceDetail({ schoolId, resourceId: created });
        },

        async listResources({ schoolId, query: q = {} }) {
            const where = ["r.school_id = ?"];
            const params = [String(schoolId)];
            if (q.subjectId) { where.push("r.subject_id = ?"); params.push(String(q.subjectId)); }
            if (q.classId) { where.push("r.class_id = ?"); params.push(String(q.classId)); }
            if (q.chapterId) { where.push("r.chapter_id = ?"); params.push(String(q.chapterId)); }
            if (q.topicId) { where.push("r.topic_id = ?"); params.push(String(q.topicId)); }
            if (q.sourceMethod && q.sourceMethod !== "ALL") { where.push("r.source_method = ?"); params.push(q.sourceMethod); }
            if (q.processingStatus && q.processingStatus !== "ALL") { where.push("r.processing_status = ?"); params.push(q.processingStatus); }
            if (q.approvalStatus && q.approvalStatus !== "ALL") { where.push("r.approval_status = ?"); params.push(q.approvalStatus); }
            if (q.search) {
                const like = `%${String(q.search).replace(/[\\%_]/g, "\\$&")}%`;
                where.push("(r.title LIKE ? ESCAPE '\\\\' OR COALESCE(r.description, '') LIKE ? ESCAPE '\\\\' OR COALESCE(r.original_filename, '') LIKE ? ESCAPE '\\\\')");
                params.push(like, like, like);
            }
            const page = Math.max(1, Number(q.page || 1));
            const limit = Math.min(100, Math.max(1, Number(q.limit || 20)));
            const offset = (page - 1) * limit;
            const orderMap = {
                newest: "r.created_at DESC",
                updated: "r.updated_at DESC",
                title: "r.title ASC"
            };
            const orderSql = orderMap[q.sort] || "r.updated_at DESC";
            const whereSql = where.join(" AND ");
            const [cntRows, rows] = await Promise.all([
                query(`SELECT COUNT(*) AS total FROM curriculum_source_resources r WHERE ${whereSql}`, params),
                query(
                    `SELECT r.*, s.name AS subjectName, c.name AS className, ch.title AS chapterTitle, ct.title AS topicTitle, u.name AS createdByName,
                            (SELECT COUNT(*) FROM extracted_content_chunks ecc WHERE ecc.school_id = r.school_id AND ecc.resource_id = r.id) AS chunkCount
                     FROM curriculum_source_resources r
                     INNER JOIN subjects s ON s.school_id = r.school_id AND s.id = r.subject_id
                     LEFT JOIN classes c ON c.school_id = r.school_id AND c.id = r.class_id
                     LEFT JOIN curriculum_chapters ch ON ch.school_id = r.school_id AND ch.id = r.chapter_id
                     LEFT JOIN curriculum_topics ct ON ct.school_id = r.school_id AND ct.id = r.topic_id
                     INNER JOIN users u ON u.school_id = r.school_id AND u.id = r.created_by
                     WHERE ${whereSql}
                     ORDER BY ${orderSql}
                     LIMIT ? OFFSET ?`,
                    [...params, limit, offset]
                )
            ]);
            return {
                items: rows.map((r) => ({
                    id: String(r.id),
                    publicId: r.public_id,
                    academicYearId: r.academic_year_id ? String(r.academic_year_id) : null,
                    classId: r.class_id ? String(r.class_id) : null,
                    className: r.className,
                    subjectId: String(r.subject_id),
                    subjectName: r.subjectName,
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
                    errorMessage: r.error_message,
                    chunkCount: Number(r.chunkCount ?? 0),
                    createdByName: r.createdByName,
                    createdAt: r.created_at,
                    updatedAt: r.updated_at,
                    downloadUrl: r.storage_key ? `/api/v1/course-admin/content-library/download/${signResourceDownloadToken({ schoolId, resourceId: r.id, versionNumber: r.current_version })}` : null
                })),
                pagination: { page, limit, total: Number(cntRows[0]?.total ?? 0), totalPages: Math.max(1, Math.ceil(Number(cntRows[0]?.total ?? 0) / limit)) }
            };
        },

        async getResourceDetail({ schoolId, resourceId }) {
            const rows = await query(
                `SELECT r.*, s.name AS subjectName, c.name AS className, ch.title AS chapterTitle, ct.title AS topicTitle, u.name AS createdByName
                 FROM curriculum_source_resources r
                 INNER JOIN subjects s ON s.school_id = r.school_id AND s.id = r.subject_id
                 LEFT JOIN classes c ON c.school_id = r.school_id AND c.id = r.class_id
                 LEFT JOIN curriculum_chapters ch ON ch.school_id = r.school_id AND ch.id = r.chapter_id
                 LEFT JOIN curriculum_topics ct ON ct.school_id = r.school_id AND ct.id = r.topic_id
                 INNER JOIN users u ON u.school_id = r.school_id AND u.id = r.created_by
                 WHERE r.school_id = ? AND r.id = ? LIMIT 1`,
                [String(schoolId), String(resourceId)]
            );
            const r = rows[0];
            if (!r) throw new NotFoundError("Curriculum source resource not found", "RESOURCE_NOT_FOUND");
            const [versions, chunks] = await Promise.all([
                query(`SELECT id, version_number AS versionNumber, original_filename AS originalFilename, byte_size AS byteSize, processing_status AS processingStatus, change_summary AS changeSummary, created_at AS createdAt FROM curriculum_source_versions WHERE school_id = ? AND resource_id = ? ORDER BY version_number DESC`, [String(schoolId), String(resourceId)]),
                query(
                    `SELECT ecc.id, ecc.chunk_index AS chunkIndex, ecc.source_locator AS sourceLocator, ecc.heading, ecc.content_text AS contentText, ecc.structured_json AS structuredJson, ecc.token_estimate AS tokenEstimate
                     FROM extracted_content_chunks ecc
                     INNER JOIN curriculum_source_versions csv ON csv.school_id = ecc.school_id AND csv.id = ecc.resource_version_id
                     WHERE ecc.school_id = ? AND ecc.resource_id = ? AND csv.version_number = ?
                     ORDER BY ecc.chunk_index ASC LIMIT 60`,
                    [String(schoolId), String(resourceId), Number(r.current_version)]
                )
            ]);
            return {
                id: String(r.id),
                publicId: r.public_id,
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
                errorMessage: r.error_message,
                createdByName: r.createdByName,
                createdAt: r.created_at,
                updatedAt: r.updated_at,
                downloadUrl: r.storage_key ? `/api/v1/course-admin/content-library/download/${signResourceDownloadToken({ schoolId, resourceId: r.id, versionNumber: r.current_version })}` : null,
                versions: versions.map((v) => ({ ...v, id: String(v.id) })),
                chunks: chunks.map((c) => ({ ...c, id: String(c.id), structuredJson: parseJson(c.structuredJson, null) }))
            };
        },

        async notifyAssignedTeachersOnPublish({ schoolId, resourceId }) {
            const rows = await query(
                `SELECT id, subject_id AS subjectId, class_id AS classId, title FROM curriculum_source_resources WHERE school_id = ? AND id = ? LIMIT 1`,
                [String(schoolId), String(resourceId)]
            );
            const r = rows[0];
            if (!r) return;
            const teacherRows = r.classId
                ? await query(
                    `SELECT DISTINCT tsa.teacher_id AS teacherId
                     FROM teacher_subject_assignments tsa
                     INNER JOIN sections sec ON sec.school_id = tsa.school_id AND sec.id = tsa.section_id
                     WHERE tsa.school_id = ? AND tsa.subject_id = ? AND sec.class_id = ? AND tsa.is_active = 1`,
                    [String(schoolId), String(r.subjectId), String(r.classId)]
                )
                : await query(
                    `SELECT DISTINCT teacher_id AS teacherId FROM teacher_subject_assignments WHERE school_id = ? AND subject_id = ? AND is_active = 1`,
                    [String(schoolId), String(r.subjectId)]
                );
            const ids = teacherRows.map((t) => String(t.teacherId));
            if (ids.length === 0) return;
            await notifier.createAndDispatchNotification({
                schoolId,
                recipientUserIds: ids,
                category: "RESOURCE",
                eventType: "RESOURCE_PUBLISHED",
                title: `New approved curriculum resource: ${r.title}`,
                body: "Course Admin published a new approved resource for your assigned subject.",
                sourceType: "CURRICULUM_RESOURCE",
                sourceId: String(resourceId),
                actionPath: `/teacher/teaching-resources?subjectId=${r.subjectId}`,
                sourceEventId: `csr-pub:${resourceId}`
            }).catch(() => {});
        },

        async transitionResourceStatus({ schoolId, userId, resourceId, action }) {
            const rows = await query(`SELECT id, approval_status AS approvalStatus FROM curriculum_source_resources WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(resourceId)]);
            if (!rows[0]) throw new NotFoundError("Resource not found", "RESOURCE_NOT_FOUND");
            if (action === "approve") {
                await mutate(`UPDATE curriculum_source_resources SET approval_status = 'APPROVED', processing_status = 'APPROVED', approved_by = ?, approved_at = UTC_TIMESTAMP(3) WHERE school_id = ? AND id = ?`, [String(userId), String(schoolId), String(resourceId)]);
            } else if (action === "publish") {
                await mutate(`UPDATE curriculum_source_resources SET approval_status = 'PUBLISHED', processing_status = 'PUBLISHED', approved_by = COALESCE(approved_by, ?), approved_at = COALESCE(approved_at, UTC_TIMESTAMP(3)), published_at = UTC_TIMESTAMP(3) WHERE school_id = ? AND id = ?`, [String(userId), String(schoolId), String(resourceId)]);
                await this.notifyAssignedTeachersOnPublish({ schoolId, resourceId }).catch(() => {});
            } else if (action === "reject") {
                await mutate(`UPDATE curriculum_source_resources SET approval_status = 'REJECTED' WHERE school_id = ? AND id = ?`, [String(schoolId), String(resourceId)]);
            } else if (action === "archive") {
                await mutate(`UPDATE curriculum_source_resources SET approval_status = 'ARCHIVED', processing_status = 'ARCHIVED' WHERE school_id = ? AND id = ?`, [String(schoolId), String(resourceId)]);
            } else {
                throw new ConflictError("Unsupported resource action", "INVALID_ACTION");
            }
            return this.getResourceDetail({ schoolId, resourceId });
        },

        async listProcessingJobs({ schoolId, status = "ALL" }) {
            const where = ["j.school_id = ?"];
            const params = [String(schoolId)];
            if (status !== "ALL") { where.push("j.status = ?"); params.push(status); }
            const rows = await query(
                `SELECT j.id, j.public_id AS publicId, j.resource_id AS resourceId, j.resource_version_id AS resourceVersionId,
                        j.job_type AS jobType, j.status, j.attempt_count AS attemptCount, j.max_attempts AS maxAttempts,
                        j.error_message AS errorMessage, j.metadata_json AS metadata, j.started_at AS startedAt,
                        j.completed_at AS completedAt, j.created_at AS createdAt,
                        r.title AS resourceTitle, r.source_method AS sourceMethod, r.processing_status AS resourceProcessingStatus, r.approval_status AS approvalStatus
                 FROM content_processing_jobs j
                 INNER JOIN curriculum_source_resources r ON r.school_id = j.school_id AND r.id = j.resource_id
                 WHERE ${where.join(" AND ")}
                 ORDER BY j.created_at DESC
                 LIMIT 100`,
                params
            );
            return rows.map((r) => ({ ...r, id: String(r.id), resourceId: String(r.resourceId), resourceVersionId: String(r.resourceVersionId), metadata: parseJson(r.metadata, null) }));
        },

        async retryProcessingJob({ schoolId, jobId }) {
            const rows = await query(`SELECT id, resource_id AS resourceId, resource_version_id AS resourceVersionId FROM content_processing_jobs WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(jobId)]);
            if (!rows[0]) throw new NotFoundError("Processing job not found", "JOB_NOT_FOUND");
            return runExtractionForVersion({ schoolId, resourceId: rows[0].resourceId, resourceVersionId: rows[0].resourceVersionId, jobId });
        },

        async serveSignedDownload(token) {
            const payload = verifyResourceDownloadToken(token);
            if (!payload) return null;
            const rows = await query(
                `SELECT storage_key AS storageKey, original_filename AS originalFilename, mime_type AS mimeType
                 FROM curriculum_source_versions
                 WHERE school_id = ? AND resource_id = ? AND version_number = ? LIMIT 1`,
                [payload.schoolId, payload.resourceId, payload.versionNumber]
            );
            const ver = rows[0];
            if (!ver?.storageKey) return null;
            const absPath = path.join(storageRoot, ver.storageKey);
            const buf = await fs.readFile(absPath);
            return { buffer: buf, filename: ver.originalFilename, mimeType: ver.mimeType || "application/octet-stream" };
        }
    };
}

export const contentIngestionService = createContentIngestionService();
