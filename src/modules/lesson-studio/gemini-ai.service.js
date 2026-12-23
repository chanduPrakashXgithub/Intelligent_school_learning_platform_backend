import { GoogleGenAI } from "@google/genai";
import { z } from "zod";

import { env } from "../../config/env.js";
import { executeMutation, executeQuery } from "../../core/database/query.js";
import { AppError } from "../../core/errors/app-error.js";

export const GEMINI_TEACHING_STYLES = Object.freeze([
    "SIMPLE_EXPLANATION",
    "DETAILED_EXPLANATION",
    "STEP_BY_STEP",
    "EXAMPLE_DRIVEN",
    "STORY_BASED",
    "CONCEPTUAL",
    "VISUAL_LEARNING",
    "ACTIVITY_BASED",
    "QUESTION_AND_ANSWER",
    "EXAM_PREPARATION",
    "REVISION_FOCUSED"
]);

export const SECTION_AI_ACTIONS = Object.freeze([
    "SECTION_GENERATE",
    "SECTION_REGENERATE",
    "SIMPLIFY",
    "EXPAND",
    "MORE_EXAMPLES",
    "PRACTICE_QUESTIONS",
    "QUIZ",
    "REVISION_NOTES",
    "IMPROVE",
    "TRANSLATE",
    "ACTIVITIES"
]);

export const ALLOWED_SECTION_TYPES = [
    "INTRODUCTION",
    "OBJECTIVES",
    "PREREQUISITES",
    "KEY_CONCEPTS",
    "EXPLANATION",
    "STEP_BY_STEP",
    "EXAMPLES",
    "REAL_WORLD_APPLICATIONS",
    "DEFINITIONS",
    "TABLE_FORMULA",
    "DIAGRAM",
    "CLASSROOM_ACTIVITY",
    "INTERACTIVE_QUESTIONS",
    "PRACTICE",
    "MCQ",
    "SHORT_ANSWER",
    "LONG_ANSWER",
    "SUMMARY",
    "HOMEWORK",
    "ASSESSMENT",
    "TEACHING_NOTES"
];

function stripDangerousHtml(text) {
    return String(text ?? "")
        .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
        .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, "")
        .replace(/on\w+\s*=\s*["'][^"']*["']/gi, "")
        .replace(/<\/?(iframe|object|embed|form|input|svg|script|style)[^>]*>/gi, "")
        .trim();
}

function estimateCostUsd(inputTokens = 0, outputTokens = 0) {
    // Approximate conservative estimate for Flash-class models ($0.10/1M in, $0.40/1M out)
    const cost = (Number(inputTokens) / 1_000_000) * 0.10 + (Number(outputTokens) / 1_000_000) * 0.40;
    return Number(cost.toFixed(6));
}

// Strict Zod schemas validating EVERY Gemini JSON response before touching the DB or UI
const generatedSectionZod = z.object({
    sectionType: z.string().min(2).max(50),
    title: z.string().min(1).max(255),
    contentText: z.string().min(1).max(20000),
    origin: z.enum(["SOURCE_DERIVED", "AI_GENERATED"]).default("AI_GENERATED"),
    sourceLocator: z.string().max(120).nullable().optional()
});

const completeLessonResponseZod = z.object({
    lessonTitle: z.string().min(2).max(255),
    summaryLine: z.string().max(500).optional().default(""),
    insufficientSource: z.boolean().optional().default(false),
    missingInfoNotes: z.array(z.string().max(300)).optional().default([]),
    sections: z.array(generatedSectionZod).min(1).max(24)
});

const singleSectionResponseZod = z.object({
    sectionType: z.string().min(2).max(50),
    title: z.string().min(1).max(255),
    contentText: z.string().min(1).max(20000),
    origin: z.enum(["SOURCE_DERIVED", "AI_GENERATED"]).optional().default("AI_GENERATED"),
    sourceLocator: z.string().max(120).nullable().optional(),
    insufficientSource: z.boolean().optional().default(false),
    note: z.string().max(400).optional().default("")
});

