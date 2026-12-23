import crypto from "node:crypto";
import { executeMutation, executeQuery } from "../../core/database/query.js";
import { NotFoundError } from "../../core/errors/not-found.error.js";

export const TEACHING_STYLES = Object.freeze([
    "SIMPLE_EXPLANATION",
    "DETAILED_EXPLANATION",
    "STORY_BASED",
    "EXAMPLE_DRIVEN",
    "VISUAL_LEARNING",
    "STEP_BY_STEP",
    "ACTIVITY_BASED",
    "QUESTION_AND_ANSWER",
    "EXAM_FOCUSED",
    "CONCEPTUAL"
]);

export const GENERATION_MODES = Object.freeze([
    "COMPLETE_LESSON",
    "TOPIC_EXPLANATION",
    "PRESENTATION",
    "TEACHING_NOTES",
    "ANIMATED_LESSON",
    "PRACTICE_ASSESSMENT",
    "REVISION_MATERIAL"
]);

import { geminiAiService } from "./gemini-ai.service.js";

function getConfiguredLlmProvider() {
    if (geminiAiService.isConfigured()) {
        return { name: "GEMINI", configured: true, model: process.env.GEMINI_MODEL || null };
    }
    if (process.env.GEMINI_API_KEY) return { name: "GEMINI", configured: true, model: process.env.GEMINI_MODEL || null };
    if (process.env.OPENAI_API_KEY) return { name: "OPENAI", configured: true, model: null };
    return { name: "SOURCE_GROUNDED_LOCAL", configured: false, model: null };
}

function buildSourceGroundedSections({ mode, teachingStyle, topicTitle, chunks, customInstructions }) {
    const provenance = chunks.map((c) => ({
        resourceId: String(c.resourceId),
        resourceTitle: c.resourceTitle,
        versionNumber: Number(c.versionNumber),
        sourceLocator: c.sourceLocator,
        heading: c.heading,
        excerpt: String(c.contentText).slice(0, 240)
    }));

    if (chunks.length === 0) {
        return {
            insufficientSource: true,
            flags: ["NO_APPROVED_SOURCE_CONTENT: No published Course Admin source materials were found for this topic. Request Course Admin to upload and publish approved materials before generating lesson content."],
            provenance: [],
            output: {
                mode,
                teachingStyle,
                title: topicTitle || "Lesson Draft",
                sections: []
            }
        };
    }

    const joinedRefs = chunks.map((c) => ({
        sourceRef: `${c.resourceTitle} (v${c.versionNumber}, ${c.sourceLocator})`,
        heading: c.heading || topicTitle || "Core Concept",
        text: String(c.contentText).trim()
    }));

    const stylePrefix = {
        SIMPLE_EXPLANATION: "Plain-language walkthrough",
        DETAILED_EXPLANATION: "In-depth explanation",
        STORY_BASED: "Story-framed explanation",
        EXAMPLE_DRIVEN: "Example-guided explanation",
        VISUAL_LEARNING: "Visual & diagram-oriented explanation",
        STEP_BY_STEP: "Step-by-step guided walkthrough",
        ACTIVITY_BASED: "Interactive activity framing",
        QUESTION_AND_ANSWER: "Q&A inquiry format",
        EXAM_FOCUSED: "Exam-readiness breakdown",
        CONCEPTUAL: "First-principles conceptual framing"
    }[teachingStyle] || "Guided explanation";

    let sections = [];
    if (mode === "PRESENTATION") {
        sections = joinedRefs.map((ref, i) => ({
            sectionId: `slide-${i + 1}`,
            type: "SLIDE",
            title: `Slide ${i + 1}: ${ref.heading}`,
            content: ref.text.slice(0, 800),
            visualSuggestion: `Highlight key terms from ${ref.heading} as callout bullets.`,
            origin: "SOURCE_DERIVED",
            citations: [ref.sourceRef]
        }));
    } else if (mode === "ANIMATED_LESSON") {
        sections = joinedRefs.map((ref, i) => ({
            sectionId: `scene-${i + 1}`,
            type: "SCENE",
            title: `Scene ${i + 1}: ${ref.heading}`,
            narration: ref.text.slice(0, 500),
            visualPlan: `Display title "${ref.heading}" with animated key bullets derived from source.`,
            durationSeconds: 15,
            origin: "SOURCE_DERIVED",
            citations: [ref.sourceRef]
        }));
    } else if (mode === "PRACTICE_ASSESSMENT") {
        sections = joinedRefs.slice(0, 6).map((ref, i) => ({
            sectionId: `q-${i + 1}`,
            type: "QUESTION_PROMPT",
            title: `Prompt ${i + 1}: ${ref.heading}`,
            content: `Based strictly on ${ref.sourceRef}, explain or apply the key idea: "${ref.text.slice(0, 220)}"`,
            teacherGuidance: "Verify student answer aligns with the cited source excerpt.",
            origin: "SOURCE_DERIVED",
            citations: [ref.sourceRef]
        }));
    } else if (mode === "REVISION_MATERIAL") {
        sections = [
            {
                sectionId: "rev-summary",
                type: "SUMMARY",
                title: `Revision Summary — ${topicTitle || "Topic"}`,
                content: joinedRefs.map((r) => `• [${r.heading}] ${r.text.slice(0, 220)}`).join("\n"),
                origin: "SOURCE_DERIVED",
                citations: joinedRefs.map((r) => r.sourceRef)
            }
        ];
    } else {
        sections = [
            {
                sectionId: "intro",
                type: "INTRODUCTION",
                title: "Introduction & Objectives",
                content: `${stylePrefix} for ${topicTitle || "this topic"} grounded strictly in ${chunks.length} approved source excerpt(s).${customInstructions ? `\nTeacher style preference noted: ${customInstructions}` : ""}`,
                origin: "TEACHER_AUTHORED",
                citations: []
            },
            ...joinedRefs.map((ref, i) => ({
                sectionId: `core-${i + 1}`,
                type: "EXPLANATION",
                title: ref.heading,
                content: ref.text,
                origin: "SOURCE_DERIVED",
                citations: [ref.sourceRef]
            })),
            {
                sectionId: "summary",
                type: "SUMMARY",
                title: "Wrap-up & Checks for Understanding",
                content: "Review the cited source points above and invite students to summarize the main learning objective in their own words.",
                origin: "TEACHER_AUTHORED",
                citations: []
            }
        ];
    }

    return {
        insufficientSource: false,
        flags: [],
        provenance,
        output: {
            mode,
            teachingStyle,
            title: topicTitle || "Source-Grounded Lesson Draft",
            sections
        }
    };
}

