import crypto from "node:crypto";

import { executeQuery, executeMutation } from "../database/query.js";
import { ConflictError } from "../errors/conflict.error.js";

function stableHashPayload(payload) {
    const serialized = JSON.stringify(payload ?? {});
    return crypto.createHash("sha256").update(serialized).digest("hex");
}

function parseJsonColumn(value) {
    if (value === null || value === undefined) {
        return null;
    }
    if (typeof value === "object") {
        return value;
    }
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}

/**
 * Executes an idempotent operation inside the caller's transaction connection or pool.
 */
export async function executeIdempotent({
    schoolId,
    userId,
    endpointKey,
    idempotencyKey,
    requestPayload,
    connection = null,
    handler
}) {
    const cleanKey = typeof idempotencyKey === "string" ? idempotencyKey.trim() : "";
    if (!cleanKey) {
        const result = await handler();
        return { replayed: false, ...result };
    }

    const requestHash = stableHashPayload(requestPayload);

    const existingRows = await executeQuery(
        `SELECT response_status, response_body, request_hash
         FROM idempotency_keys
         WHERE school_id = ?
           AND user_id = ?
           AND endpoint_key = ?
           AND idempotency_key = ?
         LIMIT 1`,
        [String(schoolId), String(userId), String(endpointKey), cleanKey],
        connection ?? undefined
    );

    if (existingRows.length > 0) {
        const existing = existingRows[0];
        if (existing.request_hash !== requestHash) {
            throw new ConflictError(
                "Idempotency-Key already used with a different request payload",
                null,
                "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD"
            );
        }

        return {
            replayed: true,
            statusCode: Number(existing.response_status),
            body: parseJsonColumn(existing.response_body)
        };
    }

    const result = await handler();
    const statusCode = Number(result?.statusCode ?? 200);
    const body = result?.body ?? result;

    try {
        await executeMutation(
            `INSERT INTO idempotency_keys (
                school_id,
                user_id,
                endpoint_key,
                idempotency_key,
                request_hash,
                response_status,
                response_body
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                String(schoolId),
                String(userId),
                String(endpointKey),
                cleanKey,
                requestHash,
                statusCode,
                JSON.stringify(body)
            ],
            connection ?? undefined
        );
    } catch (error) {
        if (error?.code === "ER_DUP_ENTRY") {
            const racedRows = await executeQuery(
                `SELECT response_status, response_body, request_hash
                 FROM idempotency_keys
                 WHERE school_id = ? AND user_id = ? AND endpoint_key = ? AND idempotency_key = ?
                 LIMIT 1`,
                [String(schoolId), String(userId), String(endpointKey), cleanKey],
                connection ?? undefined
            );
            if (racedRows.length > 0) {
                if (racedRows[0].request_hash !== requestHash) {
                    throw new ConflictError(
                        "Idempotency-Key conflict",
                        null,
                        "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD"
                    );
                }
                return {
                    replayed: true,
                    statusCode: Number(racedRows[0].response_status),
                    body: parseJsonColumn(racedRows[0].response_body)
                };
            }
        }
        throw error;
    }

    return {
        replayed: false,
        statusCode,
        body
    };
}
