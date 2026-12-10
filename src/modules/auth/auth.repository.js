import {
    executeQuery,
    executeMutation
} from "../../core/database/query.js";
import { toMysqlDatetime3 } from "../../core/utils/date-timezone.js";

export const findUserForLogin = async (schoolCode, email, connection = null) => {
    const sql = `
        SELECT
            u.id,
            u.school_id,
            u.name,
            u.email,
            u.password_hash,
            u.role,
            u.token_version,
            u.is_active AS user_is_active,
            s.code AS school_code,
            s.is_active AS school_is_active
        FROM users u
        INNER JOIN schools s
            ON s.id = u.school_id
        WHERE
            s.code = ?
            AND u.email = ?
        LIMIT 1
    `;

    const rows = await executeQuery(sql, [schoolCode, email], connection ?? undefined);
    return rows[0] ?? null;
};

export const updateLastLogin = async (userId, schoolId, connection = null) => {
    const sql = `
        UPDATE users
        SET last_login_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND school_id = ?
    `;

    return executeMutation(sql, [String(userId), String(schoolId)], connection ?? undefined);
};

export const createAuthSession = async ({
    schoolId,
    userId,
    sessionJti,
    userAgent = null,
    ipAddress = null,
    expiresAt
}, connection = null) => {
    const cleanAgent = userAgent ? String(userAgent).slice(0, 250) : null;
    const cleanIp = ipAddress ? String(ipAddress).slice(0, 45) : null;

    await executeMutation(
        `INSERT INTO auth_sessions (
            school_id,
            user_id,
            session_jti,
            user_agent,
            ip_address,
            expires_at,
            last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3))`,
        [
            String(schoolId),
            String(userId),
            String(sessionJti),
            cleanAgent,
            cleanIp,
            toMysqlDatetime3(expiresAt)
        ],
        connection ?? undefined
    );
};

export const findUserAuthCredentialsById = async (userId, schoolId, connection = null, forUpdate = false) => {
    const rows = await executeQuery(
        `SELECT id, school_id, email, password_hash, token_version, role, is_active, last_login_at
         FROM users
         WHERE id = ?
           AND school_id = ?
         LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
        [String(userId), String(schoolId)],
        connection ?? undefined
    );
    return rows[0] ?? null;
};

export const updatePasswordAndBumpTokenVersion = async ({
    userId,
    schoolId,
    passwordHash
}, connection) => {
    await executeMutation(
        `UPDATE users
         SET password_hash = ?,
             token_version = token_version + 1
         WHERE id = ?
           AND school_id = ?`,
        [passwordHash, String(userId), String(schoolId)],
        connection
    );
};

export const revokeActiveAuthSessions = async ({ userId, schoolId }, connection) => {
    await executeMutation(
        `UPDATE auth_sessions
         SET revoked_at = CURRENT_TIMESTAMP(3)
         WHERE school_id = ?
           AND user_id = ?
           AND revoked_at IS NULL`,
        [String(schoolId), String(userId)],
        connection
    );
};

export const bumpTokenVersionAndRevokeSessions = async ({ userId, schoolId }, connection) => {
    await executeMutation(
        `UPDATE users
         SET token_version = token_version + 1
         WHERE id = ?
           AND school_id = ?`,
        [String(userId), String(schoolId)],
        connection
    );

    await revokeActiveAuthSessions({ userId, schoolId }, connection);
};

export const listActiveAuthSessions = async (userId, schoolId) => {
    return executeQuery(
        `SELECT
            id,
            session_jti AS sessionJti,
            user_agent AS userAgent,
            ip_address AS ipAddress,
            expires_at AS expiresAt,
            last_seen_at AS lastSeenAt,
            created_at AS createdAt
         FROM auth_sessions
         WHERE school_id = ?
           AND user_id = ?
           AND revoked_at IS NULL
           AND expires_at > CURRENT_TIMESTAMP(3)
         ORDER BY created_at DESC`,
        [String(schoolId), String(userId)]
    );
};
