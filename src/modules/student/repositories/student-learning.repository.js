import { executeMutation, executeQuery } from "../../../core/database/query.js";
import { escapeLikePattern } from "../../../core/utils/date-timezone.js";

function parseJson(val, fallback) {
    if (val === null || val === undefined) return fallback;
    if (typeof val === "object") return val;
    try {
        return JSON.parse(val);
    } catch {
        return fallback;
    }
}

function buildEnrollmentScopeCondition(enrollments, lessonAlias = "l") {
    if (!enrollments || enrollments.length === 0) {
        return { sql: "1 = 0", params: [] };
    }
    const clauses = [];
    const params = [];
    for (const enr of enrollments) {
        clauses.push(`(${lessonAlias}.class_id = ? AND ${lessonAlias}.academic_year_id = ?)`);
        params.push(String(enr.classId), String(enr.academicYearId));
    }
    return { sql: `(${clauses.join(" OR ")})`, params };
}

export const createStudentLearningRepository = (query = executeQuery, mutate = executeMutation) => ({
    async listSectionAssignedSubjectIds(schoolId, enrollments, executor = null) {
        if (!enrollments || enrollments.length === 0) {
            return new Map();
        }
        const map = new Map();
        for (const enr of enrollments) {
            const key = `${enr.sectionId}:${enr.academicYearId}`;
            const tsaRows = await query(
                `SELECT DISTINCT subject_id AS subjectId
                 FROM teacher_subject_assignments
                 WHERE school_id = ?
                   AND section_id = ?
                   AND academic_year_id = ?`,
                [String(schoolId), String(enr.sectionId), String(enr.academicYearId)],
                executor
            );
            const schedRows = await query(
                `SELECT DISTINCT subject_id AS subjectId
                 FROM lesson_schedules
                 WHERE school_id = ?
                   AND section_id = ?
                   AND academic_year_id = ?
                   AND schedule_status <> 'CANCELLED'`,
                [String(schoolId), String(enr.sectionId), String(enr.academicYearId)],
                executor
            );
            if (tsaRows.length === 0 && schedRows.length === 0) {
                map.set(key, null); // Unrestricted at section-subject level when no TSA rows exist
            } else {
                const set = new Set();
                for (const r of tsaRows) set.add(String(r.subjectId));
                for (const r of schedRows) set.add(String(r.subjectId));
                map.set(key, set);
            }
        }
        return map;
    },

    async listAccessiblePublishedLessons({
        schoolId,
        studentId,
        enrollments,
        subjectId = null,
        topicId = null,
        status = "ALL",
        search = null,
        offset = 0,
        limit = 20
    }, executor = null) {
        if (!enrollments || enrollments.length === 0) {
            return { rows: [], total: 0 };
        }

        const subjectRestrictionMap = await this.listSectionAssignedSubjectIds(schoolId, enrollments, executor);
        const scopeClauses = [];
        const scopeParams = [];
        for (const enr of enrollments) {
            const key = `${enr.sectionId}:${enr.academicYearId}`;
            const allowedSubjects = subjectRestrictionMap.get(key);
            // Enforce explicit teacher-to-section lesson publications when present:
            // If a lesson has any rows in lesson_publications, ONLY students enrolled in a PUBLISHED section may see it.
            // Legacy lessons with zero rows in lesson_publications remain class/year scoped for backwards compatibility.
            const sectionPubGuard = `(NOT EXISTS (SELECT 1 FROM lesson_publications lp_any WHERE lp_any.school_id = l.school_id AND lp_any.lesson_id = l.id) OR EXISTS (SELECT 1 FROM lesson_publications lp_ok WHERE lp_ok.school_id = l.school_id AND lp_ok.lesson_id = l.id AND lp_ok.section_id = ? AND lp_ok.status = 'PUBLISHED'))`;
            if (allowedSubjects === null) {
                scopeClauses.push(`(l.class_id = ? AND l.academic_year_id = ? AND ${sectionPubGuard})`);
                scopeParams.push(String(enr.classId), String(enr.academicYearId), String(enr.sectionId));
            } else if (allowedSubjects && allowedSubjects.size > 0) {
                const subList = [...allowedSubjects];
                scopeClauses.push(`(l.class_id = ? AND l.academic_year_id = ? AND l.subject_id IN (${subList.map(() => "?").join(", ")}) AND ${sectionPubGuard})`);
                scopeParams.push(String(enr.classId), String(enr.academicYearId), ...subList, String(enr.sectionId));
            }
        }

        if (scopeClauses.length === 0) {
            return { rows: [], total: 0 };
        }

        const where = [
            "l.school_id = ?",
            "l.status = 'ACTIVE'",
            "l.current_published_version_id IS NOT NULL",
            "lv.version_status = 'PUBLISHED'",
            `(${scopeClauses.join(" OR ")})`
        ];
        const params = [String(schoolId), ...scopeParams];

        if (subjectId) {
            where.push("l.subject_id = ?");
            params.push(String(subjectId));
        }
        if (topicId) {
            where.push(`(l.primary_topic_id = ? OR EXISTS (
                SELECT 1 FROM lesson_version_topics lvt
                WHERE lvt.school_id = l.school_id
                  AND lvt.lesson_version_id = lv.id
                  AND lvt.topic_id = ?
            ))`);
            params.push(String(topicId), String(topicId));
        }
        if (search) {
            const pat = `%${escapeLikePattern(search)}%`;
            where.push("(lv.title_snapshot LIKE ? ESCAPE '\\\\' OR COALESCE(lv.description_snapshot, '') LIKE ? ESCAPE '\\\\')");
            params.push(pat, pat);
        }
        if (status === "NOT_STARTED") {
            where.push("(slp.id IS NULL OR slp.progress_state = 'NOT_STARTED')");
        } else if (status === "IN_PROGRESS") {
            where.push("slp.progress_state = 'IN_PROGRESS'");
        } else if (status === "COMPLETED") {
            where.push("slp.progress_state = 'COMPLETED'");
        }

        const baseJoins = `
            FROM lessons l
            INNER JOIN lesson_versions lv
                ON lv.id = l.current_published_version_id
               AND lv.school_id = l.school_id
               AND lv.lesson_id = l.id
            INNER JOIN classes c ON c.id = l.class_id AND c.school_id = l.school_id
            INNER JOIN subjects sub ON sub.id = l.subject_id AND sub.school_id = l.school_id
            INNER JOIN academic_years ay ON ay.id = l.academic_year_id AND ay.school_id = l.school_id
            LEFT JOIN curriculum_topics ct ON ct.id = l.primary_topic_id AND ct.school_id = l.school_id
            LEFT JOIN student_lesson_progress slp
                ON slp.school_id = l.school_id
               AND slp.student_id = ?
               AND slp.lesson_version_id = lv.id
        `;
        const joinParams = [String(studentId)];
        const whereSql = where.join(" AND ");

        const countRows = await query(
            `SELECT COUNT(*) AS total ${baseJoins} WHERE ${whereSql}`,
            [...joinParams, ...params],
            executor
        );
        const total = Number(countRows[0]?.total ?? 0);

        const rows = await query(
            `SELECT
                l.id AS lessonId,
                l.public_id AS publicId,
                lv.id AS publishedVersionId,
                lv.version_number AS versionNumber,
                lv.title_snapshot AS title,
                lv.description_snapshot AS description,
                lv.duration_minutes AS durationMinutes,
                lv.published_at AS publishedAt,
                l.class_id AS classId,
                c.name AS className,
                l.academic_year_id AS academicYearId,
                ay.name AS academicYearName,
                l.subject_id AS subjectId,
                sub.name AS subjectName,
                sub.code AS subjectCode,
                l.primary_topic_id AS primaryTopicId,
                ct.title AS primaryTopicTitle,
                COALESCE(slp.progress_state, 'NOT_STARTED') AS progressState,
                slp.completed_stage_ids_json AS completedStageIdsJson,
                slp.last_activity_at AS lastActivityAt,
                slp.completed_at AS completedAt,
                (SELECT COUNT(*) FROM lesson_stages ls WHERE ls.school_id = l.school_id AND ls.lesson_version_id = lv.id) AS totalStagesCount
             ${baseJoins}
             WHERE ${whereSql}
             ORDER BY COALESCE(slp.last_activity_at, lv.published_at, l.updated_at) DESC, l.id DESC
             LIMIT ? OFFSET ?`,
            [...joinParams, ...params, Number(limit), Number(offset)],
            executor
        );

        return {
            rows: rows.map((r) => {
                const completedStageIds = parseJson(r.completedStageIdsJson, []) || [];
                const totalStages = Number(r.totalStagesCount ?? 0);
                let completionPercentage = 0;
                if (r.progressState === "COMPLETED") {
                    completionPercentage = 100;
                } else if (totalStages > 0 && Array.isArray(completedStageIds)) {
                    completionPercentage = Math.min(100, Math.round((completedStageIds.length / totalStages) * 100));
                }
                return {
                    lessonId: String(r.lessonId),
                    publicId: r.publicId,
                    publishedVersionId: String(r.publishedVersionId),
                    versionNumber: Number(r.versionNumber),
                    title: r.title,
                    description: r.description ?? null,
                    durationMinutes: Number(r.durationMinutes ?? 0),
                    publishedAt: r.publishedAt ? new Date(r.publishedAt).toISOString() : null,
                    classId: String(r.classId),
                    className: r.className,
                    academicYearId: String(r.academicYearId),
                    academicYearName: r.academicYearName,
                    subjectId: String(r.subjectId),
                    subjectName: r.subjectName,
                    subjectCode: r.subjectCode,
                    primaryTopicId: r.primaryTopicId ? String(r.primaryTopicId) : null,
                    primaryTopicTitle: r.primaryTopicTitle ?? null,
                    progressState: r.progressState,
                    completionPercentage,
                    lastActivityAt: r.lastActivityAt ? new Date(r.lastActivityAt).toISOString() : null,
                    completedAt: r.completedAt ? new Date(r.completedAt).toISOString() : null
                };
            }),
            total
        };
    },

    async listSubjectTopicsForScopes(schoolId, subjectId, enrollments, executor = null) {
        const classIds = [...new Set(enrollments.map((e) => String(e.classId)))];
        if (classIds.length === 0) return [];

        const topics = await query(
            `SELECT
                ct.id AS topicId,
                ct.title,
                ct.description,
                ct.estimated_minutes AS estimatedMinutes,
                ct.display_order AS displayOrder,
                cc.id AS chapterId,
                cc.title AS chapterTitle,
                cc.display_order AS chapterOrder,
                cu.id AS unitId,
                cu.title AS unitTitle,
                cu.display_order AS unitOrder,
                cu.class_id AS classId
             FROM curriculum_topics ct
             INNER JOIN curriculum_chapters cc ON cc.id = ct.chapter_id AND cc.school_id = ct.school_id
             INNER JOIN curriculum_units cu ON cu.id = cc.unit_id AND cu.school_id = cc.school_id
             WHERE ct.school_id = ?
               AND ct.is_active = 1
               AND cc.is_active = 1
               AND cu.is_active = 1
               AND cu.subject_id = ?
               AND cu.class_id IN (${classIds.map(() => "?").join(", ")})
             ORDER BY cu.display_order ASC, cc.display_order ASC, ct.display_order ASC`,
            [String(schoolId), String(subjectId), ...classIds],
            executor
        );

        if (topics.length === 0) return [];
        const topicIds = topics.map((t) => String(t.topicId));
        const objectives = await query(
            `SELECT id AS objectiveId, topic_id AS topicId, code, objective_text AS text, bloom_level AS bloomLevel, display_order AS displayOrder
             FROM learning_objectives
             WHERE school_id = ? AND topic_id IN (${topicIds.map(() => "?").join(", ")})
             ORDER BY display_order ASC`,
            [String(schoolId), ...topicIds],
            executor
        );

        const objMap = new Map();
        for (const obj of objectives) {
            const k = String(obj.topicId);
            if (!objMap.has(k)) objMap.set(k, []);
            objMap.get(k).push({
                objectiveId: String(obj.objectiveId),
                code: obj.code ?? null,
                text: obj.text,
                bloomLevel: obj.bloomLevel ?? null
            });
        }

        return topics.map((t) => ({
            topicId: String(t.topicId),
            title: t.title,
            description: t.description ?? null,
            estimatedMinutes: Number(t.estimatedMinutes ?? 0),
            displayOrder: Number(t.displayOrder ?? 1),
            chapterId: String(t.chapterId),
            chapterTitle: t.chapterTitle,
            chapterOrder: Number(t.chapterOrder ?? 1),
            unitId: String(t.unitId),
            unitTitle: t.unitTitle,
            unitOrder: Number(t.unitOrder ?? 1),
            classId: String(t.classId),
            objectives: objMap.get(String(t.topicId)) ?? []
        }));
    },

    async listSubjectChaptersForScopes(schoolId, subjectId, enrollments, executor = null) {
        const classIds = [...new Set(enrollments.map((e) => String(e.classId)))];
        if (classIds.length === 0) return [];

        const chapters = await query(
            `SELECT
                cc.id AS chapterId,
                cc.title,
                cc.display_order AS displayOrder,
                cu.id AS unitId,
                cu.title AS unitTitle,
                cu.display_order AS unitOrder,
                cu.class_id AS classId
             FROM curriculum_chapters cc
             INNER JOIN curriculum_units cu ON cu.id = cc.unit_id AND cu.school_id = cc.school_id
             WHERE cc.school_id = ?
               AND cc.is_active = 1
               AND cu.is_active = 1
               AND cu.subject_id = ?
               AND cu.class_id IN (${classIds.map(() => "?").join(", ")})
             ORDER BY cu.display_order ASC, cc.display_order ASC`,
            [String(schoolId), String(subjectId), ...classIds],
            executor
        );

        return chapters.map((c) => ({
            chapterId: String(c.chapterId),
            title: c.title,
            displayOrder: Number(c.displayOrder ?? 1),
            unitId: String(c.unitId),
            unitTitle: c.unitTitle,
            unitOrder: Number(c.unitOrder ?? 1),
            classId: String(c.classId)
        }));
    },

    async findSubjectInSchool(schoolId, subjectId, executor = null) {
        const rows = await query(
            `SELECT id AS subjectId, name, code FROM subjects WHERE school_id = ? AND id = ? LIMIT 1`,
            [String(schoolId), String(subjectId)],
            executor
        );
        return rows[0] ? { subjectId: String(rows[0].subjectId), name: rows[0].name, code: rows[0].code } : null;
    },

    async findLessonMetaInSchool(schoolId, lessonId, executor = null) {
        const rows = await query(
            `SELECT
                l.id AS lessonId,
                l.public_id AS publicId,
                l.school_id AS schoolId,
                l.academic_year_id AS academicYearId,
                l.class_id AS classId,
                l.subject_id AS subjectId,
                l.status,
                l.current_published_version_id AS currentPublishedVersionId,
                c.name AS className,
                sub.name AS subjectName,
                sub.code AS subjectCode,
                ay.name AS academicYearName
             FROM lessons l
             INNER JOIN classes c ON c.id = l.class_id AND c.school_id = l.school_id
             INNER JOIN subjects sub ON sub.id = l.subject_id AND sub.school_id = l.school_id
             INNER JOIN academic_years ay ON ay.id = l.academic_year_id AND ay.school_id = l.school_id
             WHERE l.school_id = ? AND l.id = ?
             LIMIT 1`,
            [String(schoolId), String(lessonId)],
            executor
        );
        return rows[0] ?? null;
    },

    async findProgressRecord(schoolId, studentId, lessonVersionId, executor = null, { forUpdate = false } = {}) {
        const rows = await query(
            `SELECT
                id,
                school_id AS schoolId,
                student_id AS studentId,
                lesson_id AS lessonId,
                lesson_version_id AS lessonVersionId,
                last_stage_id AS lastStageId,
                last_block_id AS lastBlockId,
                progress_state AS progressState,
                completed_stage_ids_json AS completedStageIdsJson,
                last_position_json AS lastPositionJson,
                started_at AS startedAt,
                last_activity_at AS lastActivityAt,
                completed_at AS completedAt,
                version
             FROM student_lesson_progress
             WHERE school_id = ? AND student_id = ? AND lesson_version_id = ?
             LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
            [String(schoolId), String(studentId), String(lessonVersionId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            id: String(rows[0].id),
            lessonId: String(rows[0].lessonId),
            lessonVersionId: String(rows[0].lessonVersionId),
            lastStageId: rows[0].lastStageId ? String(rows[0].lastStageId) : null,
            lastBlockId: rows[0].lastBlockId ? String(rows[0].lastBlockId) : null,
            completedStageIds: parseJson(rows[0].completedStageIdsJson, []) || [],
            lastPosition: parseJson(rows[0].lastPositionJson, null),
            startedAt: rows[0].startedAt ? new Date(rows[0].startedAt).toISOString() : null,
            lastActivityAt: rows[0].lastActivityAt ? new Date(rows[0].lastActivityAt).toISOString() : null,
            completedAt: rows[0].completedAt ? new Date(rows[0].completedAt).toISOString() : null,
            version: Number(rows[0].version ?? 1)
        };
    },

    async findProgressEventByClientEventId(schoolId, studentId, clientEventId, executor = null) {
        const rows = await query(
            `SELECT id, progress_id AS progressId, lesson_id AS lessonId, lesson_version_id AS lessonVersionId,
                    request_hash AS requestHash, event_type AS eventType
             FROM student_lesson_progress_events
             WHERE school_id = ? AND student_id = ? AND client_event_id = ?
             LIMIT 1`,
            [String(schoolId), String(studentId), String(clientEventId)],
            executor
        );
        return rows[0] ?? null;
    },

    async upsertProgressRecord({
        schoolId,
        studentId,
        lessonId,
        lessonVersionId,
        lastStageId = null,
        lastBlockId = null,
        progressState,
        completedStageIds = [],
        lastPosition = null,
        markCompleted = false
    }, executor) {
        const existing = await this.findProgressRecord(schoolId, studentId, lessonVersionId, executor, { forUpdate: true });
        if (!existing) {
            const res = await mutate(
                `INSERT INTO student_lesson_progress (
                    school_id, student_id, lesson_id, lesson_version_id,
                    last_stage_id, last_block_id, progress_state,
                    completed_stage_ids_json, last_position_json,
                    started_at, last_activity_at, completed_at, version
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), ?, 1)`,
                [
                    String(schoolId),
                    String(studentId),
                    String(lessonId),
                    String(lessonVersionId),
                    lastStageId ? String(lastStageId) : null,
                    lastBlockId ? String(lastBlockId) : null,
                    progressState,
                    JSON.stringify(completedStageIds),
                    lastPosition ? JSON.stringify(lastPosition) : null,
                    markCompleted ? new Date() : null
                ],
                executor
            );
            return this.findProgressRecord(schoolId, studentId, lessonVersionId, executor);
        }

        const nextState = existing.progressState === "COMPLETED" ? "COMPLETED" : progressState;
        const mergedStages = [...new Set([...(existing.completedStageIds || []), ...completedStageIds].map(String))];
        await mutate(
            `UPDATE student_lesson_progress
             SET last_stage_id = COALESCE(?, last_stage_id),
                 last_block_id = COALESCE(?, last_block_id),
                 progress_state = ?,
                 completed_stage_ids_json = ?,
                 last_position_json = COALESCE(?, last_position_json),
                 started_at = COALESCE(started_at, UTC_TIMESTAMP(3)),
                 last_activity_at = UTC_TIMESTAMP(3),
                 completed_at = CASE WHEN ? THEN COALESCE(completed_at, UTC_TIMESTAMP(3)) ELSE completed_at END,
                 version = version + 1
             WHERE school_id = ? AND id = ?`,
            [
                lastStageId ? String(lastStageId) : null,
                lastBlockId ? String(lastBlockId) : null,
                nextState,
                JSON.stringify(mergedStages),
                lastPosition ? JSON.stringify(lastPosition) : null,
                nextState === "COMPLETED" ? 1 : 0,
                String(schoolId),
                String(existing.id)
            ],
            executor
        );
        return this.findProgressRecord(schoolId, studentId, lessonVersionId, executor);
    },

    async insertProgressEvent({
        schoolId,
        studentId,
        progressId,
        lessonId,
        lessonVersionId,
        clientEventId,
        requestHash,
        eventType,
        stageId = null,
        blockId = null,
        position = null
    }, executor) {
        await mutate(
            `INSERT INTO student_lesson_progress_events (
                school_id, student_id, progress_id, lesson_id, lesson_version_id,
                client_event_id, request_hash, event_type, stage_id, block_id, position_json
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                String(schoolId),
                String(studentId),
                String(progressId),
                String(lessonId),
                String(lessonVersionId),
                String(clientEventId),
                String(requestHash),
                eventType,
                stageId ? String(stageId) : null,
                blockId ? String(blockId) : null,
                position ? JSON.stringify(position) : null
            ],
            executor
        );
    },

    async findMostRecentResumeItem(schoolId, studentId, enrollments, executor = null) {
        if (!enrollments || enrollments.length === 0) {
            return null;
        }
        const scope = buildEnrollmentScopeCondition(enrollments, "l");
        const rows = await query(
            `SELECT
                slp.id AS progressId,
                slp.lesson_id AS lessonId,
                slp.lesson_version_id AS publishedVersionId,
                slp.last_stage_id AS lastStageId,
                slp.last_block_id AS lastBlockId,
                slp.progress_state AS progressState,
                slp.completed_stage_ids_json AS completedStageIdsJson,
                slp.last_position_json AS lastPositionJson,
                slp.started_at AS startedAt,
                slp.last_activity_at AS lastActivityAt,
                slp.completed_at AS completedAt,
                lv.title_snapshot AS title,
                lv.duration_minutes AS durationMinutes,
                sub.id AS subjectId,
                sub.name AS subjectName,
                sub.code AS subjectCode,
                (SELECT COUNT(*) FROM lesson_stages ls WHERE ls.school_id = l.school_id AND ls.lesson_version_id = lv.id) AS totalStagesCount
             FROM student_lesson_progress slp
             INNER JOIN lessons l
                ON l.id = slp.lesson_id
               AND l.school_id = slp.school_id
               AND l.current_published_version_id = slp.lesson_version_id
               AND l.status = 'ACTIVE'
             INNER JOIN lesson_versions lv
                ON lv.id = slp.lesson_version_id
               AND lv.school_id = slp.school_id
               AND lv.version_status = 'PUBLISHED'
             INNER JOIN subjects sub ON sub.id = l.subject_id AND sub.school_id = l.school_id
             WHERE slp.school_id = ?
               AND slp.student_id = ?
               AND ${scope.sql}
             ORDER BY (slp.progress_state = 'IN_PROGRESS') DESC, slp.last_activity_at DESC, slp.id DESC
             LIMIT 1`,
            [String(schoolId), String(studentId), ...scope.params],
            executor
        );
        if (!rows[0]) return null;
        const r = rows[0];
        const completed = parseJson(r.completedStageIdsJson, []) || [];
        const totalStages = Number(r.totalStagesCount ?? 0);
        const completionPercentage = r.progressState === "COMPLETED"
            ? 100
            : (totalStages > 0 ? Math.min(100, Math.round((completed.length / totalStages) * 100)) : 0);
        return {
            progressId: String(r.progressId),
            lessonId: String(r.lessonId),
            publishedVersionId: String(r.publishedVersionId),
            title: r.title,
            durationMinutes: Number(r.durationMinutes ?? 0),
            subjectId: String(r.subjectId),
            subjectName: r.subjectName,
            subjectCode: r.subjectCode,
            progressState: r.progressState,
            completionPercentage,
            lastStageId: r.lastStageId ? String(r.lastStageId) : null,
            lastBlockId: r.lastBlockId ? String(r.lastBlockId) : null,
            lastPosition: parseJson(r.lastPositionJson, null),
            startedAt: r.startedAt ? new Date(r.startedAt).toISOString() : null,
            lastActivityAt: r.lastActivityAt ? new Date(r.lastActivityAt).toISOString() : null,
            completedAt: r.completedAt ? new Date(r.completedAt).toISOString() : null
        };
    }
});

export const studentLearningRepository = createStudentLearningRepository();
