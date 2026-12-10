import crypto from "node:crypto";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";

import { env } from "../../config/env.js";
import { USER_ROLES } from "../../config/constants.js";
import { withTransaction } from "../../core/database/transaction.js";
import { UnauthorizedError } from "../../core/errors/unauthorized.error.js";
import { ConflictError } from "../../core/errors/conflict.error.js";
import { websocketGateway } from "../../core/realtime/websocket-gateway.js";

import {
    findUserForLogin,
    updateLastLogin,
    createAuthSession,
    findUserAuthCredentialsById,
    updatePasswordAndBumpTokenVersion,
    revokeActiveAuthSessions,
    bumpTokenVersionAndRevokeSessions,
    listActiveAuthSessions
} from "./auth.repository.js";

const INVALID_CREDENTIALS = () => new UnauthorizedError(
    "Invalid school code, email, or password",
    "INVALID_CREDENTIALS"
);

function parseExpiresToMs(expiresIn) {
    const raw = String(expiresIn || "15m").trim();
    const match = raw.match(/^(\d+)([smhd])$/i);
    if (!match) return 15 * 60 * 1000;
    const val = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (unit === "s") return val * 1000;
    if (unit === "m") return val * 60 * 1000;
    if (unit === "h") return val * 3600 * 1000;
    return val * 86400 * 1000;
}

export const loginUser = async ({
    schoolCode,
    email,
    password,
    userAgent = null,
    ipAddress = null
}) => {
    const user = await findUserForLogin(schoolCode, email);

    if (!user) {
        throw INVALID_CREDENTIALS();
    }

    if (
        Number(user.user_is_active) !== 1 ||
        Number(user.school_is_active) !== 1
    ) {
        throw INVALID_CREDENTIALS();
    }

    const passwordMatches = await bcrypt.compare(password, user.password_hash);
    if (!passwordMatches) {
        throw INVALID_CREDENTIALS();
    }

    const allowedRoles = Object.values(USER_ROLES);
    if (!allowedRoles.includes(user.role)) {
        throw new UnauthorizedError(
            "User role is not configured correctly",
            "INVALID_USER_ROLE"
        );
    }

    const sessionJti = crypto.randomUUID();
    const tokenVersion = Number(user.token_version ?? 1);
    const payload = {
        userId: String(user.id),
        schoolId: String(user.school_id),
        role: user.role,
        tokenVersion,
        sessionJti
    };

    if (user.role === USER_ROLES.TEACHER) {
        payload.teacherId = String(user.id);
    }

    const token = jwt.sign(payload, env.JWT_SECRET, {
        algorithm: "HS256",
        expiresIn: env.JWT_EXPIRES_IN,
        issuer: "school-learning-platform",
        audience: "school-learning-platform-api"
    });

    const expiresAt = new Date(Date.now() + parseExpiresToMs(env.JWT_EXPIRES_IN));

    await withTransaction(async (connection) => {
        await updateLastLogin(user.id, user.school_id, connection);
        await createAuthSession({
            schoolId: user.school_id,
            userId: user.id,
            sessionJti,
            userAgent,
            ipAddress,
            expiresAt
        }, connection);
    });

    return {
        accessToken: token,
        tokenType: "Bearer",
        expiresIn: env.JWT_EXPIRES_IN,
        user: {
            id: String(user.id),
            schoolId: String(user.school_id),
            schoolCode: user.school_code,
            name: user.name,
            email: user.email,
            role: user.role
        }
    };
};

export const changeUserPassword = async ({
    userId,
    schoolId,
    currentPassword,
    newPassword
}) => {
    const result = await withTransaction(async (connection) => {
        const user = await findUserAuthCredentialsById(userId, schoolId, connection, true);
        if (!user || Number(user.is_active) !== 1) {
            throw INVALID_CREDENTIALS();
        }

        const currentMatches = await bcrypt.compare(currentPassword, user.password_hash);
        if (!currentMatches) {
            throw new UnauthorizedError(
                "Current password is incorrect",
                "INVALID_CREDENTIALS"
            );
        }

        const sameAsOld = await bcrypt.compare(newPassword, user.password_hash);
        if (sameAsOld) {
            throw new ConflictError(
                "New password must not reuse your current password",
                null,
                "PASSWORD_REUSE_NOT_ALLOWED"
            );
        }

        const passwordHash = await bcrypt.hash(newPassword, 12);
        await updatePasswordAndBumpTokenVersion({
            userId,
            schoolId,
            passwordHash
        }, connection);

        await revokeActiveAuthSessions({ userId, schoolId }, connection);
        return {
            passwordChanged: true,
            sessionsRevoked: true
        };
    });

    websocketGateway.disconnectUser(userId, "PASSWORD_CHANGED");
    return result;
};

export const revokeAllUserSessions = async ({ userId, schoolId }) => {
    await withTransaction(async (connection) => {
        await bumpTokenVersionAndRevokeSessions({ userId, schoolId }, connection);
    });
    websocketGateway.disconnectUser(userId, "LOGOUT_ALL");
    return {
        revoked: true
    };
};

export const getUserSessionsSummary = async ({ userId, schoolId, currentSessionJti = null }) => {
    const user = await findUserAuthCredentialsById(userId, schoolId);
    const sessions = await listActiveAuthSessions(userId, schoolId);

    return {
        email: user?.email ?? null,
        accountStatus: Number(user?.is_active) === 1 ? "ACTIVE" : "INACTIVE",
        lastLoginAt: user?.last_login_at ? new Date(user.last_login_at).toISOString() : null,
        activeSessionsCount: sessions.length,
        sessions: sessions.map((session) => ({
            id: String(session.id),
            sessionJti: session.sessionJti,
            isCurrent: currentSessionJti ? session.sessionJti === currentSessionJti : false,
            userAgent: session.userAgent,
            ipAddress: session.ipAddress,
            lastSeenAt: session.lastSeenAt ? new Date(session.lastSeenAt).toISOString() : null,
            expiresAt: session.expiresAt ? new Date(session.expiresAt).toISOString() : null,
            createdAt: session.createdAt ? new Date(session.createdAt).toISOString() : null
        }))
    };
};
