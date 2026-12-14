import crypto from "node:crypto";
import { executeMutation, executeQuery } from "../../../core/database/query.js";
import { escapeLikePattern, toMysqlDatetime3 } from "../../../core/utils/date-timezone.js";

function parseJson(val, fallback = null) {
    if (val === null || val === undefined) return fallback;
    if (typeof val === "object") return val;
    try {
        return JSON.parse(val);
    } catch {
        return fallback;
    }
}

export const createStudioRepository = (query = executeQuery, mutate = executeMutation) => ({
    async getTeacherContext(schoolId, teacherId) {
        const sections = await query(
            `SELECT DISTINCT
                sec.id AS sectionId,
                sec.name AS sectionName,
                c.id AS classId,
                c.name AS className,
                c.display_order AS displayOrder,
                ay.id AS academicYearId,
                ay.name AS academicYearName
             FROM teacher_assignments ta
             INNER JOIN sections sec ON sec.id = ta.section_id AND sec.school_id = ta.school_id
             INNER JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN academic_years ay ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
             WHERE ta.school_id = ? AND ta.teacher_id = ? AND ta.is_active = 1
             ORDER BY c.display_order ASC, sec.name ASC`,
            [String(schoolId), String(teacherId)]
        );

        const subjects = await query(
            `SELECT DISTINCT
                tsa.section_id AS sectionId,
                sub.id AS subjectId,
                sub.name AS subjectName,
                sub.code AS subjectCode
             FROM teacher_subject_assignments tsa
             INNER JOIN subjects sub ON sub.id = tsa.subject_id AND sub.school_id = tsa.school_id
             WHERE tsa.school_id = ? AND tsa.teacher_id = ? AND tsa.is_active = 1
             ORDER BY sub.name ASC`,
            [String(schoolId), String(teacherId)]
        );

        const academicYears = await query(
            `SELECT id, name, is_current AS isCurrent
             FROM academic_years
             WHERE school_id = ?
             ORDER BY is_current DESC, end_date DESC`,
            [String(schoolId)]
        );

        return { sections, subjects, academicYears };
    },

    async listCurriculumChapters(schoolId, { classId = null, subjectId = null }) {
        const where = ["ch.school_id = ?", "ch.is_active = 1"];
        const params = [String(schoolId)];
        if (classId) {
            where.push("ch.class_id = ?");
            params.push(String(classId));
        }
        if (subjectId) {
            where.push("ch.subject_id = ?");
            params.push(String(subjectId));
        }
        return query(
            `SELECT
                ch.id AS chapterId,
                ch.title,
                ch.display_order AS displayOrder,
                ch.unit_id AS unitId,
                u.title AS unitTitle,
                ch.class_id AS classId,
                ch.subject_id AS subjectId
             FROM curriculum_chapters ch
             INNER JOIN curriculum_units u ON u.id = ch.unit_id AND u.school_id = ch.school_id
             WHERE ${where.join(" AND ")}
             ORDER BY u.display_order ASC, ch.display_order ASC`,
            params
        );
    },

    async listCurriculumTopics(schoolId, { chapterId = null, subjectId = null, classId = null }) {
        const where = ["t.school_id = ?", "t.is_active = 1"];
        const params = [String(schoolId)];
        if (chapterId) {
            where.push("t.chapter_id = ?");
            params.push(String(chapterId));
        }
        if (subjectId) {
            where.push("ch.subject_id = ?");
            params.push(String(subjectId));
        }
        if (classId) {
            where.push("ch.class_id = ?");
            params.push(String(classId));
        }
        return query(
            `SELECT
                t.id AS topicId,
                t.chapter_id AS chapterId,
                ch.title AS chapterTitle,
                ch.class_id AS classId,
                ch.subject_id AS subjectId,
                t.title,
                t.description,
                t.estimated_minutes AS estimatedMinutes,
                t.display_order AS displayOrder
             FROM curriculum_topics t
             INNER JOIN curriculum_chapters ch ON ch.id = t.chapter_id AND ch.school_id = t.school_id
             WHERE ${where.join(" AND ")}
             ORDER BY ch.display_order ASC, t.display_order ASC`,
            params
        );
    },

    async getTopicDetail(schoolId, topicId) {
        const rows = await query(
            `SELECT
                t.id AS topicId,
                t.chapter_id AS chapterId,
                ch.title AS chapterTitle,
                ch.class_id AS classId,
                ch.subject_id AS subjectId,
                t.title,
                t.description,
                t.estimated_minutes AS estimatedMinutes
             FROM curriculum_topics t
             INNER JOIN curriculum_chapters ch ON ch.id = t.chapter_id AND ch.school_id = t.school_id
             WHERE t.school_id = ? AND t.id = ? AND t.is_active = 1
             LIMIT 1`,
            [String(schoolId), String(topicId)]
        );
        if (rows.length === 0) return null;
        const objectives = await query(
            `SELECT id AS objectiveId, code, objective_text AS text, bloom_level AS bloomLevel, display_order AS displayOrder
             FROM learning_objectives
             WHERE school_id = ? AND topic_id = ?
             ORDER BY display_order ASC`,
            [String(schoolId), String(topicId)]
        );
        return { ...rows[0], objectives };
    },

    async searchContentLibrary({ schoolId, teacherId = null, subjectId = null, topicId = null, resourceType = null, search = null, page = 1, limit = 20 }) {
        const where = [
            "ci.school_id = ?",
            "ci.is_archived = 0",
            "ci.approval_status = 'APPROVED'",
            "ci.current_published_version_id IS NOT NULL",
            "(ci.visibility != 'PRIVATE' OR ci.owner_teacher_id = ?)"
        ];
        const params = [String(schoolId), teacherId ? String(teacherId) : "0"];
        if (subjectId) {
            where.push("ci.subject_id = ?");
            params.push(String(subjectId));
        }
        if (topicId) {
            where.push("ci.topic_id = ?");
            params.push(String(topicId));
        }
        if (resourceType) {
            where.push("ci.resource_type = ?");
            params.push(resourceType);
        }
        if (search) {
            const p = `%${escapeLikePattern(search)}%`;
            where.push("(ci.title LIKE ? ESCAPE '\\\\' OR COALESCE(ci.description,'') LIKE ? ESCAPE '\\\\')");
            params.push(p, p);
        }

        const countRows = await query(`SELECT COUNT(*) AS total FROM content_items ci WHERE ${where.join(" AND ")}`, params);
        const total = Number(countRows[0]?.total ?? 0);
        const offset = (page - 1) * limit;

        const items = await query(
            `SELECT
                ci.id AS contentItemId,
                ci.public_id AS publicId,
                ci.subject_id AS subjectId,
                ci.topic_id AS topicId,
                ci.ownership_type AS ownershipType,
                ci.resource_type AS resourceType,
                ci.title,
                ci.description,
                ci.language,
                ci.current_published_version_id AS currentPublishedVersionId,
                ci.updated_at AS updatedAt
             FROM content_items ci
             WHERE ${where.join(" AND ")}
             ORDER BY ci.updated_at DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return { total, items };
    },

    async getContentLibraryVersion(schoolId, contentItemId, versionId) {
        const rows = await query(
            `SELECT
                civ.id AS versionId,
                civ.public_id AS publicId,
                civ.content_item_id AS contentItemId,
                civ.version_number AS versionNumber,
                civ.version_status AS versionStatus,
                civ.content_data AS contentData,
                civ.media_asset_id AS mediaAssetId,
                civ.published_at AS publishedAt,
                ci.title,
                ci.resource_type AS resourceType,
                ci.approval_status AS approvalStatus,
                ci.visibility,
                ci.owner_teacher_id AS ownerTeacherId
             FROM content_item_versions civ
             INNER JOIN content_items ci ON ci.id = civ.content_item_id AND ci.school_id = civ.school_id
             WHERE civ.school_id = ? AND civ.content_item_id = ? AND civ.id = ?
             LIMIT 1`,
            [String(schoolId), String(contentItemId), String(versionId)]
        );
        if (rows.length === 0) return null;
        return {
            ...rows[0],
            contentData: parseJson(rows[0].contentData, {})
        };
    },

    async verifyLessonScopeEntities(schoolId, { academicYearId, classId, subjectId, primaryTopicId = null }, connection = null) {
        const ayRows = await query(`SELECT id FROM academic_years WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(academicYearId)], connection ?? undefined);
        const clsRows = await query(`SELECT id FROM classes WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(classId)], connection ?? undefined);
        const subRows = await query(`SELECT id FROM subjects WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(subjectId)], connection ?? undefined);
        if (ayRows.length === 0 || clsRows.length === 0 || subRows.length === 0) return false;
        if (primaryTopicId) {
            const topRows = await query(`SELECT id FROM curriculum_topics WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(primaryTopicId)], connection ?? undefined);
            if (topRows.length === 0) return false;
        }
        return true;
    },

    async findLessonInSchool(schoolId, lessonId, connection = null, forUpdate = false) {
        const rows = await query(
            `SELECT
                l.id,
                l.public_id AS publicId,
                l.school_id AS schoolId,
                l.academic_year_id AS academicYearId,
                l.created_by AS createdBy,
                l.class_id AS classId,
                l.subject_id AS subjectId,
                l.primary_topic_id AS primaryTopicId,
                l.title,
                l.description,
                l.status,
                l.current_draft_version_id AS currentDraftVersionId,
                l.current_published_version_id AS currentPublishedVersionId,
                l.created_at AS createdAt,
                l.updated_at AS updatedAt,
                c.name AS className,
                sub.name AS subjectName,
                ay.name AS academicYearName
             FROM lessons l
             INNER JOIN classes c ON c.id = l.class_id AND c.school_id = l.school_id
             INNER JOIN subjects sub ON sub.id = l.subject_id AND sub.school_id = l.school_id
             INNER JOIN academic_years ay ON ay.id = l.academic_year_id AND ay.school_id = l.school_id
             WHERE l.school_id = ? AND l.id = ?
             LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
            [String(schoolId), String(lessonId)],
            connection ?? undefined
        );
        return rows[0] ?? null;
    },

    async createLessonIdentity({ schoolId, academicYearId, createdBy, classId, subjectId, primaryTopicId = null, title, description = null }, connection) {
        const publicId = crypto.randomUUID();
        const res = await mutate(
            `INSERT INTO lessons (
                public_id, school_id, academic_year_id, created_by, class_id, subject_id, primary_topic_id, title, description, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')`,
            [publicId, String(schoolId), String(academicYearId), String(createdBy), String(classId), String(subjectId), primaryTopicId ? String(primaryTopicId) : null, title, description],
            connection
        );
        return { id: String(res.insertId), publicId };
    },

    async createLessonVersion({
        schoolId,
        lessonId,
        versionNumber,
        revisionNumber = 1,
        versionStatus = "DRAFT",
        titleSnapshot,
        descriptionSnapshot = null,
        durationMinutes = 45,
        changeSummary = null,
        createdBy
    }, connection) {
        const publicId = crypto.randomUUID();
        const res = await mutate(
            `INSERT INTO lesson_versions (
                public_id, school_id, lesson_id, version_number, revision_number, version_status,
                title_snapshot, description_snapshot, duration_minutes, change_summary, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                publicId,
                String(schoolId),
                String(lessonId),
                Number(versionNumber),
                Number(revisionNumber),
                versionStatus,
                titleSnapshot,
                descriptionSnapshot,
                Number(durationMinutes),
                changeSummary,
                String(createdBy)
            ],
            connection
        );
        return { id: String(res.insertId), publicId };
    },

    async updateLessonPointers({ schoolId, lessonId, currentDraftVersionId, currentPublishedVersionId }, connection) {
        await mutate(
            `UPDATE lessons
             SET current_draft_version_id = ?,
                 current_published_version_id = ?
             WHERE school_id = ? AND id = ?`,
            [
                currentDraftVersionId ? String(currentDraftVersionId) : null,
                currentPublishedVersionId ? String(currentPublishedVersionId) : null,
                String(schoolId),
                String(lessonId)
            ],
            connection
        );
    },

    async seedDefaultStages({ schoolId, lessonVersionId }, connection) {
        const defaults = [
            { stageType: "WARM_UP", title: "Warm Up & Hook", duration: 5 },
            { stageType: "EXPLAIN", title: "Concept Explanation", duration: 15 },
            { stageType: "GUIDED_PRACTICE", title: "Guided Practice", duration: 15 },
            { stageType: "CHECK_FOR_UNDERSTANDING", title: "Check for Understanding", duration: 5 },
            { stageType: "SUMMARY", title: "Lesson Wrap-Up", duration: 5 }
        ];
        for (let i = 0; i < defaults.length; i += 1) {
            const st = defaults[i];
            await mutate(
                `INSERT INTO lesson_stages (
                    public_id, school_id, lesson_version_id, stage_type, title, sort_order, estimated_duration_minutes
                ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [crypto.randomUUID(), String(schoolId), String(lessonVersionId), st.stageType, st.title, i + 1, st.duration],
                connection
            );
        }
    },

    async listLessons({ schoolId, teacherId, classId = null, subjectId = null, topicId = null, status = "ACTIVE", versionStatus = "ALL", search = null, page = 1, limit = 20 }) {
        const where = ["l.school_id = ?", "l.created_by = ?"];
        const params = [String(schoolId), String(teacherId)];

        if (status !== "ALL") {
            where.push("l.status = ?");
            params.push(status);
        }
        if (classId) {
            where.push("l.class_id = ?");
            params.push(String(classId));
        }
        if (subjectId) {
            where.push("l.subject_id = ?");
            params.push(String(subjectId));
        }
        if (topicId) {
            where.push("l.primary_topic_id = ?");
            params.push(String(topicId));
        }
        if (versionStatus === "DRAFT") {
            where.push("l.current_draft_version_id IS NOT NULL");
        } else if (versionStatus === "PUBLISHED") {
            where.push("l.current_published_version_id IS NOT NULL");
        }
        if (search) {
            const p = `%${escapeLikePattern(search)}%`;
            where.push("(l.title LIKE ? ESCAPE '\\\\' OR COALESCE(l.description,'') LIKE ? ESCAPE '\\\\')");
            params.push(p, p);
        }

        const countRows = await query(`SELECT COUNT(*) AS total FROM lessons l WHERE ${where.join(" AND ")}`, params);
        const total = Number(countRows[0]?.total ?? 0);
        const offset = (page - 1) * limit;

        const rows = await query(
            `SELECT
                l.id AS lessonId,
                l.public_id AS publicId,
                l.title,
                l.description,
                l.status,
                l.class_id AS classId,
                c.name AS className,
                l.subject_id AS subjectId,
                sub.name AS subjectName,
                l.primary_topic_id AS primaryTopicId,
                l.current_draft_version_id AS currentDraftVersionId,
                l.current_published_version_id AS currentPublishedVersionId,
                lv_draft.revision_number AS draftRevision,
                lv_pub.version_number AS publishedVersionNumber,
                l.updated_at AS updatedAt
             FROM lessons l
             INNER JOIN classes c ON c.id = l.class_id AND c.school_id = l.school_id
             INNER JOIN subjects sub ON sub.id = l.subject_id AND sub.school_id = l.school_id
             LEFT JOIN lesson_versions lv_draft ON lv_draft.id = l.current_draft_version_id AND lv_draft.school_id = l.school_id
             LEFT JOIN lesson_versions lv_pub ON lv_pub.id = l.current_published_version_id AND lv_pub.school_id = l.school_id
             WHERE ${where.join(" AND ")}
             ORDER BY l.updated_at DESC, l.id DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );

        return { total, rows };
    },

    async findVersionById(schoolId, lessonId, versionId, connection = null, forUpdate = false) {
        const rows = await query(
            `SELECT
                id,
                public_id AS publicId,
                school_id AS schoolId,
                lesson_id AS lessonId,
                version_number AS versionNumber,
                revision_number AS revisionNumber,
                version_status AS versionStatus,
                title_snapshot AS title,
                description_snapshot AS description,
                duration_minutes AS durationMinutes,
                change_summary AS changeSummary,
                created_by AS createdBy,
                created_at AS createdAt,
                published_by AS publishedBy,
                published_at AS publishedAt
             FROM lesson_versions
             WHERE school_id = ? AND lesson_id = ? AND id = ?
             LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
            [String(schoolId), String(lessonId), String(versionId)],
            connection ?? undefined
        );
        return rows[0] ?? null;
    },

    async listVersions(schoolId, lessonId) {
        return query(
            `SELECT
                id AS versionId,
                public_id AS publicId,
                version_number AS versionNumber,
                revision_number AS revisionNumber,
                version_status AS versionStatus,
                title_snapshot AS title,
                duration_minutes AS durationMinutes,
                change_summary AS changeSummary,
                created_at AS createdAt,
                published_at AS publishedAt
             FROM lesson_versions
             WHERE school_id = ? AND lesson_id = ?
             ORDER BY version_number DESC`,
            [String(schoolId), String(lessonId)]
        );
    },

    async hydrateVersionTree(schoolId, lessonId, versionId, connection = null) {
        const version = await this.findVersionById(schoolId, lessonId, versionId, connection);
        if (!version) return null;

        const objectives = await query(
            `SELECT id, curriculum_objective_id AS curriculumObjectiveId, objective_text_snapshot AS text, source_type AS sourceType, sort_order AS sortOrder
             FROM lesson_objectives
             WHERE school_id = ? AND lesson_version_id = ?
             ORDER BY sort_order ASC`,
            [String(schoolId), String(versionId)],
            connection ?? undefined
        );

        const topics = await query(
            `SELECT lvt.id, lvt.topic_id AS topicId, lvt.is_primary AS isPrimary, ct.title
             FROM lesson_version_topics lvt
             INNER JOIN curriculum_topics ct ON ct.id = lvt.topic_id AND ct.school_id = lvt.school_id
             WHERE lvt.school_id = ? AND lvt.lesson_version_id = ?
             ORDER BY lvt.is_primary DESC, lvt.id ASC`,
            [String(schoolId), String(versionId)],
            connection ?? undefined
        );

        const stages = await query(
            `SELECT id, public_id AS publicId, stage_type AS stageType, title, description, sort_order AS sortOrder, estimated_duration_minutes AS estimatedDurationMinutes, stage_config AS stageConfig
             FROM lesson_stages
             WHERE school_id = ? AND lesson_version_id = ?
             ORDER BY sort_order ASC, id ASC`,
            [String(schoolId), String(versionId)],
            connection ?? undefined
        );

        const stageIds = stages.map((s) => String(s.id));
        let blocks = [];
        if (stageIds.length > 0) {
            const ph = stageIds.map(() => "?").join(", ");
            blocks = await query(
                `SELECT id, public_id AS publicId, lesson_stage_id AS lessonStageId, block_type AS blockType, title, visibility, sort_order AS sortOrder, duration_minutes AS durationMinutes, content_data AS contentData, display_config AS displayConfig
                 FROM lesson_blocks
                 WHERE school_id = ? AND lesson_stage_id IN (${ph})
                 ORDER BY sort_order ASC, id ASC`,
                [String(schoolId), ...stageIds],
                connection ?? undefined
            );
        }

        const blockIds = blocks.map((b) => String(b.id));
        let resourceRefs = [];
        let mediaRefs = [];
        let presentations = [];
        let slides = [];
        let elements = [];
        let elementMediaRefs = [];

        if (blockIds.length > 0) {
            const bph = blockIds.map(() => "?").join(", ");
            resourceRefs = await query(
                `SELECT r.id, r.lesson_block_id AS lessonBlockId, r.content_item_id AS contentItemId, r.content_item_version_id AS contentItemVersionId, r.usage_type AS usageType, r.display_config AS displayConfig, ci.title AS resourceTitle, civ.version_number AS versionNumber
                 FROM lesson_block_resource_refs r
                 INNER JOIN content_items ci ON ci.id = r.content_item_id AND ci.school_id = r.school_id
                 INNER JOIN content_item_versions civ ON civ.id = r.content_item_version_id AND civ.school_id = r.school_id
                 WHERE r.school_id = ? AND r.lesson_block_id IN (${bph})`,
                [String(schoolId), ...blockIds],
                connection ?? undefined
            );

            mediaRefs = await query(
                `SELECT r.id, r.lesson_block_id AS lessonBlockId, r.media_asset_id AS mediaAssetId, ma.processing_status AS processingStatus, ma.scan_status AS scanStatus, ma.mime_type AS mimeType, ma.original_filename AS originalFilename
                 FROM lesson_block_media_refs r
                 INNER JOIN media_assets ma ON ma.id = r.media_asset_id AND ma.school_id = r.school_id
                 WHERE r.school_id = ? AND r.lesson_block_id IN (${bph})`,
                [String(schoolId), ...blockIds],
                connection ?? undefined
            );

            presentations = await query(
                `SELECT id, public_id AS publicId, lesson_block_id AS lessonBlockId, title, canvas_width AS canvasWidth, canvas_height AS canvasHeight, theme_config AS themeConfig
                 FROM presentations
                 WHERE school_id = ? AND lesson_block_id IN (${bph})`,
                [String(schoolId), ...blockIds],
                connection ?? undefined
            );
        }

        const presIds = presentations.map((p) => String(p.id));
        if (presIds.length > 0) {
            const pph = presIds.map(() => "?").join(", ");
            slides = await query(
                `SELECT id, public_id AS publicId, presentation_id AS presentationId, slide_number AS slideNumber, title, layout, background_config AS backgroundConfig, transition_config AS transitionConfig, speaker_notes AS speakerNotes, is_hidden AS isHidden
                 FROM presentation_slides
                 WHERE school_id = ? AND presentation_id IN (${pph})
                 ORDER BY slide_number ASC, id ASC`,
                [String(schoolId), ...presIds],
                connection ?? undefined
            );
        }

        const slideIds = slides.map((s) => String(s.id));
        if (slideIds.length > 0) {
            const sph = slideIds.map(() => "?").join(", ");
            elements = await query(
                `SELECT id, public_id AS publicId, slide_id AS slideId, element_type AS elementType, x, y, width, height, rotation, layer_order AS layerOrder, element_data AS elementData, style_config AS styleConfig, animation_config AS animationConfig
                 FROM slide_elements
                 WHERE school_id = ? AND slide_id IN (${sph})
                 ORDER BY layer_order ASC, id ASC`,
                [String(schoolId), ...slideIds],
                connection ?? undefined
            );
        }

        const elIds = elements.map((e) => String(e.id));
        if (elIds.length > 0) {
            const eph = elIds.map(() => "?").join(", ");
            elementMediaRefs = await query(
                `SELECT id, slide_element_id AS slideElementId, media_asset_id AS mediaAssetId
                 FROM slide_element_media_refs
                 WHERE school_id = ? AND slide_element_id IN (${eph})`,
                [String(schoolId), ...elIds],
                connection ?? undefined
            );
        }

        const hydratedSlides = slides.map((sl) => ({
            id: String(sl.id),
            publicId: sl.publicId,
            presentationId: String(sl.presentationId),
            slideNumber: Number(sl.slideNumber),
            title: sl.title ?? null,
            layout: sl.layout,
            backgroundConfig: parseJson(sl.backgroundConfig, null),
            transitionConfig: parseJson(sl.transitionConfig, null),
            speakerNotes: sl.speakerNotes ?? null,
            isHidden: Boolean(sl.isHidden),
            elements: elements
                .filter((el) => String(el.slideId) === String(sl.id))
                .map((el) => ({
                    id: String(el.id),
                    publicId: el.publicId,
                    elementType: el.elementType,
                    x: Number(el.x),
                    y: Number(el.y),
                    width: Number(el.width),
                    height: Number(el.height),
                    rotation: Number(el.rotation),
                    layerOrder: Number(el.layerOrder),
                    elementData: parseJson(el.elementData, {}),
                    styleConfig: parseJson(el.styleConfig, null),
                    animationConfig: parseJson(el.animationConfig, null),
                    mediaAssetIds: elementMediaRefs
                        .filter((r) => String(r.slideElementId) === String(el.id))
                        .map((r) => String(r.mediaAssetId))
                }))
        }));

        const hydratedPresentations = presentations.map((p) => ({
            id: String(p.id),
            publicId: p.publicId,
            lessonBlockId: String(p.lessonBlockId),
            title: p.title,
            canvasWidth: Number(p.canvasWidth),
            canvasHeight: Number(p.canvasHeight),
            themeConfig: parseJson(p.themeConfig, null),
            slides: hydratedSlides.filter((sl) => sl.presentationId === String(p.id))
        }));

        const hydratedStages = stages.map((st) => ({
            id: String(st.id),
            publicId: st.publicId,
            stageType: st.stageType,
            title: st.title,
            description: st.description ?? null,
            sortOrder: Number(st.sortOrder),
            estimatedDurationMinutes: Number(st.estimatedDurationMinutes ?? 0),
            stageConfig: parseJson(st.stageConfig, null),
            blocks: blocks
                .filter((b) => String(b.lessonStageId) === String(st.id))
                .map((b) => ({
                    id: String(b.id),
                    publicId: b.publicId,
                    blockType: b.blockType,
                    title: b.title,
                    visibility: b.visibility,
                    sortOrder: Number(b.sortOrder),
                    durationMinutes: Number(b.durationMinutes ?? 0),
                    contentData: parseJson(b.contentData, {}),
                    displayConfig: parseJson(b.displayConfig, null),
                    mediaRefs: mediaRefs.filter((m) => String(m.lessonBlockId) === String(b.id)).map((m) => ({
                        mediaAssetId: String(m.mediaAssetId),
                        processingStatus: m.processingStatus,
                        scanStatus: m.scanStatus,
                        mimeType: m.mimeType,
                        originalFilename: m.originalFilename
                    })),
                    resourceRefs: resourceRefs.filter((r) => String(r.lessonBlockId) === String(b.id)).map((r) => ({
                        id: String(r.id),
                        contentItemId: String(r.contentItemId),
                        contentItemVersionId: String(r.contentItemVersionId),
                        usageType: r.usageType,
                        resourceTitle: r.resourceTitle,
                        versionNumber: Number(r.versionNumber),
                        displayConfig: parseJson(r.displayConfig, null)
                    })),
                    presentation: hydratedPresentations.find((p) => p.lessonBlockId === String(b.id)) ?? null
                }))
        }));

        return {
            versionId: String(version.id),
            publicId: version.publicId,
            lessonId: String(version.lessonId),
            versionNumber: Number(version.versionNumber),
            revisionNumber: Number(version.revisionNumber),
            versionStatus: version.versionStatus,
            title: version.title,
            description: version.description ?? null,
            durationMinutes: Number(version.durationMinutes),
            changeSummary: version.changeSummary ?? null,
            publishedAt: version.publishedAt ? new Date(version.publishedAt).toISOString() : null,
            objectives: objectives.map((o) => ({
                id: String(o.id),
                curriculumObjectiveId: o.curriculumObjectiveId ? String(o.curriculumObjectiveId) : null,
                text: o.text,
                sourceType: o.sourceType
            })),
            topics: topics.map((t) => ({
                topicId: String(t.topicId),
                title: t.title,
                isPrimary: Boolean(t.isPrimary)
            })),
            stages: hydratedStages
        };
    },

    async getEditLock(schoolId, lessonVersionId, connection = null, forUpdate = false) {
        const rows = await query(
            `SELECT id, locked_by AS lockedBy, lock_token_hash AS lockTokenHash, acquired_at AS acquiredAt, expires_at AS expiresAt, last_heartbeat_at AS lastHeartbeatAt
             FROM lesson_edit_locks
             WHERE school_id = ? AND lesson_version_id = ?
             LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
            [String(schoolId), String(lessonVersionId)],
            connection ?? undefined
        );
        return rows[0] ?? null;
    },

    async upsertEditLock({ schoolId, lessonVersionId, userId, tokenHash, expiresAt }, connection) {
        const existing = await this.getEditLock(schoolId, lessonVersionId, connection, true);
        if (existing) {
            await mutate(
                `UPDATE lesson_edit_locks
                 SET locked_by = ?, lock_token_hash = ?, acquired_at = CURRENT_TIMESTAMP(3), expires_at = ?, last_heartbeat_at = CURRENT_TIMESTAMP(3)
                 WHERE school_id = ? AND lesson_version_id = ?`,
                [String(userId), tokenHash, toMysqlDatetime3(expiresAt), String(schoolId), String(lessonVersionId)],
                connection
            );
        } else {
            await mutate(
                `INSERT INTO lesson_edit_locks (school_id, lesson_version_id, locked_by, lock_token_hash, expires_at)
                 VALUES (?, ?, ?, ?, ?)`,
                [String(schoolId), String(lessonVersionId), String(userId), tokenHash, toMysqlDatetime3(expiresAt)],
                connection
            );
        }
    },

    async renewEditLock({ schoolId, lessonVersionId, expiresAt }, connection) {
        await mutate(
            `UPDATE lesson_edit_locks
             SET expires_at = ?, last_heartbeat_at = CURRENT_TIMESTAMP(3)
             WHERE school_id = ? AND lesson_version_id = ?`,
            [toMysqlDatetime3(expiresAt), String(schoolId), String(lessonVersionId)],
            connection
        );
    },

    async deleteEditLock(schoolId, lessonVersionId, connection = null) {
        await mutate(
            `DELETE FROM lesson_edit_locks
             WHERE school_id = ? AND lesson_version_id = ?`,
            [String(schoolId), String(lessonVersionId)],
            connection ?? undefined
        );
    },

    async incrementVersionRevision(schoolId, versionId, connection) {
        await mutate(
            `UPDATE lesson_versions SET revision_number = revision_number + 1 WHERE school_id = ? AND id = ?`,
            [String(schoolId), String(versionId)],
            connection
        );
    },

    async cloneBlocksIntoStage({ schoolId, blocks, targetStageId, startSortOrder = 1, appendCopySuffix = false }, connection) {
        const clonedBlocks = [];

        for (let bIdx = 0; bIdx < (blocks || []).length; bIdx += 1) {
            const blk = blocks[bIdx];
            const sortOrder = Number(startSortOrder) + bIdx;
            const title = appendCopySuffix ? `${blk.title} (Copy)` : blk.title;

            const blkRes = await mutate(
                `INSERT INTO lesson_blocks (public_id, school_id, lesson_stage_id, block_type, title, visibility, sort_order, duration_minutes, content_data, display_config)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    crypto.randomUUID(),
                    String(schoolId),
                    String(targetStageId),
                    blk.blockType,
                    title,
                    blk.visibility || "ALL",
                    sortOrder,
                    blk.durationMinutes ?? 5,
                    JSON.stringify(blk.contentData ?? {}),
                    blk.displayConfig ? JSON.stringify(blk.displayConfig) : null
                ],
                connection
            );
            const newBlockId = String(blkRes.insertId);
            clonedBlocks.push({ id: newBlockId, sortOrder });

            for (const ref of blk.resourceRefs || []) {
                await mutate(
                    `INSERT INTO lesson_block_resource_refs (school_id, lesson_block_id, content_item_id, content_item_version_id, usage_type, display_config)
                     VALUES (?, ?, ?, ?, ?, ?)`,
                    [String(schoolId), newBlockId, String(ref.contentItemId), String(ref.contentItemVersionId), ref.usageType || "REFERENCE", ref.displayConfig ? JSON.stringify(ref.displayConfig) : null],
                    connection
                );
            }

            for (const mref of blk.mediaRefs || []) {
                await mutate(
                    `INSERT INTO lesson_block_media_refs (school_id, lesson_block_id, media_asset_id) VALUES (?, ?, ?)`,
                    [String(schoolId), newBlockId, String(mref.mediaAssetId)],
                    connection
                );
            }

            if (blk.presentation) {
                const pRes = await mutate(
                    `INSERT INTO presentations (public_id, school_id, lesson_block_id, title, canvas_width, canvas_height, theme_config)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`,
                    [crypto.randomUUID(), String(schoolId), newBlockId, blk.presentation.title, blk.presentation.canvasWidth || 1280, blk.presentation.canvasHeight || 720, blk.presentation.themeConfig ? JSON.stringify(blk.presentation.themeConfig) : null],
                    connection
                );
                const newPresId = String(pRes.insertId);

                for (let slIdx = 0; slIdx < (blk.presentation.slides || []).length; slIdx += 1) {
                    const sl = blk.presentation.slides[slIdx];
                    const slRes = await mutate(
                        `INSERT INTO presentation_slides (public_id, school_id, presentation_id, slide_number, title, layout, background_config, transition_config, speaker_notes, is_hidden)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [crypto.randomUUID(), String(schoolId), newPresId, slIdx + 1, sl.title ?? null, sl.layout || "DEFAULT", sl.backgroundConfig ? JSON.stringify(sl.backgroundConfig) : null, sl.transitionConfig ? JSON.stringify(sl.transitionConfig) : null, sl.speakerNotes ?? null, sl.isHidden ? 1 : 0],
                        connection
                    );
                    const newSlideId = String(slRes.insertId);

                    for (let elIdx = 0; elIdx < (sl.elements || []).length; elIdx += 1) {
                        const el = sl.elements[elIdx];
                        const elRes = await mutate(
                            `INSERT INTO slide_elements (public_id, school_id, slide_id, element_type, x, y, width, height, rotation, layer_order, element_data, style_config, animation_config)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                            [crypto.randomUUID(), String(schoolId), newSlideId, el.elementType, el.x ?? 0, el.y ?? 0, el.width ?? 200, el.height ?? 100, el.rotation ?? 0, elIdx + 1, JSON.stringify(el.elementData ?? {}), el.styleConfig ? JSON.stringify(el.styleConfig) : null, el.animationConfig ? JSON.stringify(el.animationConfig) : null],
                            connection
                        );
                        const newElId = String(elRes.insertId);
                        for (const mId of el.mediaAssetIds || []) {
                            await mutate(
                                `INSERT INTO slide_element_media_refs (school_id, slide_element_id, media_asset_id) VALUES (?, ?, ?)`,
                                [String(schoolId), newElId, String(mId)],
                                connection
                            );
                        }
                    }
                }
            }
        }

        return clonedBlocks;
    },

    async cloneTreeIntoNewVersion({ schoolId, sourceTree, targetVersionId }, connection) {
        for (let i = 0; i < (sourceTree.objectives || []).length; i += 1) {
            const o = sourceTree.objectives[i];
            await mutate(
                `INSERT INTO lesson_objectives (school_id, lesson_version_id, curriculum_objective_id, objective_text_snapshot, source_type, sort_order)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [String(schoolId), String(targetVersionId), o.curriculumObjectiveId || null, o.text, o.sourceType || "CUSTOM", i + 1],
                connection
            );
        }

        for (const t of sourceTree.topics || []) {
            await mutate(
                `INSERT INTO lesson_version_topics (school_id, lesson_version_id, topic_id, is_primary)
                 VALUES (?, ?, ?, ?)`,
                [String(schoolId), String(targetVersionId), String(t.topicId), t.isPrimary ? 1 : 0],
                connection
            );
        }

        for (let sIdx = 0; sIdx < (sourceTree.stages || []).length; sIdx += 1) {
            const st = sourceTree.stages[sIdx];
            const stRes = await mutate(
                `INSERT INTO lesson_stages (public_id, school_id, lesson_version_id, stage_type, title, description, sort_order, estimated_duration_minutes, stage_config)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [crypto.randomUUID(), String(schoolId), String(targetVersionId), st.stageType, st.title, st.description ?? null, sIdx + 1, st.estimatedDurationMinutes ?? 10, st.stageConfig ? JSON.stringify(st.stageConfig) : null],
                connection
            );
            const newStageId = String(stRes.insertId);

            await this.cloneBlocksIntoStage(
                { schoolId, blocks: st.blocks || [], targetStageId: newStageId },
                connection
            );
        }
    },

    // Dashboard & Cross-Module Queries
    async getLessonMetricsForDashboard(schoolId, teacherId) {
        const rows = await query(
            `SELECT
                SUM(CASE WHEN l.current_draft_version_id IS NOT NULL AND l.status = 'ACTIVE' THEN 1 ELSE 0 END) AS draftLessons,
                SUM(CASE WHEN l.current_published_version_id IS NOT NULL AND l.status = 'ACTIVE' THEN 1 ELSE 0 END) AS publishedLessons
             FROM lessons l
             WHERE l.school_id = ? AND l.created_by = ?`,
            [String(schoolId), String(teacherId)]
        );
        return {
            draftLessons: Number(rows[0]?.draftLessons ?? 0),
            publishedLessons: Number(rows[0]?.publishedLessons ?? 0)
        };
    },

    async getRecentDraftsForDashboard(schoolId, teacherId, limit = 50) {
        return query(
            `SELECT
                l.id,
                l.public_id AS publicId,
                l.title,
                l.updated_at AS updatedAt,
                'DRAFT' AS status
             FROM lessons l
             INNER JOIN lesson_versions lv ON lv.id = l.current_draft_version_id AND lv.school_id = l.school_id
             WHERE l.school_id = ?
               AND l.created_by = ?
               AND l.status = 'ACTIVE'
             ORDER BY l.updated_at DESC
             LIMIT ?`,
            [String(schoolId), String(teacherId), Number(limit)]
        );
    },

    async getSchedulesForWindow(schoolId, teacherId, fromIso, toIso) {
        return query(
            `SELECT
                ls.id AS scheduleId,
                ls.lesson_id AS lessonId,
                ls.lesson_version_id AS lessonVersionId,
                ls.section_id AS sectionId,
                ls.subject_id AS subjectId,
                ls.starts_at AS startsAt,
                ls.ends_at AS endsAt,
                ls.schedule_status AS status,
                l.title AS lessonTitle
             FROM lesson_schedules ls
             INNER JOIN lessons l ON l.id = ls.lesson_id AND l.school_id = ls.school_id
             WHERE ls.school_id = ?
               AND ls.teacher_id = ?
               AND ls.schedule_status != 'CANCELLED'
               AND ls.starts_at >= ?
               AND ls.starts_at <= ?
             ORDER BY ls.starts_at ASC`,
            [String(schoolId), String(teacherId), fromIso, toIso]
        );
    }
});

export const studioRepository = createStudioRepository();
