import crypto from "node:crypto";
import jwt from "jsonwebtoken";

import { env } from "../../config/env.js";
import { USER_ROLES } from "../../config/constants.js";
import { executeQuery } from "../database/query.js";

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const VALID_ROLES = new Set(Object.values(USER_ROLES));
const MAX_FRAME_BYTES = 64 * 1024;

function isValidId(value) {
    return /^[1-9]\d*$/.test(String(value ?? ""));
}

export function encodeWsFrame(opcode, payloadBuffer = Buffer.alloc(0)) {
    const length = payloadBuffer.length;
    let header;

    if (length < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x80 | opcode;
        header[1] = length;
    } else if (length < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | opcode;
        header[1] = 126;
        header.writeUInt16BE(length, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | opcode;
        header[1] = 127;
        header.writeBigUInt64BE(BigInt(length), 2);
    }

    return Buffer.concat([header, payloadBuffer]);
}

export function decodeWsFrames(buffer) {
    const frames = [];
    let offset = 0;

    while (offset + 2 <= buffer.length) {
        const firstByte = buffer[offset];
        const secondByte = buffer[offset + 1];
        const fin = (firstByte & 0x80) !== 0;
        const opcode = firstByte & 0x0f;
        const masked = (secondByte & 0x80) !== 0;
        let payloadLength = secondByte & 0x7f;
        let cursor = offset + 2;

        if (payloadLength === 126) {
            if (cursor + 2 > buffer.length) break;
            payloadLength = buffer.readUInt16BE(cursor);
            cursor += 2;
        } else if (payloadLength === 127) {
            if (cursor + 8 > buffer.length) break;
            payloadLength = Number(buffer.readBigUInt64BE(cursor));
            cursor += 8;
        }

        if (payloadLength > MAX_FRAME_BYTES) {
            throw new Error("FRAME_TOO_LARGE");
        }

        const maskLen = masked ? 4 : 0;
        if (cursor + maskLen + payloadLength > buffer.length) {
            break;
        }

        let payload;
        if (masked) {
            const maskKey = buffer.subarray(cursor, cursor + 4);
            cursor += 4;
            payload = Buffer.alloc(payloadLength);
            for (let i = 0; i < payloadLength; i += 1) {
                payload[i] = buffer[cursor + i] ^ maskKey[i % 4];
            }
        } else {
            payload = Buffer.from(buffer.subarray(cursor, cursor + payloadLength));
        }

        frames.push({ fin, opcode, payload });
        offset = cursor + payloadLength;
    }

    return {
        frames,
        remaining: buffer.subarray(offset)
    };
}

function rejectUpgrade(socket, statusCode, message) {
    try {
        if (!socket.destroyed && socket.writable) {
            socket.write(
                `HTTP/1.1 ${statusCode} ${message}\r\n` +
                `Connection: close\r\n` +
                `Content-Type: text/plain\r\n\r\n` +
                `${message}`
            );
        }
    } catch {
        // Client aborted before rejection could be written.
    } finally {
        if (!socket.destroyed) {
            socket.destroy();
        }
    }
}

export function createWebSocketGateway({
    query = executeQuery,
    corsOrigins = env.CORS_ORIGINS,
    heartbeatMs = 30_000
} = {}) {
    const rooms = new Map();
    const handlers = new Map();
    const serverListeners = new Set();
    let heartbeatTimer = null;

    function addToRoom(roomKey, client) {
        if (!rooms.has(roomKey)) {
            rooms.set(roomKey, new Set());
        }
        rooms.get(roomKey).add(client);
        client.rooms.add(roomKey);
    }

    function removeFromRooms(client) {
        for (const roomKey of client.rooms) {
            const set = rooms.get(roomKey);
            if (set) {
                set.delete(client);
                if (set.size === 0) {
                    rooms.delete(roomKey);
                }
            }
        }
        client.rooms.clear();
    }

    function sendJson(client, payload) {
        if (client.closed || client.socket.destroyed || !client.socket.writable) {
            return;
        }
        try {
            const data = Buffer.from(JSON.stringify(payload), "utf8");
            client.socket.write(encodeWsFrame(0x1, data));
        } catch {
            client.closed = true;
            removeFromRooms(client);
        }
    }

    function broadcastToRoom(roomKey, payload, { filter = null } = {}) {
        const set = rooms.get(roomKey);
        if (!set || set.size === 0) {
            return 0;
        }
        let sentCount = 0;
        for (const client of set) {
            if (filter && !filter(client)) {
                continue;
            }
            const resolvedPayload = typeof payload === "function" ? payload(client) : payload;
            if (resolvedPayload) {
                sendJson(client, resolvedPayload);
                sentCount += 1;
            }
        }
        return sentCount;
    }

    function sendToUserInRoom(roomKey, userId, payload) {
        const set = rooms.get(roomKey);
        if (!set || set.size === 0) return 0;
        let sentCount = 0;
        for (const client of set) {
            if (String(client.user.userId) === String(userId)) {
                sendJson(client, payload);
                sentCount += 1;
            }
        }
        return sentCount;
    }

    function getRoomPeers(roomKey) {
        const set = rooms.get(roomKey);
        if (!set || set.size === 0) return [];
        const unique = new Map();
        for (const client of set) {
            const uid = String(client.user.userId);
            if (!unique.has(uid)) {
                unique.set(uid, {
                    userId: uid,
                    role: client.user.role,
                    name: client.channelMeta?.userName || null
                });
            }
        }
        return [...unique.values()];
    }

    function disconnectUserFromRoom(roomKey, userId, reason = "REMOVED_FROM_SESSION") {
        const set = rooms.get(roomKey);
        if (!set) return;
        for (const client of Array.from(set)) {
            if (String(client.user.userId) === String(userId)) {
                sendJson(client, { eventType: "DISCONNECTED", payload: { reason } });
                client.close(4003, reason);
            }
        }
    }

    function disconnectUser(userId, reason = "SESSION_REVOKED") {
        for (const set of rooms.values()) {
            for (const client of Array.from(set)) {
                if (String(client.user.userId) === String(userId)) {
                    client.close(4001, reason);
                }
            }
        }
    }

    function registerNamespace(prefix, handler) {
        handlers.set(prefix, handler);
    }

    async function authenticateUpgrade(req) {
        const origin = req.headers.origin;
        const host = req.headers.host;
        if (origin) {
            const allowedOrigin = corsOrigins.includes(origin) || (host && origin.endsWith(`://${host}`));
            if (!allowedOrigin) {
                const err = new Error("Origin not allowed");
                err.httpStatus = 403;
                throw err;
            }
        }

        const url = new URL(req.url, `http://${host || "localhost"}`);
        let token = null;

        const authHeader = req.headers.authorization;
        if (authHeader && /^Bearer\s+(\S+)$/i.test(authHeader)) {
            token = authHeader.match(/^Bearer\s+(\S+)$/i)[1];
        } else if (url.searchParams.get("token")) {
            token = url.searchParams.get("token");
        }

        if (!token) {
            const err = new Error("Authentication token required");
            err.httpStatus = 401;
            throw err;
        }

        let payload;
        try {
            payload = jwt.verify(token, env.JWT_SECRET, {
                algorithms: ["HS256"],
                issuer: "school-learning-platform",
                audience: "school-learning-platform-api"
            });
        } catch {
            const err = new Error("Invalid or expired authentication token");
            err.httpStatus = 401;
            throw err;
        }

        if (
            !payload ||
            typeof payload !== "object" ||
            !isValidId(payload.userId) ||
            !isValidId(payload.schoolId) ||
            !VALID_ROLES.has(payload.role) ||
            (payload.role === USER_ROLES.TEACHER && payload.teacherId !== undefined && !isValidId(payload.teacherId))
        ) {
            const err = new Error("Invalid token claims");
            err.httpStatus = 401;
            throw err;
        }

        const rows = await query(
            `SELECT u.id, u.school_id, u.role, u.token_version, u.is_active AS user_is_active, s.is_active AS school_is_active
             FROM users u
             INNER JOIN schools s ON s.id = u.school_id
             WHERE u.id = ? AND u.school_id = ?
             LIMIT 1`,
            [String(payload.userId), String(payload.schoolId)]
        );

        const user = rows[0];
        if (!user || Number(user.user_is_active) !== 1 || Number(user.school_is_active) !== 1) {
            const err = new Error("Account or school inactive");
            err.httpStatus = 401;
            throw err;
        }

        if (user.role !== payload.role || Number(payload.tokenVersion ?? 1) !== Number(user.token_version ?? 1)) {
            const err = new Error("Session token revoked or role mismatch");
            err.httpStatus = 401;
            throw err;
        }

        if (payload.sessionJti) {
            const sessRows = await query(
                `SELECT id, revoked_at, expires_at
                 FROM auth_sessions
                 WHERE school_id = ? AND user_id = ? AND session_jti = ?
                 LIMIT 1`,
                [String(user.school_id), String(user.id), String(payload.sessionJti)]
            );
            const sess = sessRows[0];
            if (!sess || sess.revoked_at || (sess.expires_at && new Date(sess.expires_at).getTime() <= Date.now())) {
                const err = new Error("Authentication session revoked or expired");
                err.httpStatus = 401;
                throw err;
            }
        }

        return {
            user: Object.freeze({
                userId: String(user.id),
                schoolId: String(user.school_id),
                role: user.role,
                teacherId: user.role === USER_ROLES.TEACHER ? String(user.id) : null
            }),
            url
        };
    }

    function attach(httpServer) {
        const upgradeHandler = async (req, socket) => {
            // Attach error handler immediately so client aborts during async auth do not crash or leak errors.
            let upgradeAborted = false;
            const onEarlySocketError = () => {
                upgradeAborted = true;
            };
            const onEarlySocketClose = () => {
                upgradeAborted = true;
            };
            socket.on("error", onEarlySocketError);
            socket.once("close", onEarlySocketClose);

            const cleanupEarlyListeners = () => {
                socket.off("error", onEarlySocketError);
                socket.off("close", onEarlySocketClose);
            };

            const wsKey = req.headers["sec-websocket-key"];
            if (!wsKey) {
                cleanupEarlyListeners();
                return rejectUpgrade(socket, 400, "Bad Request");
            }

            let authContext;
            try {
                authContext = await authenticateUpgrade(req);
            } catch (error) {
                cleanupEarlyListeners();
                return rejectUpgrade(socket, error.httpStatus || 401, error.message || "Unauthorized");
            }

            if (upgradeAborted || socket.destroyed || !socket.writable) {
                cleanupEarlyListeners();
                return;
            }

            const { user, url } = authContext;
            const pathname = url.pathname;
            let matchedHandler = null;
            for (const [prefix, handler] of handlers.entries()) {
                if (pathname.startsWith(prefix)) {
                    matchedHandler = handler;
                    break;
                }
            }

            let channelMeta = {
                roomKey: `school:${user.schoolId}:user:${user.userId}`
            };

            if (matchedHandler?.authorizeUpgrade) {
                try {
                    const authorized = await matchedHandler.authorizeUpgrade({ user, url, pathname });
                    if (!authorized?.roomKey) {
                        cleanupEarlyListeners();
                        return rejectUpgrade(socket, 403, "Forbidden");
                    }
                    channelMeta = authorized;
                } catch (error) {
                    cleanupEarlyListeners();
                    return rejectUpgrade(socket, error.statusCode || 403, error.message || "Forbidden");
                }
            } else if (!pathname.startsWith("/ws/notifications")) {
                cleanupEarlyListeners();
                return rejectUpgrade(socket, 404, "WebSocket endpoint not found");
            }

            if (upgradeAborted || socket.destroyed || !socket.writable) {
                cleanupEarlyListeners();
                return;
            }

            const acceptKey = crypto
                .createHash("sha1")
                .update(wsKey + WS_MAGIC_GUID)
                .digest("base64");

            try {
                socket.write(
                    "HTTP/1.1 101 Switching Protocols\r\n" +
                    "Upgrade: websocket\r\n" +
                    "Connection: Upgrade\r\n" +
                    `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
                );
            } catch {
                cleanupEarlyListeners();
                if (!socket.destroyed) socket.destroy();
                return;
            }

            cleanupEarlyListeners();

            let buffer = Buffer.alloc(0);
            let fragmentOpcode = null;
            let fragmentChunks = [];
            const messageTimes = [];

            const client = {
                id: crypto.randomUUID(),
                user,
                channelMeta,
                socket,
                rooms: new Set(),
                closed: false,
                isAlive: true,
                send(payload) {
                    sendJson(client, payload);
                },
                close(code = 1000, reason = "") {
                    if (client.closed) return;
                    client.closed = true;
                    removeFromRooms(client);
                    try {
                        const reasonBuf = Buffer.from(String(reason).slice(0, 100), "utf8");
                        const payload = Buffer.alloc(2 + reasonBuf.length);
                        payload.writeUInt16BE(code, 0);
                        reasonBuf.copy(payload, 2);
                        if (socket.destroyed || !socket.writable) {
                            return;
                        }
                        socket.write(encodeWsFrame(0x8, payload));
                        socket.end();
                    } catch {
                        socket.destroy();
                    }
                }
            };

            addToRoom(channelMeta.roomKey, client);
            if (matchedHandler?.onConnect) {
                Promise.resolve(matchedHandler.onConnect(client)).catch(() => {});
            } else {
                sendJson(client, {
                    eventType: "CONNECTED",
                    payload: { room: channelMeta.roomKey, userId: user.userId }
                });
            }

            socket.on("data", async (chunk) => {
                if (client.closed) return;
                buffer = Buffer.concat([buffer, chunk]);
                if (buffer.length > MAX_FRAME_BYTES * 2) {
                    return client.close(1009, "Frame too large");
                }

                let parsed;
                try {
                    parsed = decodeWsFrames(buffer);
                } catch {
                    return client.close(1009, "Frame too large");
                }
                buffer = parsed.remaining;

                for (const frame of parsed.frames) {
                    if (frame.opcode === 0x8) {
                        client.close(1000, "Client closed");
                        return;
                    }
                    if (frame.opcode === 0x9) {
                        if (socket.writable) socket.write(encodeWsFrame(0xA, frame.payload));
                        continue;
                    }
                    if (frame.opcode === 0xA) {
                        client.isAlive = true;
                        continue;
                    }
                    if (frame.opcode === 0x1 || frame.opcode === 0x0) {
                        let completePayload = null;
                        if (frame.opcode === 0x1) {
                            if (frame.fin) {
                                completePayload = frame.payload;
                            } else {
                                fragmentOpcode = 0x1;
                                fragmentChunks = [frame.payload];
                                continue;
                            }
                        } else if (fragmentOpcode === 0x1) {
                            fragmentChunks.push(frame.payload);
                            if (!frame.fin) {
                                continue;
                            }
                            completePayload = Buffer.concat(fragmentChunks);
                            fragmentOpcode = null;
                            fragmentChunks = [];
                        } else {
                            continue;
                        }

                        const now = Date.now();
                        while (messageTimes.length > 0 && messageTimes[0] <= now - 10_000) {
                            messageTimes.shift();
                        }
                        if (messageTimes.length >= 60) {
                            sendJson(client, {
                                eventType: "ERROR",
                                error: { code: "RATE_LIMIT_EXCEEDED", message: "Too many realtime commands" }
                            });
                            continue;
                        }
                        messageTimes.push(now);

                        let msg;
                        try {
                            msg = JSON.parse(completePayload.toString("utf8"));
                        } catch {
                            sendJson(client, {
                                eventType: "ERROR",
                                error: { code: "INVALID_JSON", message: "Malformed WebSocket JSON" }
                            });
                            continue;
                        }

                        if (matchedHandler?.onMessage) {
                            try {
                                await matchedHandler.onMessage(client, msg);
                            } catch (error) {
                                sendJson(client, {
                                    eventType: "ERROR",
                                    commandId: msg?.commandId ?? null,
                                    error: {
                                        code: error?.code || "COMMAND_FAILED",
                                        message: error?.message || "Command failed",
                                        details: error?.details || null
                                    }
                                });
                            }
                        }
                    }
                }
            });

            socket.on("close", () => {
                client.closed = true;
                removeFromRooms(client);
                if (matchedHandler?.onDisconnect) {
                    Promise.resolve(matchedHandler.onDisconnect(client)).catch(() => {});
                }
            });

            socket.on("error", () => {
                client.closed = true;
                removeFromRooms(client);
            });
        };

        httpServer.on("upgrade", upgradeHandler);
        serverListeners.add({ httpServer, upgradeHandler });

        if (!heartbeatTimer && heartbeatMs > 0) {
            heartbeatTimer = setInterval(() => {
                for (const set of rooms.values()) {
                    for (const client of Array.from(set)) {
                        if (!client.isAlive) {
                            client.close(1001, "Heartbeat timeout");
                            continue;
                        }
                        client.isAlive = false;
                        if (client.socket.writable) {
                            client.socket.write(encodeWsFrame(0x9));
                        }
                    }
                }
            }, heartbeatMs);
            heartbeatTimer.unref?.();
        }

        return () => {
            httpServer.off("upgrade", upgradeHandler);
            serverListeners.delete({ httpServer, upgradeHandler });
        };
    }

    function closeAll() {
        if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
        }
        for (const set of rooms.values()) {
            for (const client of Array.from(set)) {
                client.close(1001, "Server shutting down");
            }
        }
        rooms.clear();
    }

    return {
        attach,
        registerNamespace,
        broadcastToRoom,
        sendToUserInRoom,
        getRoomPeers,
        disconnectUserFromRoom,
        disconnectUser,
        closeAll,
        getRoomClientCount(roomKey) {
            return rooms.get(roomKey)?.size ?? 0;
        }
    };
}

export const websocketGateway = createWebSocketGateway();
