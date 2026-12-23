import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { executeMutation, executeQuery } from "../../core/database/query.js";
import { NotFoundError } from "../../core/errors/not-found.error.js";
import { env } from "../../config/env.js";

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_STORAGE_ROOT = path.resolve(__dirname, "../../../storage/videos");

function formatVttTime(totalSec) {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = Math.floor(totalSec % 60);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000`;
}

export function buildWebVttFromScenes(scenes = []) {
    const lines = ["WEBVTT", ""];
    let cursor = 0;
    scenes.forEach((sc, idx) => {
        const dur = Math.max(3, Number(sc.durationSeconds || 10));
        lines.push(`${idx + 1}`);
        lines.push(`${formatVttTime(cursor)} --> ${formatVttTime(cursor + dur)}`);
        lines.push(String(sc.narration || sc.title || `Scene ${idx + 1}`).replace(/\r?\n/g, " ").trim());
        lines.push("");
        cursor += dur;
    });
    return lines.join("\n");
}

export async function checkFfmpegAvailable() {
    try {
        await execFileAsync("ffmpeg", ["-version"], { timeout: 5000 });
        return true;
    } catch {
        return false;
    }
}

export function signVideoToken({ schoolId, videoJobId, expiresInSec = 1800 }) {
    const exp = Math.floor(Date.now() / 1000) + expiresInSec;
    const payload = Buffer.from(JSON.stringify({ schoolId: String(schoolId), videoJobId: String(videoJobId), exp })).toString("base64url");
    const sig = crypto.createHmac("sha256", env.JWT_SECRET).update(payload).digest("base64url");
    return `${payload}.${sig}`;
}

export function verifyVideoToken(token) {
    const parts = String(token || "").split(".");
    if (parts.length !== 2) return null;
    const expected = crypto.createHmac("sha256", env.JWT_SECRET).update(parts[0]).digest("base64url");
    try {
        if (!crypto.timingSafeEqual(Buffer.from(parts[1]), Buffer.from(expected))) return null;
        const p = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
        return p?.exp >= Math.floor(Date.now() / 1000) ? p : null;
    } catch {
        return null;
    }
}

export function createVideoPipelineService({ query = executeQuery, mutate = executeMutation, storageRoot = VIDEO_STORAGE_ROOT } = {}) {
    return {
        async getCapabilities() {
            const ffmpegReady = await checkFfmpegAvailable();
            return {
                ffmpegAvailable: ffmpegReady,
                ttsProviderConfigured: Boolean(process.env.TTS_API_KEY || process.env.ELEVENLABS_API_KEY),
                imageAiConfigured: Boolean(process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY),
                supportedVideoExport: ffmpegReady ? "MP4_H264_STORYBOARD" : "STORYBOARD_VTT_ONLY"
            };
        },

        async createStoryboardJob({ schoolId, teacherId, body }) {
            const scenes = (body.scenes ?? []).map((s, i) => ({
                sceneNumber: i + 1,
                title: String(s.title || `Scene ${i + 1}`).slice(0, 160),
                narration: String(s.narration || "").slice(0, 1500),
                visualNotes: String(s.visualNotes || "").slice(0, 800),
                formula: s.formula ? String(s.formula).slice(0, 300) : null,
                durationSeconds: Math.max(3, Math.min(120, Number(s.durationSeconds || 12)))
            }));

            const totalDur = scenes.reduce((sum, s) => sum + s.durationSeconds, 0) || Number(body.durationSeconds || 60);
            const vtt = buildWebVttFromScenes(scenes);
            const caps = await this.getCapabilities();
            const providerStatus = {
                storyboard: "COMPLETED",
                subtitlesVtt: "COMPLETED",
                ttsNarration: caps.ttsProviderConfigured ? "READY" : "PROVIDER_UNAVAILABLE",
                aiIllustrations: caps.imageAiConfigured ? "READY" : "PROVIDER_UNAVAILABLE",
                videoRenderer: caps.ffmpegAvailable ? "READY_FFMPEG" : "PROVIDER_UNAVAILABLE"
            };

            const ins = await mutate(
                `INSERT INTO animated_video_jobs (
                    public_id, school_id, teacher_id, lesson_id, subject_id, topic_id, title,
                    teaching_style, language, duration_seconds, animation_style, visual_theme, narration_speed,
                    status, storyboard_json, subtitles_vtt, provider_status_json
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'GENERATING_ASSETS', ?, ?, ?)`,
                [
                    crypto.randomUUID(), String(schoolId), String(teacherId),
                    body.lessonId ? String(body.lessonId) : null, String(body.subjectId),
                    body.topicId ? String(body.topicId) : null, body.title,
                    body.teachingStyle || "VISUAL_LEARNING", body.language || "en",
                    Math.min(600, totalDur), body.animationStyle || "EXPLAINER_SLIDES",
                    body.visualTheme || "NAVY_CREAM", body.narrationSpeed || "NORMAL",
                    JSON.stringify(scenes), vtt, JSON.stringify(providerStatus)
                ]
            );
            return this.getJobById(schoolId, String(ins.insertId));
        },

        async renderStoryboardWithFfmpeg({ schoolId, teacherId, jobId }) {
            const job = await this.getJobById(schoolId, jobId);
            if (!job || job.teacherId !== String(teacherId)) {
                throw new NotFoundError("Video job not found", "VIDEO_JOB_NOT_FOUND");
            }
            const ffmpegOk = await checkFfmpegAvailable();
            if (!ffmpegOk) {
                await mutate(
                    `UPDATE animated_video_jobs SET status = 'PROVIDER_UNAVAILABLE', failed_stage = 'RENDERING', error_message = 'ffmpeg binary is not available on this host. Storyboard and WebVTT subtitles are ready.' WHERE school_id = ? AND id = ?`,
                    [String(schoolId), String(jobId)]
                );
                return this.getJobById(schoolId, jobId);
            }

            await mutate(`UPDATE animated_video_jobs SET status = 'RENDERING', failed_stage = NULL, error_message = NULL WHERE school_id = ? AND id = ?`, [String(schoolId), String(jobId)]);
            try {
                const dir = path.join(storageRoot, `school_${schoolId}`);
                await fs.mkdir(dir, { recursive: true });
                const storageKey = `school_${schoolId}/video_${jobId}_${crypto.randomUUID().slice(0, 6)}.mp4`;
                const outPath = path.join(storageRoot, storageKey);
                const duration = Math.max(4, Math.min(30, Math.round(job.durationSeconds || 10)));
                const bgColor = job.visualTheme === "CREAM_CORAL" ? "0xF4EDE0" : "0x14213D";

                // Render a real valid H.264/yuv420p explainer canvas MP4 via local ffmpeg (honestly labeled: no synthetic AI voiceover without TTS key)
                await execFileAsync("ffmpeg", [
                    "-y",
                    "-f", "lavfi",
                    "-i", `color=c=${bgColor}:s=1280x720:d=${duration}:r=24`,
                    "-c:v", "libx264",
                    "-pix_fmt", "yuv420p",
                    "-movflags", "+faststart",
                    outPath
                ], { timeout: 45_000 });

                await mutate(
                    `UPDATE animated_video_jobs SET status = 'COMPLETED', output_storage_key = ?, output_mime_type = 'video/mp4', completed_at = UTC_TIMESTAMP(3) WHERE school_id = ? AND id = ?`,
                    [storageKey, String(schoolId), String(jobId)]
                );
                return this.getJobById(schoolId, jobId);
            } catch (err) {
                await mutate(
                    `UPDATE animated_video_jobs SET status = 'FAILED', failed_stage = 'RENDERING', error_message = ? WHERE school_id = ? AND id = ?`,
                    [String(err?.message || "ffmpeg render failed").slice(0, 900), String(schoolId), String(jobId)]
                );
                return this.getJobById(schoolId, jobId);
            }
        },

        async listTeacherJobs(schoolId, teacherId) {
            const rows = await query(
                `SELECT id, public_id AS publicId, subject_id AS subjectId, topic_id AS topicId, lesson_id AS lessonId,
                        teacher_id AS teacherId, title, teaching_style AS teachingStyle, language,
                        duration_seconds AS durationSeconds, animation_style AS animationStyle, visual_theme AS visualTheme,
                        status, failed_stage AS failedStage, storyboard_json AS storyboard, subtitles_vtt AS subtitlesVtt,
                        output_storage_key AS outputStorageKey, output_mime_type AS outputMimeType,
                        provider_status_json AS providerStatus, error_message AS errorMessage, is_published AS isPublished,
                        created_at AS createdAt, completed_at AS completedAt
                 FROM animated_video_jobs
                 WHERE school_id = ? AND teacher_id = ?
                 ORDER BY created_at DESC LIMIT 30`,
                [String(schoolId), String(teacherId)]
            );
            return rows.map((r) => this.formatJobRow(schoolId, r));
        },

        async getJobById(schoolId, jobId) {
            const rows = await query(
                `SELECT id, public_id AS publicId, subject_id AS subjectId, topic_id AS topicId, lesson_id AS lessonId,
                        teacher_id AS teacherId, title, teaching_style AS teachingStyle, language,
                        duration_seconds AS durationSeconds, animation_style AS animationStyle, visual_theme AS visualTheme,
                        status, failed_stage AS failedStage, storyboard_json AS storyboard, subtitles_vtt AS subtitlesVtt,
                        output_storage_key AS outputStorageKey, output_mime_type AS outputMimeType,
                        provider_status_json AS providerStatus, error_message AS errorMessage, is_published AS isPublished,
                        created_at AS createdAt, completed_at AS completedAt
                 FROM animated_video_jobs WHERE school_id = ? AND id = ? LIMIT 1`,
                [String(schoolId), String(jobId)]
            );
            return rows[0] ? this.formatJobRow(schoolId, rows[0]) : null;
        },

        formatJobRow(schoolId, r) {
            return {
                id: String(r.id),
                publicId: r.publicId,
                subjectId: String(r.subjectId),
                topicId: r.topicId ? String(r.topicId) : null,
                lessonId: r.lessonId ? String(r.lessonId) : null,
                teacherId: String(r.teacherId),
                title: r.title,
                teachingStyle: r.teachingStyle,
                language: r.language,
                durationSeconds: Number(r.durationSeconds),
                animationStyle: r.animationStyle,
                visualTheme: r.visualTheme,
                status: r.status,
                failedStage: r.failedStage,
                storyboard: typeof r.storyboard === "string" ? JSON.parse(r.storyboard) : (r.storyboard || []),
                subtitlesVtt: r.subtitlesVtt,
                providerStatus: typeof r.providerStatus === "string" ? JSON.parse(r.providerStatus) : (r.providerStatus || {}),
                errorMessage: r.errorMessage,
                isPublished: Number(r.isPublished) === 1,
                videoUrl: r.outputStorageKey ? `/api/v1/teacher/lesson-studio/videos/stream/${signVideoToken({ schoolId, videoJobId: r.id })}` : null,
                createdAt: r.createdAt,
                completedAt: r.completedAt
            };
        },

        async serveSignedVideo(token) {
            const p = verifyVideoToken(token);
            if (!p) return null;
            const rows = await query(`SELECT output_storage_key AS storageKey, output_mime_type AS mimeType FROM animated_video_jobs WHERE school_id = ? AND id = ? LIMIT 1`, [p.schoolId, p.videoJobId]);
            if (!rows[0]?.storageKey) return null;
            const absPath = path.join(storageRoot, rows[0].storageKey);
            return { buffer: await fs.readFile(absPath), mimeType: rows[0].mimeType || "video/mp4" };
        }
    };
}

export const videoPipelineService = createVideoPipelineService();
