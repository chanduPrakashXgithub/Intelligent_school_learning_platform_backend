import { z } from "zod";
import { ALLOWED_MEDIA_MIME_TYPES } from "../../core/storage/storage.service.js";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");
const emptyBody = z.object({}).strict();
const emptyQuery = z.object({}).strict();
const emptyParams = z.object({}).strict();

export const createUploadRequestSchema = z.object({
    body: z.object({
        assetType: z.enum(["IMAGE", "PDF", "VIDEO", "AUDIO", "DOCUMENT", "AVATAR"]),
        originalFilename: z.string().trim().min(1).max(255),
        mimeType: z.string().trim().refine(
            (val) => ALLOWED_MEDIA_MIME_TYPES.has(val),
            "Unsupported or unsafe MIME type"
        ),
        expectedByteSize: z.coerce.number().int().min(1).max(52_428_800)
    }).strict(),
    params: emptyParams,
    query: emptyQuery
});

export const mediaIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        mediaAssetId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});

export const completeUploadSchema = z.object({
    body: z.object({}).strict(),
    params: z.object({
        mediaAssetId: positiveIdSchema
    }).strict(),
    query: emptyQuery
});