const studentAssistResponseZod = z.object({
    title: z.string().min(1).max(200),
    explanation: z.string().min(1).max(12000),
    keyPoints: z.array(z.string().max(400)).max(10).optional().default([]),
    practiceQuestions: z.array(z.object({
        question: z.string().min(1).max(600),
        hint: z.string().max(400).optional().default("")
    })).max(8).optional().default([])
});

const COMPLETE_LESSON_JSON_SCHEMA = {
    type: "object",
    required: ["lessonTitle", "sections", "insufficientSource", "missingInfoNotes"],
    properties: {
        lessonTitle: { type: "string" },
        summaryLine: { type: "string" },
        insufficientSource: { type: "boolean" },
        missingInfoNotes: { type: "array", items: { type: "string" } },
        sections: {
            type: "array",
            items: {
                type: "object",
                required: ["sectionType", "title", "contentText", "origin"],
                properties: {
                    sectionType: { type: "string" },
                    title: { type: "string" },
                    contentText: { type: "string" },
                    origin: { type: "string", enum: ["SOURCE_DERIVED", "AI_GENERATED"] },
                    sourceLocator: { type: ["string", "null"] }
                }
            }
        }
    }
};

const SINGLE_SECTION_JSON_SCHEMA = {
    type: "object",
    required: ["sectionType", "title", "contentText", "origin"],
    properties: {
        sectionType: { type: "string" },
        title: { type: "string" },
        contentText: { type: "string" },
        origin: { type: "string", enum: ["SOURCE_DERIVED", "AI_GENERATED"] },
        sourceLocator: { type: ["string", "null"] },
        insufficientSource: { type: "boolean" },
        note: { type: "string" }
    }
};

const STUDENT_ASSIST_JSON_SCHEMA = {
    type: "object",
    required: ["title", "explanation", "keyPoints", "practiceQuestions"],
    properties: {
        title: { type: "string" },
        explanation: { type: "string" },
        keyPoints: { type: "array", items: { type: "string" } },
        practiceQuestions: {
            type: "array",
            items: {
                type: "object",
                required: ["question"],
                properties: {
                    question: { type: "string" },
                    hint: { type: "string" }
                }
            }
        }
    }
};

function sanitizeJsonText(raw) {
    const trimmed = String(raw || "").trim();
    const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    return fenced ? fenced[1].trim() : trimmed;
}

function classifyGeminiError(err) {
    const msg = String(err?.message || "");
    const status = Number(err?.status || err?.statusCode || 0);
    if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(msg)) {
        return {
            httpStatus: 429,
            code: "AI_QUOTA_EXCEEDED",
            logStatus: "QUOTA_EXCEEDED",
            category: "QUOTA_EXCEEDED",
            message: "Gemini API quota or rate limit exceeded. Please wait a moment and try again."
        };
    }
    if (err?.name === "AbortError" || /timeout|timed out|DEADLINE_EXCEEDED/i.test(msg)) {
        return {
            httpStatus: 504,
            code: "AI_TIMEOUT",
            logStatus: "TIMEOUT",
            category: "TIMEOUT",
            message: "Gemini API request timed out. Your existing lesson content was preserved."
        };
    }
    if (status === 401 || status === 403 || /API_KEY_INVALID|permission/i.test(msg)) {
        return {
            httpStatus: 503,
            code: "AI_AUTH_ERROR",
            logStatus: "CONFIG_ERROR",
            category: "INVALID_API_KEY",
            message: "Gemini API authentication failed. Please verify backend GEMINI_API_KEY configuration."
        };
    }
    if (/SAFETY|blocked|refus/i.test(msg)) {
        return {
            httpStatus: 422,
            code: "AI_REFUSED",
            logStatus: "FAILED",
            category: "SAFETY_REFUSAL",
            message: "Gemini could not fulfill this request due to content safety policies."
        };
    }
    if (status === 404 || /not found|unsupported model/i.test(msg)) {
        return {
            httpStatus: 503,
            code: "AI_INVALID_MODEL",
            logStatus: "CONFIG_ERROR",
            category: "INVALID_MODEL",
            message: "Configured GEMINI_MODEL is invalid or unavailable. Update backend GEMINI_MODEL."
        };
    }
    return {
        httpStatus: 502,
        code: "AI_PROVIDER_ERROR",
        logStatus: "FAILED",
        category: "PROVIDER_ERROR",
        message: "Gemini AI service failed to generate content. Your existing lesson was preserved."
    };
}

