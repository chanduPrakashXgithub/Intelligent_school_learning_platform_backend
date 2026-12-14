import express, { Router } from "express";

import { authenticate } from "../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../middlewares/authorize.middleware.js";
import { validate } from "../../middlewares/validate.middleware.js";
import { createRateLimiter } from "../../middlewares/rate-limit.middleware.js";
import { USER_ROLES } from "../../config/constants.js";
import { env } from "../../config/env.js";

import {
    createUploadRequestSchema,
    mediaIdParamSchema,
    completeUploadSchema
} from "./media.validator.js";
import { mediaController, createMediaController } from "./media.controller.js";

export function createMediaRouter(controller = mediaController, middlewareOverrides = {}) {
    const router = Router();

    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeUploader = middlewareOverrides.authorizeUploader ?? authorizeRole(USER_ROLES.TEACHER, USER_ROLES.CONTENT_ADMIN);
    const authorizeReader = middlewareOverrides.authorizeReader ?? authorizeRole(USER_ROLES.TEACHER, USER_ROLES.CONTENT_ADMIN, USER_ROLES.ADMIN);
    const guard = [auth, tenant, authorizeUploader];
    const readerGuard = [auth, tenant, authorizeReader];

    const uploadLimiter = createRateLimiter({
        windowMs: 60_000,
        maxRequests: env.NODE_ENV === "production" ? 30 : 500,
        keyPrefix: "media-upload-req"
    });

    // Signed URL local storage transport (HMAC token authenticated)
    router.put(
        "/media/storage/:token",
        express.raw({ type: "*/*", limit: "55mb" }),
        controller.receivePutUpload
    );
    router.get("/media/storage/:token", controller.serveSignedGet);

    router.post(
        "/media/upload-requests",
        ...guard,
        uploadLimiter,
        validate(createUploadRequestSchema),
        controller.requestUpload
    );

    router.post(
        "/media/:mediaAssetId/complete",
        ...guard,
        validate(completeUploadSchema),
        controller.completeUpload
    );

    router.get(
        "/media/:mediaAssetId",
        ...readerGuard,
        validate(mediaIdParamSchema),
        controller.getMediaStatus
    );

    router.delete(
        "/media/:mediaAssetId",
        ...guard,
        validate(mediaIdParamSchema),
        controller.deleteMedia
    );

    return router;
}

export { createMediaController };
export default createMediaRouter();
