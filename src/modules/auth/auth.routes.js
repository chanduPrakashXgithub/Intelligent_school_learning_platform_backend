import { Router } from "express";

import { validate } from "../../middlewares/validate.middleware.js";
import { authenticate } from "../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../middlewares/tenant-context.middleware.js";
import { createRateLimiter } from "../../middlewares/rate-limit.middleware.js";
import { env } from "../../config/env.js";

import {
    login,
    getCurrentUser,
    changePassword,
    logoutAll,
    listSessions
} from "./auth.controller.js";

import {
    loginSchema,
    changePasswordSchema,
    emptyAuthSchema
} from "./auth.validator.js";

const router = Router();

const loginRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: env.NODE_ENV === "production" ? 20 : 500,
    keyPrefix: "auth-login"
});

const changePasswordRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: env.NODE_ENV === "production" ? 10 : 500,
    keyPrefix: "auth-change-password"
});

router.post(
    "/login",
    loginRateLimiter,
    validate(loginSchema),
    login
);

router.get(
    "/me",
    authenticate,
    tenantContext,
    getCurrentUser
);

router.post(
    "/change-password",
    authenticate,
    tenantContext,
    changePasswordRateLimiter,
    validate(changePasswordSchema),
    changePassword
);

router.post(
    "/logout-all",
    authenticate,
    tenantContext,
    validate(emptyAuthSchema),
    logoutAll
);

router.get(
    "/sessions",
    authenticate,
    tenantContext,
    validate(emptyAuthSchema),
    listSessions
);

export default router;
