import crypto from "node:crypto";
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

export const createCourseAdminRepository = (query = executeQuery, mutate = executeMutation) => ({
    async getAdminScopeProfile(schoolId, userId, executor = null) {
        const profileRows = await query(
            `SELECT
                u.id AS userId,
                u.school_id AS schoolId,
                u.name,
                u.email,
                u.role,
                u.is_active AS isActive,
                u.last_login_at AS lastLoginAt,
                s.name AS schoolName,
                s.code AS schoolCode,
                s.timezone AS schoolTimezone,
                COALESCE(p.job_title, 'Course Administrator') AS jobTitle,
                p.department,
                p.bio,
                COALESCE(p.is_school_wide, 0) AS isSchoolWide,
                COALESCE(p.version, 1) AS version,
                p.updated_at AS updatedAt
             FROM users u
             INNER JOIN schools s ON s.id = u.school_id
             LEFT JOIN course_admin_profiles p ON p.school_id = u.school_id AND p.user_id = u.id
             WHERE u.school_id = ? AND u.id = ? AND u.role = 'CONTENT_ADMIN' AND u.is_active = 1 AND s.is_active = 1
             LIMIT 1`,
            [String(schoolId), String(userId)],
            executor
        );
        const profile = profileRows[0];
        if (!profile) return null;

        const scopeRows = await query(
            `SELECT subject_id AS subjectId, can_publish AS canPublish, can_assign_teachers AS canAssignTeachers, can_manage_enrollments AS canManageEnrollments
             FROM course_admin_course_scopes
             WHERE school_id = ? AND user_id = ? AND is_active = 1`,
            [String(schoolId), String(userId)],
            executor
        );

        return {
            ...profile,
            isSchoolWide: Number(profile.isSchoolWide) === 1,
            scopes: scopeRows.map((r) => ({
                subjectId: String(r.subjectId),
                canPublish: Number(r.canPublish) === 1,
                canAssignTeachers: Number(r.canAssignTeachers) === 1,
                canManageEnrollments: Number(r.canManageEnrollments) === 1
            }))
        };
    },

    async writeAuditLog({ schoolId, actorUserId, action, entityType, entityId = null, details = null, requestId = null }, executor = null) {
        await mutate(
            `INSERT INTO course_admin_audit_logs (
                public_id, school_id, actor_user_id, action, entity_type, entity_id, details_json, request_id
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                crypto.randomUUID(),
                String(schoolId),
                String(actorUserId),
                action,
                entityType,
                entityId ? String(entityId) : null,
                details ? JSON.stringify(details) : null,
                requestId ? String(requestId).slice(0, 64) : null
            ],
            executor
        );
    },

    async listAuditLogs(schoolId, { entityType, offset, limit }) {
        const where = ["l.school_id = ?"];
        const params = [String(schoolId)];
        if (entityType) {
            where.push("l.entity_type = ?");
            params.push(entityType);
        }
        const whereSql = where.join(" AND ");
        const countRows = await query(`SELECT COUNT(*) AS total FROM course_admin_audit_logs l WHERE ${whereSql}`, params);
        const rows = await query(
            `SELECT
                l.id, l.public_id AS publicId, l.actor_user_id AS actorUserId, u.name AS actorName,
                l.action, l.entity_type AS entityType, l.entity_id AS entityId,
                l.details_json AS details, l.request_id AS requestId, l.occurred_at AS occurredAt
             FROM course_admin_audit_logs l
             LEFT JOIN users u ON u.school_id = l.school_id AND u.id = l.actor_user_id
             WHERE ${whereSql}
             ORDER BY l.occurred_at DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return {
            total: Number(countRows[0]?.total ?? 0),
            items: rows.map((r) => ({ ...r, id: String(r.id), actorUserId: String(r.actorUserId), entityId: r.entityId ? String(r.entityId) : null, details: parseJson(r.details, null) }))
        };
    },

    async getActiveAcademicYear(schoolId, executor = null) {
        const rows = await query(
            `SELECT id, name, start_date AS startDate, end_date AS endDate
             FROM academic_years
             WHERE school_id = ?
             ORDER BY is_current DESC, start_date DESC, id DESC
             LIMIT 1`,
            [String(schoolId)],
            executor
        );
        return rows[0] ?? null;
    },

    async getReferenceData(schoolId) {
        const [classes, sections, academicYears, teachers, students] = await Promise.all([
            query(`SELECT id, name, display_order AS displayOrder FROM classes WHERE school_id = ? ORDER BY display_order ASC, id ASC`, [String(schoolId)]),
            query(
                `SELECT sec.id, sec.name, sec.class_id AS classId, c.name AS className, sec.academic_year_id AS academicYearId, ay.name AS academicYearName
                 FROM sections sec
                 INNER JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
                 INNER JOIN academic_years ay ON ay.school_id = sec.school_id AND ay.id = sec.academic_year_id
                 WHERE sec.school_id = ?
                 ORDER BY c.display_order ASC, sec.name ASC`,
                [String(schoolId)]
            ),
            query(`SELECT id, name, start_date AS startDate, end_date AS endDate, is_current AS isCurrent FROM academic_years WHERE school_id = ? ORDER BY is_current DESC, start_date DESC`, [String(schoolId)]),
            query(`SELECT id, name, email FROM users WHERE school_id = ? AND role = 'TEACHER' AND is_active = 1 ORDER BY name ASC`, [String(schoolId)]),
            query(
                `SELECT u.id, u.name, u.email, sp.admission_number AS admissionNumber
                 FROM users u
                 LEFT JOIN student_profiles sp ON sp.school_id = u.school_id AND sp.user_id = u.id
                 WHERE u.school_id = ? AND u.role = 'STUDENT' AND u.is_active = 1
                 ORDER BY u.name ASC`,
                [String(schoolId)]
            )
        ]);
        return {
            classes: classes.map((c) => ({ ...c, id: String(c.id) })),
            sections: sections.map((s) => ({ ...s, id: String(s.id), classId: String(s.classId), academicYearId: String(s.academicYearId) })),
            academicYears: academicYears.map((a) => ({ ...a, id: String(a.id), isCurrent: Number(a.isCurrent) === 1 })),
            teachers: teachers.map((t) => ({ ...t, id: String(t.id) })),
            students: students.map((s) => ({ ...s, id: String(s.id) }))
        };
    },

    async getDashboardMetrics(schoolId, allowedSubjectIds = null) {
        const scopeClause = allowedSubjectIds ? `AND s.id IN (${allowedSubjectIds.map(() => "?").join(",")})` : "";
        const scopeParams = allowedSubjectIds ? allowedSubjectIds.map(String) : [];

        const [courseCounts, lessonCounts, reviewCounts, teacherCount, studentCount, progressCounts, recentLogs, coursesSummary] = await Promise.all([
            query(
                `SELECT
                    COUNT(*) AS total,
                    SUM(CASE WHEN s.status = 'PUBLISHED' THEN 1 ELSE 0 END) AS published,
                    SUM(CASE WHEN s.status = 'DRAFT' THEN 1 ELSE 0 END) AS draft,
                    SUM(CASE WHEN s.status = 'ARCHIVED' THEN 1 ELSE 0 END) AS archived
                 FROM subjects s
                 WHERE s.school_id = ? ${scopeClause}`,
                [String(schoolId), ...scopeParams]
            ),
            query(
                `SELECT
                    COUNT(*) AS total,
                    SUM(CASE WHEN l.status = 'ACTIVE' AND l.current_published_version_id IS NOT NULL THEN 1 ELSE 0 END) AS published,
                    SUM(CASE WHEN l.status = 'ACTIVE' AND l.current_published_version_id IS NULL THEN 1 ELSE 0 END) AS draft,
                    SUM(CASE WHEN l.status = 'ARCHIVED' THEN 1 ELSE 0 END) AS archived
                 FROM lessons l
                 INNER JOIN subjects s ON s.school_id = l.school_id AND s.id = l.subject_id
                 WHERE l.school_id = ? ${scopeClause}`,
                [String(schoolId), ...scopeParams]
            ),
            query(
                `SELECT
                    SUM(CASE WHEN r.review_status = 'PENDING_REVIEW' THEN 1 ELSE 0 END) AS pending,
                    SUM(CASE WHEN r.review_status = 'APPROVED' THEN 1 ELSE 0 END) AS approved,
                    SUM(CASE WHEN r.review_status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected
                 FROM resource_review_requests r
                 WHERE r.school_id = ?`,
                [String(schoolId)]
            ),
            query(
                `SELECT COUNT(DISTINCT tsa.teacher_id) AS assignedTeachers
                 FROM teacher_subject_assignments tsa
                 INNER JOIN subjects s ON s.school_id = tsa.school_id AND s.id = tsa.subject_id
                 WHERE tsa.school_id = ? AND tsa.is_active = 1 ${scopeClause}`,
                [String(schoolId), ...scopeParams]
            ),
            query(
                `SELECT COUNT(*) AS activeEnrollments
                 FROM student_enrollments
                 WHERE school_id = ? AND status = 'ACTIVE'`,
                [String(schoolId)]
            ),
            query(
                `SELECT
                    COUNT(*) AS totalProgressRows,
                    SUM(CASE WHEN slp.progress_state = 'COMPLETED' THEN 1 ELSE 0 END) AS completedLessons
                 FROM student_lesson_progress slp
                 INNER JOIN lessons l ON l.school_id = slp.school_id AND l.id = slp.lesson_id
                 INNER JOIN subjects s ON s.school_id = l.school_id AND s.id = l.subject_id
                 WHERE slp.school_id = ? ${scopeClause}`,
                [String(schoolId), ...scopeParams]
            ),
            query(
                `SELECT l.id, l.action, l.entity_type AS entityType, l.entity_id AS entityId, l.occurred_at AS occurredAt, u.name AS actorName
                 FROM course_admin_audit_logs l
                 LEFT JOIN users u ON u.school_id = l.school_id AND u.id = l.actor_user_id
                 WHERE l.school_id = ?
                 ORDER BY l.occurred_at DESC
                 LIMIT 8`,
                [String(schoolId)]
            ),
            query(
                `SELECT
                    s.id, s.name, s.code, s.category, s.status, s.visibility,
                    (SELECT COUNT(*) FROM curriculum_units cu WHERE cu.school_id = s.school_id AND cu.subject_id = s.id AND cu.is_active = 1) AS unitCount,
                    (SELECT COUNT(*) FROM lessons l WHERE l.school_id = s.school_id AND l.subject_id = s.id AND l.status = 'ACTIVE' AND l.current_published_version_id IS NOT NULL) AS publishedLessons,
                    (SELECT COUNT(DISTINCT tsa.teacher_id) FROM teacher_subject_assignments tsa WHERE tsa.school_id = s.school_id AND tsa.subject_id = s.id AND tsa.is_active = 1) AS teacherCount
                 FROM subjects s
                 WHERE s.school_id = ? ${scopeClause}
                 ORDER BY s.name ASC
                 LIMIT 10`,
                [String(schoolId), ...scopeParams]
            )
        ]);

        const totalProg = Number(progressCounts[0]?.totalProgressRows ?? 0);
        const completedProg = Number(progressCounts[0]?.completedLessons ?? 0);

        return {
            summary: {
                coursesTotal: Number(courseCounts[0]?.total ?? 0),
                coursesPublished: Number(courseCounts[0]?.published ?? 0),
                coursesDraft: Number(courseCounts[0]?.draft ?? 0),
                coursesArchived: Number(courseCounts[0]?.archived ?? 0),
                lessonsTotal: Number(lessonCounts[0]?.total ?? 0),
                lessonsPublished: Number(lessonCounts[0]?.published ?? 0),
                lessonsDraft: Number(lessonCounts[0]?.draft ?? 0),
                pendingReviews: Number(reviewCounts[0]?.pending ?? 0),
                approvedReviews: Number(reviewCounts[0]?.approved ?? 0),
                rejectedReviews: Number(reviewCounts[0]?.rejected ?? 0),
                assignedTeachers: Number(teacherCount[0]?.assignedTeachers ?? 0),
                activeEnrollments: Number(studentCount[0]?.activeEnrollments ?? 0),
                lessonCompletionRate: totalProg > 0 ? Math.round((completedProg / totalProg) * 1000) / 10 : 0
            },
            courses: coursesSummary.map((c) => ({
                ...c,
                id: String(c.id),
                unitCount: Number(c.unitCount ?? 0),
                publishedLessons: Number(c.publishedLessons ?? 0),
                teacherCount: Number(c.teacherCount ?? 0)
            })),
            recentActivity: recentLogs.map((l) => ({
                ...l,
                id: String(l.id),
                entityId: l.entityId ? String(l.entityId) : null
            }))
        };
    },

    async listCourses(schoolId, { search, status, category, offset, limit, allowedSubjectIds = null }) {
        const where = ["s.school_id = ?"];
        const params = [String(schoolId)];

        if (allowedSubjectIds) {
            if (allowedSubjectIds.length === 0) return { total: 0, items: [] };
            where.push(`s.id IN (${allowedSubjectIds.map(() => "?").join(",")})`);
            params.push(...allowedSubjectIds.map(String));
        }
        if (status && status !== "ALL") {
            where.push("s.status = ?");
            params.push(status);
        }
        if (category) {
            where.push("s.category = ?");
            params.push(category);
        }
        if (search) {
            const like = `%${escapeLikePattern(search)}%`;
            where.push("(s.name LIKE ? ESCAPE '\\\\' OR s.code LIKE ? ESCAPE '\\\\' OR COALESCE(s.description, '') LIKE ? ESCAPE '\\\\')");
            params.push(like, like, like);
        }
        const whereSql = where.join(" AND ");
        const countRows = await query(`SELECT COUNT(*) AS total FROM subjects s WHERE ${whereSql}`, params);
        const rows = await query(
            `SELECT
                s.id, s.name, s.code, s.description, s.category, s.status, s.visibility,
                s.owner_user_id AS ownerUserId, s.created_at AS createdAt, s.updated_at AS updatedAt,
                (SELECT COUNT(*) FROM curriculum_units cu WHERE cu.school_id = s.school_id AND cu.subject_id = s.id AND cu.is_active = 1) AS unitCount,
                (SELECT COUNT(*) FROM curriculum_chapters cc WHERE cc.school_id = s.school_id AND cc.subject_id = s.id AND cc.is_active = 1) AS chapterCount,
                (SELECT COUNT(*) FROM lessons l WHERE l.school_id = s.school_id AND l.subject_id = s.id AND l.status = 'ACTIVE') AS lessonCount,
                (SELECT COUNT(*) FROM lessons l WHERE l.school_id = s.school_id AND l.subject_id = s.id AND l.status = 'ACTIVE' AND l.current_published_version_id IS NOT NULL) AS publishedLessonCount,
                (SELECT COUNT(*) FROM content_items ci WHERE ci.school_id = s.school_id AND ci.subject_id = s.id AND ci.is_archived = 0) AS resourceCount,
                (SELECT COUNT(DISTINCT tsa.teacher_id) FROM teacher_subject_assignments tsa WHERE tsa.school_id = s.school_id AND tsa.subject_id = s.id AND tsa.is_active = 1) AS teacherCount
             FROM subjects s
             WHERE ${whereSql}
             ORDER BY s.updated_at DESC, s.name ASC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return {
            total: Number(countRows[0]?.total ?? 0),
            items: rows.map((r) => ({
                ...r,
                id: String(r.id),
                ownerUserId: r.ownerUserId ? String(r.ownerUserId) : null,
                unitCount: Number(r.unitCount ?? 0),
                chapterCount: Number(r.chapterCount ?? 0),
                lessonCount: Number(r.lessonCount ?? 0),
                publishedLessonCount: Number(r.publishedLessonCount ?? 0),
                resourceCount: Number(r.resourceCount ?? 0),
                teacherCount: Number(r.teacherCount ?? 0)
            }))
        };
    },

    async findCourseById(schoolId, courseId, executor = null) {
        const rows = await query(
            `SELECT
                s.id, s.school_id AS schoolId, s.name, s.code, s.description, s.category, s.status, s.visibility,
                s.owner_user_id AS ownerUserId, s.created_at AS createdAt, s.updated_at AS updatedAt
             FROM subjects s
             WHERE s.school_id = ? AND s.id = ?
             LIMIT 1`,
            [String(schoolId), String(courseId)],
            executor
        );
        return rows[0] ? { ...rows[0], id: String(rows[0].id), schoolId: String(rows[0].schoolId) } : null;
    },

    async createCourse({ schoolId, name, code, description, category, status, visibility, ownerUserId }, executor = null) {
        const res = await mutate(
            `INSERT INTO subjects (school_id, name, code, description, category, status, visibility, owner_user_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [String(schoolId), name, code.toUpperCase(), description ?? null, category ?? null, status, visibility, String(ownerUserId)],
            executor
        );
        return String(res.insertId);
    },

    async grantCourseScope({ schoolId, userId, subjectId, grantedBy }, executor = null) {
        await mutate(
            `INSERT INTO course_admin_course_scopes (school_id, user_id, subject_id, can_publish, can_assign_teachers, can_manage_enrollments, is_active, granted_by)
             VALUES (?, ?, ?, 1, 1, 1, 1, ?)
             ON DUPLICATE KEY UPDATE is_active = 1`,
            [String(schoolId), String(userId), String(subjectId), String(grantedBy)],
            executor
        );
    },

    async updateCourse(schoolId, courseId, fields, executor = null) {
        const sets = [];
        const params = [];
        if (fields.name !== undefined) { sets.push("name = ?"); params.push(fields.name); }
        if (fields.code !== undefined) { sets.push("code = ?"); params.push(fields.code.toUpperCase()); }
        if (fields.description !== undefined) { sets.push("description = ?"); params.push(fields.description); }
        if (fields.category !== undefined) { sets.push("category = ?"); params.push(fields.category); }
        if (fields.visibility !== undefined) { sets.push("visibility = ?"); params.push(fields.visibility); }
        if (fields.status !== undefined) { sets.push("status = ?"); params.push(fields.status); }
        if (sets.length === 0) return;
        await mutate(
            `UPDATE subjects SET ${sets.join(", ")} WHERE school_id = ? AND id = ?`,
            [...params, String(schoolId), String(courseId)],
            executor
        );
    },

    async getCourseCurriculumTree(schoolId, courseId, classId = null) {
        const unitWhere = ["cu.school_id = ?", "cu.subject_id = ?"];
        const unitParams = [String(schoolId), String(courseId)];
        if (classId) {
            unitWhere.push("cu.class_id = ?");
            unitParams.push(String(classId));
        }

        const [units, chapters, topics, objectives] = await Promise.all([
            query(
                `SELECT cu.id, cu.subject_id AS subjectId, cu.class_id AS classId, c.name AS className,
                        cu.title, cu.code, cu.display_order AS displayOrder, cu.is_active AS isActive
                 FROM curriculum_units cu
                 INNER JOIN classes c ON c.school_id = cu.school_id AND c.id = cu.class_id
                 WHERE ${unitWhere.join(" AND ")}
                 ORDER BY c.display_order ASC, cu.display_order ASC, cu.id ASC`,
                unitParams
            ),
            query(
                `SELECT cc.id, cc.unit_id AS unitId, cc.subject_id AS subjectId, cc.class_id AS classId,
                        cc.title, cc.display_order AS displayOrder, cc.is_active AS isActive
                 FROM curriculum_chapters cc
                 WHERE cc.school_id = ? AND cc.subject_id = ? ${classId ? "AND cc.class_id = ?" : ""}
                 ORDER BY cc.display_order ASC, cc.id ASC`,
                classId ? [String(schoolId), String(courseId), String(classId)] : [String(schoolId), String(courseId)]
            ),
            query(
                `SELECT ct.id, ct.chapter_id AS chapterId, ct.title, ct.description, ct.display_order AS displayOrder,
                        ct.estimated_minutes AS estimatedMinutes, ct.is_active AS isActive
                 FROM curriculum_topics ct
                 INNER JOIN curriculum_chapters cc ON cc.school_id = ct.school_id AND cc.id = ct.chapter_id
                 WHERE ct.school_id = ? AND cc.subject_id = ? ${classId ? "AND cc.class_id = ?" : ""}
                 ORDER BY ct.display_order ASC, ct.id ASC`,
                classId ? [String(schoolId), String(courseId), String(classId)] : [String(schoolId), String(courseId)]
            ),
            query(
                `SELECT lo.id, lo.topic_id AS topicId, lo.code, lo.objective_text AS objectiveText,
                        lo.bloom_level AS bloomLevel, lo.display_order AS displayOrder
                 FROM learning_objectives lo
                 INNER JOIN curriculum_topics ct ON ct.school_id = lo.school_id AND ct.id = lo.topic_id
                 INNER JOIN curriculum_chapters cc ON cc.school_id = ct.school_id AND cc.id = ct.chapter_id
                 WHERE lo.school_id = ? AND cc.subject_id = ? ${classId ? "AND cc.class_id = ?" : ""}
                 ORDER BY lo.display_order ASC, lo.id ASC`,
                classId ? [String(schoolId), String(courseId), String(classId)] : [String(schoolId), String(courseId)]
            )
        ]);

        const objByTopic = new Map();
        for (const o of objectives) {
            const key = String(o.topicId);
            if (!objByTopic.has(key)) objByTopic.set(key, []);
            objByTopic.get(key).push({ ...o, id: String(o.id), topicId: key });
        }

        const topicsByChapter = new Map();
        for (const t of topics) {
            const key = String(t.chapterId);
            if (!topicsByChapter.has(key)) topicsByChapter.set(key, []);
            topicsByChapter.get(key).push({
                ...t,
                id: String(t.id),
                chapterId: key,
                isActive: Number(t.isActive) === 1,
                objectives: objByTopic.get(String(t.id)) ?? []
            });
        }

        const chaptersByUnit = new Map();
        for (const ch of chapters) {
            const key = String(ch.unitId);
            if (!chaptersByUnit.has(key)) chaptersByUnit.set(key, []);
            chaptersByUnit.get(key).push({
                ...ch,
                id: String(ch.id),
                unitId: key,
                subjectId: String(ch.subjectId),
                classId: String(ch.classId),
                isActive: Number(ch.isActive) === 1,
                topics: topicsByChapter.get(String(ch.id)) ?? []
            });
        }

        return units.map((u) => ({
            ...u,
            id: String(u.id),
            subjectId: String(u.subjectId),
            classId: String(u.classId),
            isActive: Number(u.isActive) === 1,
            chapters: chaptersByUnit.get(String(u.id)) ?? []
        }));
    },

    async findClassById(schoolId, classId, executor = null) {
        const rows = await query(`SELECT id, name FROM classes WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(classId)], executor);
        return rows[0] ? { ...rows[0], id: String(rows[0].id) } : null;
    },

    async findSectionById(schoolId, sectionId, executor = null) {
        const rows = await query(`SELECT id, class_id AS classId, academic_year_id AS academicYearId, name FROM sections WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(sectionId)], executor);
        return rows[0] ? { ...rows[0], id: String(rows[0].id), classId: String(rows[0].classId), academicYearId: String(rows[0].academicYearId) } : null;
    },

    async findUnitById(schoolId, unitId, executor = null) {
        const rows = await query(`SELECT id, subject_id AS subjectId, class_id AS classId, title, code, display_order AS displayOrder, is_active AS isActive FROM curriculum_units WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(unitId)], executor);
        return rows[0] ? { ...rows[0], id: String(rows[0].id), subjectId: String(rows[0].subjectId), classId: String(rows[0].classId) } : null;
    },

    async createUnit({ schoolId, subjectId, classId, title, code, displayOrder }, executor = null) {
        const res = await mutate(
            `INSERT INTO curriculum_units (school_id, subject_id, class_id, title, code, display_order, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)`,
            [String(schoolId), String(subjectId), String(classId), title, code ?? null, displayOrder],
            executor
        );
        return String(res.insertId);
    },

    async updateUnit(schoolId, unitId, fields, executor = null) {
        const sets = [];
        const params = [];
        if (fields.title !== undefined) { sets.push("title = ?"); params.push(fields.title); }
        if (fields.code !== undefined) { sets.push("code = ?"); params.push(fields.code); }
        if (fields.displayOrder !== undefined) { sets.push("display_order = ?"); params.push(fields.displayOrder); }
        if (fields.isActive !== undefined) { sets.push("is_active = ?"); params.push(fields.isActive ? 1 : 0); }
        if (sets.length === 0) return;
        await mutate(`UPDATE curriculum_units SET ${sets.join(", ")} WHERE school_id = ? AND id = ?`, [...params, String(schoolId), String(unitId)], executor);
    },

    async countUnitChildren(schoolId, unitId) {
        const rows = await query(`SELECT COUNT(*) AS cnt FROM curriculum_chapters WHERE school_id = ? AND unit_id = ?`, [String(schoolId), String(unitId)]);
        return Number(rows[0]?.cnt ?? 0);
    },

    async deleteUnit(schoolId, unitId, executor = null) {
        await mutate(`DELETE FROM curriculum_units WHERE school_id = ? AND id = ?`, [String(schoolId), String(unitId)], executor);
    },

    async findChapterById(schoolId, chapterId, executor = null) {
        const rows = await query(`SELECT id, unit_id AS unitId, subject_id AS subjectId, class_id AS classId, title, display_order AS displayOrder, is_active AS isActive FROM curriculum_chapters WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(chapterId)], executor);
        return rows[0] ? { ...rows[0], id: String(rows[0].id), unitId: String(rows[0].unitId), subjectId: String(rows[0].subjectId), classId: String(rows[0].classId) } : null;
    },

    async createChapter({ schoolId, unitId, subjectId, classId, title, displayOrder }, executor = null) {
        const res = await mutate(
            `INSERT INTO curriculum_chapters (school_id, unit_id, subject_id, class_id, title, display_order, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)`,
            [String(schoolId), String(unitId), String(subjectId), String(classId), title, displayOrder],
            executor
        );
        return String(res.insertId);
    },

    async updateChapter(schoolId, chapterId, fields, executor = null) {
        const sets = [];
        const params = [];
        if (fields.title !== undefined) { sets.push("title = ?"); params.push(fields.title); }
        if (fields.displayOrder !== undefined) { sets.push("display_order = ?"); params.push(fields.displayOrder); }
        if (fields.isActive !== undefined) { sets.push("is_active = ?"); params.push(fields.isActive ? 1 : 0); }
        if (sets.length === 0) return;
        await mutate(`UPDATE curriculum_chapters SET ${sets.join(", ")} WHERE school_id = ? AND id = ?`, [...params, String(schoolId), String(chapterId)], executor);
    },

    async countChapterChildren(schoolId, chapterId) {
        const rows = await query(`SELECT COUNT(*) AS cnt FROM curriculum_topics WHERE school_id = ? AND chapter_id = ?`, [String(schoolId), String(chapterId)]);
        return Number(rows[0]?.cnt ?? 0);
    },

    async deleteChapter(schoolId, chapterId, executor = null) {
        await mutate(`DELETE FROM curriculum_chapters WHERE school_id = ? AND id = ?`, [String(schoolId), String(chapterId)], executor);
    },

    async findTopicById(schoolId, topicId, executor = null) {
        const rows = await query(
            `SELECT ct.id, ct.chapter_id AS chapterId, cc.subject_id AS subjectId, cc.class_id AS classId,
                    ct.title, ct.description, ct.display_order AS displayOrder, ct.estimated_minutes AS estimatedMinutes
             FROM curriculum_topics ct
             INNER JOIN curriculum_chapters cc ON cc.school_id = ct.school_id AND cc.id = ct.chapter_id
             WHERE ct.school_id = ? AND ct.id = ?
             LIMIT 1`,
            [String(schoolId), String(topicId)],
            executor
        );
        return rows[0] ? { ...rows[0], id: String(rows[0].id), chapterId: String(rows[0].chapterId), subjectId: String(rows[0].subjectId), classId: String(rows[0].classId) } : null;
    },

    async createTopic({ schoolId, chapterId, title, description, displayOrder, estimatedMinutes }, executor = null) {
        const res = await mutate(
            `INSERT INTO curriculum_topics (school_id, chapter_id, title, description, display_order, estimated_minutes, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)`,
            [String(schoolId), String(chapterId), title, description ?? null, displayOrder, estimatedMinutes],
            executor
        );
        return String(res.insertId);
    },

    async updateTopic(schoolId, topicId, fields, executor = null) {
        const sets = [];
        const params = [];
        if (fields.title !== undefined) { sets.push("title = ?"); params.push(fields.title); }
        if (fields.description !== undefined) { sets.push("description = ?"); params.push(fields.description); }
        if (fields.displayOrder !== undefined) { sets.push("display_order = ?"); params.push(fields.displayOrder); }
        if (fields.estimatedMinutes !== undefined) { sets.push("estimated_minutes = ?"); params.push(fields.estimatedMinutes); }
        if (fields.isActive !== undefined) { sets.push("is_active = ?"); params.push(fields.isActive ? 1 : 0); }
        if (sets.length === 0) return;
        await mutate(`UPDATE curriculum_topics SET ${sets.join(", ")} WHERE school_id = ? AND id = ?`, [...params, String(schoolId), String(topicId)], executor);
    },

    async countTopicReferences(schoolId, topicId) {
        const [lessons, objs, resources] = await Promise.all([
            query(`SELECT COUNT(*) AS cnt FROM lessons WHERE school_id = ? AND primary_topic_id = ?`, [String(schoolId), String(topicId)]),
            query(`SELECT COUNT(*) AS cnt FROM learning_objectives WHERE school_id = ? AND topic_id = ?`, [String(schoolId), String(topicId)]),
            query(`SELECT COUNT(*) AS cnt FROM content_items WHERE school_id = ? AND topic_id = ?`, [String(schoolId), String(topicId)])
        ]);
        return Number(lessons[0]?.cnt ?? 0) + Number(objs[0]?.cnt ?? 0) + Number(resources[0]?.cnt ?? 0);
    },

    async deleteTopic(schoolId, topicId, executor = null) {
        await mutate(`DELETE FROM curriculum_topics WHERE school_id = ? AND id = ?`, [String(schoolId), String(topicId)], executor);
    },

    async findObjectiveById(schoolId, objectiveId, executor = null) {
        const rows = await query(
            `SELECT lo.id, lo.topic_id AS topicId, cc.subject_id AS subjectId
             FROM learning_objectives lo
             INNER JOIN curriculum_topics ct ON ct.school_id = lo.school_id AND ct.id = lo.topic_id
             INNER JOIN curriculum_chapters cc ON cc.school_id = ct.school_id AND cc.id = ct.chapter_id
             WHERE lo.school_id = ? AND lo.id = ?
             LIMIT 1`,
            [String(schoolId), String(objectiveId)],
            executor
        );
        return rows[0] ? { ...rows[0], id: String(rows[0].id), topicId: String(rows[0].topicId), subjectId: String(rows[0].subjectId) } : null;
    },

    async createObjective({ schoolId, topicId, code, objectiveText, bloomLevel, displayOrder }, executor = null) {
        const res = await mutate(
            `INSERT INTO learning_objectives (school_id, topic_id, code, objective_text, bloom_level, display_order) VALUES (?, ?, ?, ?, ?, ?)`,
            [String(schoolId), String(topicId), code ?? null, objectiveText, bloomLevel ?? null, displayOrder],
            executor
        );
        return String(res.insertId);
    },

    async deleteObjective(schoolId, objectiveId, executor = null) {
        await mutate(`DELETE FROM learning_objectives WHERE school_id = ? AND id = ?`, [String(schoolId), String(objectiveId)], executor);
    },

    // --- Lessons ---
    async listLessons(schoolId, { courseId, classId, status, search, offset, limit, allowedSubjectIds = null }) {
        const where = ["l.school_id = ?"];
        const params = [String(schoolId)];
        if (allowedSubjectIds) {
            if (allowedSubjectIds.length === 0) return { total: 0, items: [] };
            where.push(`l.subject_id IN (${allowedSubjectIds.map(() => "?").join(",")})`);
            params.push(...allowedSubjectIds.map(String));
        }
        if (courseId) { where.push("l.subject_id = ?"); params.push(String(courseId)); }
        if (classId) { where.push("l.class_id = ?"); params.push(String(classId)); }
        if (status === "PUBLISHED") {
            where.push("l.status = 'ACTIVE' AND l.current_published_version_id IS NOT NULL");
        } else if (status === "DRAFT") {
            where.push("l.status = 'ACTIVE' AND l.current_published_version_id IS NULL");
        } else if (status === "ACTIVE" || status === "ARCHIVED") {
            where.push("l.status = ?");
            params.push(status);
        }
        if (search) {
            const like = `%${escapeLikePattern(search)}%`;
            where.push("(l.title LIKE ? ESCAPE '\\\\' OR COALESCE(l.description, '') LIKE ? ESCAPE '\\\\')");
            params.push(like, like);
        }
        const whereSql = where.join(" AND ");
        const countRows = await query(`SELECT COUNT(*) AS total FROM lessons l WHERE ${whereSql}`, params);
        const rows = await query(
            `SELECT
                l.id, l.public_id AS publicId, l.title, l.description, l.status,
                l.subject_id AS courseId, s.name AS courseName, s.code AS courseCode,
                l.class_id AS classId, c.name AS className,
                l.academic_year_id AS academicYearId, ay.name AS academicYearName,
                l.primary_topic_id AS primaryTopicId, ct.title AS topicTitle,
                l.current_draft_version_id AS currentDraftVersionId,
                l.current_published_version_id AS currentPublishedVersionId,
                u.name AS createdByName,
                l.created_at AS createdAt, l.updated_at AS updatedAt,
                (SELECT COUNT(*) FROM student_lesson_progress slp WHERE slp.school_id = l.school_id AND slp.lesson_id = l.id AND slp.progress_state = 'COMPLETED') AS studentCompletions
             FROM lessons l
             INNER JOIN subjects s ON s.school_id = l.school_id AND s.id = l.subject_id
             INNER JOIN classes c ON c.school_id = l.school_id AND c.id = l.class_id
             INNER JOIN academic_years ay ON ay.school_id = l.school_id AND ay.id = l.academic_year_id
             INNER JOIN users u ON u.school_id = l.school_id AND u.id = l.created_by
             LEFT JOIN curriculum_topics ct ON ct.school_id = l.school_id AND ct.id = l.primary_topic_id
             WHERE ${whereSql}
             ORDER BY l.updated_at DESC, l.id DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return {
            total: Number(countRows[0]?.total ?? 0),
            items: rows.map((r) => ({
                ...r,
                id: String(r.id),
                courseId: String(r.courseId),
                classId: String(r.classId),
                academicYearId: String(r.academicYearId),
                primaryTopicId: r.primaryTopicId ? String(r.primaryTopicId) : null,
                currentDraftVersionId: r.currentDraftVersionId ? String(r.currentDraftVersionId) : null,
                currentPublishedVersionId: r.currentPublishedVersionId ? String(r.currentPublishedVersionId) : null,
                isPublished: Boolean(r.currentPublishedVersionId),
                studentCompletions: Number(r.studentCompletions ?? 0)
            }))
        };
    },

    async findLessonById(schoolId, lessonId, executor = null) {
        const rows = await query(
            `SELECT
                l.id, l.public_id AS publicId, l.school_id AS schoolId, l.academic_year_id AS academicYearId,
                l.class_id AS classId, c.name AS className,
                l.subject_id AS courseId, s.name AS courseName, s.code AS courseCode,
                l.primary_topic_id AS primaryTopicId, ct.title AS topicTitle,
                l.title, l.description, l.status,
                l.current_draft_version_id AS currentDraftVersionId,
                l.current_published_version_id AS currentPublishedVersionId,
                l.created_by AS createdBy, l.created_at AS createdAt, l.updated_at AS updatedAt
             FROM lessons l
             INNER JOIN subjects s ON s.school_id = l.school_id AND s.id = l.subject_id
             INNER JOIN classes c ON c.school_id = l.school_id AND c.id = l.class_id
             LEFT JOIN curriculum_topics ct ON ct.school_id = l.school_id AND ct.id = l.primary_topic_id
             WHERE l.school_id = ? AND l.id = ?
             LIMIT 1`,
            [String(schoolId), String(lessonId)],
            executor
        );
        return rows[0] ?? null;
    },

    async getLessonWithStages(schoolId, lessonId, executor = null) {
        const lesson = await this.findLessonById(schoolId, lessonId, executor);
        if (!lesson) return null;
        const versionId = lesson.currentDraftVersionId || lesson.currentPublishedVersionId;
        if (!versionId) {
            return { ...lesson, id: String(lesson.id), courseId: String(lesson.courseId), stages: [] };
        }
        const stages = await query(
            `SELECT id, public_id AS publicId, stage_type AS stageType, title, description, sort_order AS sortOrder, estimated_duration_minutes AS estimatedDurationMinutes
             FROM lesson_stages
             WHERE school_id = ? AND lesson_version_id = ?
             ORDER BY sort_order ASC, id ASC`,
            [String(schoolId), String(versionId)],
            executor
        );
        const blocks = stages.length > 0
            ? await query(
                `SELECT id, public_id AS publicId, lesson_stage_id AS stageId, block_type AS blockType, title, visibility, sort_order AS sortOrder, duration_minutes AS durationMinutes, content_data AS contentData
                 FROM lesson_blocks
                 WHERE school_id = ? AND lesson_stage_id IN (${stages.map(() => "?").join(",")})
                 ORDER BY sort_order ASC, id ASC`,
                [String(schoolId), ...stages.map((s) => String(s.id))],
                executor
            )
            : [];
        const blocksByStage = new Map();
        for (const b of blocks) {
            const key = String(b.stageId);
            if (!blocksByStage.has(key)) blocksByStage.set(key, []);
            blocksByStage.get(key).push({ ...b, id: String(b.id), stageId: key, contentData: parseJson(b.contentData, null) });
        }
        return {
            ...lesson,
            id: String(lesson.id),
            courseId: String(lesson.courseId),
            classId: String(lesson.classId),
            academicYearId: String(lesson.academicYearId),
            primaryTopicId: lesson.primaryTopicId ? String(lesson.primaryTopicId) : null,
            currentDraftVersionId: lesson.currentDraftVersionId ? String(lesson.currentDraftVersionId) : null,
            currentPublishedVersionId: lesson.currentPublishedVersionId ? String(lesson.currentPublishedVersionId) : null,
            isPublished: Boolean(lesson.currentPublishedVersionId),
            stages: stages.map((s) => ({ ...s, id: String(s.id), blocks: blocksByStage.get(String(s.id)) ?? [] }))
        };
    },

    async createLessonWithDraft({ schoolId, academicYearId, createdBy, classId, courseId, primaryTopicId, title, description, durationMinutes, initialStageTitle }, executor) {
        const lessonRes = await mutate(
            `INSERT INTO lessons (public_id, school_id, academic_year_id, created_by, class_id, subject_id, primary_topic_id, title, description, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')`,
            [crypto.randomUUID(), String(schoolId), String(academicYearId), String(createdBy), String(classId), String(courseId), primaryTopicId ? String(primaryTopicId) : null, title, description ?? null],
            executor
        );
        const lessonId = String(lessonRes.insertId);
        const verRes = await mutate(
            `INSERT INTO lesson_versions (public_id, school_id, lesson_id, version_number, revision_number, version_status, title_snapshot, description_snapshot, duration_minutes, created_by)
             VALUES (?, ?, ?, 1, 1, 'DRAFT', ?, ?, ?, ?)`,
            [crypto.randomUUID(), String(schoolId), lessonId, title, description ?? null, durationMinutes ?? 45, String(createdBy)],
            executor
        );
        const versionId = String(verRes.insertId);
        await mutate(
            `UPDATE lessons SET current_draft_version_id = ? WHERE school_id = ? AND id = ?`,
            [versionId, String(schoolId), lessonId],
            executor
        );
        await mutate(
            `INSERT INTO lesson_stages (public_id, school_id, lesson_version_id, stage_type, title, sort_order, estimated_duration_minutes)
             VALUES (?, ?, ?, 'INTRODUCTION', ?, 1, 10)`,
            [crypto.randomUUID(), String(schoolId), versionId, initialStageTitle || "Introduction & Overview"],
            executor
        );
        return lessonId;
    },

    async updateLessonMetadata(schoolId, lessonId, draftVersionId, fields, executor) {
        const lSets = [];
        const lParams = [];
        const vSets = [];
        const vParams = [];
        if (fields.title !== undefined) {
            lSets.push("title = ?"); lParams.push(fields.title);
            vSets.push("title_snapshot = ?"); vParams.push(fields.title);
        }
        if (fields.description !== undefined) {
            lSets.push("description = ?"); lParams.push(fields.description);
            vSets.push("description_snapshot = ?"); vParams.push(fields.description);
        }
        if (fields.primaryTopicId !== undefined) {
            lSets.push("primary_topic_id = ?"); lParams.push(fields.primaryTopicId ? String(fields.primaryTopicId) : null);
        }
        if (fields.durationMinutes !== undefined) {
            vSets.push("duration_minutes = ?"); vParams.push(fields.durationMinutes);
        }
        if (lSets.length > 0) {
            await mutate(`UPDATE lessons SET ${lSets.join(", ")} WHERE school_id = ? AND id = ?`, [...lParams, String(schoolId), String(lessonId)], executor);
        }
        if (draftVersionId && vSets.length > 0) {
            await mutate(`UPDATE lesson_versions SET ${vSets.join(", ")} WHERE school_id = ? AND id = ?`, [...vParams, String(schoolId), String(draftVersionId)], executor);
        }
    },

    async createLessonStage({ schoolId, versionId, stageType, title, description, estimatedDurationMinutes }, executor) {
        const ordRows = await query(`SELECT COALESCE(MAX(sort_order), 0) + 1 AS nextOrder FROM lesson_stages WHERE school_id = ? AND lesson_version_id = ?`, [String(schoolId), String(versionId)], executor);
        const nextOrder = Number(ordRows[0]?.nextOrder ?? 1);
        const res = await mutate(
            `INSERT INTO lesson_stages (public_id, school_id, lesson_version_id, stage_type, title, description, sort_order, estimated_duration_minutes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [crypto.randomUUID(), String(schoolId), String(versionId), stageType, title, description ?? null, nextOrder, estimatedDurationMinutes],
            executor
        );
        return String(res.insertId);
    },

    async createLessonBlock({ schoolId, stageId, blockType, title, visibility, durationMinutes, contentData }, executor) {
        const ordRows = await query(`SELECT COALESCE(MAX(sort_order), 0) + 1 AS nextOrder FROM lesson_blocks WHERE school_id = ? AND lesson_stage_id = ?`, [String(schoolId), String(stageId)], executor);
        const nextOrder = Number(ordRows[0]?.nextOrder ?? 1);
        const res = await mutate(
            `INSERT INTO lesson_blocks (public_id, school_id, lesson_stage_id, block_type, title, visibility, sort_order, duration_minutes, content_data)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [crypto.randomUUID(), String(schoolId), String(stageId), blockType, title, visibility, nextOrder, durationMinutes, JSON.stringify(contentData ?? {})],
            executor
        );
        return String(res.insertId);
    },

    async stageBelongsToVersion(schoolId, stageId, versionId, executor = null) {
        const rows = await query(`SELECT id FROM lesson_stages WHERE school_id = ? AND id = ? AND lesson_version_id = ? LIMIT 1`, [String(schoolId), String(stageId), String(versionId)], executor);
        return rows.length > 0;
    },

    async publishLessonDraft(schoolId, lessonId, draftVersionId, publishedBy, executor) {
        await mutate(
            `UPDATE lesson_versions SET version_status = 'ARCHIVED' WHERE school_id = ? AND lesson_id = ? AND version_status = 'PUBLISHED'`,
            [String(schoolId), String(lessonId)],
            executor
        );
        await mutate(
            `UPDATE lesson_versions SET version_status = 'PUBLISHED', published_by = ?, published_at = UTC_TIMESTAMP(3) WHERE school_id = ? AND id = ?`,
            [String(publishedBy), String(schoolId), String(draftVersionId)],
            executor
        );
        await mutate(
            `UPDATE lessons SET current_published_version_id = ?, current_draft_version_id = NULL, status = 'ACTIVE' WHERE school_id = ? AND id = ?`,
            [String(draftVersionId), String(schoolId), String(lessonId)],
            executor
        );
    },

    async archiveLesson(schoolId, lessonId, executor = null) {
        await mutate(`UPDATE lessons SET status = 'ARCHIVED' WHERE school_id = ? AND id = ?`, [String(schoolId), String(lessonId)], executor);
    },

    // --- Resources & Review Queue ---
    async listResources(schoolId, { courseId, approvalStatus, resourceType, search, offset, limit, allowedSubjectIds = null }) {
        const where = ["ci.school_id = ?", "ci.is_archived = 0"];
        const params = [String(schoolId)];
        if (allowedSubjectIds) {
            if (allowedSubjectIds.length === 0) return { total: 0, items: [] };
            where.push(`ci.subject_id IN (${allowedSubjectIds.map(() => "?").join(",")})`);
            params.push(...allowedSubjectIds.map(String));
        }
        if (courseId) { where.push("ci.subject_id = ?"); params.push(String(courseId)); }
        if (approvalStatus && approvalStatus !== "ALL") { where.push("ci.approval_status = ?"); params.push(approvalStatus); }
        if (resourceType && resourceType !== "ALL") { where.push("ci.resource_type = ?"); params.push(resourceType); }
        if (search) {
            const like = `%${escapeLikePattern(search)}%`;
            where.push("(ci.title LIKE ? ESCAPE '\\\\' OR COALESCE(ci.description, '') LIKE ? ESCAPE '\\\\')");
            params.push(like, like);
        }
        const whereSql = where.join(" AND ");
        const countRows = await query(`SELECT COUNT(*) AS total FROM content_items ci WHERE ${whereSql}`, params);
        const rows = await query(
            `SELECT
                ci.id, ci.public_id AS publicId, ci.subject_id AS courseId, s.name AS courseName, s.code AS courseCode,
                ci.topic_id AS topicId, ct.title AS topicTitle, ci.ownership_type AS ownershipType, ci.visibility,
                ci.resource_type AS resourceType, ci.title, ci.description, ci.language, ci.difficulty_level AS difficultyLevel,
                ci.license_info AS licenseInfo, ci.approval_status AS approvalStatus, ci.created_at AS createdAt, ci.updated_at AS updatedAt,
                u.name AS createdByName
             FROM content_items ci
             INNER JOIN subjects s ON s.school_id = ci.school_id AND s.id = ci.subject_id
             INNER JOIN users u ON u.school_id = ci.school_id AND u.id = ci.created_by
             LEFT JOIN curriculum_topics ct ON ct.school_id = ci.school_id AND ct.id = ci.topic_id
             WHERE ${whereSql}
             ORDER BY ci.updated_at DESC, ci.id DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return {
            total: Number(countRows[0]?.total ?? 0),
            items: rows.map((r) => ({ ...r, id: String(r.id), courseId: String(r.courseId), topicId: r.topicId ? String(r.topicId) : null }))
        };
    },

    async findResourceById(schoolId, contentItemId, executor = null) {
        const rows = await query(
            `SELECT id, subject_id AS courseId, title, description, visibility, approval_status AS approvalStatus, is_archived AS isArchived
             FROM content_items WHERE school_id = ? AND id = ? LIMIT 1`,
            [String(schoolId), String(contentItemId)],
            executor
        );
        return rows[0] ? { ...rows[0], id: String(rows[0].id), courseId: String(rows[0].courseId) } : null;
    },

    async createResource({ schoolId, courseId, topicId, ownershipType, visibility, resourceType, title, description, externalUrl, language, difficultyLevel, licenseInfo, approvalStatus, createdBy }, executor) {
        const itemRes = await mutate(
            `INSERT INTO content_items (public_id, school_id, subject_id, topic_id, ownership_type, visibility, resource_type, title, description, language, difficulty_level, license_info, approval_status, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [crypto.randomUUID(), String(schoolId), String(courseId), topicId ? String(topicId) : null, ownershipType, visibility, resourceType, title, description ?? null, language, difficultyLevel ?? null, licenseInfo ?? null, approvalStatus, String(createdBy)],
            executor
        );
        const itemId = String(itemRes.insertId);
        const verRes = await mutate(
            `INSERT INTO content_item_versions (public_id, school_id, content_item_id, version_number, version_status, content_data, change_summary, created_by, published_by, published_at)
             VALUES (?, ?, ?, 1, ?, ?, 'Initial version created by Course Admin', ?, ?, ?)`,
            [
                crypto.randomUUID(),
                String(schoolId),
                itemId,
                approvalStatus === "APPROVED" ? "PUBLISHED" : "DRAFT",
                JSON.stringify(externalUrl ? { externalUrl } : {}),
                String(createdBy),
                approvalStatus === "APPROVED" ? String(createdBy) : null,
                approvalStatus === "APPROVED" ? new Date() : null
            ],
            executor
        );
        if (approvalStatus === "APPROVED") {
            await mutate(`UPDATE content_items SET current_published_version_id = ? WHERE school_id = ? AND id = ?`, [String(verRes.insertId), String(schoolId), itemId], executor);
        }
        return itemId;
    },

    async updateResource(schoolId, contentItemId, fields, executor = null) {
        const sets = [];
        const params = [];
        if (fields.title !== undefined) { sets.push("title = ?"); params.push(fields.title); }
        if (fields.description !== undefined) { sets.push("description = ?"); params.push(fields.description); }
        if (fields.visibility !== undefined) { sets.push("visibility = ?"); params.push(fields.visibility); }
        if (fields.approvalStatus !== undefined) { sets.push("approval_status = ?"); params.push(fields.approvalStatus); }
        if (fields.difficultyLevel !== undefined) { sets.push("difficulty_level = ?"); params.push(fields.difficultyLevel); }
        if (fields.licenseInfo !== undefined) { sets.push("license_info = ?"); params.push(fields.licenseInfo); }
        if (sets.length === 0) return;
        await mutate(`UPDATE content_items SET ${sets.join(", ")} WHERE school_id = ? AND id = ?`, [...params, String(schoolId), String(contentItemId)], executor);
    },

    async archiveResource(schoolId, contentItemId, executor = null) {
        await mutate(`UPDATE content_items SET is_archived = 1, approval_status = 'ARCHIVED' WHERE school_id = ? AND id = ?`, [String(schoolId), String(contentItemId)], executor);
    },

    async listResourceReviews(schoolId, { status, offset, limit, allowedSubjectIds = null }) {
        const where = ["r.school_id = ?"];
        const params = [String(schoolId)];
        if (allowedSubjectIds) {
            if (allowedSubjectIds.length === 0) return { total: 0, items: [] };
            where.push(`ci.subject_id IN (${allowedSubjectIds.map(() => "?").join(",")})`);
            params.push(...allowedSubjectIds.map(String));
        }
        if (status && status !== "ALL") {
            where.push("r.review_status = ?");
            params.push(status);
        }
        const whereSql = where.join(" AND ");
        const countRows = await query(
            `SELECT COUNT(*) AS total FROM resource_review_requests r INNER JOIN content_items ci ON ci.school_id = r.school_id AND ci.id = r.content_item_id WHERE ${whereSql}`,
            params
        );
        const rows = await query(
            `SELECT
                r.id, r.content_item_id AS contentItemId, r.content_item_version_id AS contentItemVersionId,
                r.review_status AS reviewStatus, r.feedback, r.reviewed_at AS reviewedAt, r.created_at AS createdAt,
                ci.title AS resourceTitle, ci.resource_type AS resourceType, ci.subject_id AS courseId, s.name AS courseName,
                sub.id AS submittedByUserId, sub.name AS submittedByName,
                rev.name AS reviewerName
             FROM resource_review_requests r
             INNER JOIN content_items ci ON ci.school_id = r.school_id AND ci.id = r.content_item_id
             INNER JOIN subjects s ON s.school_id = ci.school_id AND s.id = ci.subject_id
             INNER JOIN users sub ON sub.school_id = r.school_id AND sub.id = r.submitted_by
             LEFT JOIN users rev ON rev.school_id = r.school_id AND rev.id = r.reviewer_id
             WHERE ${whereSql}
             ORDER BY r.created_at DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return {
            total: Number(countRows[0]?.total ?? 0),
            items: rows.map((r) => ({ ...r, id: String(r.id), contentItemId: String(r.contentItemId), courseId: String(r.courseId), submittedByUserId: String(r.submittedByUserId) }))
        };
    },

    async findReviewRequestById(schoolId, reviewRequestId, executor = null) {
        const rows = await query(
            `SELECT r.id, r.content_item_id AS contentItemId, r.content_item_version_id AS contentItemVersionId,
                    r.submitted_by AS submittedBy, r.review_status AS reviewStatus, ci.subject_id AS courseId, ci.title AS resourceTitle
             FROM resource_review_requests r
             INNER JOIN content_items ci ON ci.school_id = r.school_id AND ci.id = r.content_item_id
             WHERE r.school_id = ? AND r.id = ?
             LIMIT 1`,
            [String(schoolId), String(reviewRequestId)],
            executor
        );
        return rows[0] ? { ...rows[0], id: String(rows[0].id), contentItemId: String(rows[0].contentItemId), courseId: String(rows[0].courseId), submittedBy: String(rows[0].submittedBy) } : null;
    },

    async decideReviewRequest({ schoolId, reviewRequestId, contentItemId, contentItemVersionId, decision, reviewerId, feedback }, executor) {
        await mutate(
            `UPDATE resource_review_requests SET review_status = ?, reviewer_id = ?, feedback = ?, reviewed_at = UTC_TIMESTAMP(3) WHERE school_id = ? AND id = ?`,
            [decision, String(reviewerId), feedback ?? null, String(schoolId), String(reviewRequestId)],
            executor
        );
        if (decision === "APPROVED") {
            await mutate(
                `UPDATE content_item_versions SET version_status = 'PUBLISHED', published_by = ?, published_at = UTC_TIMESTAMP(3) WHERE school_id = ? AND id = ?`,
                [String(reviewerId), String(schoolId), String(contentItemVersionId)],
                executor
            );
            await mutate(
                `UPDATE content_items SET approval_status = 'APPROVED', current_published_version_id = ?, visibility = CASE WHEN visibility = 'PRIVATE' THEN 'SCHOOL' ELSE visibility END WHERE school_id = ? AND id = ?`,
                [String(contentItemVersionId), String(schoolId), String(contentItemId)],
                executor
            );
        } else {
            await mutate(
                `UPDATE content_items SET approval_status = 'REJECTED' WHERE school_id = ? AND id = ?`,
                [String(schoolId), String(contentItemId)],
                executor
            );
        }
    },

    // --- Teacher Assignments ---
    async listTeacherAssignments(schoolId, { courseId, teacherId, sectionId, activeOnly, offset, limit, allowedSubjectIds = null }) {
        const where = ["tsa.school_id = ?"];
        const params = [String(schoolId)];
        if (allowedSubjectIds) {
            if (allowedSubjectIds.length === 0) return { total: 0, items: [] };
            where.push(`tsa.subject_id IN (${allowedSubjectIds.map(() => "?").join(",")})`);
            params.push(...allowedSubjectIds.map(String));
        }
        if (courseId) { where.push("tsa.subject_id = ?"); params.push(String(courseId)); }
        if (teacherId) { where.push("tsa.teacher_id = ?"); params.push(String(teacherId)); }
        if (sectionId) { where.push("tsa.section_id = ?"); params.push(String(sectionId)); }
        if (activeOnly === "true") where.push("tsa.is_active = 1");
        if (activeOnly === "false") where.push("tsa.is_active = 0");
        const whereSql = where.join(" AND ");
        const countRows = await query(`SELECT COUNT(*) AS total FROM teacher_subject_assignments tsa WHERE ${whereSql}`, params);
        const rows = await query(
            `SELECT
                tsa.id, tsa.teacher_id AS teacherId, u.name AS teacherName, u.email AS teacherEmail,
                tsa.subject_id AS courseId, s.name AS courseName, s.code AS courseCode,
                tsa.section_id AS sectionId, sec.name AS sectionName, c.name AS className,
                tsa.academic_year_id AS academicYearId, ay.name AS academicYearName,
                tsa.is_active AS isActive, tsa.start_date AS startDate, tsa.end_date AS endDate, tsa.created_at AS createdAt
             FROM teacher_subject_assignments tsa
             INNER JOIN users u ON u.school_id = tsa.school_id AND u.id = tsa.teacher_id
             INNER JOIN subjects s ON s.school_id = tsa.school_id AND s.id = tsa.subject_id
             INNER JOIN sections sec ON sec.school_id = tsa.school_id AND sec.id = tsa.section_id
             INNER JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
             INNER JOIN academic_years ay ON ay.school_id = tsa.school_id AND ay.id = tsa.academic_year_id
             WHERE ${whereSql}
             ORDER BY c.display_order ASC, sec.name ASC, s.name ASC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return {
            total: Number(countRows[0]?.total ?? 0),
            items: rows.map((r) => ({ ...r, id: String(r.id), teacherId: String(r.teacherId), courseId: String(r.courseId), sectionId: String(r.sectionId), academicYearId: String(r.academicYearId), isActive: Number(r.isActive) === 1 }))
        };
    },

    async findTeacherInSchool(schoolId, teacherId, executor = null) {
        const rows = await query(`SELECT id, name, email FROM users WHERE school_id = ? AND id = ? AND role = 'TEACHER' AND is_active = 1 LIMIT 1`, [String(schoolId), String(teacherId)], executor);
        return rows[0] ? { ...rows[0], id: String(rows[0].id) } : null;
    },

    async findTeacherAssignmentById(schoolId, assignmentId, executor = null) {
        const rows = await query(`SELECT id, teacher_id AS teacherId, subject_id AS courseId, section_id AS sectionId, is_active AS isActive FROM teacher_subject_assignments WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(assignmentId)], executor);
        return rows[0] ? { ...rows[0], id: String(rows[0].id), teacherId: String(rows[0].teacherId), courseId: String(rows[0].courseId), sectionId: String(rows[0].sectionId) } : null;
    },

    async createTeacherAssignment({ schoolId, teacherId, courseId, sectionId, academicYearId, startDate, endDate }, executor) {
        // Ensure teacher also has an active section assignment so Teacher Portal access works seamlessly.
        await mutate(
            `INSERT INTO teacher_assignments (school_id, teacher_id, section_id, is_active, start_date, end_date)
             VALUES (?, ?, ?, 1, ?, ?)
             ON DUPLICATE KEY UPDATE is_active = 1`,
            [String(schoolId), String(teacherId), String(sectionId), startDate ?? null, endDate ?? null],
            executor
        );
        const res = await mutate(
            `INSERT INTO teacher_subject_assignments (school_id, teacher_id, section_id, subject_id, academic_year_id, is_active, start_date, end_date)
             VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
            [String(schoolId), String(teacherId), String(sectionId), String(courseId), String(academicYearId), startDate ?? null, endDate ?? null],
            executor
        );
        return String(res.insertId);
    },

    async updateTeacherAssignment(schoolId, assignmentId, fields, executor = null) {
        const sets = [];
        const params = [];
        if (fields.isActive !== undefined) { sets.push("is_active = ?"); params.push(fields.isActive ? 1 : 0); }
        if (fields.startDate !== undefined) { sets.push("start_date = ?"); params.push(fields.startDate); }
        if (fields.endDate !== undefined) { sets.push("end_date = ?"); params.push(fields.endDate); }
        if (sets.length === 0) return;
        await mutate(`UPDATE teacher_subject_assignments SET ${sets.join(", ")} WHERE school_id = ? AND id = ?`, [...params, String(schoolId), String(assignmentId)], executor);
    },

    async deleteTeacherAssignment(schoolId, assignmentId, executor = null) {
        await mutate(`DELETE FROM teacher_subject_assignments WHERE school_id = ? AND id = ?`, [String(schoolId), String(assignmentId)], executor);
    },

    // --- Student Enrollments ---
    async listEnrollments(schoolId, { sectionId, classId, status, search, offset, limit }) {
        const where = ["se.school_id = ?"];
        const params = [String(schoolId)];
        if (sectionId) { where.push("se.section_id = ?"); params.push(String(sectionId)); }
        if (classId) { where.push("sec.class_id = ?"); params.push(String(classId)); }
        if (status && status !== "ALL") { where.push("se.status = ?"); params.push(status); }
        if (search) {
            const like = `%${escapeLikePattern(search)}%`;
            where.push("(u.name LIKE ? ESCAPE '\\\\' OR u.email LIKE ? ESCAPE '\\\\' OR COALESCE(sp.admission_number, '') LIKE ? ESCAPE '\\\\')");
            params.push(like, like, like);
        }
        const whereSql = where.join(" AND ");
        const countRows = await query(
            `SELECT COUNT(*) AS total
             FROM student_enrollments se
             INNER JOIN users u ON u.school_id = se.school_id AND u.id = se.student_id
             INNER JOIN sections sec ON sec.school_id = se.school_id AND sec.id = se.section_id
             LEFT JOIN student_profiles sp ON sp.school_id = se.school_id AND sp.user_id = se.student_id
             WHERE ${whereSql}`,
            params
        );
        const rows = await query(
            `SELECT
                se.id, se.student_id AS studentId, u.name AS studentName, u.email AS studentEmail,
                sp.admission_number AS admissionNumber,
                se.section_id AS sectionId, sec.name AS sectionName, sec.class_id AS classId, c.name AS className,
                se.academic_year_id AS academicYearId, ay.name AS academicYearName,
                se.roll_number AS rollNumber, se.status, se.enrolled_at AS enrolledAt,
                (SELECT COUNT(*) FROM student_lesson_progress slp WHERE slp.school_id = se.school_id AND slp.student_id = se.student_id AND slp.progress_state = 'COMPLETED') AS completedLessons
             FROM student_enrollments se
             INNER JOIN users u ON u.school_id = se.school_id AND u.id = se.student_id
             INNER JOIN sections sec ON sec.school_id = se.school_id AND sec.id = se.section_id
             INNER JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
             INNER JOIN academic_years ay ON ay.school_id = se.school_id AND ay.id = se.academic_year_id
             LEFT JOIN student_profiles sp ON sp.school_id = se.school_id AND sp.user_id = se.student_id
             WHERE ${whereSql}
             ORDER BY c.display_order ASC, sec.name ASC, u.name ASC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return {
            total: Number(countRows[0]?.total ?? 0),
            items: rows.map((r) => ({ ...r, id: String(r.id), studentId: String(r.studentId), sectionId: String(r.sectionId), classId: String(r.classId), academicYearId: String(r.academicYearId), completedLessons: Number(r.completedLessons ?? 0) }))
        };
    },

    async findStudentInSchool(schoolId, studentId, executor = null) {
        const rows = await query(`SELECT id, name, email FROM users WHERE school_id = ? AND id = ? AND role = 'STUDENT' AND is_active = 1 LIMIT 1`, [String(schoolId), String(studentId)], executor);
        return rows[0] ? { ...rows[0], id: String(rows[0].id) } : null;
    },

    async findEnrollmentById(schoolId, enrollmentId, executor = null) {
        const rows = await query(`SELECT id, student_id AS studentId, section_id AS sectionId, academic_year_id AS academicYearId, roll_number AS rollNumber, status FROM student_enrollments WHERE school_id = ? AND id = ? LIMIT 1`, [String(schoolId), String(enrollmentId)], executor);
        return rows[0] ? { ...rows[0], id: String(rows[0].id), studentId: String(rows[0].studentId), sectionId: String(rows[0].sectionId), academicYearId: String(rows[0].academicYearId) } : null;
    },

    async createEnrollment({ schoolId, studentId, sectionId, academicYearId, rollNumber }, executor = null) {
        const res = await mutate(
            `INSERT INTO student_enrollments (school_id, student_id, section_id, academic_year_id, roll_number, status)
             VALUES (?, ?, ?, ?, ?, 'ACTIVE')`,
            [String(schoolId), String(studentId), String(sectionId), String(academicYearId), rollNumber ?? null],
            executor
        );
        return String(res.insertId);
    },

    async updateEnrollment(schoolId, enrollmentId, fields, executor = null) {
        const sets = [];
        const params = [];
        if (fields.sectionId !== undefined) { sets.push("section_id = ?"); params.push(String(fields.sectionId)); }
        if (fields.rollNumber !== undefined) { sets.push("roll_number = ?"); params.push(fields.rollNumber); }
        if (fields.status !== undefined) { sets.push("status = ?"); params.push(fields.status); }
        if (sets.length === 0) return;
        await mutate(`UPDATE student_enrollments SET ${sets.join(", ")} WHERE school_id = ? AND id = ?`, [...params, String(schoolId), String(enrollmentId)], executor);
    },

    // --- Announcements ---
    async listAnnouncements(schoolId, { status, offset, limit }) {
        const where = ["a.school_id = ?"];
        const params = [String(schoolId)];
        if (status === "PUBLISHED") where.push("a.is_published = 1");
        if (status === "DRAFT") where.push("a.is_published = 0");
        const whereSql = where.join(" AND ");
        const countRows = await query(`SELECT COUNT(*) AS total FROM announcements a WHERE ${whereSql}`, params);
        const rows = await query(
            `SELECT
                a.id, a.public_id AS publicId, a.title, a.body, a.audience_scope AS audienceScope,
                a.section_id AS sectionId, sec.name AS sectionName, c.name AS className,
                a.priority, a.is_published AS isPublished, a.published_at AS publishedAt, a.created_at AS createdAt,
                u.name AS authorName
             FROM announcements a
             INNER JOIN users u ON u.school_id = a.school_id AND u.id = a.created_by
             LEFT JOIN sections sec ON sec.school_id = a.school_id AND sec.id = a.section_id
             LEFT JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
             WHERE ${whereSql}
             ORDER BY a.created_at DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );
        return {
            total: Number(countRows[0]?.total ?? 0),
            items: rows.map((r) => ({
                ...r,
                id: String(r.id),
                sectionId: r.sectionId ? String(r.sectionId) : null,
                status: Number(r.isPublished) === 1 ? "PUBLISHED" : "DRAFT"
            }))
        };
    },

    async createAnnouncement({ schoolId, academicYearId, authorUserId, title, body, audienceScope, sectionId, priority, publishNow }, executor) {
        const res = await mutate(
            `INSERT INTO announcements (public_id, school_id, academic_year_id, created_by, audience_scope, section_id, priority, title, body, is_published, published_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                crypto.randomUUID(),
                String(schoolId),
                String(academicYearId),
                String(authorUserId),
                audienceScope,
                sectionId ? String(sectionId) : null,
                priority,
                title,
                body,
                publishNow ? 1 : 0,
                new Date()
            ],
            executor
        );
        return String(res.insertId);
    },

    async listAudienceUserIds(schoolId, audienceScope, sectionId) {
        if (audienceScope === "TEACHERS") {
            const rows = await query(`SELECT id FROM users WHERE school_id = ? AND role = 'TEACHER' AND is_active = 1`, [String(schoolId)]);
            return rows.map((r) => String(r.id));
        }
        if (audienceScope === "SECTION" && sectionId) {
            const [students, teachers] = await Promise.all([
                query(`SELECT student_id AS id FROM student_enrollments WHERE school_id = ? AND section_id = ? AND status = 'ACTIVE'`, [String(schoolId), String(sectionId)]),
                query(`SELECT teacher_id AS id FROM teacher_assignments WHERE school_id = ? AND section_id = ? AND is_active = 1`, [String(schoolId), String(sectionId)])
            ]);
            return [...new Set([...students, ...teachers].map((r) => String(r.id)))];
        }
        const rows = await query(`SELECT id FROM users WHERE school_id = ? AND role IN ('TEACHER', 'STUDENT') AND is_active = 1`, [String(schoolId)]);
        return rows.map((r) => String(r.id));
    },

    async archiveAnnouncement(schoolId, announcementId, executor = null) {
        const res = await mutate(`UPDATE announcements SET is_published = 0 WHERE school_id = ? AND id = ?`, [String(schoolId), String(announcementId)], executor);
        return res.affectedRows > 0;
    },

    // --- Analytics ---
    async getCourseAnalytics(schoolId, { courseId, classId, allowedSubjectIds = null }) {
        const where = ["s.school_id = ?"];
        const params = [String(schoolId)];
        if (allowedSubjectIds) {
            if (allowedSubjectIds.length === 0) return { courses: [], summary: { totalCourses: 0, totalLessons: 0, publishedLessons: 0, completedActivities: 0 } };
            where.push(`s.id IN (${allowedSubjectIds.map(() => "?").join(",")})`);
            params.push(...allowedSubjectIds.map(String));
        }
        if (courseId) { where.push("s.id = ?"); params.push(String(courseId)); }

        const lessonClassFilter = classId ? "AND l.class_id = ?" : "";
        const lessonClassParams = classId ? [String(classId)] : [];

        const rows = await query(
            `SELECT
                s.id, s.name, s.code, s.category, s.status,
                (SELECT COUNT(*) FROM curriculum_units cu WHERE cu.school_id = s.school_id AND cu.subject_id = s.id AND cu.is_active = 1 ${classId ? "AND cu.class_id = ?" : ""}) AS unitCount,
                (SELECT COUNT(*) FROM curriculum_topics ct INNER JOIN curriculum_chapters cc ON cc.school_id = ct.school_id AND cc.id = ct.chapter_id WHERE ct.school_id = s.school_id AND cc.subject_id = s.id AND ct.is_active = 1 ${classId ? "AND cc.class_id = ?" : ""}) AS topicCount,
                (SELECT COUNT(*) FROM lessons l WHERE l.school_id = s.school_id AND l.subject_id = s.id AND l.status = 'ACTIVE' ${lessonClassFilter}) AS totalLessons,
                (SELECT COUNT(*) FROM lessons l WHERE l.school_id = s.school_id AND l.subject_id = s.id AND l.status = 'ACTIVE' AND l.current_published_version_id IS NOT NULL ${lessonClassFilter}) AS publishedLessons,
                (SELECT COUNT(*) FROM content_items ci WHERE ci.school_id = s.school_id AND ci.subject_id = s.id AND ci.is_archived = 0) AS resourceCount,
                (SELECT COUNT(DISTINCT tsa.teacher_id) FROM teacher_subject_assignments tsa WHERE tsa.school_id = s.school_id AND tsa.subject_id = s.id AND tsa.is_active = 1) AS teacherCount,
                (SELECT COUNT(*) FROM student_lesson_progress slp INNER JOIN lessons l ON l.school_id = slp.school_id AND l.id = slp.lesson_id WHERE slp.school_id = s.school_id AND l.subject_id = s.id ${lessonClassFilter}) AS totalProgressRecords,
                (SELECT COUNT(*) FROM student_lesson_progress slp INNER JOIN lessons l ON l.school_id = slp.school_id AND l.id = slp.lesson_id WHERE slp.school_id = s.school_id AND l.subject_id = s.id AND slp.progress_state = 'COMPLETED' ${lessonClassFilter}) AS completedProgressRecords
             FROM subjects s
             WHERE ${where.join(" AND ")}
             ORDER BY s.name ASC`,
            [
                ...(classId ? [String(classId), String(classId)] : []),
                ...lessonClassParams,
                ...lessonClassParams,
                ...lessonClassParams,
                ...lessonClassParams,
                ...params
            ]
        );

        const courses = rows.map((r) => {
            const totalProg = Number(r.totalProgressRecords ?? 0);
            const completedProg = Number(r.completedProgressRecords ?? 0);
            return {
                id: String(r.id),
                name: r.name,
                code: r.code,
                category: r.category,
                status: r.status,
                unitCount: Number(r.unitCount ?? 0),
                topicCount: Number(r.topicCount ?? 0),
                totalLessons: Number(r.totalLessons ?? 0),
                publishedLessons: Number(r.publishedLessons ?? 0),
                resourceCount: Number(r.resourceCount ?? 0),
                teacherCount: Number(r.teacherCount ?? 0),
                totalProgressRecords: totalProg,
                completedProgressRecords: completedProg,
                completionRate: totalProg > 0 ? Math.round((completedProg / totalProg) * 1000) / 10 : 0
            };
        });

        const totalLessons = courses.reduce((a, c) => a + c.totalLessons, 0);
        const publishedLessons = courses.reduce((a, c) => a + c.publishedLessons, 0);
        const completedActivities = courses.reduce((a, c) => a + c.completedProgressRecords, 0);
        const totalActivities = courses.reduce((a, c) => a + c.totalProgressRecords, 0);

        return {
            summary: {
                totalCourses: courses.length,
                totalLessons,
                publishedLessons,
                completedActivities,
                overallCompletionRate: totalActivities > 0 ? Math.round((completedActivities / totalActivities) * 1000) / 10 : 0
            },
            courses
        };
    },

    // --- Profile & Preferences ---
    async upsertProfile(schoolId, userId, { name, jobTitle, department, bio }, executor) {
        if (name !== undefined) {
            await mutate(`UPDATE users SET name = ? WHERE school_id = ? AND id = ?`, [name, String(schoolId), String(userId)], executor);
        }
        const existing = await query(`SELECT id, version FROM course_admin_profiles WHERE school_id = ? AND user_id = ? LIMIT 1 FOR UPDATE`, [String(schoolId), String(userId)], executor);
        if (!existing[0]) {
            await mutate(
                `INSERT INTO course_admin_profiles (school_id, user_id, job_title, department, bio, is_school_wide, version)
                 VALUES (?, ?, ?, ?, ?, 0, 2)`,
                [String(schoolId), String(userId), jobTitle ?? "Course Administrator", department ?? null, bio ?? null],
                executor
            );
        } else {
            const sets = ["version = version + 1"];
            const params = [];
            if (jobTitle !== undefined) { sets.push("job_title = ?"); params.push(jobTitle); }
            if (department !== undefined) { sets.push("department = ?"); params.push(department); }
            if (bio !== undefined) { sets.push("bio = ?"); params.push(bio); }
            await mutate(`UPDATE course_admin_profiles SET ${sets.join(", ")} WHERE school_id = ? AND user_id = ?`, [...params, String(schoolId), String(userId)], executor);
        }
        return this.getAdminScopeProfile(schoolId, userId, executor);
    },

    async getUserPreferences(schoolId, userId) {
        const [rows, schoolRows] = await Promise.all([
            query(`SELECT preference_key AS k, preference_value AS v FROM user_preferences WHERE school_id = ? AND user_id = ?`, [String(schoolId), String(userId)]),
            query(`SELECT timezone FROM schools WHERE id = ? LIMIT 1`, [String(schoolId)])
        ]);
        const preferences = {};
        for (const row of rows) {
            preferences[row.k] = parseJson(row.v, row.v);
        }
        return { preferences, schoolTimezone: schoolRows[0]?.timezone ?? "Asia/Kolkata" };
    },

    async patchUserPreferences(schoolId, userId, patch) {
        for (const [k, v] of Object.entries(patch)) {
            await mutate(
                `INSERT INTO user_preferences (school_id, user_id, preference_key, preference_value)
                 VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE preference_value = VALUES(preference_value)`,
                [String(schoolId), String(userId), k, JSON.stringify(v)]
            );
        }
        return this.getUserPreferences(schoolId, userId);
    },

    async listActiveSessions(schoolId, userId) {
        const rows = await query(
            `SELECT id, session_jti AS sessionJti, user_agent AS userAgent, ip_address AS ipAddress, created_at AS createdAt, last_seen_at AS lastSeenAt, expires_at AS expiresAt
             FROM auth_sessions
             WHERE school_id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3)
             ORDER BY created_at DESC`,
            [String(schoolId), String(userId)]
        );
        return rows.map((r) => ({ ...r, id: String(r.id) }));
    }
});

export const courseAdminRepository = createCourseAdminRepository();
