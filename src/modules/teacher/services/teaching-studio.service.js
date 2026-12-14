import crypto from "node:crypto";
import { withTransaction } from "../../../core/database/transaction.js";
import { executeMutation, executeQuery } from "../../../core/database/query.js";
import { studioRepository } from "../repositories/teaching-studio.repository.js";
import { mediaService } from "../../media/media.service.js";
import { teacherTimetableService } from "./teacher-timetable.service.js";
import { activityConfigSchema, animationConfigSchema, safeExternalUrlSchema } from "../validators/teaching-studio.validator.js";
import { buildPaginationMeta, getSchoolDate, localDateTimeToUtcIso, resolveSafeTimezone, toMysqlDatetime3 } from "../../../core/utils/date-timezone.js";
import { executeIdempotent } from "../../../core/utils/idempotency.js";
import { ConflictError } from "../../../core/errors/conflict.error.js";
import { ForbiddenError } from "../../../core/errors/forbidden.error.js";
import { LockedError } from "../../../core/errors/locked.error.js";
import { NotFoundError } from "../../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../../core/errors/unprocessable-entity.error.js";

function sha256(val) {
    return crypto.createHash("sha256").update(String(val)).digest("hex");
}

function containsUnsafeScriptContent(obj) {
    const text = JSON.stringify(obj ?? {});
    return /<\s*script\b|javascript\s*:|\bon(click|load|error|mouseover)\s*=/i.test(text);
}

function collectMediaIdsFromBlock(block) {
    const ids = [...(block.mediaAssetIds || [])];
    if (block.contentData?.mediaAssetId) ids.push(block.contentData.mediaAssetId);
    return [...new Set(ids.filter((id) => /^[1-9]\d*$/.test(String(id))).map(String))];
}

function validateBlockPayloadSafety(block) {
    if (containsUnsafeScriptContent(block.contentData) || containsUnsafeScriptContent(block.displayConfig)) {
        throw new UnprocessableEntityError("Unsafe script markup is not allowed in lesson blocks", "UNSAFE_BLOCK_CONTENT");
    }
    if (block.blockType === "EXTERNAL_LINK" && block.contentData?.url) {
        const parsed = safeExternalUrlSchema.safeParse(block.contentData.url);
        if (!parsed.success) {
            throw new UnprocessableEntityError("External link URL is invalid or targets private network", "UNSAFE_EXTERNAL_URL");
        }
    }
    if (block.blockType === "ANIMATION" && block.contentData?.animation) {
        const res = animationConfigSchema.safeParse(block.contentData.animation);
        if (!res.success) {
            throw new UnprocessableEntityError("Invalid animation configuration", "INVALID_ANIMATION_CONFIG", res.error.issues);
        }
    }
    if ((block.blockType === "INTERACTIVE_ACTIVITY" || block.blockType === "KNOWLEDGE_CHECK") && block.contentData?.activity) {
        const res = activityConfigSchema.safeParse(block.contentData.activity);
        if (!res.success) {
            throw new UnprocessableEntityError("Invalid interactive activity configuration", "INVALID_ACTIVITY_CONFIG", res.error.issues);
        }
    }
}

