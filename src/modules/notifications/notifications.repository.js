import { executeMutation, executeQuery } from "../../core/database/query.js";
import { getSchoolDate } from "../../core/utils/date-timezone.js";

function safeJsonParse(val, fallback) {
    if (val === null || val === undefined) return fallback;
    if (typeof val === "object") return val;
    try {
        return JSON.parse(val);
    } catch {
        return fallback;
    }
}

export const DEFAULT_NOTIFICATION_PREFERENCES = Object.freeze({
    channels: { IN_APP: true, EMAIL: true, PUSH: false },
    categories: {
        TIMETABLE: true,
        ASSESSMENT: true,
        CLASSROOM: true,
        COMMUNICATION: true,
        SYSTEM: true,
        RESOURCE: true
    }
});

export const createNotificationsRepository = (query = executeQuery, mutate = executeMutation) => ({
    async getSchoolTimezone(schoolId, executor = null) {
        const rows = await query(
            `SELECT timezone FROM schools WHERE id = ? AND is_active = 1 LIMIT 1`,
            [String(schoolId)],
            executor
        );
        return rows[0]?.timezone ?? "Asia/Kolkata";
    },

    async findActiveAcademicYear(schoolId, executor = null) {
        const rows = await query(
            `SELECT id FROM academic_years WHERE school_id = ? AND is_current = 1 ORDER BY id DESC LIMIT 1`,
            [String(schoolId)],
            executor
        );
        return rows[0] ?? null;
    },

    async findSectionInSchool(schoolId, sectionId, executor = null) {
        const rows = await query(
            `SELECT id, academic_year_id AS academicYearId FROM sections WHERE school_id = ? AND id = ? LIMIT 1`,
            [String(schoolId), String(sectionId)],
            executor
        );
        return rows[0] ?? null;
    },

    async getPreferences(schoolId, userId, executor = null) {
        const rows = await query(
            `SELECT channels_json AS channelsJson, categories_json AS categoriesJson, updated_at AS updatedAt
             FROM notification_preferences
             WHERE school_id = ? AND user_id = ?
             LIMIT 1`,
            [String(schoolId), String(userId)],
            executor
        );
        if (!rows[0]) {
            return {
                channels: { ...DEFAULT_NOTIFICATION_PREFERENCES.channels },
                categories: { ...DEFAULT_NOTIFICATION_PREFERENCES.categories },
                updatedAt: null,
                isDefault: true
            };
        }
        return {
            channels: {
                ...DEFAULT_NOTIFICATION_PREFERENCES.channels,
                ...safeJsonParse(rows[0].channelsJson, {})
            },
            categories: {
                ...DEFAULT_NOTIFICATION_PREFERENCES.categories,
                ...safeJsonParse(rows[0].categoriesJson, {}),
                SYSTEM: true
            },
            updatedAt: rows[0].updatedAt,
            isDefault: false
        };
    },

    async upsertPreferences(schoolId, userId, { channels, categories }, executor = null) {
        await mutate(
            `INSERT INTO notification_preferences (school_id, user_id, channels_json, categories_json)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                channels_json = VALUES(channels_json),
                categories_json = VALUES(categories_json)`,
            [String(schoolId), String(userId), JSON.stringify(channels), JSON.stringify(categories)],
            executor
        );
        return this.getPreferences(schoolId, userId, executor);
    },

    async insertNotificationIgnoreDup(data, executor) {
        const res = await mutate(
            `INSERT IGNORE INTO notifications (
                public_id, school_id, recipient_user_id, category, event_type,
                title, body, source_type, source_id, action_path, source_event_id
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                data.publicId,
                String(data.schoolId),
                String(data.recipientUserId),
                data.category ?? "SYSTEM",
                data.eventType,
                data.title,
                data.body,
                data.sourceType ?? null,
                data.sourceId ? String(data.sourceId) : null,
                data.actionPath ?? null,
                data.sourceEventId ?? null
            ],
            executor
        );
        if (res.affectedRows === 0) {
            return null;
        }
        return String(res.insertId);
    },

    async insertDeliveryRecord(data, executor) {
        await mutate(
            `INSERT INTO notification_deliveries (
                school_id, notification_id, channel, delivery_status, attempt_count, last_error, delivered_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                String(data.schoolId),
                String(data.notificationId),
                data.channel,
                data.deliveryStatus,
                Number(data.attemptCount ?? 1),
                data.lastError ?? null,
                data.deliveryStatus === "DELIVERED" ? new Date() : null
            ],
            executor
        );
    },

    async countUnread(schoolId, userId, executor = null) {
        const rows = await query(
            `SELECT COUNT(*) AS unreadCount
             FROM notifications
             WHERE school_id = ?
               AND recipient_user_id = ?
               AND is_read = 0
               AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP(3))`,
            [String(schoolId), String(userId)],
            executor
        );
        return Number(rows[0]?.unreadCount ?? 0);
    },

    async listNotifications({ schoolId, userId, filters, offset, limit }, executor = null) {
        const where = [
            "school_id = ?",
            "recipient_user_id = ?",
            "(expires_at IS NULL OR expires_at > UTC_TIMESTAMP(3))"
        ];
        const params = [String(schoolId), String(userId)];

        if (filters.status === "UNREAD") {
            where.push("is_read = 0");
        } else if (filters.status === "READ") {
            where.push("is_read = 1");
        }
        if (filters.category && filters.category !== "ALL") {
            where.push("category = ?");
            params.push(filters.category);
        }

        const whereSql = where.join(" AND ");
        const countRows = await query(`SELECT COUNT(*) AS total FROM notifications WHERE ${whereSql}`, params, executor);
        const rows = await query(
            `SELECT id, public_id AS publicId, category, event_type AS eventType,
                    title, body, source_type AS sourceType, source_id AS sourceId,
                    action_path AS actionPath, is_read AS isRead, read_at AS readAt,
                    expires_at AS expiresAt, created_at AS createdAt
             FROM notifications
             WHERE ${whereSql}
             ORDER BY is_read ASC, created_at DESC, id DESC
             LIMIT ? OFFSET ?`,
            [...params, limit, offset],
            executor
        );

        return {
            rows: rows.map((r) => ({
                ...r,
                id: String(r.id),
                sourceId: r.sourceId ? String(r.sourceId) : null,
                isRead: Boolean(r.isRead)
            })),
            total: Number(countRows[0]?.total ?? 0)
        };
    },

    async findNotificationById(schoolId, userId, notificationId, executor = null) {
        const rows = await query(
            `SELECT id, public_id AS publicId, category, event_type AS eventType,
                    title, body, source_type AS sourceType, source_id AS sourceId,
                    action_path AS actionPath, is_read AS isRead, read_at AS readAt,
                    expires_at AS expiresAt, created_at AS createdAt
             FROM notifications
             WHERE school_id = ? AND recipient_user_id = ? AND id = ?
             LIMIT 1`,
            [String(schoolId), String(userId), String(notificationId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            id: String(rows[0].id),
            sourceId: rows[0].sourceId ? String(rows[0].sourceId) : null,
            isRead: Boolean(rows[0].isRead)
        };
    },

    async markNotificationRead(schoolId, userId, notificationId, executor = null) {
        await mutate(
            `UPDATE notifications
             SET is_read = 1, read_at = COALESCE(read_at, UTC_TIMESTAMP(3))
             WHERE school_id = ? AND recipient_user_id = ? AND id = ?`,
            [String(schoolId), String(userId), String(notificationId)],
            executor
        );
        return this.findNotificationById(schoolId, userId, notificationId, executor);
    },

    async markAllNotificationsRead(schoolId, userId, category = null, executor = null) {
        const params = [String(schoolId), String(userId)];
        let categorySql = "";
        if (category) {
            categorySql = " AND category = ?";
            params.push(category);
        }
        const res = await mutate(
            `UPDATE notifications
             SET is_read = 1, read_at = COALESCE(read_at, UTC_TIMESTAMP(3))
             WHERE school_id = ? AND recipient_user_id = ? AND is_read = 0${categorySql}`,
            params,
            executor
        );
        return res.affectedRows;
    },

    async insertAnnouncement(data, executor = null) {
        const res = await mutate(
            `INSERT INTO announcements (
                public_id, school_id, academic_year_id, created_by, title, body,
                priority, audience_scope, section_id, requires_acknowledgment, is_published, expires_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
            [
                data.publicId,
                String(data.schoolId),
                String(data.academicYearId),
                String(data.createdBy),
                data.title,
                data.body,
                data.priority,
                data.audienceScope,
                data.sectionId ? String(data.sectionId) : null,
                data.requiresAcknowledgment ? 1 : 0,
                data.expiresAt ?? null
            ],
            executor
        );
        return String(res.insertId);
    },

    async listTeacherAnnouncements({ schoolId, teacherId, filters, offset, limit }, executor = null) {
        const tz = await this.getSchoolTimezone(schoolId, executor);
        const schoolDate = getSchoolDate(tz);

        const where = [
            "a.school_id = ?",
            "a.is_published = 1",
            "(a.expires_at IS NULL OR a.expires_at > UTC_TIMESTAMP(3))",
            `(a.audience_scope IN ('SCHOOL_WIDE', 'TEACHERS') OR (a.audience_scope = 'SECTION' AND EXISTS (
                SELECT 1 FROM teacher_assignments ta
                WHERE ta.school_id = a.school_id AND ta.teacher_id = ? AND ta.section_id = a.section_id
                  AND ta.is_active = 1 AND (ta.start_date IS NULL OR ta.start_date <= ?) AND (ta.end_date IS NULL OR ta.end_date >= ?)
            )))`
        ];
        const params = [String(schoolId), String(teacherId), schoolDate, schoolDate];

        if (filters.priority && filters.priority !== "ALL") {
            where.push("a.priority = ?");
            params.push(filters.priority);
        }
        if (filters.requiresAcknowledgment === "TRUE") {
            where.push("a.requires_acknowledgment = 1");
        } else if (filters.requiresAcknowledgment === "FALSE") {
            where.push("a.requires_acknowledgment = 0");
        }

        const whereSql = where.join(" AND ");
        const countRows = await query(`SELECT COUNT(*) AS total FROM announcements a WHERE ${whereSql}`, params, executor);
        const rows = await query(
            `SELECT a.id, a.public_id AS publicId, a.title, a.body, a.priority,
                    a.audience_scope AS audienceScope, a.section_id AS sectionId,
                    sec.name AS sectionName, a.requires_acknowledgment AS requiresAcknowledgment,
                    a.published_at AS publishedAt, a.expires_at AS expiresAt,
                    u.name AS authorName,
                    ack.acknowledged_at AS acknowledgedAt
             FROM announcements a
             INNER JOIN users u ON u.id = a.created_by AND u.school_id = a.school_id
             LEFT JOIN sections sec ON sec.id = a.section_id AND sec.school_id = a.school_id
             LEFT JOIN announcement_acknowledgments ack
                ON ack.school_id = a.school_id AND ack.announcement_id = a.id AND ack.user_id = ?
             WHERE ${whereSql}
             ORDER BY a.published_at DESC, a.id DESC
             LIMIT ? OFFSET ?`,
            [String(teacherId), ...params, limit, offset],
            executor
        );

        return {
            rows: rows.map((r) => ({
                ...r,
                id: String(r.id),
                sectionId: r.sectionId ? String(r.sectionId) : null,
                requiresAcknowledgment: Boolean(r.requiresAcknowledgment),
                isAcknowledged: Boolean(r.acknowledgedAt)
            })),
            total: Number(countRows[0]?.total ?? 0)
        };
    },

    async findTeacherAnnouncementById({ schoolId, teacherId, announcementId }, executor = null) {
        const tz = await this.getSchoolTimezone(schoolId, executor);
        const schoolDate = getSchoolDate(tz);
        const rows = await query(
            `SELECT a.id, a.public_id AS publicId, a.title, a.body, a.priority,
                    a.audience_scope AS audienceScope, a.section_id AS sectionId,
                    sec.name AS sectionName, a.requires_acknowledgment AS requiresAcknowledgment,
                    a.published_at AS publishedAt, a.expires_at AS expiresAt,
                    u.name AS authorName, ack.acknowledged_at AS acknowledgedAt
             FROM announcements a
             INNER JOIN users u ON u.id = a.created_by AND u.school_id = a.school_id
             LEFT JOIN sections sec ON sec.id = a.section_id AND sec.school_id = a.school_id
             LEFT JOIN announcement_acknowledgments ack
                ON ack.school_id = a.school_id AND ack.announcement_id = a.id AND ack.user_id = ?
             WHERE a.school_id = ? AND a.id = ? AND a.is_published = 1
               AND (a.expires_at IS NULL OR a.expires_at > UTC_TIMESTAMP(3))
               AND (a.audience_scope IN ('SCHOOL_WIDE', 'TEACHERS') OR (a.audience_scope = 'SECTION' AND EXISTS (
                   SELECT 1 FROM teacher_assignments ta
                   WHERE ta.school_id = a.school_id AND ta.teacher_id = ? AND ta.section_id = a.section_id
                     AND ta.is_active = 1 AND (ta.start_date IS NULL OR ta.start_date <= ?) AND (ta.end_date IS NULL OR ta.end_date >= ?)
               )))
             LIMIT 1`,
            [String(teacherId), String(schoolId), String(announcementId), String(teacherId), schoolDate, schoolDate],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            id: String(rows[0].id),
            sectionId: rows[0].sectionId ? String(rows[0].sectionId) : null,
            requiresAcknowledgment: Boolean(rows[0].requiresAcknowledgment),
            isAcknowledged: Boolean(rows[0].acknowledgedAt)
        };
    },

    async acknowledgeAnnouncement({ schoolId, userId, announcementId }, executor = null) {
        await mutate(
            `INSERT IGNORE INTO announcement_acknowledgments (school_id, announcement_id, user_id)
             VALUES (?, ?, ?)`,
            [String(schoolId), String(announcementId), String(userId)],
            executor
        );
    },

    async countUnacknowledgedAnnouncements({ schoolId, teacherId }, executor = null) {
        const tz = await this.getSchoolTimezone(schoolId, executor);
        const schoolDate = getSchoolDate(tz);
        const rows = await query(
            `SELECT COUNT(*) AS cnt
             FROM announcements a
             LEFT JOIN announcement_acknowledgments ack
                ON ack.school_id = a.school_id AND ack.announcement_id = a.id AND ack.user_id = ?
             WHERE a.school_id = ?
               AND a.is_published = 1
               AND (a.expires_at IS NULL OR a.expires_at > UTC_TIMESTAMP(3))
               AND a.requires_acknowledgment = 1
               AND ack.id IS NULL
               AND (a.audience_scope IN ('SCHOOL_WIDE', 'TEACHERS') OR (a.audience_scope = 'SECTION' AND EXISTS (
                   SELECT 1 FROM teacher_assignments ta
                   WHERE ta.school_id = a.school_id AND ta.teacher_id = ? AND ta.section_id = a.section_id
                     AND ta.is_active = 1 AND (ta.start_date IS NULL OR ta.start_date <= ?) AND (ta.end_date IS NULL OR ta.end_date >= ?)
               )))`,
            [String(teacherId), String(schoolId), String(teacherId), schoolDate, schoolDate],
            executor
        );
        return Number(rows[0]?.cnt ?? 0);
    },

    async listStudentAnnouncements({ schoolId, studentId, filters, offset, limit }, executor = null) {
        const where = [
            "a.school_id = ?",
            "a.is_published = 1",
            "(a.expires_at IS NULL OR a.expires_at > UTC_TIMESTAMP(3))",
            `(a.audience_scope = 'SCHOOL_WIDE' OR (a.audience_scope = 'SECTION' AND EXISTS (
                SELECT 1 FROM student_enrollments se
                INNER JOIN academic_years ay ON ay.id = se.academic_year_id AND ay.school_id = se.school_id
                WHERE se.school_id = a.school_id
                  AND se.student_id = ?
                  AND se.section_id = a.section_id
                  AND se.academic_year_id = a.academic_year_id
                  AND se.status = 'ACTIVE'
                  AND ay.is_current = 1
            )))`
        ];
        const params = [String(schoolId), String(studentId)];

        if (filters.priority && filters.priority !== "ALL") {
            where.push("a.priority = ?");
            params.push(filters.priority);
        }
        if (filters.requiresAcknowledgment === "TRUE") {
            where.push("a.requires_acknowledgment = 1");
        } else if (filters.requiresAcknowledgment === "FALSE") {
            where.push("a.requires_acknowledgment = 0");
        }

        const whereSql = where.join(" AND ");
        const countRows = await query(`SELECT COUNT(*) AS total FROM announcements a WHERE ${whereSql}`, params, executor);
        const rows = await query(
            `SELECT a.id, a.public_id AS publicId, a.title, a.body, a.priority,
                    a.audience_scope AS audienceScope, a.section_id AS sectionId,
                    sec.name AS sectionName, a.requires_acknowledgment AS requiresAcknowledgment,
                    a.published_at AS publishedAt, a.expires_at AS expiresAt,
                    u.name AS authorName,
                    ack.acknowledged_at AS acknowledgedAt
             FROM announcements a
             INNER JOIN users u ON u.id = a.created_by AND u.school_id = a.school_id
             LEFT JOIN sections sec ON sec.id = a.section_id AND sec.school_id = a.school_id
             LEFT JOIN announcement_acknowledgments ack
                ON ack.school_id = a.school_id AND ack.announcement_id = a.id AND ack.user_id = ?
             WHERE ${whereSql}
             ORDER BY a.published_at DESC, a.id DESC
             LIMIT ? OFFSET ?`,
            [String(studentId), ...params, limit, offset],
            executor
        );

        return {
            rows: rows.map((r) => ({
                ...r,
                id: String(r.id),
                sectionId: r.sectionId ? String(r.sectionId) : null,
                requiresAcknowledgment: Boolean(r.requiresAcknowledgment),
                isAcknowledged: Boolean(r.acknowledgedAt)
            })),
            total: Number(countRows[0]?.total ?? 0)
        };
    },

    async findStudentAnnouncementById({ schoolId, studentId, announcementId }, executor = null) {
        const rows = await query(
            `SELECT a.id, a.public_id AS publicId, a.title, a.body, a.priority,
                    a.audience_scope AS audienceScope, a.section_id AS sectionId,
                    sec.name AS sectionName, a.requires_acknowledgment AS requiresAcknowledgment,
                    a.published_at AS publishedAt, a.expires_at AS expiresAt,
                    u.name AS authorName, ack.acknowledged_at AS acknowledgedAt
             FROM announcements a
             INNER JOIN users u ON u.id = a.created_by AND u.school_id = a.school_id
             LEFT JOIN sections sec ON sec.id = a.section_id AND sec.school_id = a.school_id
             LEFT JOIN announcement_acknowledgments ack
                ON ack.school_id = a.school_id AND ack.announcement_id = a.id AND ack.user_id = ?
             WHERE a.school_id = ? AND a.id = ? AND a.is_published = 1
               AND (a.expires_at IS NULL OR a.expires_at > UTC_TIMESTAMP(3))
               AND (a.audience_scope = 'SCHOOL_WIDE' OR (a.audience_scope = 'SECTION' AND EXISTS (
                   SELECT 1 FROM student_enrollments se
                   INNER JOIN academic_years ay ON ay.id = se.academic_year_id AND ay.school_id = se.school_id
                   WHERE se.school_id = a.school_id
                     AND se.student_id = ?
                     AND se.section_id = a.section_id
                     AND se.academic_year_id = a.academic_year_id
                     AND se.status = 'ACTIVE'
                     AND ay.is_current = 1
               )))
             LIMIT 1`,
            [String(studentId), String(schoolId), String(announcementId), String(studentId)],
            executor
        );
        if (!rows[0]) return null;
        return {
            ...rows[0],
            id: String(rows[0].id),
            sectionId: rows[0].sectionId ? String(rows[0].sectionId) : null,
            requiresAcknowledgment: Boolean(rows[0].requiresAcknowledgment),
            isAcknowledged: Boolean(rows[0].acknowledgedAt)
        };
    },

    async listUsersForAnnouncementScope({ schoolId, audienceScope, sectionId }, executor = null) {
        if (audienceScope === "TEACHERS") {
            const rows = await query(
                `SELECT id FROM users WHERE school_id = ? AND role = 'TEACHER' AND is_active = 1`,
                [String(schoolId)],
                executor
            );
            return rows.map((r) => String(r.id));
        }
        if (audienceScope === "SECTION" && sectionId) {
            const rows = await query(
                `SELECT DISTINCT u.id
                 FROM users u
                 WHERE u.school_id = ? AND u.is_active = 1 AND (
                     EXISTS (SELECT 1 FROM teacher_assignments ta WHERE ta.school_id = u.school_id AND ta.teacher_id = u.id AND ta.section_id = ? AND ta.is_active = 1)
                     OR EXISTS (SELECT 1 FROM student_enrollments se WHERE se.school_id = u.school_id AND se.student_id = u.id AND se.section_id = ? AND se.status = 'ACTIVE')
                 )`,
                [String(schoolId), String(sectionId), String(sectionId)],
                executor
            );
            return rows.map((r) => String(r.id));
        }
        const rows = await query(
            `SELECT id FROM users WHERE school_id = ? AND is_active = 1`,
            [String(schoolId)],
            executor
        );
        return rows.map((r) => String(r.id));
    }
});

export const notificationsRepository = createNotificationsRepository();
