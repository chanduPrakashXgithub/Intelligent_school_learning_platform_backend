import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

import { env } from "../../config/env.js";
import { API_PREFIX } from "../../config/constants.js";
import { ForbiddenError } from "../errors/forbidden.error.js";
import { NotFoundError } from "../errors/not-found.error.js";
import { UnprocessableEntityError } from "../errors/unprocessable-entity.error.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_STORAGE_DIR = path.resolve(__dirname, "../../../storage/private");

export const ALLOWED_MEDIA_MIME_TYPES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
    "application/pdf",
    "video/mp4",
    "audio/mpeg",
    "audio/mp4",
    "audio/wav"
]);

export const AVATAR_MIME_TYPES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp"
]);

export function detectMagicMime(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
        return null;
    }

    // JPEG: FF D8 FF
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return "image/jpeg";
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47
    ) {
        return "image/png";
    }
    // WEBP: RIFF....WEBP
    if (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
        buffer.subarray(8, 12).toString("ascii") === "WEBP"
    ) {
        return "image/webp";
    }
    // PDF: %PDF
    if (buffer.subarray(0, 4).toString("ascii") === "%PDF") {
        return "application/pdf";
    }
    // MP3 ID3 or MPEG frame sync
    if (
        buffer.subarray(0, 3).toString("ascii") === "ID3" ||
        (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)
    ) {
        return "audio/mpeg";
    }
    // WAV: RIFF....WAVE
    if (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
        buffer.subarray(8, 12).toString("ascii") === "WAVE"
    ) {
        return "audio/wav";
    }
    // MP4/M4A ftyp container
    if (buffer.length >= 12 && buffer.subarray(4, 8).toString("ascii") === "ftyp") {
        return "video/mp4";
    }

    return null;
}

function isCompatibleMime(declaredMime, detectedMime) {
    if (!detectedMime) {
        return false;
    }
    if (declaredMime === detectedMime) {
        return true;
    }
    if (declaredMime === "audio/mp4" && detectedMime === "video/mp4") {
        return true;
    }
    return false;
}

function sanitizeKeySegment(value) {
    return String(value ?? "").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
}

/**
 * StorageService port with local private filesystem adapter + HMAC-signed ticket verification.
 * Production cloud drivers (S3/GCS) plug behind the exact same methods when external credentials are configured.
 */
export class LocalPrivateStorageService {
    constructor({ rootDir = DEFAULT_STORAGE_DIR, secret = env.JWT_SECRET } = {}) {
        this.rootDir = path.resolve(rootDir);
        this.secret = secret;
        this.provider = "LOCAL_PRIVATE";
    }