export const createStudioService = ({
    repository = studioRepository,
    media = mediaService,
    timetable = teacherTimetableService
} = {}) => {
    const assertOwnedLesson = async (schoolId, teacherId, lessonId, connection = null, forUpdate = false) => {
        const lesson = await repository.findLessonInSchool(schoolId, lessonId, connection, forUpdate);
        if (!lesson) {
            throw new NotFoundError("Lesson not found");
        }
        if (String(lesson.createdBy) !== String(teacherId)) {
            throw new ForbiddenError("You do not own this lesson", "FORBIDDEN");
        }
        return lesson;
    };

    const assertEditableDraft = async ({
        schoolId,
        teacherId,
        lessonId,
        expectedRevision = undefined,
        lockToken = null,
        connection
    }) => {
        const lesson = await assertOwnedLesson(schoolId, teacherId, lessonId, connection, true);
        if (!lesson.currentDraftVersionId) {
            throw new ConflictError(
                "Published lesson version is immutable; restore or create a new draft version first",
                null,
                "PUBLISHED_VERSION_IMMUTABLE"
            );
        }
        const draft = await repository.findVersionById(schoolId, lessonId, lesson.currentDraftVersionId, connection, true);
        if (!draft || draft.versionStatus !== "DRAFT") {
            throw new ConflictError("Active version is not editable", null, "VERSION_NOT_DRAFT");
        }

        const lock = await repository.getEditLock(schoolId, draft.id, connection, true);
        const now = Date.now();
        if (lock && new Date(lock.expiresAt).getTime() > now) {
            if (String(lock.lockedBy) !== String(teacherId)) {
                throw new LockedError("Lesson draft is currently locked by another editor", "EDIT_LOCK_HELD", {
                    lockedBy: String(lock.lockedBy),
                    expiresAt: new Date(lock.expiresAt).toISOString()
                });
            }
            if (!lockToken || sha256(lockToken) !== lock.lockTokenHash) {
                throw new LockedError("Active edit lock token is required or stale", "EDIT_LOCK_LOST");
            }
        } else if (lockToken) {
            throw new LockedError("Edit lock has expired or does not exist", "EDIT_LOCK_LOST");
        }

        if (expectedRevision !== undefined && Number(expectedRevision) !== Number(draft.revisionNumber)) {
            throw new ConflictError(
                "Draft revision mismatch — reload latest draft before saving",
                { expectedRevision: Number(expectedRevision), currentRevision: Number(draft.revisionNumber) },
                "REVISION_CONFLICT"
            );
        }

        return { lesson, draft };
    };

    const assertMutablePublishedAllowed = (lesson, version) => {
        if (version && version.versionStatus === "PUBLISHED") {
            throw new ConflictError("Published lesson version is immutable", null, "PUBLISHED_VERSION_IMMUTABLE");
        }
    };

    return {
        async getTeachingContext({ schoolId, teacherId }) {
            return repository.getTeacherContext(schoolId, teacherId);
        },

        async listCurriculumChapters({ schoolId, query }) {
            return repository.listCurriculumChapters(schoolId, query);
        },

        async listCurriculumTopics({ schoolId, query }) {
            return repository.listCurriculumTopics(schoolId, query);
        },

        async getTopicDetail({ schoolId, topicId }) {
            const topic = await repository.getTopicDetail(schoolId, topicId);
            if (!topic) throw new NotFoundError("Curriculum topic not found");
            return topic;
        },

        async searchContentLibrary({ schoolId, teacherId = null, query }) {
            const { total, items } = await repository.searchContentLibrary({ schoolId, teacherId, ...query });
            return {
                items: items.map((i) => ({ ...i, contentItemId: String(i.contentItemId), subjectId: String(i.subjectId), topicId: i.topicId ? String(i.topicId) : null, currentPublishedVersionId: String(i.currentPublishedVersionId) })),
                pagination: buildPaginationMeta(query.page, query.limit, total)
            };
        },

        async getContentLibraryVersion({ schoolId, teacherId = null, contentItemId, versionId }) {
            const ver = await repository.getContentLibraryVersion(schoolId, contentItemId, versionId);
            if (!ver || ver.approvalStatus !== "APPROVED" || ver.versionStatus !== "PUBLISHED") {
                throw new NotFoundError("Published content item version not found");
            }
            if (ver.visibility === "PRIVATE" && String(ver.ownerTeacherId) !== String(teacherId || "")) {
                throw new ForbiddenError("You do not have access to this private content item", "RESOURCE_ACCESS_DENIED");
            }
            return {
                ...ver,
                versionId: String(ver.versionId),
                contentItemId: String(ver.contentItemId),
                mediaAssetId: ver.mediaAssetId ? String(ver.mediaAssetId) : null
            };
        },

        async listLessons({ schoolId, teacherId, query }) {
            const { total, rows } = await repository.listLessons({ schoolId, teacherId, ...query });
            return {
                lessons: rows.map((r) => ({
                    lessonId: String(r.lessonId),
                    publicId: r.publicId,
                    title: r.title,
                    description: r.description ?? null,
                    status: r.status,
                    classId: String(r.classId),
                    className: r.className,
                    subjectId: String(r.subjectId),
                    subjectName: r.subjectName,
                    primaryTopicId: r.primaryTopicId ? String(r.primaryTopicId) : null,
                    currentDraftVersionId: r.currentDraftVersionId ? String(r.currentDraftVersionId) : null,
                    currentPublishedVersionId: r.currentPublishedVersionId ? String(r.currentPublishedVersionId) : null,
                    draftRevision: r.draftRevision ? Number(r.draftRevision) : null,
                    publishedVersionNumber: r.publishedVersionNumber ? Number(r.publishedVersionNumber) : null,
                    updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null
                })),
                pagination: buildPaginationMeta(query.page, query.limit, total)
            };
        },

        async createLesson({ schoolId, teacherId, payload, idempotencyKey = null }) {
            return withTransaction(async (connection) => {
                const op = await executeIdempotent({
                    schoolId,
                    userId: teacherId,
                    endpointKey: "POST:/teacher/lessons",
                    idempotencyKey,
                    requestPayload: payload,
                    connection,
                    handler: async () => {
                        const validScope = await repository.verifyLessonScopeEntities(schoolId, payload, connection);
                        if (!validScope) {
                            throw new NotFoundError("Invalid class, subject, academic year, or topic for school");
                        }

                        const lesson = await repository.createLessonIdentity({
                            schoolId,
                            academicYearId: payload.academicYearId,
                            createdBy: teacherId,
                            classId: payload.classId,
                            subjectId: payload.subjectId,
                            primaryTopicId: payload.primaryTopicId ?? null,
                            title: payload.title,
                            description: payload.description ?? null
                        }, connection);

                        const version = await repository.createLessonVersion({
                            schoolId,
                            lessonId: lesson.id,
                            versionNumber: 1,
                            revisionNumber: 1,
                            versionStatus: "DRAFT",
                            titleSnapshot: payload.title,
                            descriptionSnapshot: payload.description ?? null,
                            durationMinutes: payload.durationMinutes,
                            createdBy: teacherId
                        }, connection);

                        await repository.updateLessonPointers({
                            schoolId,
                            lessonId: lesson.id,
                            currentDraftVersionId: version.id,
                            currentPublishedVersionId: null
                        }, connection);

                        await repository.seedDefaultStages({ schoolId, lessonVersionId: version.id }, connection);

                        for (let i = 0; i < (payload.objectives || []).length; i += 1) {
                            const obj = payload.objectives[i];
                            if (obj.curriculumObjectiveId) {
                                const objCheck = await executeQuery(
                                    `SELECT id FROM learning_objectives WHERE school_id = ? AND id = ? LIMIT 1`,
                                    [String(schoolId), String(obj.curriculumObjectiveId)],
                                    connection
                                );
                                if (objCheck.length === 0) {
                                    throw new NotFoundError(`Curriculum objective ${obj.curriculumObjectiveId} not found in school`);
                                }
                            }
                            await executeMutation(
                                `INSERT INTO lesson_objectives (school_id, lesson_version_id, curriculum_objective_id, objective_text_snapshot, source_type, sort_order)
                                 VALUES (?, ?, ?, ?, ?, ?)`,
                                [String(schoolId), version.id, obj.curriculumObjectiveId || null, obj.text, obj.curriculumObjectiveId ? "CURRICULUM" : "CUSTOM", i + 1],
                                connection
                            );
                        }

                        const allTopics = new Set((payload.topicIds || []).map(String));
                        if (payload.primaryTopicId) allTopics.add(String(payload.primaryTopicId));
                        for (const tid of allTopics) {
                            const topCheck = await executeQuery(
                                `SELECT id FROM curriculum_topics WHERE school_id = ? AND id = ? LIMIT 1`,
                                [String(schoolId), tid],
                                connection
                            );
                            if (topCheck.length === 0) {
                                throw new NotFoundError(`Curriculum topic ${tid} not found in school`);
                            }
                            await executeMutation(
                                `INSERT INTO lesson_version_topics (school_id, lesson_version_id, topic_id, is_primary)
                                 VALUES (?, ?, ?, ?)`,
                                [String(schoolId), version.id, tid, String(payload.primaryTopicId || "") === tid ? 1 : 0],
                                connection
                            );
                        }

                        const draftTree = await repository.hydrateVersionTree(schoolId, lesson.id, version.id, connection);
                        return {
                            statusCode: 201,
                            body: {
                                lessonId: lesson.id,
                                publicId: lesson.publicId,
                                status: "ACTIVE",
                                currentDraftVersionId: version.id,
                                draft: draftTree
                            }
                        };
                    }
                });
                return op.body;
            });
        },

        async getLessonDetails({ schoolId, teacherId, lessonId }) {
            const lesson = await assertOwnedLesson(schoolId, teacherId, lessonId);
            const draft = lesson.currentDraftVersionId
                ? await repository.hydrateVersionTree(schoolId, lessonId, lesson.currentDraftVersionId)
                : null;
            const published = lesson.currentPublishedVersionId
                ? await repository.hydrateVersionTree(schoolId, lessonId, lesson.currentPublishedVersionId)
                : null;
            const versions = await repository.listVersions(schoolId, lessonId);

            return {
                lessonId: String(lesson.id),
                publicId: lesson.publicId,
                title: lesson.title,
                description: lesson.description ?? null,
                status: lesson.status,
                classId: String(lesson.classId),
                className: lesson.className,
                subjectId: String(lesson.subjectId),
                subjectName: lesson.subjectName,
                academicYearId: String(lesson.academicYearId),
                academicYearName: lesson.academicYearName,
                primaryTopicId: lesson.primaryTopicId ? String(lesson.primaryTopicId) : null,
                currentDraftVersionId: lesson.currentDraftVersionId ? String(lesson.currentDraftVersionId) : null,
                currentPublishedVersionId: lesson.currentPublishedVersionId ? String(lesson.currentPublishedVersionId) : null,
                draft,
                published,
                versions: versions.map((v) => ({ ...v, versionId: String(v.versionId), versionNumber: Number(v.versionNumber), revisionNumber: Number(v.revisionNumber) }))
            };
        },

        async getDraft({ schoolId, teacherId, lessonId }) {
            const lesson = await assertOwnedLesson(schoolId, teacherId, lessonId);
            if (!lesson.currentDraftVersionId) {
                throw new NotFoundError("No active draft version exists for this lesson", null, "NO_ACTIVE_DRAFT");
            }
            return repository.hydrateVersionTree(schoolId, lessonId, lesson.currentDraftVersionId);
        },

        async setLessonStatus({ schoolId, teacherId, lessonId, nextStatus }) {
            await assertOwnedLesson(schoolId, teacherId, lessonId);
            await executeMutation(
                `UPDATE lessons SET status = ? WHERE school_id = ? AND id = ?`,
                [nextStatus, String(schoolId), String(lessonId)]
            );
            return { lessonId: String(lessonId), status: nextStatus };
        },

        async updateDraftMetadata({ schoolId, teacherId, lessonId, payload, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({
                    schoolId,
                    teacherId,
                    lessonId,
                    expectedRevision: payload.expectedRevision,
                    lockToken,
                    connection
                });

                await executeMutation(
                    `UPDATE lesson_versions
                     SET title_snapshot = COALESCE(?, title_snapshot),
                         description_snapshot = CASE WHEN ? THEN ? ELSE description_snapshot END,
                         duration_minutes = COALESCE(?, duration_minutes),
                         change_summary = CASE WHEN ? THEN ? ELSE change_summary END,
                         revision_number = revision_number + 1
                     WHERE school_id = ? AND id = ?`,
                    [
                        payload.title ?? null,
                        payload.description !== undefined ? 1 : 0,
                        payload.description ?? null,
                        payload.durationMinutes ?? null,
                        payload.changeSummary !== undefined ? 1 : 0,
                        payload.changeSummary ?? null,
                        String(schoolId),
                        String(draft.id)
                    ],
                    connection
                );

                if (payload.primaryTopicId) {
                    const pCheck = await executeQuery(
                        `SELECT id FROM curriculum_topics WHERE school_id = ? AND id = ? LIMIT 1`,
                        [String(schoolId), String(payload.primaryTopicId)],
                        connection
                    );
                    if (pCheck.length === 0) throw new NotFoundError("Primary topic not found in school");
                }

                await executeMutation(
                    `UPDATE lessons
                     SET title = COALESCE(?, title),
                         description = CASE WHEN ? THEN ? ELSE description END,
                         primary_topic_id = CASE WHEN ? THEN ? ELSE primary_topic_id END
                     WHERE school_id = ? AND id = ?`,
                    [
                        payload.title ?? null,
                        payload.description !== undefined ? 1 : 0,
                        payload.description ?? null,
                        payload.primaryTopicId !== undefined ? 1 : 0,
                        payload.primaryTopicId ?? null,
                        String(schoolId),
                        String(lessonId)
                    ],
                    connection
                );

                if (payload.objectives !== undefined) {
                    await executeMutation(
                        `DELETE FROM lesson_objectives WHERE school_id = ? AND lesson_version_id = ?`,
                        [String(schoolId), String(draft.id)],
                        connection
                    );
                    for (let i = 0; i < payload.objectives.length; i += 1) {
                        const obj = payload.objectives[i];
                        if (obj.curriculumObjectiveId) {
                            const objCheck = await executeQuery(
                                `SELECT id FROM learning_objectives WHERE school_id = ? AND id = ? LIMIT 1`,
                                [String(schoolId), String(obj.curriculumObjectiveId)],
                                connection
                            );
                            if (objCheck.length === 0) {
                                throw new NotFoundError(`Curriculum objective ${obj.curriculumObjectiveId} not found in school`);
                            }
                        }
                        await executeMutation(
                            `INSERT INTO lesson_objectives (school_id, lesson_version_id, curriculum_objective_id, objective_text_snapshot, source_type, sort_order)
                             VALUES (?, ?, ?, ?, ?, ?)`,
                            [String(schoolId), String(draft.id), obj.curriculumObjectiveId || null, obj.text, obj.curriculumObjectiveId ? "CURRICULUM" : "CUSTOM", i + 1],
                            connection
                        );
                    }
                }

                if (payload.topicIds !== undefined) {
                    await executeMutation(
                        `DELETE FROM lesson_version_topics WHERE school_id = ? AND lesson_version_id = ?`,
                        [String(schoolId), String(draft.id)],
                        connection
                    );
                    for (const tid of new Set(payload.topicIds.map(String))) {
                        const topCheck = await executeQuery(
                            `SELECT id FROM curriculum_topics WHERE school_id = ? AND id = ? LIMIT 1`,
                            [String(schoolId), tid],
                            connection
                        );
                        if (topCheck.length === 0) {
                            throw new NotFoundError(`Curriculum topic ${tid} not found in school`);
                        }
                        await executeMutation(
                            `INSERT INTO lesson_version_topics (school_id, lesson_version_id, topic_id, is_primary)
                             VALUES (?, ?, ?, ?)`,
                            [String(schoolId), String(draft.id), tid, String(payload.primaryTopicId || "") === tid ? 1 : 0],
                            connection
                        );
                    }
                }

                return repository.hydrateVersionTree(schoolId, lessonId, draft.id, connection);
            });
        },

        async saveWholeDraft({ schoolId, teacherId, lessonId, payload, lockToken = null }) {
            for (const st of payload.stages) {
                for (const blk of st.blocks || []) {
                    validateBlockPayloadSafety(blk);
                }
            }

            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({
                    schoolId,
                    teacherId,
                    lessonId,
                    expectedRevision: payload.expectedRevision,
                    lockToken,
                    connection
                });

                // Diff-sync stages & blocks in place so retained blocks preserve existing presentations & resource refs.
                const existingStageRows = await executeQuery(
                    `SELECT id FROM lesson_stages WHERE school_id = ? AND lesson_version_id = ?`,
                    [String(schoolId), String(draft.id)],
                    connection
                );
                const existingStageSet = new Set(existingStageRows.map((r) => String(r.id)));
                const existingBlockRows = await executeQuery(
                    `SELECT lb.id FROM lesson_blocks lb
                     INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id AND ls.school_id = lb.school_id
                     WHERE lb.school_id = ? AND ls.lesson_version_id = ?`,
                    [String(schoolId), String(draft.id)],
                    connection
                );
                const existingBlockSet = new Set(existingBlockRows.map((r) => String(r.id)));

                const retainedStageIds = [];
                const retainedBlockIds = [];

                for (let sIdx = 0; sIdx < payload.stages.length; sIdx += 1) {
                    const st = payload.stages[sIdx];
                    let currentStageId;
                    if (st.id && existingStageSet.has(String(st.id))) {
                        currentStageId = String(st.id);
                        await executeMutation(
                            `UPDATE lesson_stages
                             SET stage_type = ?, title = ?, description = ?, sort_order = ?, estimated_duration_minutes = ?, stage_config = ?
                             WHERE school_id = ? AND id = ?`,
                            [st.stageType, st.title, st.description ?? null, sIdx + 1, st.estimatedDurationMinutes ?? 10, st.stageConfig ? JSON.stringify(st.stageConfig) : null, String(schoolId), currentStageId],
                            connection
                        );
                    } else {
                        const stRes = await executeMutation(
                            `INSERT INTO lesson_stages (public_id, school_id, lesson_version_id, stage_type, title, description, sort_order, estimated_duration_minutes, stage_config)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                            [crypto.randomUUID(), String(schoolId), String(draft.id), st.stageType, st.title, st.description ?? null, sIdx + 1, st.estimatedDurationMinutes ?? 10, st.stageConfig ? JSON.stringify(st.stageConfig) : null],
                            connection
                        );
                        currentStageId = String(stRes.insertId);
                    }
                    retainedStageIds.push(currentStageId);

                    for (let bIdx = 0; bIdx < (st.blocks || []).length; bIdx += 1) {
                        const blk = st.blocks[bIdx];
                        let currentBlockId;
                        const isExistingBlock = Boolean(blk.id && existingBlockSet.has(String(blk.id)));
                        if (isExistingBlock) {
                            currentBlockId = String(blk.id);
                            await executeMutation(
                                `UPDATE lesson_blocks
                                 SET lesson_stage_id = ?, block_type = ?, title = ?, visibility = ?, sort_order = ?, duration_minutes = ?, content_data = ?, display_config = ?
                                 WHERE school_id = ? AND id = ?`,
                                [currentStageId, blk.blockType, blk.title, blk.visibility || "ALL", bIdx + 1, blk.durationMinutes ?? 5, JSON.stringify(blk.contentData ?? {}), blk.displayConfig ? JSON.stringify(blk.displayConfig) : null, String(schoolId), currentBlockId],
                                connection
                            );
                            if (blk.mediaAssetIds !== undefined) {
                                await executeMutation(
                                    `DELETE FROM lesson_block_media_refs WHERE school_id = ? AND lesson_block_id = ?`,
                                    [String(schoolId), currentBlockId],
                                    connection
                                );
                            }
                        } else {
                            const bRes = await executeMutation(
                                `INSERT INTO lesson_blocks (public_id, school_id, lesson_stage_id, block_type, title, visibility, sort_order, duration_minutes, content_data, display_config)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                                [crypto.randomUUID(), String(schoolId), currentStageId, blk.blockType, blk.title, blk.visibility || "ALL", bIdx + 1, blk.durationMinutes ?? 5, JSON.stringify(blk.contentData ?? {}), blk.displayConfig ? JSON.stringify(blk.displayConfig) : null],
                                connection
                            );
                            currentBlockId = String(bRes.insertId);
                        }
                        retainedBlockIds.push(currentBlockId);

                        if (!isExistingBlock || blk.mediaAssetIds !== undefined) {
                            for (const mId of collectMediaIdsFromBlock(blk)) {
                                const mAsset = await media.findByIdInSchool(schoolId, mId);
                                if (!mAsset) {
                                    throw new NotFoundError(`Referenced media asset ${mId} not found in school`);
                                }
                                await executeMutation(
                                    `INSERT INTO lesson_block_media_refs (school_id, lesson_block_id, media_asset_id) VALUES (?, ?, ?)`,
                                    [String(schoolId), currentBlockId, mId],
                                    connection
                                );
                            }
                        }

                        if (blk.blockType === "PRESENTATION") {
                            const existingPres = await executeQuery(
                                `SELECT id FROM presentations WHERE school_id = ? AND lesson_block_id = ? LIMIT 1`,
                                [String(schoolId), currentBlockId],
                                connection
                            );
                            if (existingPres.length === 0) {
                                const pRes = await executeMutation(
                                    `INSERT INTO presentations (public_id, school_id, lesson_block_id, title)
                                     VALUES (?, ?, ?, ?)`,
                                    [crypto.randomUUID(), String(schoolId), currentBlockId, blk.title],
                                    connection
                                );
                                await executeMutation(
                                    `INSERT INTO presentation_slides (public_id, school_id, presentation_id, slide_number, title)
                                     VALUES (?, ?, ?, 1, 'Slide 1')`,
                                    [crypto.randomUUID(), String(schoolId), String(pRes.insertId)],
                                    connection
                                );
                            }
                        }
                    }
                }

                for (const obId of existingBlockSet) {
                    if (!retainedBlockIds.includes(obId)) {
                        await executeMutation(`DELETE FROM lesson_blocks WHERE school_id = ? AND id = ?`, [String(schoolId), obId], connection);
                    }
                }
                for (const osId of existingStageSet) {
                    if (!retainedStageIds.includes(osId)) {
                        await executeMutation(`DELETE FROM lesson_stages WHERE school_id = ? AND id = ?`, [String(schoolId), osId], connection);
                    }
                }

                await executeMutation(
                    `UPDATE lesson_versions
                     SET title_snapshot = COALESCE(?, title_snapshot),
                         description_snapshot = CASE WHEN ? THEN ? ELSE description_snapshot END,
                         duration_minutes = COALESCE(?, duration_minutes),
                         change_summary = CASE WHEN ? THEN ? ELSE change_summary END,
                         revision_number = revision_number + 1
                     WHERE school_id = ? AND id = ?`,
                    [
                        payload.title ?? null,
                        payload.description !== undefined ? 1 : 0,
                        payload.description ?? null,
                        payload.durationMinutes ?? null,
                        payload.changeSummary !== undefined ? 1 : 0,
                        payload.changeSummary ?? null,
                        String(schoolId),
                        String(draft.id)
                    ],
                    connection
                );

                if (payload.title) {
                    await executeMutation(
                        `UPDATE lessons SET title = ? WHERE school_id = ? AND id = ?`,
                        [payload.title, String(schoolId), String(lessonId)],
                        connection
                    );
                }

                return repository.hydrateVersionTree(schoolId, lessonId, draft.id, connection);
            });
        },

        async createStage({ schoolId, teacherId, lessonId, payload, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision: payload.expectedRevision, lockToken, connection });
                const maxRows = await executeQuery(`SELECT COALESCE(MAX(sort_order), 0) AS maxOrder FROM lesson_stages WHERE school_id = ? AND lesson_version_id = ?`, [String(schoolId), String(draft.id)], connection);
                const nextOrder = Number(maxRows[0]?.maxOrder ?? 0) + 1;
                const publicId = crypto.randomUUID();
                const res = await executeMutation(
                    `INSERT INTO lesson_stages (public_id, school_id, lesson_version_id, stage_type, title, description, sort_order, estimated_duration_minutes, stage_config)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [publicId, String(schoolId), String(draft.id), payload.stageType, payload.title, payload.description ?? null, nextOrder, payload.estimatedDurationMinutes ?? 10, payload.stageConfig ? JSON.stringify(payload.stageConfig) : null],
                    connection
                );
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { stageId: String(res.insertId), publicId, sortOrder: nextOrder, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async updateStage({ schoolId, teacherId, lessonId, stageId, payload, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision: payload.expectedRevision, lockToken, connection });
                const stRows = await executeQuery(`SELECT id, lesson_version_id AS lessonVersionId FROM lesson_stages WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(stageId)], connection);
                if (stRows.length === 0) throw new NotFoundError("Lesson stage not found");
                if (String(stRows[0].lessonVersionId) !== String(draft.id)) {
                    throw new ConflictError("Stage belongs to an immutable or non-draft version", null, "PUBLISHED_VERSION_IMMUTABLE");
                }
                await executeMutation(
                    `UPDATE lesson_stages
                     SET stage_type = COALESCE(?, stage_type),
                         title = COALESCE(?, title),
                         description = CASE WHEN ? THEN ? ELSE description END,
                         estimated_duration_minutes = COALESCE(?, estimated_duration_minutes),
                         stage_config = CASE WHEN ? THEN ? ELSE stage_config END
                     WHERE school_id = ? AND id = ?`,
                    [
                        payload.stageType ?? null,
                        payload.title ?? null,
                        payload.description !== undefined ? 1 : 0,
                        payload.description ?? null,
                        payload.estimatedDurationMinutes ?? null,
                        payload.stageConfig !== undefined ? 1 : 0,
                        payload.stageConfig ? JSON.stringify(payload.stageConfig) : null,
                        String(schoolId),
                        String(stageId)
                    ],
                    connection
                );
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { stageId: String(stageId), revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async deleteStage({ schoolId, teacherId, lessonId, stageId, expectedRevision, confirmNonEmpty = false, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision, lockToken, connection });
                const stRows = await executeQuery(`SELECT id, lesson_version_id AS lessonVersionId FROM lesson_stages WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(stageId)], connection);
                if (stRows.length === 0) throw new NotFoundError("Lesson stage not found");
                if (String(stRows[0].lessonVersionId) !== String(draft.id)) {
                    throw new ConflictError("Cannot delete stage from non-draft version", null, "PUBLISHED_VERSION_IMMUTABLE");
                }
                const blockRows = await executeQuery(`SELECT COUNT(*) AS cnt FROM lesson_blocks WHERE school_id = ? AND lesson_stage_id = ?`, [String(schoolId), String(stageId)], connection);
                if (Number(blockRows[0]?.cnt ?? 0) > 0 && !confirmNonEmpty) {
                    throw new ConflictError("Stage contains blocks; pass confirmNonEmpty=true to confirm deletion", null, "NON_EMPTY_STAGE_REQUIRES_CONFIRMATION");
                }
                await executeMutation(`DELETE FROM lesson_stages WHERE school_id = ? AND id = ?`, [String(schoolId), String(stageId)], connection);
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { stageId: String(stageId), deleted: true, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async duplicateStage({ schoolId, teacherId, lessonId, stageId, expectedRevision, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision, lockToken, connection });
                const tree = await repository.hydrateVersionTree(schoolId, lessonId, draft.id, connection);
                const stage = tree.stages.find((s) => s.id === String(stageId));
                if (!stage) throw new NotFoundError("Lesson stage not found in draft");
                const nextOrder = tree.stages.reduce((mx, s) => Math.max(mx, Number(s.sortOrder || 0)), 0) + 1;
                const stRes = await executeMutation(
                    `INSERT INTO lesson_stages (public_id, school_id, lesson_version_id, stage_type, title, description, sort_order, estimated_duration_minutes, stage_config)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [crypto.randomUUID(), String(schoolId), String(draft.id), stage.stageType, `${stage.title} (Copy)`, stage.description ?? null, nextOrder, stage.estimatedDurationMinutes, stage.stageConfig ? JSON.stringify(stage.stageConfig) : null],
                    connection
                );
                const newStageId = String(stRes.insertId);
                await repository.cloneBlocksIntoStage(
                    { schoolId, blocks: stage.blocks || [], targetStageId: newStageId },
                    connection
                );
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { stageId: newStageId, sortOrder: nextOrder, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async reorderStages({ schoolId, teacherId, lessonId, stageIds, expectedRevision, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision, lockToken, connection });
                const existing = await executeQuery(`SELECT id FROM lesson_stages WHERE school_id = ? AND lesson_version_id = ?`, [String(schoolId), String(draft.id)], connection);
                const existingSet = new Set(existing.map((r) => String(r.id)));
                if (stageIds.length !== existingSet.size || !stageIds.every((id) => existingSet.has(String(id)))) {
                    throw new UnprocessableEntityError("stageIds must match all stages in the current draft", "VALIDATION_FAILED");
                }
                for (let i = 0; i < stageIds.length; i += 1) {
                    await executeMutation(`UPDATE lesson_stages SET sort_order = ? WHERE school_id = ? AND id = ?`, [i + 1, String(schoolId), String(stageIds[i])], connection);
                }
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { orderedStageIds: stageIds.map(String), revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async createBlock({ schoolId, teacherId, lessonId, stageId, payload, lockToken = null }) {
            validateBlockPayloadSafety(payload);
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision: payload.expectedRevision, lockToken, connection });
                const stRows = await executeQuery(`SELECT id, lesson_version_id AS lessonVersionId FROM lesson_stages WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(stageId)], connection);
                if (stRows.length === 0) throw new NotFoundError("Lesson stage not found");
                if (String(stRows[0].lessonVersionId) !== String(draft.id)) {
                    throw new ConflictError("Stage belongs to non-draft version", null, "PUBLISHED_VERSION_IMMUTABLE");
                }
                const maxRows = await executeQuery(`SELECT COALESCE(MAX(sort_order), 0) AS maxOrder FROM lesson_blocks WHERE school_id = ? AND lesson_stage_id = ?`, [String(schoolId), String(stageId)], connection);
                const nextOrder = Number(maxRows[0]?.maxOrder ?? 0) + 1;
                const publicId = crypto.randomUUID();
                const res = await executeMutation(
                    `INSERT INTO lesson_blocks (public_id, school_id, lesson_stage_id, block_type, title, visibility, sort_order, duration_minutes, content_data, display_config)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [publicId, String(schoolId), String(stageId), payload.blockType, payload.title, payload.visibility || "ALL", nextOrder, payload.durationMinutes ?? 5, JSON.stringify(payload.contentData ?? {}), payload.displayConfig ? JSON.stringify(payload.displayConfig) : null],
                    connection
                );
                const newBlockId = String(res.insertId);
                for (const mId of collectMediaIdsFromBlock(payload)) {
                    const mAsset = await media.findByIdInSchool(schoolId, mId);
                    if (!mAsset) throw new NotFoundError(`Media asset ${mId} not found`);
                    await executeMutation(`INSERT INTO lesson_block_media_refs (school_id, lesson_block_id, media_asset_id) VALUES (?, ?, ?)`, [String(schoolId), newBlockId, mId], connection);
                }
                let presentationId = null;
                if (payload.blockType === "PRESENTATION") {
                    const pRes = await executeMutation(`INSERT INTO presentations (public_id, school_id, lesson_block_id, title) VALUES (?, ?, ?, ?)`, [crypto.randomUUID(), String(schoolId), newBlockId, payload.title], connection);
                    presentationId = String(pRes.insertId);
                    await executeMutation(`INSERT INTO presentation_slides (public_id, school_id, presentation_id, slide_number, title) VALUES (?, ?, ?, 1, 'Slide 1')`, [crypto.randomUUID(), String(schoolId), presentationId], connection);
                }
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { blockId: newBlockId, publicId, presentationId, sortOrder: nextOrder, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async updateBlock({ schoolId, teacherId, lessonId, blockId, payload, lockToken = null }) {
            validateBlockPayloadSafety({ blockType: "TEXT", ...payload });
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision: payload.expectedRevision, lockToken, connection });
                const blkRows = await executeQuery(
                    `SELECT lb.id, lb.block_type AS blockType, ls.lesson_version_id AS lessonVersionId
                     FROM lesson_blocks lb INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id AND ls.school_id = lb.school_id
                     WHERE lb.school_id = ? AND lb.id = ? LIMIT 1`,
                    [String(schoolId), String(blockId)],
                    connection
                );
                if (blkRows.length === 0) throw new NotFoundError("Lesson block not found");
                if (String(blkRows[0].lessonVersionId) !== String(draft.id)) {
                    throw new ConflictError("Cannot edit block on published version", null, "PUBLISHED_VERSION_IMMUTABLE");
                }
                validateBlockPayloadSafety({ blockType: blkRows[0].blockType, ...payload });
                await executeMutation(
                    `UPDATE lesson_blocks
                     SET title = COALESCE(?, title),
                         visibility = COALESCE(?, visibility),
                         duration_minutes = COALESCE(?, duration_minutes),
                         content_data = CASE WHEN ? THEN ? ELSE content_data END,
                         display_config = CASE WHEN ? THEN ? ELSE display_config END
                     WHERE school_id = ? AND id = ?`,
                    [
                        payload.title ?? null,
                        payload.visibility ?? null,
                        payload.durationMinutes ?? null,
                        payload.contentData !== undefined ? 1 : 0,
                        payload.contentData ? JSON.stringify(payload.contentData) : null,
                        payload.displayConfig !== undefined ? 1 : 0,
                        payload.displayConfig ? JSON.stringify(payload.displayConfig) : null,
                        String(schoolId),
                        String(blockId)
                    ],
                    connection
                );
                if (payload.mediaAssetIds !== undefined) {
                    await executeMutation(`DELETE FROM lesson_block_media_refs WHERE school_id = ? AND lesson_block_id = ?`, [String(schoolId), String(blockId)], connection);
                    for (const mId of payload.mediaAssetIds) {
                        const mAsset = await media.findByIdInSchool(schoolId, mId);
                        if (!mAsset) throw new NotFoundError(`Media asset ${mId} not found`);
                        await executeMutation(`INSERT INTO lesson_block_media_refs (school_id, lesson_block_id, media_asset_id) VALUES (?, ?, ?)`, [String(schoolId), String(blockId), String(mId)], connection);
                    }
                }
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { blockId: String(blockId), revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async deleteBlock({ schoolId, teacherId, lessonId, blockId, expectedRevision, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision, lockToken, connection });
                const blkRows = await executeQuery(
                    `SELECT lb.id, ls.lesson_version_id AS lessonVersionId FROM lesson_blocks lb INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id AND ls.school_id = lb.school_id WHERE lb.school_id = ? AND lb.id = ? LIMIT 1`,
                    [String(schoolId), String(blockId)],
                    connection
                );
                if (blkRows.length === 0) throw new NotFoundError("Lesson block not found");
                if (String(blkRows[0].lessonVersionId) !== String(draft.id)) {
                    throw new ConflictError("Cannot delete block from non-draft version", null, "PUBLISHED_VERSION_IMMUTABLE");
                }
                await executeMutation(`DELETE FROM lesson_blocks WHERE school_id = ? AND id = ?`, [String(schoolId), String(blockId)], connection);
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { blockId: String(blockId), deleted: true, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async duplicateBlock({ schoolId, teacherId, lessonId, blockId, expectedRevision, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision, lockToken, connection });
                const tree = await repository.hydrateVersionTree(schoolId, lessonId, draft.id, connection);
                let foundStage = null;
                let foundBlock = null;
                for (const st of tree.stages) {
                    const blk = st.blocks.find((b) => b.id === String(blockId));
                    if (blk) {
                        foundStage = st;
                        foundBlock = blk;
                        break;
                    }
                }
                if (!foundBlock || !foundStage) {
                    const elsewhere = await executeQuery(
                        `SELECT lb.id FROM lesson_blocks lb WHERE lb.school_id = ? AND lb.id = ? LIMIT 1`,
                        [String(schoolId), String(blockId)],
                        connection
                    );
                    if (elsewhere.length > 0) {
                        throw new ConflictError("Version is immutable", null, "PUBLISHED_VERSION_IMMUTABLE");
                    }
                    throw new NotFoundError("Lesson block not found");
                }
                const maxOrder = foundStage.blocks.reduce((mx, b) => Math.max(mx, Number(b.sortOrder || 0)), 0);
                const nextOrder = maxOrder + 1;
                const cloned = await repository.cloneBlocksIntoStage(
                    { schoolId, blocks: [foundBlock], targetStageId: foundStage.id, startSortOrder: nextOrder, appendCopySuffix: true },
                    connection
                );
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { blockId: cloned[0].id, sortOrder: nextOrder, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async reorderBlocks({ schoolId, teacherId, lessonId, targetStageId, blockIds, expectedRevision, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision, lockToken, connection });
                const uniqueIds = blockIds.map(String);
                if (new Set(uniqueIds).size !== uniqueIds.length) {
                    throw new UnprocessableEntityError("blockIds must not contain duplicates", "VALIDATION_FAILED");
                }
                if (targetStageId) {
                    const st = await executeQuery(`SELECT id FROM lesson_stages WHERE school_id = ? AND id = ? AND lesson_version_id = ? LIMIT 1`, [String(schoolId), String(targetStageId), String(draft.id)], connection);
                    if (st.length === 0) throw new NotFoundError("Target stage not found in draft");
                }
                for (let i = 0; i < uniqueIds.length; i += 1) {
                    const bId = uniqueIds[i];
                    const valid = await executeQuery(
                        `SELECT lb.id FROM lesson_blocks lb INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id AND ls.school_id = lb.school_id WHERE lb.school_id = ? AND lb.id = ? AND ls.lesson_version_id = ? LIMIT 1`,
                        [String(schoolId), bId, String(draft.id)],
                        connection
                    );
                    if (valid.length === 0) throw new NotFoundError(`Block ${bId} not found in current draft`);
                    await executeMutation(
                        targetStageId
                            ? `UPDATE lesson_blocks SET lesson_stage_id = ?, sort_order = ? WHERE school_id = ? AND id = ?`
                            : `UPDATE lesson_blocks SET sort_order = ? WHERE school_id = ? AND id = ?`,
                        targetStageId ? [String(targetStageId), i + 1, String(schoolId), bId] : [i + 1, String(schoolId), bId],
                        connection
                    );
                }
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { orderedBlockIds: blockIds.map(String), revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async getPresentation({ schoolId, teacherId, lessonId, presentationId }) {
            const lesson = await assertOwnedLesson(schoolId, teacherId, lessonId);
            const rows = await executeQuery(
                `SELECT p.*, ls.lesson_version_id AS lessonVersionId
                 FROM presentations p
                 INNER JOIN lesson_blocks lb ON lb.id = p.lesson_block_id AND lb.school_id = p.school_id
                 INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id AND ls.school_id = lb.school_id
                 WHERE p.school_id = ? AND p.id = ? AND ls.lesson_version_id IN (?, ?) LIMIT 1`,
                [String(schoolId), String(presentationId), String(lesson.currentDraftVersionId || 0), String(lesson.currentPublishedVersionId || 0)]
            );
            if (rows.length === 0) throw new NotFoundError("Presentation not found");
            const tree = await repository.hydrateVersionTree(schoolId, lessonId, rows[0].lessonVersionId);
            for (const st of tree.stages) {
                for (const b of st.blocks) {
                    if (b.presentation && b.presentation.id === String(presentationId)) return b.presentation;
                }
            }
            throw new NotFoundError("Presentation not found");
        },

        async updatePresentation({ schoolId, teacherId, lessonId, presentationId, payload, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision: payload.expectedRevision, lockToken, connection });
                const rows = await executeQuery(
                    `SELECT p.id, ls.lesson_version_id AS lessonVersionId FROM presentations p INNER JOIN lesson_blocks lb ON lb.id = p.lesson_block_id INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id WHERE p.school_id = ? AND p.id = ? LIMIT 1`,
                    [String(schoolId), String(presentationId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Presentation not found");
                if (String(rows[0].lessonVersionId) !== String(draft.id)) throw new ConflictError("Published presentation is immutable", null, "PUBLISHED_VERSION_IMMUTABLE");
                await executeMutation(
                    `UPDATE presentations SET title = COALESCE(?, title), theme_config = CASE WHEN ? THEN ? ELSE theme_config END WHERE school_id = ? AND id = ?`,
                    [payload.title ?? null, payload.themeConfig !== undefined ? 1 : 0, payload.themeConfig ? JSON.stringify(payload.themeConfig) : null, String(schoolId), String(presentationId)],
                    connection
                );
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { presentationId: String(presentationId), revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async createSlide({ schoolId, teacherId, lessonId, presentationId, payload, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision: payload.expectedRevision, lockToken, connection });
                const rows = await executeQuery(
                    `SELECT p.id, ls.lesson_version_id AS lessonVersionId FROM presentations p INNER JOIN lesson_blocks lb ON lb.id = p.lesson_block_id INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id WHERE p.school_id = ? AND p.id = ? LIMIT 1`,
                    [String(schoolId), String(presentationId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Presentation not found");
                if (String(rows[0].lessonVersionId) !== String(draft.id)) throw new ConflictError("Presentation is immutable", null, "PUBLISHED_VERSION_IMMUTABLE");
                const maxRows = await executeQuery(`SELECT COALESCE(MAX(slide_number), 0) AS maxNum FROM presentation_slides WHERE school_id = ? AND presentation_id = ?`, [String(schoolId), String(presentationId)], connection);
                const slideNumber = Number(maxRows[0]?.maxNum ?? 0) + 1;
                const res = await executeMutation(
                    `INSERT INTO presentation_slides (public_id, school_id, presentation_id, slide_number, title, layout, background_config, transition_config, speaker_notes, is_hidden)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [crypto.randomUUID(), String(schoolId), String(presentationId), slideNumber, payload.title ?? null, payload.layout, payload.backgroundConfig ? JSON.stringify(payload.backgroundConfig) : null, payload.transitionConfig ? JSON.stringify(payload.transitionConfig) : null, payload.speakerNotes ?? null, payload.isHidden ? 1 : 0],
                    connection
                );
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { slideId: String(res.insertId), slideNumber, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async updateSlide({ schoolId, teacherId, lessonId, slideId, payload, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision: payload.expectedRevision, lockToken, connection });
                const rows = await executeQuery(
                    `SELECT ps.id, ls.lesson_version_id AS lessonVersionId FROM presentation_slides ps INNER JOIN presentations p ON p.id = ps.presentation_id INNER JOIN lesson_blocks lb ON lb.id = p.lesson_block_id INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id WHERE ps.school_id = ? AND ps.id = ? LIMIT 1`,
                    [String(schoolId), String(slideId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Slide not found");
                if (String(rows[0].lessonVersionId) !== String(draft.id)) throw new ConflictError("Slide is immutable", null, "PUBLISHED_VERSION_IMMUTABLE");
                await executeMutation(
                    `UPDATE presentation_slides
                     SET title = CASE WHEN ? THEN ? ELSE title END,
                         layout = COALESCE(?, layout),
                         background_config = CASE WHEN ? THEN ? ELSE background_config END,
                         transition_config = CASE WHEN ? THEN ? ELSE transition_config END,
                         speaker_notes = CASE WHEN ? THEN ? ELSE speaker_notes END,
                         is_hidden = COALESCE(?, is_hidden)
                     WHERE school_id = ? AND id = ?`,
                    [
                        payload.title !== undefined ? 1 : 0, payload.title ?? null,
                        payload.layout ?? null,
                        payload.backgroundConfig !== undefined ? 1 : 0, payload.backgroundConfig ? JSON.stringify(payload.backgroundConfig) : null,
                        payload.transitionConfig !== undefined ? 1 : 0, payload.transitionConfig ? JSON.stringify(payload.transitionConfig) : null,
                        payload.speakerNotes !== undefined ? 1 : 0, payload.speakerNotes ?? null,
                        payload.isHidden !== undefined ? (payload.isHidden ? 1 : 0) : null,
                        String(schoolId), String(slideId)
                    ],
                    connection
                );
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { slideId: String(slideId), revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async deleteSlide({ schoolId, teacherId, lessonId, slideId, expectedRevision, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision, lockToken, connection });
                const rows = await executeQuery(
                    `SELECT ps.id, ps.presentation_id AS presentationId, ls.lesson_version_id AS lessonVersionId FROM presentation_slides ps INNER JOIN presentations p ON p.id = ps.presentation_id INNER JOIN lesson_blocks lb ON lb.id = p.lesson_block_id INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id WHERE ps.school_id = ? AND ps.id = ? LIMIT 1`,
                    [String(schoolId), String(slideId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Slide not found");
                if (String(rows[0].lessonVersionId) !== String(draft.id)) throw new ConflictError("Slide is immutable", null, "PUBLISHED_VERSION_IMMUTABLE");
                const countRows = await executeQuery(`SELECT COUNT(*) AS cnt FROM presentation_slides WHERE school_id = ? AND presentation_id = ?`, [String(schoolId), String(rows[0].presentationId)], connection);
                if (Number(countRows[0]?.cnt ?? 0) <= 1) {
                    throw new ConflictError("A presentation must retain at least one slide", null, "LAST_SLIDE_REQUIRED");
                }
                await executeMutation(`DELETE FROM presentation_slides WHERE school_id = ? AND id = ?`, [String(schoolId), String(slideId)], connection);
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { slideId: String(slideId), deleted: true, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async duplicateSlide({ schoolId, teacherId, lessonId, slideId, expectedRevision, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision, lockToken, connection });
                const rows = await executeQuery(
                    `SELECT ps.*, ls.lesson_version_id AS lessonVersionId FROM presentation_slides ps INNER JOIN presentations p ON p.id = ps.presentation_id INNER JOIN lesson_blocks lb ON lb.id = p.lesson_block_id INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id WHERE ps.school_id = ? AND ps.id = ? LIMIT 1`,
                    [String(schoolId), String(slideId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Slide not found");
                if (String(rows[0].lessonVersionId) !== String(draft.id)) throw new ConflictError("Slide is immutable", null, "PUBLISHED_VERSION_IMMUTABLE");
                const sl = rows[0];
                const maxRows = await executeQuery(`SELECT COALESCE(MAX(slide_number), 0) AS maxNum FROM presentation_slides WHERE school_id = ? AND presentation_id = ?`, [String(schoolId), String(sl.presentation_id)], connection);
                const nextNum = Number(maxRows[0]?.maxNum ?? 0) + 1;
                const res = await executeMutation(
                    `INSERT INTO presentation_slides (public_id, school_id, presentation_id, slide_number, title, layout, background_config, transition_config, speaker_notes, is_hidden)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [crypto.randomUUID(), String(schoolId), String(sl.presentation_id), nextNum, sl.title ? `${sl.title} (Copy)` : "Slide Copy", sl.layout, sl.background_config ? (typeof sl.background_config === "string" ? sl.background_config : JSON.stringify(sl.background_config)) : null, sl.transition_config ? (typeof sl.transition_config === "string" ? sl.transition_config : JSON.stringify(sl.transition_config)) : null, sl.speaker_notes, sl.is_hidden],
                    connection
                );
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { slideId: String(res.insertId), slideNumber: nextNum, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async reorderSlides({ schoolId, teacherId, lessonId, presentationId, slideIds, expectedRevision, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision, lockToken, connection });
                const existing = await executeQuery(`SELECT id FROM presentation_slides WHERE school_id = ? AND presentation_id = ?`, [String(schoolId), String(presentationId)], connection);
                const set = new Set(existing.map((r) => String(r.id)));
                if (slideIds.length !== set.size || !slideIds.every((id) => set.has(String(id)))) {
                    throw new UnprocessableEntityError("slideIds must match presentation slides", "VALIDATION_FAILED");
                }
                for (let i = 0; i < slideIds.length; i += 1) {
                    await executeMutation(`UPDATE presentation_slides SET slide_number = ? WHERE school_id = ? AND id = ?`, [i + 1, String(schoolId), String(slideIds[i])], connection);
                }
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { orderedSlideIds: slideIds.map(String), revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async createSlideElement({ schoolId, teacherId, lessonId, slideId, payload, lockToken = null }) {
            if (containsUnsafeScriptContent(payload.elementData) || containsUnsafeScriptContent(payload.animationConfig)) {
                throw new UnprocessableEntityError("Unsafe markup in slide element", "UNSAFE_ELEMENT_CONTENT");
            }
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision: payload.expectedRevision, lockToken, connection });
                const rows = await executeQuery(
                    `SELECT ps.id, ls.lesson_version_id AS lessonVersionId FROM presentation_slides ps INNER JOIN presentations p ON p.id = ps.presentation_id INNER JOIN lesson_blocks lb ON lb.id = p.lesson_block_id INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id WHERE ps.school_id = ? AND ps.id = ? LIMIT 1`,
                    [String(schoolId), String(slideId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Slide not found");
                if (String(rows[0].lessonVersionId) !== String(draft.id)) throw new ConflictError("Slide is immutable", null, "PUBLISHED_VERSION_IMMUTABLE");
                const maxRows = await executeQuery(`SELECT COALESCE(MAX(layer_order), 0) AS maxOrder FROM slide_elements WHERE school_id = ? AND slide_id = ?`, [String(schoolId), String(slideId)], connection);
                const layerOrder = Number(maxRows[0]?.maxOrder ?? 0) + 1;
                const res = await executeMutation(
                    `INSERT INTO slide_elements (public_id, school_id, slide_id, element_type, x, y, width, height, rotation, layer_order, element_data, style_config, animation_config)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [crypto.randomUUID(), String(schoolId), String(slideId), payload.elementType, payload.x, payload.y, payload.width, payload.height, payload.rotation, layerOrder, JSON.stringify(payload.elementData ?? {}), payload.styleConfig ? JSON.stringify(payload.styleConfig) : null, payload.animationConfig ? JSON.stringify(payload.animationConfig) : null],
                    connection
                );
                const elId = String(res.insertId);
                if (payload.mediaAssetId) {
                    const m = await media.findByIdInSchool(schoolId, payload.mediaAssetId);
                    if (!m) throw new NotFoundError("Referenced media asset not found");
                    await executeMutation(`INSERT INTO slide_element_media_refs (school_id, slide_element_id, media_asset_id) VALUES (?, ?, ?)`, [String(schoolId), elId, String(payload.mediaAssetId)], connection);
                }
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { elementId: elId, layerOrder, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async updateSlideElement({ schoolId, teacherId, lessonId, elementId, payload, lockToken = null }) {
            if (containsUnsafeScriptContent(payload.elementData) || containsUnsafeScriptContent(payload.animationConfig)) {
                throw new UnprocessableEntityError("Unsafe markup in slide element", "UNSAFE_ELEMENT_CONTENT");
            }
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision: payload.expectedRevision, lockToken, connection });
                const rows = await executeQuery(
                    `SELECT se.id, ls.lesson_version_id AS lessonVersionId FROM slide_elements se INNER JOIN presentation_slides ps ON ps.id = se.slide_id INNER JOIN presentations p ON p.id = ps.presentation_id INNER JOIN lesson_blocks lb ON lb.id = p.lesson_block_id INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id WHERE se.school_id = ? AND se.id = ? LIMIT 1`,
                    [String(schoolId), String(elementId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Slide element not found");
                if (String(rows[0].lessonVersionId) !== String(draft.id)) throw new ConflictError("Slide element is immutable", null, "PUBLISHED_VERSION_IMMUTABLE");
                await executeMutation(
                    `UPDATE slide_elements
                     SET x = COALESCE(?, x), y = COALESCE(?, y), width = COALESCE(?, width), height = COALESCE(?, height), rotation = COALESCE(?, rotation),
                         element_data = CASE WHEN ? THEN ? ELSE element_data END,
                         style_config = CASE WHEN ? THEN ? ELSE style_config END,
                         animation_config = CASE WHEN ? THEN ? ELSE animation_config END
                     WHERE school_id = ? AND id = ?`,
                    [
                        payload.x ?? null, payload.y ?? null, payload.width ?? null, payload.height ?? null, payload.rotation ?? null,
                        payload.elementData !== undefined ? 1 : 0, payload.elementData ? JSON.stringify(payload.elementData) : null,
                        payload.styleConfig !== undefined ? 1 : 0, payload.styleConfig ? JSON.stringify(payload.styleConfig) : null,
                        payload.animationConfig !== undefined ? 1 : 0, payload.animationConfig ? JSON.stringify(payload.animationConfig) : null,
                        String(schoolId), String(elementId)
                    ],
                    connection
                );
                if (payload.mediaAssetId !== undefined) {
                    await executeMutation(
                        `DELETE FROM slide_element_media_refs WHERE school_id = ? AND slide_element_id = ?`,
                        [String(schoolId), String(elementId)],
                        connection
                    );
                    if (payload.mediaAssetId !== null) {
                        const m = await media.findByIdInSchool(schoolId, payload.mediaAssetId);
                        if (!m) throw new NotFoundError("Referenced media asset not found");
                        await executeMutation(
                            `INSERT INTO slide_element_media_refs (school_id, slide_element_id, media_asset_id) VALUES (?, ?, ?)`,
                            [String(schoolId), String(elementId), String(payload.mediaAssetId)],
                            connection
                        );
                    }
                }
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { elementId: String(elementId), revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async deleteSlideElement({ schoolId, teacherId, lessonId, elementId, expectedRevision, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision, lockToken, connection });
                const rows = await executeQuery(
                    `SELECT se.id, ls.lesson_version_id AS lessonVersionId FROM slide_elements se INNER JOIN presentation_slides ps ON ps.id = se.slide_id INNER JOIN presentations p ON p.id = ps.presentation_id INNER JOIN lesson_blocks lb ON lb.id = p.lesson_block_id INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id WHERE se.school_id = ? AND se.id = ? LIMIT 1`,
                    [String(schoolId), String(elementId)],
                    connection
                );
                if (rows.length === 0) throw new NotFoundError("Slide element not found");
                if (String(rows[0].lessonVersionId) !== String(draft.id)) throw new ConflictError("Slide element is immutable", null, "PUBLISHED_VERSION_IMMUTABLE");
                await executeMutation(`DELETE FROM slide_elements WHERE school_id = ? AND id = ?`, [String(schoolId), String(elementId)], connection);
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { elementId: String(elementId), deleted: true, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async reorderSlideElements({ schoolId, teacherId, lessonId, slideId, elementIds, expectedRevision, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision, lockToken, connection });
                const existing = await executeQuery(`SELECT id FROM slide_elements WHERE school_id = ? AND slide_id = ?`, [String(schoolId), String(slideId)], connection);
                const set = new Set(existing.map((r) => String(r.id)));
                if (elementIds.length !== set.size || !elementIds.every((id) => set.has(String(id)))) {
                    throw new UnprocessableEntityError("elementIds must match slide elements", "VALIDATION_FAILED");
                }
                for (let i = 0; i < elementIds.length; i += 1) {
                    await executeMutation(`UPDATE slide_elements SET layer_order = ? WHERE school_id = ? AND id = ?`, [i + 1, String(schoolId), String(elementIds[i])], connection);
                }
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { orderedElementIds: elementIds.map(String), revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async setBlockAnimation({ schoolId, teacherId, lessonId, blockId, payload, lockToken = null }) {
            if (containsUnsafeScriptContent(payload.animation)) {
                throw new UnprocessableEntityError("Unsafe script detected in animation", "UNSAFE_BLOCK_CONTENT");
            }
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision: payload.expectedRevision, lockToken, connection });
                const blkRows = await executeQuery(
                    `SELECT lb.id, lb.content_data AS contentData, ls.lesson_version_id AS lessonVersionId FROM lesson_blocks lb INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id WHERE lb.school_id = ? AND lb.id = ? LIMIT 1`,
                    [String(schoolId), String(blockId)],
                    connection
                );
                if (blkRows.length === 0) throw new NotFoundError("Block not found");
                if (String(blkRows[0].lessonVersionId) !== String(draft.id)) throw new ConflictError("Published version immutable", null, "PUBLISHED_VERSION_IMMUTABLE");
                const currentData = typeof blkRows[0].contentData === "string" ? JSON.parse(blkRows[0].contentData) : (blkRows[0].contentData || {});
                currentData.animation = payload.animation;
                await executeMutation(`UPDATE lesson_blocks SET content_data = ? WHERE school_id = ? AND id = ?`, [JSON.stringify(currentData), String(schoolId), String(blockId)], connection);
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { blockId: String(blockId), animation: payload.animation, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async validateBlockAnimation({ payload }) {
            if (containsUnsafeScriptContent(payload.animation)) {
                return { valid: false, errors: [{ code: "UNSAFE_CONTENT", message: "Executable script content rejected" }] };
            }
            return { valid: true, errors: [] };
        },

        async setBlockActivity({ schoolId, teacherId, lessonId, blockId, payload, lockToken = null }) {
            if (containsUnsafeScriptContent(payload.activity)) {
                throw new UnprocessableEntityError("Unsafe script detected in activity", "UNSAFE_BLOCK_CONTENT");
            }
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision: payload.expectedRevision, lockToken, connection });
                const blkRows = await executeQuery(
                    `SELECT lb.id, lb.content_data AS contentData, ls.lesson_version_id AS lessonVersionId FROM lesson_blocks lb INNER JOIN lesson_stages ls ON ls.id = lb.lesson_stage_id WHERE lb.school_id = ? AND lb.id = ? LIMIT 1`,
                    [String(schoolId), String(blockId)],
                    connection
                );
                if (blkRows.length === 0) throw new NotFoundError("Block not found");
                if (String(blkRows[0].lessonVersionId) !== String(draft.id)) throw new ConflictError("Published version immutable", null, "PUBLISHED_VERSION_IMMUTABLE");
                const currentData = typeof blkRows[0].contentData === "string" ? JSON.parse(blkRows[0].contentData) : (blkRows[0].contentData || {});
                currentData.activity = payload.activity;
                await executeMutation(`UPDATE lesson_blocks SET content_data = ? WHERE school_id = ? AND id = ?`, [JSON.stringify(currentData), String(schoolId), String(blockId)], connection);
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return { blockId: String(blockId), activity: payload.activity, revisionNumber: Number(draft.revisionNumber) + 1 };
            });
        },

        async validateBlockActivity({ payload }) {
            if (containsUnsafeScriptContent(payload.activity)) {
                return { valid: false, errors: [{ code: "UNSAFE_CONTENT", message: "Executable script content rejected" }] };
            }
            return { valid: true, errors: [] };
        },

        async acquireDraftLock({ schoolId, teacherId, lessonId, ttlSeconds = 300 }) {
            return withTransaction(async (connection) => {
                const lesson = await assertOwnedLesson(schoolId, teacherId, lessonId, connection, true);
                if (!lesson.currentDraftVersionId) {
                    throw new ConflictError("No draft version to lock", null, "NO_ACTIVE_DRAFT");
                }
                const existing = await repository.getEditLock(schoolId, lesson.currentDraftVersionId, connection, true);
                if (existing && new Date(existing.expiresAt).getTime() > Date.now() && String(existing.lockedBy) !== String(teacherId)) {
                    throw new LockedError("Draft lock is held by another user", "EDIT_LOCK_HELD");
                }
                const rawToken = crypto.randomBytes(24).toString("hex");
                const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
                await repository.upsertEditLock({
                    schoolId,
                    lessonVersionId: lesson.currentDraftVersionId,
                    userId: teacherId,
                    tokenHash: sha256(rawToken),
                    expiresAt
                }, connection);
                return {
                    lessonVersionId: String(lesson.currentDraftVersionId),
                    lockToken: rawToken,
                    lockedBy: String(teacherId),
                    expiresAt: expiresAt.toISOString()
                };
            });
        },

        async heartbeatDraftLock({ schoolId, teacherId, lessonId, lockToken = null }) {
            return withTransaction(async (connection) => {
                const lesson = await assertOwnedLesson(schoolId, teacherId, lessonId, connection, true);
                if (!lesson.currentDraftVersionId) throw new ConflictError("No active draft", null, "NO_ACTIVE_DRAFT");
                const existing = await repository.getEditLock(schoolId, lesson.currentDraftVersionId, connection, true);
                if (!existing || new Date(existing.expiresAt).getTime() <= Date.now()) {
                    throw new LockedError("Edit lock expired or missing", "EDIT_LOCK_LOST");
                }
                if (String(existing.lockedBy) !== String(teacherId) || (lockToken && sha256(lockToken) !== existing.lockTokenHash)) {
                    throw new LockedError("Cannot renew lock held by another session", "EDIT_LOCK_LOST");
                }
                const expiresAt = new Date(Date.now() + 300 * 1000);
                await repository.renewEditLock({ schoolId, lessonVersionId: lesson.currentDraftVersionId, expiresAt }, connection);
                return { lessonVersionId: String(lesson.currentDraftVersionId), expiresAt: expiresAt.toISOString() };
            });
        },

        async releaseDraftLock({ schoolId, teacherId, lessonId, lockToken = null }) {
            return withTransaction(async (connection) => {
                const lesson = await assertOwnedLesson(schoolId, teacherId, lessonId, connection, true);
                if (!lesson.currentDraftVersionId) return { released: true };
                const existing = await repository.getEditLock(schoolId, lesson.currentDraftVersionId, connection, true);
                if (existing && String(existing.lockedBy) === String(teacherId)) {
                    if (lockToken && sha256(lockToken) !== existing.lockTokenHash) {
                        throw new LockedError("Invalid lock token", "EDIT_LOCK_LOST");
                    }
                    await repository.deleteEditLock(schoolId, lesson.currentDraftVersionId, connection);
                }
                return { released: true };
            });
        },

        async validateDraftTree(schoolId, draftTree) {
            const errors = [];
            const warnings = [];
            if (!draftTree.title || draftTree.title.trim().length < 2) {
                errors.push({ issueCode: "MISSING_TITLE", severity: "ERROR", category: "METADATA", message: "Lesson title is required", stageId: null, blockId: null, fieldPath: "title", suggestedAction: "Add a descriptive lesson title" });
            }
            if (!draftTree.stages || draftTree.stages.length === 0) {
                errors.push({ issueCode: "NO_STAGES", severity: "ERROR", category: "STRUCTURE", message: "At least one lesson stage is required", stageId: null, blockId: null, fieldPath: "stages", suggestedAction: "Add a stage before publishing" });
            }
            let totalBlocks = 0;
            const mediaIds = [];
            for (const st of draftTree.stages || []) {
                for (const blk of st.blocks || []) {
                    totalBlocks += 1;
                    if (blk.blockType === "PRESENTATION" && (!blk.presentation || blk.presentation.slides.length === 0)) {
                        errors.push({ issueCode: "EMPTY_PRESENTATION", severity: "ERROR", category: "PRESENTATION", message: "Presentation block must contain at least one slide", stageId: st.id, blockId: blk.id, fieldPath: "presentation.slides", suggestedAction: "Add a slide to the presentation" });
                    }
                    for (const m of blk.mediaRefs || []) mediaIds.push(m.mediaAssetId);
                    for (const sl of blk.presentation?.slides || []) {
                        for (const el of sl.elements || []) {
                            for (const mId of el.mediaAssetIds || []) mediaIds.push(mId);
                        }
                    }
                }
            }
            if (totalBlocks === 0) {
                errors.push({ issueCode: "NO_BLOCKS", severity: "ERROR", category: "CONTENT", message: "Lesson must contain at least one content block before publishing", stageId: null, blockId: null, fieldPath: "stages[].blocks", suggestedAction: "Add teaching content or activity blocks" });
            }
            if (mediaIds.length > 0) {
                const mediaCheck = await media.verifyAssetsReady(schoolId, mediaIds);
                if (!mediaCheck.valid) {
                    errors.push({ issueCode: "MEDIA_NOT_READY", severity: "ERROR", category: "MEDIA", message: `Referenced media assets not ready/clean: ${mediaCheck.unreadyIds.join(", ")}`, stageId: null, blockId: null, fieldPath: "mediaRefs", suggestedAction: "Complete upload and malware scan before publishing" });
                }
            }
            if (!draftTree.objectives || draftTree.objectives.length === 0) {
                warnings.push({ issueCode: "NO_OBJECTIVES", severity: "WARNING", category: "PEDAGOGY", message: "No learning objectives specified", stageId: null, blockId: null, fieldPath: "objectives", suggestedAction: "Consider linking learning objectives" });
            }
            return {
                valid: errors.length === 0,
                errors,
                warnings
            };
        },

        async validateDraft({ schoolId, teacherId, lessonId }) {
            const draft = await this.getDraft({ schoolId, teacherId, lessonId });
            return this.validateDraftTree(schoolId, draft);
        },

        async publishDraft({ schoolId, teacherId, lessonId, payload, idempotencyKey = null, lockToken = null }) {
            return withTransaction(async (connection) => {
                const op = await executeIdempotent({
                    schoolId,
                    userId: teacherId,
                    endpointKey: `POST:/teacher/lessons/${lessonId}/draft/publish`,
                    idempotencyKey,
                    requestPayload: payload,
                    connection,
                    handler: async () => {
                        const { draft } = await assertEditableDraft({
                            schoolId,
                            teacherId,
                            lessonId,
                            expectedRevision: payload.expectedRevision,
                            lockToken,
                            connection
                        });
                        const draftTree = await repository.hydrateVersionTree(schoolId, lessonId, draft.id, connection);
                        const check = await this.validateDraftTree(schoolId, draftTree);
                        if (!check.valid) {
                            throw new UnprocessableEntityError("Lesson draft failed publish validation", "PUBLISH_VALIDATION_FAILED", check);
                        }

                        await executeMutation(
                            `UPDATE lesson_versions
                             SET version_status = 'PUBLISHED',
                                 change_summary = COALESCE(?, change_summary),
                                 published_by = ?,
                                 published_at = CURRENT_TIMESTAMP(3),
                                 revision_number = revision_number + 1
                             WHERE school_id = ? AND id = ?`,
                            [payload.changeSummary ?? null, String(teacherId), String(schoolId), String(draft.id)],
                            connection
                        );

                        await repository.updateLessonPointers({
                            schoolId,
                            lessonId,
                            currentDraftVersionId: null,
                            currentPublishedVersionId: draft.id
                        }, connection);

                        await repository.deleteEditLock(schoolId, draft.id, connection);

                        return {
                            statusCode: 200,
                            body: {
                                lessonId: String(lessonId),
                                publishedVersionId: String(draft.id),
                                versionNumber: Number(draft.versionNumber),
                                versionStatus: "PUBLISHED"
                            }
                        };
                    }
                });
                return op.body;
            });
        },

        async previewLesson({ schoolId, teacherId, lessonId, versionId = null, mode = "student", stageId = null }) {
            const lesson = await assertOwnedLesson(schoolId, teacherId, lessonId);
            const targetVersionId = versionId || lesson.currentPublishedVersionId || lesson.currentDraftVersionId;
            if (!targetVersionId) {
                throw new NotFoundError("Lesson version not found");
            }
            const tree = await repository.hydrateVersionTree(schoolId, lessonId, targetVersionId);
            if (!tree) throw new NotFoundError("Lesson version not found");

            let stages = tree.stages;
            if (stageId) {
                stages = stages.filter((s) => s.id === String(stageId));
            }

            if (mode === "student") {
                stages = stages.map((st) => ({
                    ...st,
                    blocks: st.blocks
                        .filter((b) => b.visibility !== "TEACHER")
                        .map((b) => {
                            const sanitizedContent = { ...(b.contentData || {}) };
                            if (sanitizedContent.activity) {
                                const { correctAnswerOrRules, ...safeActivity } = sanitizedContent.activity;
                                sanitizedContent.activity = safeActivity;
                            }
                            delete sanitizedContent.teacherNotes;
                            delete sanitizedContent.authoringHints;
                            return {
                                ...b,
                                contentData: sanitizedContent,
                                presentation: b.presentation ? {
                                    ...b.presentation,
                                    slides: b.presentation.slides
                                        .filter((sl) => !sl.isHidden)
                                        .map((sl) => {
                                            const { speakerNotes, ...restSlide } = sl;
                                            return restSlide;
                                        })
                                } : null
                            };
                        })
                }));
            }

            return {
                lessonId: String(lessonId),
                versionId: tree.versionId,
                versionNumber: tree.versionNumber,
                mode,
                title: tree.title,
                objectives: tree.objectives,
                stages
            };
        },

        async listVersions({ schoolId, teacherId, lessonId }) {
            await assertOwnedLesson(schoolId, teacherId, lessonId);
            const rows = await repository.listVersions(schoolId, lessonId);
            return rows.map((v) => ({ ...v, versionId: String(v.versionId), versionNumber: Number(v.versionNumber), revisionNumber: Number(v.revisionNumber) }));
        },

        async getVersionDetails({ schoolId, teacherId, lessonId, versionId }) {
            await assertOwnedLesson(schoolId, teacherId, lessonId);
            const tree = await repository.hydrateVersionTree(schoolId, lessonId, versionId);
            if (!tree) throw new NotFoundError("Lesson version not found");
            return tree;
        },

        async compareVersions({ schoolId, teacherId, lessonId, fromVersionId, toVersionId }) {
            await assertOwnedLesson(schoolId, teacherId, lessonId);
            const fromTree = await repository.hydrateVersionTree(schoolId, lessonId, fromVersionId);
            const toTree = await repository.hydrateVersionTree(schoolId, lessonId, toVersionId);
            if (!fromTree || !toTree) throw new NotFoundError("Comparison version not found");

            const countBlocks = (t) => t.stages.reduce((acc, s) => acc + s.blocks.length, 0);
            return {
                lessonId: String(lessonId),
                fromVersion: { versionId: fromTree.versionId, versionNumber: fromTree.versionNumber, title: fromTree.title, durationMinutes: fromTree.durationMinutes, stageCount: fromTree.stages.length, blockCount: countBlocks(fromTree) },
                toVersion: { versionId: toTree.versionId, versionNumber: toTree.versionNumber, title: toTree.title, durationMinutes: toTree.durationMinutes, stageCount: toTree.stages.length, blockCount: countBlocks(toTree) },
                changes: {
                    titleChanged: fromTree.title !== toTree.title,
                    durationDeltaMinutes: toTree.durationMinutes - fromTree.durationMinutes,
                    stageCountDelta: toTree.stages.length - fromTree.stages.length,
                    blockCountDelta: countBlocks(toTree) - countBlocks(fromTree)
                }
            };
        },

        async restoreVersion({ schoolId, teacherId, lessonId, versionId, idempotencyKey = null }) {
            return withTransaction(async (connection) => {
                const op = await executeIdempotent({
                    schoolId,
                    userId: teacherId,
                    endpointKey: `POST:/teacher/lessons/${lessonId}/versions/${versionId}/restore`,
                    idempotencyKey,
                    requestPayload: { versionId },
                    connection,
                    handler: async () => {
                        const lesson = await assertOwnedLesson(schoolId, teacherId, lessonId, connection, true);
                        if (lesson.currentDraftVersionId) {
                            throw new ConflictError("Discard or publish the existing draft before restoring a historical version", null, "DRAFT_ALREADY_EXISTS");
                        }
                        const sourceTree = await repository.hydrateVersionTree(schoolId, lessonId, versionId, connection);
                        if (!sourceTree) throw new NotFoundError("Source lesson version not found");

                        const maxRows = await executeQuery(`SELECT COALESCE(MAX(version_number), 0) AS maxVer FROM lesson_versions WHERE school_id = ? AND lesson_id = ?`, [String(schoolId), String(lessonId)], connection);
                        const nextVerNum = Number(maxRows[0]?.maxVer ?? 0) + 1;

                        const newVer = await repository.createLessonVersion({
                            schoolId,
                            lessonId,
                            versionNumber: nextVerNum,
                            revisionNumber: 1,
                            versionStatus: "DRAFT",
                            titleSnapshot: sourceTree.title,
                            descriptionSnapshot: sourceTree.description,
                            durationMinutes: sourceTree.durationMinutes,
                            changeSummary: `Restored from version ${sourceTree.versionNumber}`,
                            createdBy: teacherId
                        }, connection);

                        await repository.cloneTreeIntoNewVersion({ schoolId, sourceTree, targetVersionId: newVer.id }, connection);
                        await repository.updateLessonPointers({
                            schoolId,
                            lessonId,
                            currentDraftVersionId: newVer.id,
                            currentPublishedVersionId: lesson.currentPublishedVersionId
                        }, connection);

                        const restoredTree = await repository.hydrateVersionTree(schoolId, lessonId, newVer.id, connection);
                        return { statusCode: 201, body: restoredTree };
                    }
                });
                return op.body;
            });
        },

        async cloneLesson({ schoolId, teacherId, lessonId, payload }) {
            return withTransaction(async (connection) => {
                const source = await assertOwnedLesson(schoolId, teacherId, lessonId, connection);
                const sourceVersionId = source.currentPublishedVersionId || source.currentDraftVersionId;
                const sourceTree = await repository.hydrateVersionTree(schoolId, lessonId, sourceVersionId, connection);

                const newLesson = await repository.createLessonIdentity({
                    schoolId,
                    academicYearId: payload.academicYearId ?? source.academicYearId,
                    createdBy: teacherId,
                    classId: payload.classId ?? source.classId,
                    subjectId: payload.subjectId ?? source.subjectId,
                    primaryTopicId: source.primaryTopicId,
                    title: payload.title ?? `${source.title} (Copy)`,
                    description: source.description
                }, connection);

                const newVer = await repository.createLessonVersion({
                    schoolId,
                    lessonId: newLesson.id,
                    versionNumber: 1,
                    revisionNumber: 1,
                    versionStatus: "DRAFT",
                    titleSnapshot: payload.title ?? `${source.title} (Copy)`,
                    descriptionSnapshot: sourceTree?.description ?? null,
                    durationMinutes: sourceTree?.durationMinutes ?? 45,
                    changeSummary: `Cloned from lesson ${lessonId}`,
                    createdBy: teacherId
                }, connection);

                if (sourceTree) {
                    await repository.cloneTreeIntoNewVersion({ schoolId, sourceTree, targetVersionId: newVer.id }, connection);
                } else {
                    await repository.seedDefaultStages({ schoolId, lessonVersionId: newVer.id }, connection);
                }

                await repository.updateLessonPointers({
                    schoolId,
                    lessonId: newLesson.id,
                    currentDraftVersionId: newVer.id,
                    currentPublishedVersionId: null
                }, connection);

                return {
                    lessonId: newLesson.id,
                    publicId: newLesson.publicId,
                    currentDraftVersionId: newVer.id,
                    title: payload.title ?? `${source.title} (Copy)`
                };
            });
        },

        // Cross-module attach for Mod 09 TR-09
        async attachResourceReference({ schoolId, teacherId, lessonId, blockId = null, contentItemId, contentItemVersionId, usageType = "REFERENCE", displayConfig = null, expectedRevision, lockToken = null }) {
            return withTransaction(async (connection) => {
                const { draft } = await assertEditableDraft({ schoolId, teacherId, lessonId, expectedRevision, lockToken, connection });
                const tree = await repository.hydrateVersionTree(schoolId, lessonId, draft.id, connection);

                let targetBlockId = blockId ? String(blockId) : null;
                if (targetBlockId) {
                    const exists = tree.stages.some((st) => st.blocks.some((b) => b.id === targetBlockId));
                    if (!exists) throw new NotFoundError("Target draft block not found");
                } else {
                    const firstStage = tree.stages[0];
                    if (!firstStage) throw new ConflictError("Draft has no stages", null, "NO_STAGES");
                    if (firstStage.blocks.length > 0) {
                        targetBlockId = firstStage.blocks[0].id;
                    } else {
                        const bRes = await executeMutation(
                            `INSERT INTO lesson_blocks (public_id, school_id, lesson_stage_id, block_type, title, visibility, sort_order, duration_minutes, content_data)
                             VALUES (?, ?, ?, 'PDF', 'Attached Teaching Resource', 'ALL', 1, 5, '{}')`,
                            [crypto.randomUUID(), String(schoolId), firstStage.id],
                            connection
                        );
                        targetBlockId = String(bRes.insertId);
                    }
                }

                const res = await executeMutation(
                    `INSERT INTO lesson_block_resource_refs (school_id, lesson_block_id, content_item_id, content_item_version_id, usage_type, display_config)
                     VALUES (?, ?, ?, ?, ?, ?)`,
                    [String(schoolId), targetBlockId, String(contentItemId), String(contentItemVersionId), usageType, displayConfig ? JSON.stringify(displayConfig) : null],
                    connection
                );
                await repository.incrementVersionRevision(schoolId, draft.id, connection);
                return {
                    referenceId: String(res.insertId),
                    lessonId: String(lessonId),
                    lessonBlockId: targetBlockId,
                    contentItemId: String(contentItemId),
                    contentItemVersionId: String(contentItemVersionId),
                    revisionNumber: Number(draft.revisionNumber) + 1
                };
            });
        },

        async checkSchedulingConflicts({ schoolId, teacherId, sectionId, startsAt, endsAt }) {
            const existingSchedules = await executeQuery(
                `SELECT id, lesson_id AS lessonId, starts_at AS startsAt, ends_at AS endsAt
                 FROM lesson_schedules
                 WHERE school_id = ? AND section_id = ? AND schedule_status != 'CANCELLED'
                   AND starts_at < ? AND ends_at > ?`,
                [String(schoolId), String(sectionId), toMysqlDatetime3(endsAt), toMysqlDatetime3(startsAt)]
            );
            const ttConflict = await timetable.checkScheduleConflict({ schoolId, teacherId, sectionId, startsAt, endsAt });
            return {
                hasConflict: existingSchedules.length > 0 || ttConflict.hasConflict,
                existingLessonSchedules: existingSchedules.map((s) => ({ scheduleId: String(s.id), lessonId: String(s.lessonId) })),
                timetableConflict: ttConflict
            };
        },

        async createSchedule({ schoolId, teacherId, lessonId, payload, idempotencyKey = null }) {
            const startMs = new Date(payload.startsAt).getTime();
            const endMs = new Date(payload.endsAt).getTime();
            if (endMs <= startMs) {
                throw new UnprocessableEntityError("endsAt must be strictly after startsAt", "INVALID_SCHEDULE_WINDOW");
            }
            const durationMinutes = Math.round((endMs - startMs) / 60000);

            return withTransaction(async (connection) => {
                const op = await executeIdempotent({
                    schoolId,
                    userId: teacherId,
                    endpointKey: `POST:/teacher/lessons/${lessonId}/schedules`,
                    idempotencyKey,
                    requestPayload: payload,
                    connection,
                    handler: async () => {
                        const lesson = await assertOwnedLesson(schoolId, teacherId, lessonId, connection);
                        const version = await repository.findVersionById(schoolId, lessonId, payload.lessonVersionId, connection);
                        if (!version || version.versionStatus !== "PUBLISHED") {
                            throw new UnprocessableEntityError("Only PUBLISHED lesson versions can be scheduled", "VERSION_NOT_PUBLISHED");
                        }

                        const tzRows = await executeQuery(`SELECT timezone FROM schools WHERE id = ? LIMIT 1`, [String(schoolId)], connection);
                        const schoolDate = getSchoolDate(resolveSafeTimezone(tzRows[0]?.timezone));
                        const taRows = await executeQuery(
                            `SELECT ta.id AS teacherAssignmentId, sec.class_id AS classId, sec.academic_year_id AS academicYearId
                             FROM teacher_assignments ta
                             INNER JOIN sections sec ON sec.id = ta.section_id AND sec.school_id = ta.school_id
                             WHERE ta.school_id = ? AND ta.teacher_id = ? AND ta.section_id = ? AND ta.is_active = 1
                               AND (ta.start_date IS NULL OR ta.start_date <= ?)
                               AND (ta.end_date IS NULL OR ta.end_date >= ?)
                             LIMIT 1`,
                            [String(schoolId), String(teacherId), String(payload.sectionId), schoolDate, schoolDate],
                            connection
                        );
                        if (taRows.length === 0) {
                            throw new ForbiddenError("You are not assigned to this section", "SECTION_ASSIGNMENT_REQUIRED");
                        }

                        const secInfo = taRows[0];
                        if (String(secInfo.classId) !== String(lesson.classId)) {
                            throw new UnprocessableEntityError("Lesson class does not match target section class", "SECTION_CLASS_MISMATCH");
                        }

                        const subAssignRows = await executeQuery(
                            `SELECT id FROM teacher_subject_assignments
                             WHERE school_id = ? AND teacher_id = ? AND section_id = ? AND subject_id = ? AND is_active = 1
                               AND (start_date IS NULL OR start_date <= ?)
                               AND (end_date IS NULL OR end_date >= ?)
                             LIMIT 1`,
                            [String(schoolId), String(teacherId), String(payload.sectionId), String(lesson.subjectId), schoolDate, schoolDate],
                            connection
                        );
                        if (subAssignRows.length === 0) {
                            throw new ForbiddenError("You are not assigned to teach this lesson's subject in this section", "SUBJECT_ASSIGNMENT_REQUIRED");
                        }

                        const overlap = await executeQuery(
                            `SELECT id FROM lesson_schedules
                             WHERE school_id = ? AND section_id = ? AND schedule_status = 'SCHEDULED'
                               AND starts_at < ? AND ends_at > ? LIMIT 1`,
                            [String(schoolId), String(payload.sectionId), toMysqlDatetime3(payload.endsAt), toMysqlDatetime3(payload.startsAt)],
                            connection
                        );
                        if (overlap.length > 0) {
                            throw new ConflictError("Section already has a conflicting scheduled lesson in that time slot", null, "SCHEDULE_CONFLICT");
                        }

                        const publicId = crypto.randomUUID();
                        const res = await executeMutation(
                            `INSERT INTO lesson_schedules (
                                public_id, school_id, academic_year_id, lesson_id, lesson_version_id,
                                teacher_assignment_id, teacher_id, class_id, section_id, subject_id,
                                starts_at, ends_at, duration_minutes, schedule_status, created_by
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SCHEDULED', ?)`,
                            [
                                publicId, String(schoolId), String(secInfo.academicYearId), String(lessonId), String(version.id),
                                String(secInfo.teacherAssignmentId), String(teacherId), String(secInfo.classId), String(payload.sectionId), String(lesson.subjectId),
                                toMysqlDatetime3(payload.startsAt), toMysqlDatetime3(payload.endsAt), durationMinutes, String(teacherId)
                            ],
                            connection
                        );

                        return {
                            statusCode: 201,
                            body: {
                                scheduleId: String(res.insertId),
                                publicId,
                                lessonId: String(lessonId),
                                lessonVersionId: String(version.id),
                                sectionId: String(payload.sectionId),
                                startsAt: new Date(payload.startsAt).toISOString(),
                                endsAt: new Date(payload.endsAt).toISOString(),
                                durationMinutes,
                                scheduleStatus: "SCHEDULED"
                            }
                        };
                    }
                });
                return op.body;
            });
        },

        async listSchedules({ schoolId, teacherId, lessonId }) {
            await assertOwnedLesson(schoolId, teacherId, lessonId);
            const rows = await executeQuery(
                `SELECT ls.*, sec.name AS sectionName, c.name AS className
                 FROM lesson_schedules ls
                 INNER JOIN sections sec ON sec.id = ls.section_id AND sec.school_id = ls.school_id
                 INNER JOIN classes c ON c.id = ls.class_id AND c.school_id = ls.school_id
                 WHERE ls.school_id = ? AND ls.lesson_id = ? AND ls.teacher_id = ?
                 ORDER BY ls.starts_at ASC`,
                [String(schoolId), String(lessonId), String(teacherId)]
            );
            return rows.map((r) => ({
                scheduleId: String(r.id),
                publicId: r.public_id,
                lessonId: String(r.lesson_id),
                lessonVersionId: String(r.lesson_version_id),
                sectionId: String(r.section_id),
                sectionName: r.sectionName,
                classId: String(r.class_id),
                className: r.className,
                startsAt: new Date(r.starts_at).toISOString(),
                endsAt: new Date(r.ends_at).toISOString(),
                durationMinutes: Number(r.duration_minutes),
                scheduleStatus: r.schedule_status
            }));
        },

        async updateSchedule({ schoolId, teacherId, lessonId, scheduleId, payload }) {
            await assertOwnedLesson(schoolId, teacherId, lessonId);
            const rows = await executeQuery(
                `SELECT * FROM lesson_schedules WHERE school_id = ? AND lesson_id = ? AND id = ? AND teacher_id = ? LIMIT 1`,
                [String(schoolId), String(lessonId), String(scheduleId), String(teacherId)]
            );
            if (rows.length === 0) throw new NotFoundError("Lesson schedule not found");
            const current = rows[0];
            if (current.schedule_status !== "SCHEDULED") {
                throw new ConflictError("Only SCHEDULED lessons can be updated", null, "INVALID_SCHEDULE_STATE");
            }
            const nextStart = payload.startsAt || new Date(current.starts_at).toISOString();
            const nextEnd = payload.endsAt || new Date(current.ends_at).toISOString();
            if (new Date(nextEnd) <= new Date(nextStart)) {
                throw new UnprocessableEntityError("endsAt must be after startsAt", "INVALID_SCHEDULE_WINDOW");
            }
            const overlap = await executeQuery(
                `SELECT id FROM lesson_schedules
                 WHERE school_id = ? AND section_id = ? AND id <> ? AND schedule_status = 'SCHEDULED'
                   AND starts_at < ? AND ends_at > ? LIMIT 1`,
                [String(schoolId), String(current.section_id), String(scheduleId), toMysqlDatetime3(nextEnd), toMysqlDatetime3(nextStart)]
            );
            if (overlap.length > 0) {
                throw new ConflictError("Section already has a conflicting scheduled lesson in that time slot", null, "SCHEDULE_CONFLICT");
            }
            const durationMinutes = Math.round((new Date(nextEnd) - new Date(nextStart)) / 60000);
            await executeMutation(
                `UPDATE lesson_schedules SET starts_at = ?, ends_at = ?, duration_minutes = ? WHERE school_id = ? AND id = ?`,
                [toMysqlDatetime3(nextStart), toMysqlDatetime3(nextEnd), durationMinutes, String(schoolId), String(scheduleId)]
            );
            return { scheduleId: String(scheduleId), startsAt: nextStart, endsAt: nextEnd, durationMinutes, scheduleStatus: "SCHEDULED" };
        },

        async cancelSchedule({ schoolId, teacherId, lessonId, scheduleId }) {
            await assertOwnedLesson(schoolId, teacherId, lessonId);
            const rows = await executeQuery(
                `SELECT id, schedule_status AS status FROM lesson_schedules WHERE school_id = ? AND lesson_id = ? AND id = ? AND teacher_id = ? LIMIT 1`,
                [String(schoolId), String(lessonId), String(scheduleId), String(teacherId)]
            );
            if (rows.length === 0) throw new NotFoundError("Lesson schedule not found");
            await executeMutation(
                `UPDATE lesson_schedules SET schedule_status = 'CANCELLED' WHERE school_id = ? AND id = ?`,
                [String(schoolId), String(scheduleId)]
            );
            return { scheduleId: String(scheduleId), scheduleStatus: "CANCELLED" };
        },

        // Cross-Module Integrations (Mod 01, Mod 03, Mod 05)
        async getLessonMetricsForDashboard(schoolId, teacherId) {
            return repository.getLessonMetricsForDashboard(schoolId, teacherId);
        },

        async getRecentDraftsForDashboard(schoolId, teacherId, limit = 50) {
            const rows = await repository.getRecentDraftsForDashboard(schoolId, teacherId, limit);
            return rows.map((r) => ({
                id: String(r.id),
                publicId: r.publicId,
                title: r.title,
                dueAt: null,
                updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
                priority: "MEDIUM",
                status: r.status,
                actionPath: `/teacher/studio/lessons/${r.id}`
            }));
        },

        async getLessonOverlaysForTimetable({ schoolId, teacherId, fromDate, toDate }) {
            const schoolRows = await executeQuery(`SELECT timezone FROM schools WHERE id = ? LIMIT 1`, [String(schoolId)]);
            const tz = resolveSafeTimezone(schoolRows[0]?.timezone);
            const fromUtc = toMysqlDatetime3(localDateTimeToUtcIso(fromDate, "00:00:00", tz));
            const toUtc = toMysqlDatetime3(localDateTimeToUtcIso(toDate, "23:59:59", tz)).replace(".000", ".999");
            const schedules = await repository.getSchedulesForWindow(
                schoolId,
                teacherId,
                fromUtc,
                toUtc
            );
            return {
                status: "OK",
                items: schedules.map((s) => ({
                    scheduleId: String(s.scheduleId),
                    lessonId: String(s.lessonId),
                    lessonVersionId: String(s.lessonVersionId),
                    sectionId: String(s.sectionId),
                    subjectId: String(s.subjectId),
                    startsAt: new Date(s.startsAt).toISOString(),
                    endsAt: new Date(s.endsAt).toISOString(),
                    date: getSchoolDate(tz, new Date(s.startsAt)),
                    status: s.status
                }))
            };
        },

        async getPublishedVersionForLiveClassroom({ schoolId, lessonId, lessonVersionId }) {
            const version = await repository.findVersionById(schoolId, lessonId, lessonVersionId);
            if (!version) throw new NotFoundError("Lesson version not found");
            if (version.versionStatus !== "PUBLISHED") {
                throw new UnprocessableEntityError("Live Classroom requires a PUBLISHED lesson version", "LESSON_VERSION_NOT_PUBLISHED");
            }
            return repository.hydrateVersionTree(schoolId, lessonId, lessonVersionId);
        }
    };
};

export const studioService = createStudioService();