export function createGeminiAiService({
    config = env,
    query = executeQuery,
    mutate = executeMutation,
    clientFactory = null
} = {}) {
    const getApiKey = () => String(config.GEMINI_API_KEY || "").trim();
    const getModel = () => String(config.GEMINI_MODEL || "").trim();
    const getTimeoutMs = () => Number(config.AI_REQUEST_TIMEOUT_MS || 60000);
    const getTeacherLimit = () => Number(config.AI_TEACHER_HOURLY_LIMIT || 30);
    const getStudentLimit = () => Number(config.AI_STUDENT_HOURLY_LIMIT || 20);

    const assertConfigured = () => {
        const apiKey = getApiKey();
        const model = getModel();
        if (!apiKey) {
            throw new AppError(
                "Google Gemini API key is not configured on the backend (GEMINI_API_KEY).",
                503,
                "AI_NOT_CONFIGURED"
            );
        }
        if (!model) {
            throw new AppError(
                "Google Gemini model is not configured on the backend (GEMINI_MODEL).",
                503,
                "AI_INVALID_MODEL"
            );
        }
        return { apiKey, model };
    };

    const getClient = (apiKey) => {
        if (typeof clientFactory === "function") {
            return clientFactory(apiKey);
        }
        return new GoogleGenAI({ apiKey });
    };

    const logUsage = async ({
        schoolId,
        userId,
        userRole,
        operationType,
        modelName,
        subjectId = null,
        lessonId = null,
        topicId = null,
        usage = null,
        durationMs = 0,
        status = "SUCCESS",
        errorCategory = null
    }) => {
        try {
            const inTok = Number(usage?.total_input_tokens ?? usage?.initial_input_tokens ?? 0);
            const outTok = Number(usage?.total_output_tokens ?? 0);
            const thoughtTok = Number(usage?.total_thought_tokens ?? 0);
            const totalTok = Number(usage?.total_tokens ?? inTok + outTok + thoughtTok);
            await mutate(
                `INSERT INTO ai_usage_logs (
                    school_id, user_id, user_role, operation_type, provider_name, model_name,
                    subject_id, lesson_id, topic_id, input_tokens, output_tokens, thought_tokens,
                    total_tokens, estimated_cost_usd, duration_ms, status, error_category
                ) VALUES (?, ?, ?, ?, 'GEMINI', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    String(schoolId), String(userId), userRole, operationType, String(modelName || "unconfigured"),
                    subjectId ? String(subjectId) : null,
                    lessonId ? String(lessonId) : null,
                    topicId ? String(topicId) : null,
                    inTok, outTok, thoughtTok, totalTok,
                    estimateCostUsd(inTok, outTok),
                    Math.max(0, Math.round(durationMs)),
                    status,
                    errorCategory
                ]
            );
        } catch {
            // Usage logging must never break API responses
        }
    };

    const checkHourlyQuota = async ({ schoolId, userId, userRole }) => {
        const limit = userRole === "STUDENT" ? getStudentLimit() : getTeacherLimit();
        try {
            const rows = await query(
                `SELECT COUNT(*) AS cnt FROM ai_usage_logs
                 WHERE school_id = ? AND user_id = ?
                   AND status IN ('SUCCESS', 'TIMEOUT', 'FAILED')
                   AND created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 HOUR)`,
                [String(schoolId), String(userId)]
            );
            const used = Number(rows[0]?.cnt ?? 0);
            if (used >= limit) {
                throw new AppError(
                    `Hourly AI generation limit reached (${used}/${limit}). Please try again later.`,
                    429,
                    "AI_RATE_LIMIT_EXCEEDED"
                );
            }
            return { used, limit, remaining: Math.max(0, limit - used) };
        } catch (err) {
            if (err instanceof AppError) throw err;
            return { used: 0, limit, remaining: limit };
        }
    };

    const invokeStructured = async ({
        systemInstruction,
        userPrompt,
        jsonSchema,
        zodSchema,
        schoolId,
        userId,
        userRole,
        operationType,
        subjectId = null,
        lessonId = null,
        topicId = null
    }) => {
        const startMs = Date.now();
        let apiKey;
        let model;
        try {
            ({ apiKey, model } = assertConfigured());
        } catch (cfgErr) {
            await logUsage({
                schoolId, userId, userRole, operationType, modelName: getModel() || "unconfigured",
                subjectId, lessonId, topicId, durationMs: Date.now() - startMs,
                status: "CONFIG_ERROR", errorCategory: cfgErr.code
            });
            throw cfgErr;
        }

        await checkHourlyQuota({ schoolId, userId, userRole });

        const client = getClient(apiKey);
        let timer = null;
        let response;
        try {
            const timeoutPromise = new Promise((_, reject) => {
                timer = setTimeout(() => {
                    const e = new Error("Gemini API timeout");
                    e.name = "AbortError";
                    reject(e);
                }, getTimeoutMs());
            });

            response = await Promise.race([
                client.interactions.create({
                    model,
                    system_instruction: systemInstruction,
                    input: userPrompt,
                    store: false,
                    response_format: {
                        type: "text",
                        mime_type: "application/json",
                        schema: jsonSchema
                    }
                }),
                timeoutPromise
            ]);
        } catch (err) {
            const info = classifyGeminiError(err);
            await logUsage({
                schoolId, userId, userRole, operationType, modelName: model,
                subjectId, lessonId, topicId, durationMs: Date.now() - startMs,
                status: info.logStatus, errorCategory: info.category
            });
            throw new AppError(info.message, info.httpStatus, info.code);
        } finally {
            if (timer) clearTimeout(timer);
        }

        if (response?.status === "failed" || response?.status === "cancelled") {
            await logUsage({
                schoolId, userId, userRole, operationType, modelName: model,
                subjectId, lessonId, topicId, usage: response?.usage,
                durationMs: Date.now() - startMs, status: "FAILED", errorCategory: "MODEL_FAILED"
            });
            throw new AppError("Gemini failed to complete generation.", 502, "AI_PROVIDER_ERROR");
        }

        const rawText = response?.output_text;
        if (!rawText || typeof rawText !== "string" || !rawText.trim()) {
            await logUsage({
                schoolId, userId, userRole, operationType, modelName: model,
                subjectId, lessonId, topicId, usage: response?.usage,
                durationMs: Date.now() - startMs, status: "FAILED", errorCategory: "EMPTY_RESPONSE"
            });
            throw new AppError("Gemini returned an empty response.", 502, "AI_INVALID_OUTPUT");
        }

        let parsedJson;
        try {
            parsedJson = JSON.parse(sanitizeJsonText(rawText));
        } catch {
            await logUsage({
                schoolId, userId, userRole, operationType, modelName: model,
                subjectId, lessonId, topicId, usage: response?.usage,
                durationMs: Date.now() - startMs, status: "FAILED", errorCategory: "INVALID_JSON"
            });
            throw new AppError(
                "Gemini returned malformed JSON output. Your existing content was preserved.",
                502,
                "AI_INVALID_OUTPUT"
            );
        }

        const validated = zodSchema.safeParse(parsedJson);
        if (!validated.success) {
            await logUsage({
                schoolId, userId, userRole, operationType, modelName: model,
                subjectId, lessonId, topicId, usage: response?.usage,
                durationMs: Date.now() - startMs, status: "FAILED", errorCategory: "SCHEMA_VALIDATION_FAILED"
            });
            throw new AppError(
                "Gemini output did not match the required lesson schema.",
                502,
                "AI_INVALID_OUTPUT"
            );
        }

        await logUsage({
            schoolId, userId, userRole, operationType, modelName: model,
            subjectId, lessonId, topicId, usage: response?.usage,
            durationMs: Date.now() - startMs, status: "SUCCESS"
        });

        return {
            data: validated.data,
            model,
            usage: {
                inputTokens: Number(response?.usage?.total_input_tokens ?? response?.usage?.initial_input_tokens ?? 0),
                outputTokens: Number(response?.usage?.total_output_tokens ?? 0),
                totalTokens: Number(response?.usage?.total_tokens ?? 0)
            }
        };
    };

    const formatSourceBlock = (chunks = []) => {
        if (!chunks.length) {
            return "NO OFFICIAL SCHOOL SOURCE MATERIAL PROVIDED. Generate general educational content and clearly mark origin as AI_GENERATED.";
        }
        return chunks.map((c, idx) =>
            `[SOURCE #${idx + 1} | Resource ID: ${c.resourceId} | Title: ${c.resourceTitle} | v${c.versionNumber} | Locator: ${c.sourceLocator || "N/A"}]\n` +
            `${String(c.contentText || "").slice(0, 3500)}`
        ).join("\n\n---\n\n");
    };

    return {
        isConfigured() {
            return Boolean(getApiKey() && getModel());
        },

        async getStatus({ schoolId, userId, userRole = "TEACHER" } = {}) {
            const configured = Boolean(getApiKey() && getModel());
            const limit = userRole === "STUDENT" ? getStudentLimit() : getTeacherLimit();
            let used = 0;
            if (schoolId && userId) {
                try {
                    const rows = await query(
                        `SELECT COUNT(*) AS cnt FROM ai_usage_logs
                         WHERE school_id = ? AND user_id = ?
                           AND status IN ('SUCCESS', 'TIMEOUT', 'FAILED')
                           AND created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 HOUR)`,
                        [String(schoolId), String(userId)]
                    );
                    used = Number(rows[0]?.cnt ?? 0);
                } catch { used = 0; }
            }
            return {
                provider: "GEMINI",
                configured,
                hasApiKey: Boolean(getApiKey()),
                model: getModel() || null,
                hourlyLimit: limit,
                hourlyUsed: used,
                hourlyRemaining: Math.max(0, limit - used),
                teachingStyles: GEMINI_TEACHING_STYLES,
                sectionActions: SECTION_AI_ACTIONS
            };
        },

        async generateCompleteLesson({
            schoolId,
            teacherId,
            subjectId,
            lessonId = null,
            topicId = null,
            className,
            subjectName,
            chapterTitle = "",
            topicTitle = "",
            lessonTitle = "",
            learningObjectives = "",
            knowledgeLevel = "Grade appropriate",
            durationMinutes = 45,
            explanationDepth = "STANDARD",
            teachingStyle = "STEP_BY_STEP",
            difficulty = "INTERMEDIATE",
            language = "English",
            additionalInstructions = "",
            sourceChunks = []
        }) {
            const hasSources = sourceChunks.length > 0;
            const systemInstruction = [
                "You are an expert K-12 curriculum designer creating structured, accurate, safe, editable lesson content.",
                "Output strictly valid JSON matching the requested schema. Do NOT output raw HTML, <script> tags, or markdown fences.",
                hasSources
                    ? "GROUNDING RULE: Use the provided APPROVED SCHOOL SOURCES as the factual curriculum basis. Do NOT invent textbook page numbers or claim a fact comes from a source when it does not. Mark sections strictly grounded in source text as origin='SOURCE_DERIVED' with the exact sourceLocator; mark additional AI examples/activities as origin='AI_GENERATED'. If sources lack enough detail, set insufficientSource=true and list gaps in missingInfoNotes."
                    : "No official school source was selected. Create high-quality general educational material, mark every section origin='AI_GENERATED', and never cite fake page numbers."
            ].join(" ");

            const userPrompt = [
                `Create a complete, relevant, non-repetitive structured lesson in ${language}.`,
                `Class/Grade: ${className}`,
                `Subject: ${subjectName}`,
                chapterTitle ? `Chapter: ${chapterTitle}` : "",
                topicTitle ? `Topic: ${topicTitle}` : "",
                lessonTitle ? `Requested Title: ${lessonTitle}` : "",
                learningObjectives ? `Learning Objectives: ${learningObjectives}` : "",
                `Student Knowledge Level: ${knowledgeLevel}`,
                `Lesson Duration: ${durationMinutes} minutes`,
                `Explanation Depth: ${explanationDepth}`,
                `Difficulty: ${difficulty}`,
                `Teaching Style: ${teachingStyle.replaceAll("_", " ")}`,
                additionalInstructions ? `Additional Teacher Instructions: ${additionalInstructions}` : "",
                "",
                "Include relevant sections from: INTRODUCTION, OBJECTIVES, PREREQUISITES, KEY_CONCEPTS, EXPLANATION, STEP_BY_STEP, EXAMPLES, REAL_WORLD_APPLICATIONS, DEFINITIONS, TABLE_FORMULA (only if applicable), DIAGRAM (visual suggestion), CLASSROOM_ACTIVITY, INTERACTIVE_QUESTIONS, PRACTICE, MCQ, SHORT_ANSWER, LONG_ANSWER, SUMMARY, HOMEWORK, ASSESSMENT, TEACHING_NOTES.",
                "Generate concise, high-value, age-appropriate sections (typically 8 to 14 sections).",
                "",
                "=== APPROVED SOURCE CONTENT ===",
                formatSourceBlock(sourceChunks)
            ].filter(Boolean).join("\n");

            const result = await invokeStructured({
                systemInstruction,
                userPrompt,
                jsonSchema: COMPLETE_LESSON_JSON_SCHEMA,
                zodSchema: completeLessonResponseZod,
                schoolId,
                userId: teacherId,
                userRole: "TEACHER",
                operationType: "COMPLETE_LESSON",
                subjectId,
                lessonId,
                topicId
            });

            return {
                ...result.data,
                sections: result.data.sections.map((s) => ({
                    ...s,
                    title: stripDangerousHtml(s.title),
                    contentText: stripDangerousHtml(s.contentText),
                    origin: hasSources ? s.origin : "AI_GENERATED"
                })),
                unverifiedGeneral: !hasSources,
                model: result.model,
                usage: result.usage
            };
        },

        async runSectionAction({
            schoolId,
            teacherId,
            subjectId,
            lessonId,
            topicId = null,
            action,
            className,
            subjectName,
            lessonTitle,
            teachingStyle = "STEP_BY_STEP",
            language = "English",
            targetSection = null,
            customInstructions = "",
            sourceChunks = []
        }) {
            const hasSources = sourceChunks.length > 0;
            const actionPrompts = {
                SECTION_GENERATE: "Generate a thorough, engaging new lesson section for the specified topic/title.",
                SECTION_REGENERATE: "Rewrite and improve this section with a fresh approach matching the teaching style.",
                SIMPLIFY: "Rewrite this section in much simpler, plain, easy-to-understand language suitable for beginners.",
                EXPAND: "Expand this section with deeper conceptual clarity, nuances, and worked walkthrough details.",
                MORE_EXAMPLES: "Create rich real-world and step-by-step worked examples illustrating this section.",
                PRACTICE_QUESTIONS: "Generate graded practice exercises with concise answer keys.",
                QUIZ: "Generate 5 multiple-choice questions (with options A–D, correct answer, and brief explanation).",
                REVISION_NOTES: "Condense into crisp bullet-point revision notes, key terms, and quick memory cues.",
                IMPROVE: "Polish clarity, structure, accuracy, and pedagogical flow without changing factual meaning.",
                TRANSLATE: `Translate this section naturally and accurately into ${language}, preserving formulas and terms.`,
                ACTIVITIES: "Design 2 engaging classroom or pair activities with timing, steps, and expected outcome."
            };

            const systemInstruction = [
                "You are an expert K-12 lesson editor. Return ONLY a single valid JSON object matching the schema.",
                "Never output raw HTML or <script> tags. Do not invent fake page numbers.",
                hasSources
                    ? "Keep facts grounded in the provided approved source excerpts; mark origin='SOURCE_DERIVED' only when supported by the source."
                    : "Mark origin='AI_GENERATED'."
            ].join(" ");

            const userPrompt = [
                `Task: ${actionPrompts[action] || actionPrompts.IMPROVE}`,
                `Class: ${className} | Subject: ${subjectName} | Lesson: ${lessonTitle}`,
                `Teaching Style: ${teachingStyle.replaceAll("_", " ")} | Language: ${language}`,
                targetSection ? `Current Section Type: ${targetSection.sectionType}\nCurrent Title: ${targetSection.title}\nCurrent Content:\n${String(targetSection.contentText || "").slice(0, 6000)}` : "",
                customInstructions ? `Teacher Instructions: ${customInstructions}` : "",
                hasSources ? `\n=== APPROVED SOURCES ===\n${formatSourceBlock(sourceChunks)}` : ""
            ].filter(Boolean).join("\n\n");

            const result = await invokeStructured({
                systemInstruction,
                userPrompt,
                jsonSchema: SINGLE_SECTION_JSON_SCHEMA,
                zodSchema: singleSectionResponseZod,
                schoolId,
                userId: teacherId,
                userRole: "TEACHER",
                operationType: action,
                subjectId,
                lessonId,
                topicId
            });

            return {
                ...result.data,
                title: stripDangerousHtml(result.data.title),
                contentText: stripDangerousHtml(result.data.contentText),
                origin: hasSources ? result.data.origin : "AI_GENERATED",
                unverifiedGeneral: !hasSources,
                model: result.model,
                usage: result.usage
            };
        },

        async studentAssist({
            schoolId,
            studentId,
            subjectId,
            lessonId,
            lessonTitle,
            lessonText,
            action,
            question = ""
        }) {
            const actionInstruction = {
                EXPLAIN_SIMPLER: "Explain the published lesson content below in simple, encouraging, student-friendly language with an easy analogy.",
                SUMMARIZE: "Summarize the published lesson below into clear study takeaways.",
                PRACTICE_QUESTIONS: "Generate 3 to 5 age-appropriate practice questions with short hints strictly based on the published lesson below."
            }[action] || "Explain the published lesson simply.";

            const systemInstruction = "You are a helpful school tutor. Answer strictly based on the provided published lesson content. Never reveal hidden answers, private teacher notes, or unrelated content. Return valid JSON matching the schema without HTML/scripts.";
            const userPrompt = [
                `Task: ${actionInstruction}`,
                `Lesson Title: ${lessonTitle}`,
                question ? `Student Question: ${question}` : "",
                "",
                "=== PUBLISHED LESSON CONTENT ===",
                String(lessonText || "").slice(0, 12000)
            ].filter(Boolean).join("\n");

            const result = await invokeStructured({
                systemInstruction,
                userPrompt,
                jsonSchema: STUDENT_ASSIST_JSON_SCHEMA,
                zodSchema: studentAssistResponseZod,
                schoolId,
                userId: studentId,
                userRole: "STUDENT",
                operationType: `STUDENT_${action}`,
                subjectId,
                lessonId
            });

            return {
                title: stripDangerousHtml(result.data.title),
                explanation: stripDangerousHtml(result.data.explanation),
                keyPoints: result.data.keyPoints.map(stripDangerousHtml),
                practiceQuestions: result.data.practiceQuestions.map((q) => ({
                    question: stripDangerousHtml(q.question),
                    hint: stripDangerousHtml(q.hint || "")
                })),
                model: result.model,
                usage: result.usage
            };
        },

        async getUserUsageSummary({ schoolId, userId }) {
            const rows = await query(
                `SELECT COUNT(*) AS totalRequests,
                        SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS successfulRequests,
                        SUM(CASE WHEN status <> 'SUCCESS' THEN 1 ELSE 0 END) AS failedRequests,
                        COALESCE(SUM(input_tokens), 0) AS totalInputTokens,
                        COALESCE(SUM(output_tokens), 0) AS totalOutputTokens,
                        COALESCE(SUM(total_tokens), 0) AS totalTokens,
                        COALESCE(SUM(estimated_cost_usd), 0) AS estimatedCostUsd
                 FROM ai_usage_logs
                 WHERE school_id = ? AND user_id = ?`,
                [String(schoolId), String(userId)]
            );
            const r = rows[0] || {};
            return {
                totalRequests: Number(r.totalRequests ?? 0),
                successfulRequests: Number(r.successfulRequests ?? 0),
                failedRequests: Number(r.failedRequests ?? 0),
                totalInputTokens: Number(r.totalInputTokens ?? 0),
                totalOutputTokens: Number(r.totalOutputTokens ?? 0),
                totalTokens: Number(r.totalTokens ?? 0),
                estimatedCostUsd: Number(Number(r.estimatedCostUsd ?? 0).toFixed(6))
            };
        }
    };
}

export const geminiAiService = createGeminiAiService();
