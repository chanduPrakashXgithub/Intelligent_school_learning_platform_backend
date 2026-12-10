import { ApiResponse } from "../../core/http/response.js";
import {
    loginUser,
    changeUserPassword,
    revokeAllUserSessions,
    getUserSessionsSummary
} from "./auth.service.js";

export const login = async (req, res) => {
    const result = await loginUser({
        ...req.validated.body,
        userAgent: req.headers["user-agent"] ?? null,
        ipAddress: req.ip ?? null
    });

    return ApiResponse.success(res, result);
};

export const getCurrentUser = async (req, res) => {
    return ApiResponse.success(res, {
        user: req.user,
        tenant: req.context
    });
};

export const changePassword = async (req, res) => {
    const result = await changeUserPassword({
        userId: req.user.userId,
        schoolId: req.context.schoolId,
        ...req.validated.body
    });

    return ApiResponse.success(res, result);
};

export const logoutAll = async (req, res) => {
    const result = await revokeAllUserSessions({
        userId: req.user.userId,
        schoolId: req.context.schoolId
    });

    return ApiResponse.success(res, result);
};

export const listSessions = async (req, res) => {
    const result = await getUserSessionsSummary({
        userId: req.user.userId,
        schoolId: req.context.schoolId,
        currentSessionJti: req.user.sessionJti
    });

    return ApiResponse.success(res, result);
};