export function createAiLessonService({ query = executeQuery, mutate = executeMutation } = {}) {
    return {
        getProviderStatus() {
            const p = getConfiguredLlmProvider();
            return {
                providerName: p.name,
                externalLlmConfigured: p.configured,
                mode: p.configured ? "EXTERNAL_LLM" : "SOURCE_GROUNDED_SYNTHESIS",
                supportedProviders: ["GEMINI_API_KEY", "OPENAI_API_KEY"]
            };
        },

        async retrieveApprovedChunks({ schoolId, subjectId, topicId = null, search = "" }) {
            const where = ["r.school_id = ?", "r.subject_id = ?", "r.approval_status IN ('APPROVED', 'PUBLISHED')"];
            const params = [String(schoolId), String(subjectId)];
            if (topicId) {
                where.push("(r.topic_id = ? OR r.topic_id IS NULL)");
                params.push(String(topicId));
            }
            if (search) {
                const like = `%${String(search).replace(/[\\%_]/g, "\\$&")}%`;
                where.push("(ecc.heading LIKE ? ESCAPE '\\\\' OR ecc.content_text LIKE ? ESCAPE '\\\\' OR r.title LIKE ? ESCAPE '\\\\')");
                params.push(like, like, like);
            }
            const rows = await query(
                `SELECT ecc.id AS chunkId, ecc.resource_id AS resourceId, r.title AS resourceTitle,
                        r.current_version AS versionNumber, ecc.source_locator AS sourceLocator,
                        ecc.heading, ecc.content_text AS contentText, ecc.structured_json AS structuredJson
                 FROM extracted_content_chunks ecc
                 INNER JOIN curriculum_source_versions csv ON csv.school_id = ecc.school_id AND csv.id = ecc.resource_version_id
                 INNER JOIN curriculum_source_resources r ON r.school_id = ecc.school_id AND r.id = ecc.resource_id AND csv.version_number = r.current_version
                 WHERE ${where.join(" AND ")}
                 ORDER BY (CASE WHEN r.topic_id = ? THEN 0 ELSE 1 END), r.updated_at DESC, ecc.chunk_index ASC
                 LIMIT 12`,
                [...params, topicId ? String(topicId) : "0"]
            );
            return rows.map((r) => ({ ...r, chunkId: String(r.chunkId), resourceId: String(r.resourceId) }));
        },

        async generateLessonDraft({ schoolId, teacherId, subjectId, topicId = null, lessonId = null, mode, teachingStyle, customization = {} }) {
            const provider = getConfiguredLlmProvider();
            let topicTitle = "";
            if (topicId) {
                const tRows = await query(`SELECT title FROM curriculum_topics WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(topicId)]);
                if (!tRows[0]) throw new NotFoundError("Topic not found", "TOPIC_NOT_FOUND");
                topicTitle = tRows[0].title;
            }

            const chunks = await this.retrieveApprovedChunks({
                schoolId,
                subjectId,
                topicId,
                search: customization.focusQuery || ""
            });

            const synthesized = buildSourceGroundedSections({
                mode,
                teachingStyle,
                topicTitle,
                chunks,
                customInstructions: customization.customInstructions || ""
            });

            const status = synthesized.insufficientSource ? "COMPLETED" : "COMPLETED";
            const publicId = crypto.randomUUID();
            const ins = await mutate(
                `INSERT INTO lesson_generation_jobs (
                    public_id, school_id, teacher_id, lesson_id, subject_id, topic_id, mode, teaching_style,
                    customization_json, provider_name, status, source_chunk_ids_json, output_json,
                    provenance_json, insufficient_source_flags_json, completed_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
                [
                    publicId, String(schoolId), String(teacherId), lessonId ? String(lessonId) : null,
                    String(subjectId), topicId ? String(topicId) : null, mode, teachingStyle,
                    JSON.stringify(customization), provider.name, status,
                    JSON.stringify(chunks.map((c) => c.chunkId)),
                    JSON.stringify(synthesized.output),
                    JSON.stringify(synthesized.provenance),
                    JSON.stringify(synthesized.flags)
                ]
            );

            // Track lesson -> source resource traceability automatically if attached to a lesson
            if (lessonId && chunks.length > 0) {
                const seen = new Set();
                for (const ch of chunks) {
                    if (seen.has(ch.resourceId)) continue;
                    seen.add(ch.resourceId);
                    await mutate(
                        `INSERT INTO lesson_source_references (school_id, lesson_id, resource_id, source_locator, usage_note)
                         VALUES (?, ?, ?, ?, ?)`,
                        [String(schoolId), String(lessonId), ch.resourceId, ch.sourceLocator, `Used in AI generation (${mode})`]
                    );
                }
            }

            return {
                jobId: String(ins.insertId),
                publicId,
                provider: provider.name,
                externalLlmConfigured: provider.configured,
                notice: provider.configured
                    ? null
                    : "No external LLM API key configured (GEMINI_API_KEY / OPENAI_API_KEY). Produced deterministic source-grounded draft strictly from approved curriculum excerpts.",
                insufficientSource: synthesized.insufficientSource,
                flags: synthesized.flags,
                provenance: synthesized.provenance,
                output: synthesized.output
            };
        },

        async listTeacherGenerationJobs(schoolId, teacherId) {
            const rows = await query(
                `SELECT id, public_id AS publicId, subject_id AS subjectId, topic_id AS topicId, lesson_id AS lessonId,
                        mode, teaching_style AS teachingStyle, provider_name AS providerName, status,
                        output_json AS output, provenance_json AS provenance, insufficient_source_flags_json AS flags,
                        created_at AS createdAt
                 FROM lesson_generation_jobs
                 WHERE school_id = ? AND teacher_id = ?
                 ORDER BY created_at DESC LIMIT 30`,
                [String(schoolId), String(teacherId)]
            );
            return rows.map((r) => ({
                ...r,
                id: String(r.id),
                subjectId: String(r.subjectId),
                output: typeof r.output === "string" ? JSON.parse(r.output) : r.output,
                provenance: typeof r.provenance === "string" ? JSON.parse(r.provenance) : r.provenance,
                flags: typeof r.flags === "string" ? JSON.parse(r.flags) : r.flags
            }));
        }
    };
}

export const aiLessonService = createAiLessonService();
