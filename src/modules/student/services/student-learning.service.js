import crypto from "node:crypto";
import { withTransaction } from "../../../core/database/transaction.js";
import { buildPaginationMeta } from "../../../core/utils/date-timezone.js";
import { ConflictError } from "../../../core/errors/conflict.error.js";
import { ForbiddenError } from "../../../core/errors/forbidden.error.js";
import { executeQuery } from "../../../core/database/query.js";
import { NotFoundError } from "../../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../../core/errors/unprocessable-entity.error.js";
import { studentContextService } from "./student-context.service.js";
import { studioRepository } from "../../teacher/repositories/teaching-studio.repository.js";
import { mediaService } from "../../media/media.service.js";
import { studentLearningRepository } from "../repositories/student-learning.repository.js";
import {
    collectStudentVisibleMediaIds,
    sanitizePublishedLessonForStudent
} from "../utils/lesson-sanitizer.js";

function computeRequestHash(payload) {
    return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function resolveEnrollmentsForScope(ctx, learningScope = "CURRENT") {
    const current = ctx.activeEnrollment
        ? [{ ...ctx.activeEnrollment, learningScope: "CURRENT" }]
        : [];
    const revision = (ctx.previousEnrollments || []).map((e) => ({ ...e, learningScope: "REVISION" }));

    if (learningScope === "CURRENT") return current;
    if (learningScope === "REVISION") return revision;
    if (learningScope === "UNLOCKED") return [];
    return [...current, ...revision];
}

function classifyLessonScope(ctx, lessonMeta) {
    if (
        ctx.activeEnrollment &&
        String(lessonMeta.classId) === String(ctx.activeEnrollment.classId) &&
        String(lessonMeta.academicYearId) === String(ctx.activeEnrollment.academicYearId)
    ) {
        return "CURRENT";
    }
    const isRevision = (ctx.previousEnrollments || []).some(
        (e) =>
            String(e.classId) === String(lessonMeta.classId) &&
            String(e.academicYearId) === String(lessonMeta.academicYearId)
    );
    return isRevision ? "REVISION" : null;
}

function computeCompletionPercentage(progress, totalStagesCount) {
    if (!progress) return 0;
    if (progress.progressState === "COMPLETED") return 100;
    const completedCount = (progress.completedStageIds || []).length;
    if (totalStagesCount > 0) {
        return Math.min(100, Math.round((completedCount / totalStagesCount) * 100));
    }
    return 0;
}

export const createStudentLearningService = ({
    contextService = studentContextService,
    repository = studentLearningRepository,
    studioRepo = studioRepository,
    media = mediaService
} = {}) => {
    const assertStudentLessonAccess = async ({ schoolId, studentId, lessonId }) => {
        const ctx = await contextService.getStudentContext({ schoolId, studentId });
        const lessonMeta = await repository.findLessonMetaInSchool(schoolId, lessonId);
        if (!lessonMeta || lessonMeta.status !== "ACTIVE" || !lessonMeta.currentPublishedVersionId) {
            throw new NotFoundError("Published lesson not found");
        }

        const matchedScope = classifyLessonScope(ctx, lessonMeta);
        if (!matchedScope) {
            throw new ForbiddenError("You do not have access to this lesson", "LESSON_ACCESS_DENIED");
        }

        const matchedEnrollment = matchedScope === "CURRENT"
            ? ctx.activeEnrollment
            : ctx.previousEnrollments.find(
                (e) =>
                    String(e.classId) === String(lessonMeta.classId) &&
                    String(e.academicYearId) === String(lessonMeta.academicYearId)
            );
        const restrictionMap = await repository.listSectionAssignedSubjectIds(schoolId, [matchedEnrollment]);
        const key = `${matchedEnrollment.sectionId}:${matchedEnrollment.academicYearId}`;
        const allowedSubjects = restrictionMap.get(key);
        if (allowedSubjects !== null && (!allowedSubjects || !allowedSubjects.has(String(lessonMeta.subjectId)))) {
            throw new ForbiddenError("This lesson subject is not in your enrolled section scope", "LESSON_ACCESS_DENIED");
        }

        // Strict section-level publication isolation when explicit lesson_publications exist
        const pubRows = await executeQuery(
            `SELECT section_id AS sectionId, status FROM lesson_publications WHERE school_id = ? AND lesson_id = ?`,
            [String(schoolId), String(lessonId)]
        );
        if (pubRows.length > 0) {
            const allowedForSection = pubRows.some(
                (p) => String(p.sectionId) === String(matchedEnrollment.sectionId) && p.status === "PUBLISHED"
            );
            if (!allowedForSection) {
                throw new ForbiddenError("This lesson is not published to your enrolled section", "LESSON_SECTION_ACCESS_DENIED");
            }
        }

        return { ctx, lessonMeta, matchedScope };
    };

    return {
        async listSubjects({ schoolId, studentId, query = {} }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const enrollments = resolveEnrollmentsForScope(ctx, query.learningScope || "CURRENT");
            if (enrollments.length === 0) {
                return {
                    accessStatus: ctx.accessStatus,
                    subjects: []
                };
            }

            const { rows } = await repository.listAccessiblePublishedLessons({
                schoolId,
                studentId,
                enrollments,
                offset: 0,
                limit: 1000
            });

            const subjectMap = new Map();
            for (const l of rows) {
                if (!subjectMap.has(l.subjectId)) {
                    subjectMap.set(l.subjectId, {
                        subjectId: l.subjectId,
                        name: l.subjectName,
                        code: l.subjectCode,
                        publishedLessonCount: 0,
                        completedLessonsCount: 0,
                        inProgressLessonsCount: 0,
                        topicIds: new Set()
                    });
                }
                const entry = subjectMap.get(l.subjectId);
                entry.publishedLessonCount += 1;
                if (l.progressState === "COMPLETED") entry.completedLessonsCount += 1;
                if (l.progressState === "IN_PROGRESS") entry.inProgressLessonsCount += 1;
                if (l.primaryTopicId) entry.topicIds.add(l.primaryTopicId);
            }

            return {
                accessStatus: ctx.accessStatus,
                subjects: [...subjectMap.values()]
                    .map((s) => ({
                        subjectId: s.subjectId,
                        name: s.name,
                        code: s.code,
                        publishedLessonCount: s.publishedLessonCount,
                        topicCount: s.topicIds.size,
                        completedLessonsCount: s.completedLessonsCount,
                        inProgressLessonsCount: s.inProgressLessonsCount
                    }))
                    .sort((a, b) => a.name.localeCompare(b.name))
            };
        },

        async _resolveSubjectCurriculum({ schoolId, studentId, subjectId, query = {} }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const subject = await repository.findSubjectInSchool(schoolId, subjectId);
            if (!subject) {
                throw new NotFoundError("Subject not found");
            }
            const enrollments = resolveEnrollmentsForScope(ctx, query.learningScope || "CURRENT");
            if (enrollments.length === 0) {
                return { accessStatus: ctx.accessStatus, subject, chapters: [], topics: [] };
            }

            const restrictionMap = await repository.listSectionAssignedSubjectIds(schoolId, enrollments);
            const hasSubjectAccess = enrollments.some((e) => {
                const allowed = restrictionMap.get(`${e.sectionId}:${e.academicYearId}`);
                return allowed === null || (allowed && allowed.has(String(subjectId)));
            });
            if (!hasSubjectAccess) {
                throw new ForbiddenError("You do not have access to this subject", "SUBJECT_ACCESS_DENIED");
            }

            const [rawChapters, rawTopics, { rows: lessons }] = await Promise.all([
                repository.listSubjectChaptersForScopes(schoolId, subjectId, enrollments),
                repository.listSubjectTopicsForScopes(schoolId, subjectId, enrollments),
                repository.listAccessiblePublishedLessons({
                    schoolId,
                    studentId,
                    enrollments,
                    subjectId,
                    offset: 0,
                    limit: 1000
                })
            ]);

            const topics = rawTopics.map((t) => {
                const topicLessons = lessons.filter((l) => l.primaryTopicId === t.topicId);
                return {
                    ...t,
                    publishedLessonCount: topicLessons.length,
                    completedLessonsCount: topicLessons.filter((l) => l.progressState === "COMPLETED").length
                };
            });

            const topicsByChapter = new Map();
            for (const topic of topics) {
                if (!topicsByChapter.has(topic.chapterId)) {
                    topicsByChapter.set(topic.chapterId, []);
                }
                topicsByChapter.get(topic.chapterId).push(topic);
            }

            const chapters = rawChapters.map((c) => {
                const chapterTopics = topicsByChapter.get(c.chapterId) ?? [];
                return {
                    ...c,
                    topicCount: chapterTopics.length,
                    publishedLessonCount: chapterTopics.reduce((sum, t) => sum + t.publishedLessonCount, 0),
                    completedLessonsCount: chapterTopics.reduce((sum, t) => sum + t.completedLessonsCount, 0),
                    topics: chapterTopics
                };
            });

            return {
                accessStatus: ctx.accessStatus,
                subject,
                chapters,
                topics
            };
        },

        async listSubjectChapters({ schoolId, studentId, subjectId, query = {} }) {
            const { accessStatus, subject, chapters } = await this._resolveSubjectCurriculum({
                schoolId,
                studentId,
                subjectId,
                query
            });
            return { accessStatus, subject, chapters };
        },

        async listSubjectTopics({ schoolId, studentId, subjectId, query = {} }) {
            return this._resolveSubjectCurriculum({ schoolId, studentId, subjectId, query });
        },

        async listLessons({ schoolId, studentId, query = {} }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const scope = query.learningScope || "CURRENT";
            const page = query.page ?? 1;
            const limit = query.limit ?? 20;

            if (scope === "UNLOCKED") {
                return {
                    accessStatus: ctx.accessStatus,
                    lessons: [],
                    pagination: buildPaginationMeta(page, limit, 0)
                };
            }

            const enrollments = resolveEnrollmentsForScope(ctx, scope);
            if (enrollments.length === 0) {
                return {
                    accessStatus: ctx.accessStatus,
                    lessons: [],
                    pagination: buildPaginationMeta(page, limit, 0)
                };
            }

            const offset = (page - 1) * limit;
            const { rows, total } = await repository.listAccessiblePublishedLessons({
                schoolId,
                studentId,
                enrollments,
                subjectId: query.subjectId ?? null,
                topicId: query.topicId ?? null,
                status: query.status ?? "ALL",
                search: query.search ?? null,
                offset,
                limit
            });

            return {
                accessStatus: ctx.accessStatus,
                lessons: rows.map((r) => ({
                    ...r,
                    learningScope: classifyLessonScope(ctx, r) ?? "CURRENT"
                })),
                pagination: buildPaginationMeta(page, limit, total)
            };
        },

        async getLessonDetail({ schoolId, studentId, lessonId }) {
            const { lessonMeta, matchedScope } = await assertStudentLessonAccess({ schoolId, studentId, lessonId });
            const versionTree = await studioRepo.hydrateVersionTree(
                schoolId,
                lessonId,
                lessonMeta.currentPublishedVersionId
            );
            if (!versionTree || versionTree.versionStatus !== "PUBLISHED") {
                throw new NotFoundError("Published lesson version not found");
            }

            const mediaIds = collectStudentVisibleMediaIds(versionTree);
            const signedMediaMap = new Map();
            await Promise.all(
                mediaIds.map(async (mid) => {
                    try {
                        const signed = await media.createSignedDownloadUrl({
                            schoolId,
                            mediaAssetId: mid,
                            expiresInSeconds: 300
                        });
                        signedMediaMap.set(mid, {
                            downloadUrl: signed.url ?? signed.downloadUrl,
                            expiresInSeconds: signed.expiresInSeconds
                        });
                    } catch {
                        // Asset not ready/clean; keep downloadUrl null
                    }
                })
            );

            const sanitized = sanitizePublishedLessonForStudent(versionTree, signedMediaMap);
            const progress = await repository.findProgressRecord(
                schoolId,
                studentId,
                lessonMeta.currentPublishedVersionId
            );
            const totalStages = sanitized.stages.length;

            return {
                lesson: {
                    lessonId: String(lessonMeta.lessonId),
                    publicId: lessonMeta.publicId,
                    publishedVersionId: sanitized.publishedVersionId,
                    versionNumber: sanitized.versionNumber,
                    title: sanitized.title,
                    description: sanitized.description,
                    durationMinutes: sanitized.durationMinutes,
                    publishedAt: sanitized.publishedAt,
                    classId: String(lessonMeta.classId),
                    className: lessonMeta.className,
                    subjectId: String(lessonMeta.subjectId),
                    subjectName: lessonMeta.subjectName,
                    subjectCode: lessonMeta.subjectCode,
                    academicYearId: String(lessonMeta.academicYearId),
                    academicYearName: lessonMeta.academicYearName,
                    learningScope: matchedScope
                },
                objectives: sanitized.objectives,
                topics: sanitized.topics,
                stages: sanitized.stages,
                progress: progress
                    ? {
                        progressId: progress.id,
                        progressState: progress.progressState,
                        completionPercentage: computeCompletionPercentage(progress, totalStages),
                        completedStageIds: progress.completedStageIds,
                        lastStageId: progress.lastStageId,
                        lastBlockId: progress.lastBlockId,
                        lastPosition: progress.lastPosition,
                        startedAt: progress.startedAt,
                        lastActivityAt: progress.lastActivityAt,
                        completedAt: progress.completedAt
                    }
                    : {
                        progressId: null,
                        progressState: "NOT_STARTED",
                        completionPercentage: 0,
                        completedStageIds: [],
                        lastStageId: null,
                        lastBlockId: null,
                        lastPosition: null,
                        startedAt: null,
                        lastActivityAt: null,
                        completedAt: null
                    }
            };
        },

        async recordProgress({ schoolId, studentId, lessonId, payload }) {
            const { lessonMeta } = await assertStudentLessonAccess({ schoolId, studentId, lessonId });
            if (String(payload.publishedVersionId) !== String(lessonMeta.currentPublishedVersionId)) {
                throw new ConflictError(
                    "Progress refers to a stale or unpublished lesson version",
                    { currentPublishedVersionId: String(lessonMeta.currentPublishedVersionId) },
                    "PROGRESS_VERSION_CONFLICT"
                );
            }

            const versionTree = await studioRepo.hydrateVersionTree(
                schoolId,
                lessonId,
                lessonMeta.currentPublishedVersionId
            );
            if (!versionTree || versionTree.versionStatus !== "PUBLISHED") {
                throw new NotFoundError("Published lesson version not found");
            }

            // Validate stageId and blockId belong to this published version and are student-visible
            if (payload.stageId) {
                const stage = versionTree.stages.find((s) => String(s.id) === String(payload.stageId));
                if (!stage) {
                    throw new UnprocessableEntityError(
                        "Target stage does not belong to the published lesson version",
                        "INVALID_PROGRESS_TARGET"
                    );
                }
                if (payload.blockId) {
                    const blk = stage.blocks.find(
                        (b) => String(b.id) === String(payload.blockId) && b.visibility !== "TEACHER"
                    );
                    if (!blk) {
                        throw new UnprocessableEntityError(
                            "Target block does not belong to the specified student-visible stage",
                            "INVALID_PROGRESS_TARGET"
                        );
                    }
                }
            } else if (payload.blockId) {
                const blk = versionTree.stages
                    .flatMap((s) => s.blocks)
                    .find((b) => String(b.id) === String(payload.blockId) && b.visibility !== "TEACHER");
                if (!blk) {
                    throw new UnprocessableEntityError(
                        "Target block does not belong to the published lesson version",
                        "INVALID_PROGRESS_TARGET"
                    );
                }
            }

            const requestHash = computeRequestHash({
                lessonId: String(lessonId),
                publishedVersionId: String(payload.publishedVersionId),
                stageId: payload.stageId ?? null,
                blockId: payload.blockId ?? null,
                position: payload.position ?? null,
                eventType: payload.eventType
            });

            const totalStagesCount = versionTree.stages.length;

            return withTransaction(async (connection) => {
                const existingEvent = await repository.findProgressEventByClientEventId(
                    schoolId,
                    studentId,
                    payload.clientEventId,
                    connection
                );

                if (existingEvent) {
                    if (existingEvent.requestHash !== requestHash) {
                        throw new ConflictError(
                            "clientEventId was already used with a different progress payload",
                            null,
                            "IDEMPOTENCY_CONFLICT"
                        );
                    }
                    const currentProgress = await repository.findProgressRecord(
                        schoolId,
                        studentId,
                        lessonMeta.currentPublishedVersionId,
                        connection
                    );
                    return {
                        progressId: currentProgress.id,
                        lessonId: String(lessonId),
                        publishedVersionId: String(lessonMeta.currentPublishedVersionId),
                        progressState: currentProgress.progressState,
                        completionPercentage: computeCompletionPercentage(currentProgress, totalStagesCount),
                        completedStageIds: currentProgress.completedStageIds,
                        lastStageId: currentProgress.lastStageId,
                        lastBlockId: currentProgress.lastBlockId,
                        lastPosition: currentProgress.lastPosition,
                        startedAt: currentProgress.startedAt,
                        lastActivityAt: currentProgress.lastActivityAt,
                        completedAt: currentProgress.completedAt,
                        idempotentReplay: true
                    };
                }

                const completedStageIds = [];
                if (payload.eventType === "STAGE_COMPLETED" && payload.stageId) {
                    completedStageIds.push(String(payload.stageId));
                } else if (payload.eventType === "COMPLETED") {
                    for (const st of versionTree.stages) {
                        completedStageIds.push(String(st.id));
                    }
                }

                const targetState = payload.eventType === "COMPLETED" ? "COMPLETED" : "IN_PROGRESS";
                const updated = await repository.upsertProgressRecord({
                    schoolId,
                    studentId,
                    lessonId,
                    lessonVersionId: lessonMeta.currentPublishedVersionId,
                    lastStageId: payload.stageId ?? null,
                    lastBlockId: payload.blockId ?? null,
                    progressState: targetState,
                    completedStageIds,
                    lastPosition: payload.position ?? null,
                    markCompleted: targetState === "COMPLETED"
                }, connection);

                await repository.insertProgressEvent({
                    schoolId,
                    studentId,
                    progressId: updated.id,
                    lessonId,
                    lessonVersionId: lessonMeta.currentPublishedVersionId,
                    clientEventId: payload.clientEventId,
                    requestHash,
                    eventType: payload.eventType,
                    stageId: payload.stageId ?? null,
                    blockId: payload.blockId ?? null,
                    position: payload.position ?? null
                }, connection);

                return {
                    progressId: updated.id,
                    lessonId: String(lessonId),
                    publishedVersionId: String(lessonMeta.currentPublishedVersionId),
                    progressState: updated.progressState,
                    completionPercentage: computeCompletionPercentage(updated, totalStagesCount),
                    completedStageIds: updated.completedStageIds,
                    lastStageId: updated.lastStageId,
                    lastBlockId: updated.lastBlockId,
                    lastPosition: updated.lastPosition,
                    startedAt: updated.startedAt,
                    lastActivityAt: updated.lastActivityAt,
                    completedAt: updated.completedAt,
                    idempotentReplay: false
                };
            });
        },

        async getResumeItem({ schoolId, studentId }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const enrollments = resolveEnrollmentsForScope(ctx, "ALL");
            const item = await repository.findMostRecentResumeItem(schoolId, studentId, enrollments);
            return {
                accessStatus: ctx.accessStatus,
                item
            };
        }
    };
};

export const studentLearningService = createStudentLearningService();