    buildStorageKey({ schoolId, assetType, originalFilename }) {
        const cleanExt = path.extname(String(originalFilename || "")).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 12).toLowerCase();
        const uuid = crypto.randomUUID();
        return `school_${sanitizeKeySegment(schoolId)}/${sanitizeKeySegment(assetType).toLowerCase()}/${uuid}${cleanExt}`;
    }

    resolveSafeObjectPath(storageKey) {
        const normalized = path.posix.normalize(String(storageKey || "").replace(/\\/g, "/"));
        if (!normalized || normalized.startsWith("/") || normalized.includes("..")) {
            throw new ForbiddenError("Invalid storage object path", "FORBIDDEN");
        }
        const resolved = path.resolve(this.rootDir, normalized);
        if (!resolved.startsWith(this.rootDir + path.sep)) {
            throw new ForbiddenError("Storage path traversal blocked", "FORBIDDEN");
        }
        return resolved;
    }

    signTicket({ action, schoolId, assetId, storageKey, mimeType, maxBytes, expiresInSeconds = 300 }) {
        const exp = Math.floor(Date.now() / 1000) + Number(expiresInSeconds);
        const payload = {
            action,
            schoolId: String(schoolId),
            assetId: String(assetId),
            storageKey,
            mimeType,
            maxBytes: Number(maxBytes),
            exp
        };
        const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
        const sig = crypto.createHmac("sha256", this.secret).update(encoded).digest("base64url");
        return `${encoded}.${sig}`;
    }

    verifyTicket(token, expectedAction) {
        const parts = String(token ?? "").split(".");
        if (parts.length !== 2) {
            throw new ForbiddenError("Invalid signed storage token", "INVALID_STORAGE_TOKEN");
        }
        const [encoded, providedSig] = parts;
        const expectedSig = crypto.createHmac("sha256", this.secret).update(encoded).digest("base64url");
        const a = Buffer.from(providedSig, "utf8");
        const b = Buffer.from(expectedSig, "utf8");
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
            throw new ForbiddenError("Invalid signed storage signature", "INVALID_STORAGE_TOKEN");
        }
        const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
        if (payload.exp < Math.floor(Date.now() / 1000)) {
            throw new ForbiddenError("Signed storage URL has expired", "STORAGE_URL_EXPIRED");
        }
        if (expectedAction && payload.action !== expectedAction) {
            throw new ForbiddenError("Storage URL action mismatch", "INVALID_STORAGE_TOKEN");
        }
        return payload;
    }

    createSignedUploadUrl({ schoolId, assetId, storageKey, mimeType, maxBytes, expiresInSeconds = 300 }) {
        const token = this.signTicket({
            action: "PUT",
            schoolId,
            assetId,
            storageKey,
            mimeType,
            maxBytes,
            expiresInSeconds
        });
        return {
            uploadUrl: `${API_PREFIX}/teacher/media/storage/${token}`,
            method: "PUT",
            expiresInSeconds,
            token
        };
    }

    createSignedReadUrl({ schoolId, assetId, storageKey, mimeType, maxBytes = 0, expiresInSeconds = 300 }) {
        const token = this.signTicket({
            action: "GET",
            schoolId,
            assetId,
            storageKey,
            mimeType,
            maxBytes,
            expiresInSeconds
        });
        return {
            url: `${API_PREFIX}/teacher/media/storage/${token}`,
            expiresInSeconds,
            token
        };
    }

    async writeObject(storageKey, buffer) {
        const targetPath = this.resolveSafeObjectPath(storageKey);
        await fs.mkdir(path.dirname(targetPath), { recursive: true });
        await fs.writeFile(targetPath, buffer);
        return targetPath;
    }

    async inspectObject(storageKey, expectedMime) {
        const targetPath = this.resolveSafeObjectPath(storageKey);
        let buffer;
        try {
            buffer = await fs.readFile(targetPath);
        } catch (error) {
            if (error?.code === "ENOENT") {
                throw new NotFoundError("Uploaded media binary not found in storage", null, "MEDIA_OBJECT_NOT_FOUND");
            }
            throw error;
        }

        const byteSize = buffer.length;
        if (byteSize === 0) {
            throw new UnprocessableEntityError("Uploaded file is empty", "MEDIA_EMPTY_FILE");
        }

        const detectedMime = detectMagicMime(buffer);
        if (!isCompatibleMime(expectedMime, detectedMime)) {
            throw new UnprocessableEntityError(
                `Binary signature mismatch: expected ${expectedMime}, detected ${detectedMime ?? "unknown"}`,
                "MEDIA_MIME_MISMATCH"
            );
        }

        const checksum = crypto.createHash("sha256").update(buffer).digest("hex");
        return {
            byteSize,
            checksum,
            detectedMime,
            scanStatus: "CLEAN"
        };
    }

    async readObject(storageKey) {
        const targetPath = this.resolveSafeObjectPath(storageKey);
        try {
            return await fs.readFile(targetPath);
        } catch (error) {
            if (error?.code === "ENOENT") {
                throw new NotFoundError("Media object not found", null, "MEDIA_OBJECT_NOT_FOUND");
            }
            throw error;
        }
    }

    async deleteObject(storageKey) {
        const targetPath = this.resolveSafeObjectPath(storageKey);
        try {
            await fs.unlink(targetPath);
        } catch (error) {
            if (error?.code !== "ENOENT") {
                throw error;
            }
        }
    }
}

export const storageService = new LocalPrivateStorageService();
