import crypto from "node:crypto";
import { executeMutation, executeQuery } from "../../../core/database/query.js";
import { escapeLikePattern, getSchoolDate } from "../../../core/utils/date-timezone.js";

export const createCommunicationRepository = (query = executeQuery, mutate = executeMutation) => ({
    async getSchoolContext(schoolId, executor = null) {
        const rows = await query(
            `SELECT id, timezone
             FROM schools
             WHERE id = ? AND is_active = 1
             LIMIT 1`,
            [String(schoolId)],
            executor
        );
        return rows[0] ?? null;
    },

    async findUserInSchool(schoolId, userId, executor = null) {
        const rows = await query(
            `SELECT id, school_id AS schoolId, name, email, role, is_active AS isActive
             FROM users
             WHERE school_id = ? AND id = ?
             LIMIT 1`,
            [String(schoolId), String(userId)],
            executor
        );
        return rows[0] ?? null;
    },

    async isTeacherAssignedToSection(schoolId, teacherId, sectionId, asOfDate = null, executor = null) {
        const tz = (await this.getSchoolContext(schoolId, executor))?.timezone ?? "Asia/Kolkata";
        const effectiveDate = asOfDate || getSchoolDate(tz);
        const rows = await query(
            `SELECT ta.id, sec.name AS sectionName, c.id AS classId, c.name AS className
             FROM teacher_assignments ta
             INNER JOIN sections sec
                ON sec.id = ta.section_id AND sec.school_id = ta.school_id
             INNER JOIN classes c
                ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN academic_years ay
                ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
             WHERE ta.school_id = ?
               AND ta.teacher_id = ?
               AND ta.section_id = ?
               AND ta.is_active = 1
               AND ay.is_current = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
             LIMIT 1`,
            [String(schoolId), String(teacherId), String(sectionId), effectiveDate, effectiveDate],
            executor
        );
        return rows[0] ?? null;
    },

    async findSharedActiveSectionForStudent(schoolId, teacherId, studentId, sectionId = null, executor = null) {
        const tz = (await this.getSchoolContext(schoolId, executor))?.timezone ?? "Asia/Kolkata";
        const effectiveDate = getSchoolDate(tz);
        const params = [String(schoolId), String(teacherId), String(studentId), effectiveDate, effectiveDate];
        let sectionFilter = "";
        if (sectionId) {
            sectionFilter = " AND sec.id = ?";
            params.push(String(sectionId));
        }

        const rows = await query(
            `SELECT
                sec.id AS sectionId,
                sec.name AS sectionName,
                c.id AS classId,
                c.name AS className,
                u.id AS studentId,
                u.name AS studentName
             FROM teacher_assignments ta
             INNER JOIN sections sec
                ON sec.id = ta.section_id AND sec.school_id = ta.school_id
             INNER JOIN classes c
                ON c.id = sec.class_id AND c.school_id = sec.school_id
             INNER JOIN academic_years ay
                ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
             INNER JOIN student_enrollments se
                ON se.section_id = sec.id
               AND se.academic_year_id = sec.academic_year_id
               AND se.school_id = ta.school_id
               AND se.status = 'ACTIVE'
             INNER JOIN users u
                ON u.id = se.student_id
               AND u.school_id = se.school_id
               AND u.role = 'STUDENT'
               AND u.is_active = 1
             WHERE ta.school_id = ?
               AND ta.teacher_id = ?
               AND se.student_id = ?
               AND ta.is_active = 1
               AND ay.is_current = 1
               AND (ta.start_date IS NULL OR ta.start_date <= ?)
               AND (ta.end_date IS NULL OR ta.end_date >= ?)
               ${sectionFilter}
             ORDER BY sec.id ASC
             LIMIT 1`,
            params,
            executor
        );
        return rows[0] ?? null;
    },

    async listActiveEnrolledStudentsInSection(schoolId, sectionId, executor = null) {
        return query(
            `SELECT
                u.id AS studentId,
                u.name AS studentName,
                se.roll_number AS rollNumber
             FROM student_enrollments se
             INNER JOIN sections sec
                ON sec.id = se.section_id
               AND sec.academic_year_id = se.academic_year_id
               AND sec.school_id = se.school_id
             INNER JOIN users u
                ON u.id = se.student_id
               AND u.school_id = se.school_id
               AND u.role = 'STUDENT'
               AND u.is_active = 1
             WHERE se.school_id = ?
               AND se.section_id = ?
               AND se.status = 'ACTIVE'
             ORDER BY u.name ASC, u.id ASC`,
            [String(schoolId), String(sectionId)],
            executor
        );
    },

    async listEligibleStudentRecipients({ schoolId, teacherId, filters, offset, limit }) {
        const tz = (await this.getSchoolContext(schoolId))?.timezone ?? "Asia/Kolkata";
        const effectiveDate = getSchoolDate(tz);
        const where = [
            "ta.school_id = ?",
            "ta.teacher_id = ?",
            "ta.is_active = 1",
            "ay.is_current = 1",
            "(ta.start_date IS NULL OR ta.start_date <= ?)",
            "(ta.end_date IS NULL OR ta.end_date >= ?)",
            "se.status = 'ACTIVE'",
            "u.role = 'STUDENT'",
            "u.is_active = 1"
        ];
        const params = [String(schoolId), String(teacherId), effectiveDate, effectiveDate];

        if (filters.sectionId) {
            where.push("sec.id = ?");
            params.push(String(filters.sectionId));
        }
        if (filters.search) {
            where.push("u.name LIKE ? ESCAPE '\\\\'");
            params.push(`%${escapeLikePattern(filters.search)}%`);
        }

        const fromClause = `
            FROM teacher_assignments ta
            INNER JOIN sections sec
                ON sec.id = ta.section_id AND sec.school_id = ta.school_id
            INNER JOIN classes c
                ON c.id = sec.class_id AND c.school_id = sec.school_id
            INNER JOIN academic_years ay
                ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
            INNER JOIN student_enrollments se
                ON se.section_id = sec.id
               AND se.academic_year_id = sec.academic_year_id
               AND se.school_id = ta.school_id
            INNER JOIN users u
                ON u.id = se.student_id AND u.school_id = se.school_id
        `;

        const whereSql = where.join(" AND ");
        const countRows = await query(
            `SELECT COUNT(DISTINCT u.id) AS total ${fromClause} WHERE ${whereSql}`,
            params
        );
        const rows = await query(
            `SELECT
                u.id AS userId,
                u.name,
                MIN(sec.id) AS sectionId,
                MIN(sec.name) AS sectionName,
                MIN(c.id) AS classId,
                MIN(c.name) AS className,
                MIN(se.roll_number) AS rollNumber
             ${fromClause}
             WHERE ${whereSql}
             GROUP BY u.id, u.name
             ORDER BY u.name ASC, u.id ASC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );

        return {
            rows: rows.map((r) => ({
                userId: String(r.userId),
                name: r.name,
                role: "STUDENT",
                classId: String(r.classId),
                className: r.className,
                sectionId: String(r.sectionId),
                sectionName: r.sectionName,
                rollNumber: r.rollNumber ?? null
            })),
            total: Number(countRows[0]?.total ?? 0)
        };
    },

    async listEligibleSectionRecipients({ schoolId, teacherId, filters, offset, limit }) {
        const tz = (await this.getSchoolContext(schoolId))?.timezone ?? "Asia/Kolkata";
        const effectiveDate = getSchoolDate(tz);
        const where = [
            "ta.school_id = ?",
            "ta.teacher_id = ?",
            "ta.is_active = 1",
            "ay.is_current = 1",
            "(ta.start_date IS NULL OR ta.start_date <= ?)",
            "(ta.end_date IS NULL OR ta.end_date >= ?)"
        ];
        const params = [String(schoolId), String(teacherId), effectiveDate, effectiveDate];

        if (filters.sectionId) {
            where.push("sec.id = ?");
            params.push(String(filters.sectionId));
        }
        if (filters.search) {
            where.push("(sec.name LIKE ? ESCAPE '\\\\' OR c.name LIKE ? ESCAPE '\\\\')");
            const like = `%${escapeLikePattern(filters.search)}%`;
            params.push(like, like);
        }

        const fromClause = `
            FROM teacher_assignments ta
            INNER JOIN sections sec
                ON sec.id = ta.section_id AND sec.school_id = ta.school_id
            INNER JOIN classes c
                ON c.id = sec.class_id AND c.school_id = sec.school_id
            INNER JOIN academic_years ay
                ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
            LEFT JOIN student_enrollments se
                ON se.section_id = sec.id
               AND se.academic_year_id = sec.academic_year_id
               AND se.school_id = ta.school_id
               AND se.status = 'ACTIVE'
        `;
        const whereSql = where.join(" AND ");
        const countRows = await query(
            `SELECT COUNT(DISTINCT sec.id) AS total ${fromClause} WHERE ${whereSql}`,
            params
        );
        const rows = await query(
            `SELECT
                sec.id AS sectionId,
                sec.name AS sectionName,
                c.id AS classId,
                c.name AS className,
                COUNT(DISTINCT se.student_id) AS activeStudentCount
             ${fromClause}
             WHERE ${whereSql}
             GROUP BY sec.id, sec.name, c.id, c.name, c.display_order
             ORDER BY c.display_order ASC, c.name ASC, sec.name ASC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );

        return {
            rows: rows.map((r) => ({
                sectionId: String(r.sectionId),
                sectionName: r.sectionName,
                classId: String(r.classId),
                className: r.className,
                activeStudentCount: Number(r.activeStudentCount ?? 0)
            })),
            total: Number(countRows[0]?.total ?? 0)
        };
    },

    async listEligibleGuardianRecipients({ schoolId, teacherId, filters, offset, limit }) {
        const tz = (await this.getSchoolContext(schoolId))?.timezone ?? "Asia/Kolkata";
        const effectiveDate = getSchoolDate(tz);
        const where = [
            "ta.school_id = ?",
            "ta.teacher_id = ?",
            "ta.is_active = 1",
            "ay.is_current = 1",
            "(ta.start_date IS NULL OR ta.start_date <= ?)",
            "(ta.end_date IS NULL OR ta.end_date >= ?)",
            "se.status = 'ACTIVE'",
            "u.role = 'STUDENT'",
            "u.is_active = 1",
            "sp.guardian_name IS NOT NULL",
            "TRIM(sp.guardian_name) <> ''"
        ];
        const params = [String(schoolId), String(teacherId), effectiveDate, effectiveDate];

        if (filters.sectionId) {
            where.push("sec.id = ?");
            params.push(String(filters.sectionId));
        }
        if (filters.search) {
            where.push("(sp.guardian_name LIKE ? ESCAPE '\\\\' OR u.name LIKE ? ESCAPE '\\\\')");
            const like = `%${escapeLikePattern(filters.search)}%`;
            params.push(like, like);
        }

        const fromClause = `
            FROM teacher_assignments ta
            INNER JOIN sections sec
                ON sec.id = ta.section_id AND sec.school_id = ta.school_id
            INNER JOIN classes c
                ON c.id = sec.class_id AND c.school_id = sec.school_id
            INNER JOIN academic_years ay
                ON ay.id = sec.academic_year_id AND ay.school_id = sec.school_id
            INNER JOIN student_enrollments se
                ON se.section_id = sec.id
               AND se.academic_year_id = sec.academic_year_id
               AND se.school_id = ta.school_id
            INNER JOIN users u
                ON u.id = se.student_id AND u.school_id = se.school_id
            INNER JOIN student_profiles sp
                ON sp.user_id = u.id AND sp.school_id = u.school_id
        `;

        const whereSql = where.join(" AND ");
        const countRows = await query(
            `SELECT COUNT(DISTINCT u.id) AS total ${fromClause} WHERE ${whereSql}`,
            params
        );
        const rows = await query(
            `SELECT
                u.id AS studentId,
                u.name AS studentName,
                MIN(sec.id) AS sectionId,
                MIN(sec.name) AS sectionName,
                MIN(c.id) AS classId,
                MIN(c.name) AS className,
                sp.guardian_name AS guardianName,
                sp.guardian_relationship AS guardianRelationship,
                sp.guardian_email AS guardianEmail
             ${fromClause}
             WHERE ${whereSql}
             GROUP BY u.id, u.name, sp.guardian_name, sp.guardian_relationship, sp.guardian_email
             ORDER BY u.name ASC, u.id ASC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );

        return {
            rows: rows.map((r) => ({
                studentId: String(r.studentId),
                studentName: r.studentName,
                classId: String(r.classId),
                className: r.className,
                sectionId: String(r.sectionId),
                sectionName: r.sectionName,
                guardianName: r.guardianName,
                guardianRelationship: r.guardianRelationship ?? null,
                guardianEmail: r.guardianEmail ?? null,
                canStartInAppThread: false,
                unavailableReason: "GUARDIAN_USER_ACCOUNTS_NOT_PROVISIONED"
            })),
            total: Number(countRows[0]?.total ?? 0)
        };
    },

    async findExistingDirectConversation({ schoolId, userA, userB }, executor = null) {
        const rows = await query(
            `SELECT cc.id, cc.public_id AS publicId, cc.conversation_type AS conversationType,
                    cc.status, cc.title, cc.section_id AS sectionId
             FROM communication_conversations cc
             INNER JOIN communication_participants cp1
                ON cp1.conversation_id = cc.id AND cp1.school_id = cc.school_id
               AND cp1.user_id = ? AND cp1.status = 'ACTIVE'
             INNER JOIN communication_participants cp2
                ON cp2.conversation_id = cc.id AND cp2.school_id = cc.school_id
               AND cp2.user_id = ? AND cp2.status = 'ACTIVE'
             WHERE cc.school_id = ?
               AND cc.conversation_type = 'DIRECT'
               AND cc.status = 'ACTIVE'
             ORDER BY cc.id ASC
             LIMIT 1`,
            [String(userA), String(userB), String(schoolId)],
            executor
        );
        return rows[0] ?? null;
    },

    async findClassGroupConversation({ schoolId, sectionId, teacherId }, executor = null) {
        const rows = await query(
            `SELECT cc.id, cc.public_id AS publicId, cc.conversation_type AS conversationType,
                    cc.status, cc.title, cc.section_id AS sectionId
             FROM communication_conversations cc
             INNER JOIN communication_participants cp
                ON cp.conversation_id = cc.id AND cp.school_id = cc.school_id
               AND cp.user_id = ? AND cp.status = 'ACTIVE'
             WHERE cc.school_id = ?
               AND cc.conversation_type = 'CLASS_GROUP'
               AND cc.section_id = ?
               AND cc.created_by_user_id = ?
               AND cc.status = 'ACTIVE'
             ORDER BY cc.id DESC
             LIMIT 1`,
            [String(teacherId), String(schoolId), String(sectionId), String(teacherId)],
            executor
        );
        return rows[0] ?? null;
    },

    async createConversation({ schoolId, conversationType, title = null, sectionId = null, createdByUserId }, executor) {
        const publicId = crypto.randomUUID();
        const res = await mutate(
            `INSERT INTO communication_conversations (
                public_id, school_id, conversation_type, status, title, section_id, created_by_user_id
             ) VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?)`,
            [
                publicId,
                String(schoolId),
                conversationType,
                title,
                sectionId ? String(sectionId) : null,
                String(createdByUserId)
            ],
            executor
        );
        return { id: String(res.insertId), publicId };
    },

    async upsertParticipant({ schoolId, conversationId, userId, participantRole }, executor) {
        await mutate(
            `INSERT INTO communication_participants (
                school_id, conversation_id, user_id, participant_role, status
             ) VALUES (?, ?, ?, ?, 'ACTIVE')
             ON DUPLICATE KEY UPDATE
                status = 'ACTIVE',
                participant_role = VALUES(participant_role),
                left_at = NULL`,
            [String(schoolId), String(conversationId), String(userId), participantRole],
            executor
        );
    },

    async deactivateRemovedClassParticipants({ schoolId, conversationId, activeStudentIds = [] }, executor) {
        if (!activeStudentIds || activeStudentIds.length === 0) {
            await mutate(
                `UPDATE communication_participants
                 SET status = 'LEFT', left_at = UTC_TIMESTAMP(3)
                 WHERE school_id = ? AND conversation_id = ? AND participant_role = 'STUDENT' AND status = 'ACTIVE'`,
                [String(schoolId), String(conversationId)],
                executor
            );
            return;
        }
        await mutate(
            `UPDATE communication_participants
             SET status = 'LEFT', left_at = UTC_TIMESTAMP(3)
             WHERE school_id = ? AND conversation_id = ? AND participant_role = 'STUDENT' AND status = 'ACTIVE'
               AND user_id NOT IN (${activeStudentIds.map(() => "?").join(", ")})`,
            [String(schoolId), String(conversationId), ...activeStudentIds.map(String)],
            executor
        );
    },

    async verifyParticipantMembership({ schoolId, conversationId, userId }, executor = null) {
        const rows = await query(
            `SELECT
                cc.id,
                cc.public_id AS publicId,
                cc.conversation_type AS conversationType,
                cc.status,
                cc.title,
                cc.section_id AS sectionId,
                sec.name AS sectionName,
                c.name AS className,
                cc.created_by_user_id AS createdByUserId,
                cc.last_message_id AS lastMessageId,
                cc.last_message_at AS lastMessageAt,
                cc.created_at AS createdAt,
                cp.participant_role AS participantRole,
                cp.is_muted AS isMuted,
                cp.is_archived AS isArchived
             FROM communication_conversations cc
             INNER JOIN communication_participants cp
                ON cp.conversation_id = cc.id
               AND cp.school_id = cc.school_id
               AND cp.user_id = ?
               AND cp.status = 'ACTIVE'
             LEFT JOIN sections sec
                ON sec.id = cc.section_id AND sec.school_id = cc.school_id
             LEFT JOIN classes c
                ON c.id = sec.class_id AND c.school_id = sec.school_id
             WHERE cc.school_id = ?
               AND cc.id = ?
             LIMIT 1`,
            [String(userId), String(schoolId), String(conversationId)],
            executor
        );
        return rows[0] ?? null;
    },

    async listConversationParticipants({ schoolId, conversationId }, executor = null) {
        const rows = await query(
            `SELECT cp.user_id AS userId, cp.participant_role AS participantRole,
                    cp.status, u.name
             FROM communication_participants cp
             INNER JOIN users u ON u.id = cp.user_id AND u.school_id = cp.school_id
             WHERE cp.school_id = ?
               AND cp.conversation_id = ?
               AND cp.status = 'ACTIVE'
             ORDER BY cp.id ASC`,
            [String(schoolId), String(conversationId)],
            executor
        );
        return rows.map((r) => ({
            userId: String(r.userId),
            name: r.name,
            participantRole: r.participantRole
        }));
    },

    async verifyUserOwnedReadyMedia(schoolId, userId, mediaAssetIds = [], executor = null) {
        if (!mediaAssetIds || mediaAssetIds.length === 0) return [];
        const unique = [...new Set(mediaAssetIds.map(String))];
        const placeholders = unique.map(() => "?").join(", ");
        const rows = await query(
            `SELECT id, uploaded_by AS uploadedBy, original_filename AS originalFilename,
                    mime_type AS mimeType, byte_size AS byteSize,
                    processing_status AS processingStatus, scan_status AS scanStatus
             FROM media_assets
             WHERE school_id = ? AND id IN (${placeholders})`,
            [String(schoolId), ...unique],
            executor
        );
        return rows.map((r) => ({
            id: String(r.id),
            uploadedBy: String(r.uploadedBy),
            originalFilename: r.originalFilename,
            mimeType: r.mimeType,
            byteSize: Number(r.byteSize ?? 0),
            processingStatus: r.processingStatus,
            scanStatus: r.scanStatus
        }));
    },

    async insertMessage({
        schoolId,
        conversationId,
        senderUserId,
        messageType = "TEXT",
        body,
        replyToMessageId = null,
        clientIdempotencyKey = null
    }, executor) {
        const publicId = crypto.randomUUID();
        const res = await mutate(
            `INSERT INTO communication_messages (
                public_id, school_id, conversation_id, sender_user_id,
                message_type, body, reply_to_message_id, client_idempotency_key, status
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')`,
            [
                publicId,
                String(schoolId),
                String(conversationId),
                String(senderUserId),
                messageType,
                body,
                replyToMessageId ? String(replyToMessageId) : null,
                clientIdempotencyKey
            ],
            executor
        );
        const messageId = String(res.insertId);
        await mutate(
            `UPDATE communication_conversations
             SET last_message_id = ?, last_message_at = UTC_TIMESTAMP(3)
             WHERE school_id = ? AND id = ?`,
            [messageId, String(schoolId), String(conversationId)],
            executor
        );
        return { id: messageId, publicId };
    },

    async insertMessageAttachments({ schoolId, messageId, assets }, executor) {
        for (const asset of assets) {
            await mutate(
                `INSERT INTO communication_message_attachments (
                    school_id, message_id, media_asset_id, display_name, mime_type, file_size_bytes
                 ) VALUES (?, ?, ?, ?, ?, ?)`,
                [
                    String(schoolId),
                    String(messageId),
                    String(asset.id),
                    asset.originalFilename,
                    asset.mimeType,
                    Number(asset.byteSize || 0)
                ],
                executor
            );
        }
    },

    async findMessageInConversation({ schoolId, conversationId, messageId }, executor = null) {
        const rows = await query(
            `SELECT id, public_id AS publicId, status, created_at AS createdAt
             FROM communication_messages
             WHERE school_id = ? AND conversation_id = ? AND id = ?
             LIMIT 1`,
            [String(schoolId), String(conversationId), String(messageId)],
            executor
        );
        return rows[0] ?? null;
    },

    async findMessageByIdForParticipant({ schoolId, userId, messageId }, executor = null) {
        const rows = await query(
            `SELECT cm.id, cm.public_id AS publicId, cm.conversation_id AS conversationId,
                    cm.sender_user_id AS senderUserId, cm.status
             FROM communication_messages cm
             INNER JOIN communication_participants cp
                ON cp.conversation_id = cm.conversation_id
               AND cp.school_id = cm.school_id
               AND cp.user_id = ?
               AND cp.status = 'ACTIVE'
             WHERE cm.school_id = ? AND cm.id = ?
             LIMIT 1`,
            [String(userId), String(schoolId), String(messageId)],
            executor
        );
        return rows[0] ?? null;
    },

    async upsertReadState({ schoolId, conversationId, userId, lastReadMessageId }, executor) {
        await mutate(
            `INSERT INTO communication_read_states (
                school_id, conversation_id, user_id, last_read_message_id, last_read_at
             ) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))
             ON DUPLICATE KEY UPDATE
                last_read_message_id = CASE
                    WHEN VALUES(last_read_message_id) IS NULL THEN last_read_message_id
                    WHEN last_read_message_id IS NULL THEN VALUES(last_read_message_id)
                    WHEN VALUES(last_read_message_id) > last_read_message_id THEN VALUES(last_read_message_id)
                    ELSE last_read_message_id
                END,
                last_read_at = UTC_TIMESTAMP(3)`,
            [String(schoolId), String(conversationId), String(userId), lastReadMessageId ? String(lastReadMessageId) : null],
            executor
        );
    },

    async countUnreadMessagesInConversation({ schoolId, conversationId, userId }, executor = null) {
        const rows = await query(
            `SELECT COUNT(*) AS cnt
             FROM communication_messages cm
             LEFT JOIN communication_read_states crs
                ON crs.conversation_id = cm.conversation_id
               AND crs.school_id = cm.school_id
               AND crs.user_id = ?
             WHERE cm.school_id = ?
               AND cm.conversation_id = ?
               AND cm.status = 'ACTIVE'
               AND cm.sender_user_id <> ?
               AND (crs.last_read_message_id IS NULL OR cm.id > crs.last_read_message_id)`,
            [String(userId), String(schoolId), String(conversationId), String(userId)],
            executor
        );
        return Number(rows[0]?.cnt ?? 0);
    },

    async updateParticipantFlags({ schoolId, conversationId, userId, isMuted, isArchived }, executor) {
        const updates = [];
        const params = [];
        if (isMuted !== undefined) {
            updates.push("is_muted = ?");
            params.push(isMuted ? 1 : 0);
        }
        if (isArchived !== undefined) {
            updates.push("is_archived = ?");
            params.push(isArchived ? 1 : 0);
        }
        if (updates.length === 0) return;
        await mutate(
            `UPDATE communication_participants
             SET ${updates.join(", ")}
             WHERE school_id = ? AND conversation_id = ? AND user_id = ?`,
            [...params, String(schoolId), String(conversationId), String(userId)],
            executor
        );
    },

    async updateConversationStatus({ schoolId, conversationId, status }, executor) {
        await mutate(
            `UPDATE communication_conversations
             SET status = ?
             WHERE school_id = ? AND id = ?`,
            [status, String(schoolId), String(conversationId)],
            executor
        );
    },

    async listConversations({ schoolId, userId, filters, offset, limit }) {
        const where = [
            "cc.school_id = ?",
            "cp.user_id = ?",
            "cp.status = 'ACTIVE'"
        ];
        const params = [String(schoolId), String(userId)];

        if (filters.type && filters.type !== "ALL") {
            where.push("cc.conversation_type = ?");
            params.push(filters.type);
        }
        if (filters.status && filters.status !== "ALL") {
            where.push("cc.status = ?");
            params.push(filters.status);
        }
        if (filters.includeArchived !== "true") {
            where.push("cp.is_archived = 0");
        }
        if (filters.search) {
            where.push(`(
                cc.title LIKE ? ESCAPE '\\\\'
                OR EXISTS (
                    SELECT 1 FROM communication_participants cp_s
                    INNER JOIN users u_s ON u_s.id = cp_s.user_id AND u_s.school_id = cp_s.school_id
                    WHERE cp_s.school_id = cc.school_id
                      AND cp_s.conversation_id = cc.id
                      AND cp_s.status = 'ACTIVE'
                      AND u_s.name LIKE ? ESCAPE '\\\\'
                )
            )`);
            const like = `%${escapeLikePattern(filters.search)}%`;
            params.push(like, like);
        }

        const baseFrom = `
            FROM communication_conversations cc
            INNER JOIN communication_participants cp
                ON cp.conversation_id = cc.id
               AND cp.school_id = cc.school_id
        `;
        const whereSql = where.join(" AND ");
        const countRows = await query(`SELECT COUNT(*) AS total ${baseFrom} WHERE ${whereSql}`, params);

        const rows = await query(
            `SELECT
                cc.id,
                cc.public_id AS publicId,
                cc.conversation_type AS conversationType,
                cc.status,
                cc.title,
                cc.section_id AS sectionId,
                sec.name AS sectionName,
                c.name AS className,
                cc.last_message_id AS lastMessageId,
                cc.last_message_at AS lastMessageAt,
                cc.created_at AS createdAt,
                cp.is_muted AS isMuted,
                cp.is_archived AS isArchived,
                lm.body AS lastMessageBody,
                lm.sender_user_id AS lastMessageSenderId,
                lmu.name AS lastMessageSenderName,
                (
                    SELECT COUNT(*)
                    FROM communication_messages cm_u
                    LEFT JOIN communication_read_states crs
                        ON crs.conversation_id = cm_u.conversation_id
                       AND crs.school_id = cm_u.school_id
                       AND crs.user_id = ?
                    WHERE cm_u.school_id = cc.school_id
                      AND cm_u.conversation_id = cc.id
                      AND cm_u.status = 'ACTIVE'
                      AND cm_u.sender_user_id <> ?
                      AND (crs.last_read_message_id IS NULL OR cm_u.id > crs.last_read_message_id)
                ) AS unreadCount
             ${baseFrom}
             LEFT JOIN sections sec ON sec.id = cc.section_id AND sec.school_id = cc.school_id
             LEFT JOIN classes c ON c.id = sec.class_id AND c.school_id = sec.school_id
             LEFT JOIN communication_messages lm ON lm.id = cc.last_message_id AND lm.school_id = cc.school_id
             LEFT JOIN users lmu ON lmu.id = lm.sender_user_id AND lmu.school_id = lm.school_id
             WHERE ${whereSql}
             ORDER BY COALESCE(cc.last_message_at, cc.created_at) DESC, cc.id DESC
             LIMIT ? OFFSET ?`,
            [String(userId), String(userId), ...params, Number(limit), Number(offset)]
        );

        const convIds = rows.map((r) => String(r.id));
        const participantMap = new Map();
        if (convIds.length > 0) {
            const pRows = await query(
                `SELECT cp.conversation_id AS conversationId, cp.user_id AS userId,
                        cp.participant_role AS participantRole, u.name
                 FROM communication_participants cp
                 INNER JOIN users u ON u.id = cp.user_id AND u.school_id = cp.school_id
                 WHERE cp.school_id = ?
                   AND cp.conversation_id IN (${convIds.map(() => "?").join(", ")})
                   AND cp.status = 'ACTIVE'
                 ORDER BY cp.id ASC`,
                [String(schoolId), ...convIds]
            );
            for (const p of pRows) {
                const key = String(p.conversationId);
                if (!participantMap.has(key)) participantMap.set(key, []);
                participantMap.get(key).push({
                    userId: String(p.userId),
                    name: p.name,
                    participantRole: p.participantRole
                });
            }
        }

        return {
            rows: rows.map((r) => ({
                conversationId: String(r.id),
                publicId: r.publicId,
                conversationType: r.conversationType,
                status: r.status,
                title: r.title ?? null,
                sectionId: r.sectionId ? String(r.sectionId) : null,
                sectionName: r.sectionName ?? null,
                className: r.className ?? null,
                isMuted: Boolean(r.isMuted),
                isArchived: Boolean(r.isArchived),
                unreadCount: Number(r.unreadCount ?? 0),
                lastMessage: r.lastMessageId
                    ? {
                        messageId: String(r.lastMessageId),
                        preview: String(r.lastMessageBody || "").slice(0, 140),
                        senderUserId: r.lastMessageSenderId ? String(r.lastMessageSenderId) : null,
                        senderName: r.lastMessageSenderName ?? null,
                        sentAt: r.lastMessageAt ? new Date(r.lastMessageAt).toISOString() : null
                    }
                    : null,
                participants: participantMap.get(String(r.id)) ?? [],
                createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : null
            })),
            total: Number(countRows[0]?.total ?? 0)
        };
    },

    async listMessages({ schoolId, conversationId, beforeId = null, offset, limit }) {
        const where = [
            "cm.school_id = ?",
            "cm.conversation_id = ?",
            "cm.status = 'ACTIVE'"
        ];
        const params = [String(schoolId), String(conversationId)];
        if (beforeId) {
            where.push("cm.id < ?");
            params.push(String(beforeId));
        }

        const whereSql = where.join(" AND ");
        const countRows = await query(
            `SELECT COUNT(*) AS total FROM communication_messages cm WHERE ${whereSql}`,
            params
        );
        const rows = await query(
            `SELECT
                cm.id,
                cm.public_id AS publicId,
                cm.conversation_id AS conversationId,
                cm.sender_user_id AS senderUserId,
                u.name AS senderName,
                u.role AS senderRole,
                cm.message_type AS messageType,
                cm.body,
                cm.reply_to_message_id AS replyToMessageId,
                cm.status,
                cm.created_at AS createdAt
             FROM communication_messages cm
             INNER JOIN users u ON u.id = cm.sender_user_id AND u.school_id = cm.school_id
             WHERE ${whereSql}
             ORDER BY cm.id DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );

        const messageIds = rows.map((r) => String(r.id));
        const attMap = new Map();
        if (messageIds.length > 0) {
            const attRows = await query(
                `SELECT message_id AS messageId, media_asset_id AS mediaAssetId,
                        display_name AS displayName, mime_type AS mimeType, file_size_bytes AS fileSizeBytes
                 FROM communication_message_attachments
                 WHERE school_id = ?
                   AND message_id IN (${messageIds.map(() => "?").join(", ")})
                 ORDER BY id ASC`,
                [String(schoolId), ...messageIds]
            );
            for (const a of attRows) {
                const key = String(a.messageId);
                if (!attMap.has(key)) attMap.set(key, []);
                attMap.get(key).push({
                    mediaAssetId: String(a.mediaAssetId),
                    displayName: a.displayName,
                    mimeType: a.mimeType,
                    fileSizeBytes: Number(a.fileSizeBytes)
                });
            }
        }

        return {
            rows: rows.map((r) => ({
                messageId: String(r.id),
                publicId: r.publicId,
                conversationId: String(r.conversationId),
                senderUserId: String(r.senderUserId),
                senderName: r.senderName,
                senderRole: r.senderRole,
                messageType: r.messageType,
                body: r.body,
                replyToMessageId: r.replyToMessageId ? String(r.replyToMessageId) : null,
                attachments: attMap.get(String(r.id)) ?? [],
                status: r.status,
                createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : null
            })),
            total: Number(countRows[0]?.total ?? 0)
        };
    },

    async insertMessageReport({ schoolId, messageId, reportedByUserId, reasonCode, explanation = null }, executor) {
        const res = await mutate(
            `INSERT INTO communication_message_reports (
                school_id, message_id, reported_by_user_id, reason_code, explanation, status
             ) VALUES (?, ?, ?, ?, ?, 'OPEN')`,
            [String(schoolId), String(messageId), String(reportedByUserId), reasonCode, explanation],
            executor
        );
        return String(res.insertId);
    },

    async appendAuditLog({ schoolId, actorUserId, action, entityType, entityId, metadata = null }, executor = null) {
        await mutate(
            `INSERT INTO communication_audit_logs (
                school_id, actor_user_id, action, entity_type, entity_id, metadata_json
             ) VALUES (?, ?, ?, ?, ?, ?)`,
            [
                String(schoolId),
                String(actorUserId),
                action,
                entityType,
                String(entityId),
                metadata ? JSON.stringify(metadata) : null
            ],
            executor
        );
    },

    async getMessagingOverviewCounts({ schoolId, userId }) {
        const [convRows, unreadRows] = await Promise.all([
            query(
                `SELECT COUNT(*) AS activeConversations
                 FROM communication_conversations cc
                 INNER JOIN communication_participants cp
                    ON cp.conversation_id = cc.id AND cp.school_id = cc.school_id
                 WHERE cc.school_id = ?
                   AND cp.user_id = ?
                   AND cp.status = 'ACTIVE'
                   AND cp.is_archived = 0
                   AND cc.status = 'ACTIVE'`,
                [String(schoolId), String(userId)]
            ),
            query(
                `SELECT COUNT(*) AS unreadMessages
                 FROM communication_messages cm
                 INNER JOIN communication_participants cp
                    ON cp.conversation_id = cm.conversation_id
                   AND cp.school_id = cm.school_id
                   AND cp.user_id = ?
                   AND cp.status = 'ACTIVE'
                   AND cp.is_archived = 0
                 INNER JOIN communication_conversations cc
                    ON cc.id = cm.conversation_id
                   AND cc.school_id = cm.school_id
                   AND cc.status = 'ACTIVE'
                 LEFT JOIN communication_read_states crs
                    ON crs.conversation_id = cm.conversation_id
                   AND crs.school_id = cm.school_id
                   AND crs.user_id = ?
                 WHERE cm.school_id = ?
                   AND cm.status = 'ACTIVE'
                   AND cm.sender_user_id <> ?
                   AND (crs.last_read_message_id IS NULL OR cm.id > crs.last_read_message_id)`,
                [String(userId), String(userId), String(schoolId), String(userId)]
            )
        ]);
        return {
            activeConversations: Number(convRows[0]?.activeConversations ?? 0),
            unreadMessages: Number(unreadRows[0]?.unreadMessages ?? 0)
        };
    }
});

export const communicationRepository = createCommunicationRepository();
