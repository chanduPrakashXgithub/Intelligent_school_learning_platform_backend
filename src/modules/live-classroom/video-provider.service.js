import crypto from "node:crypto";
import jwt from "jsonwebtoken";

import { env } from "../../config/env.js";

const DEFAULT_STUN_SERVERS = [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }
];

export function resolveConfiguredProvider(config = env) {
    const requested = String(config.VIDEO_PROVIDER || "auto").toLowerCase();
    const hasLiveKit = Boolean(config.LIVEKIT_URL && config.LIVEKIT_API_KEY && config.LIVEKIT_API_SECRET);
    const hasJitsi = Boolean(config.JITSI_DOMAIN);

    if (requested === "livekit" && hasLiveKit) return "LIVEKIT";
    if (requested === "jitsi" && hasJitsi) return "JITSI";
    if (requested === "webrtc_mesh") return "WEBRTC_MESH";

    // Auto selection prefers production SFU when credentials exist, else Jitsi, else built-in WebRTC signaling
    if (hasLiveKit) return "LIVEKIT";
    if (hasJitsi) return "JITSI";
    return "WEBRTC_MESH";
}

export function buildIceServers(config = env) {
    const rawJson = String(config.WEBRTC_ICE_SERVERS_JSON || "").trim();
    if (rawJson) {
        try {
            const parsed = JSON.parse(rawJson);
            if (Array.isArray(parsed) && parsed.length > 0) {
                return parsed;
            }
        } catch {
            // Fall through to structured TURN/STUN defaults
        }
    }

    const servers = [...DEFAULT_STUN_SERVERS];
    if (config.TURN_URL) {
        const turnEntry = { urls: config.TURN_URL };
        if (config.TURN_USERNAME) turnEntry.username = config.TURN_USERNAME;
        if (config.TURN_CREDENTIAL) turnEntry.credential = config.TURN_CREDENTIAL;
        servers.push(turnEntry);
    }
    return servers;
}

export function createVideoProviderService(config = env) {
    const getActiveProvider = () => resolveConfiguredProvider(config);
    const isRecordingConfigured = () => {
        const provider = getActiveProvider();
        return config.LIVE_RECORDING_ENABLED === "true" && provider === "LIVEKIT" && Boolean(config.LIVEKIT_URL && config.LIVEKIT_API_KEY && config.LIVEKIT_API_SECRET);
    };

    return {
        getProviderInfo() {
            const provider = getActiveProvider();
            return {
                provider,
                supportsScreenShare: true,
                supportsRecording: isRecordingConfigured(),
                recordingReason: isRecordingConfigured()
                    ? null
                    : "Server-side recording requires LIVE_RECORDING_ENABLED=true and configured LiveKit Egress credentials.",
                maxRecommendedParticipants: provider === "LIVEKIT" ? 100 : provider === "JITSI" ? 50 : 12,
                scaleNotice: provider === "WEBRTC_MESH"
                    ? "Running in built-in WebRTC signaling mode (best for small groups and local testing). Configure LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET (plus TURN) for large production classes."
                    : null,
                livekitUrl: provider === "LIVEKIT" ? config.LIVEKIT_URL : null,
                jitsiDomain: provider === "JITSI" ? config.JITSI_DOMAIN : null,
                hasTurnServer: Boolean(config.TURN_URL || config.WEBRTC_ICE_SERVERS_JSON)
            };
        },

        getIceServers() {
            return buildIceServers(config);
        },

        buildRoomName({ schoolId, sessionId }) {
            return `slp-s${String(schoolId)}-cls${String(sessionId)}`;
        },

        createParticipantToken({
            schoolId,
            sessionId,
            roomName,
            userId,
            userName,
            role,
            permissions = {}
        }) {
            const provider = getActiveProvider();
            const resolvedRoom = roomName || this.buildRoomName({ schoolId, sessionId });
            const isHost = role === "TEACHER";
            const expiresInSeconds = 2 * 60 * 60; // 2-hour short-lived room token

            if (provider === "LIVEKIT") {
                const canPublish = isHost || Boolean(permissions.allowStudentMic || permissions.allowStudentCamera || permissions.allowStudentScreenShare);
                const payload = {
                    iss: config.LIVEKIT_API_KEY,
                    sub: `${role.toLowerCase()}-${userId}`,
                    name: userName || `${role} ${userId}`,
                    metadata: JSON.stringify({
                        schoolId: String(schoolId),
                        sessionId: String(sessionId),
                        userId: String(userId),
                        role
                    }),
                    video: {
                        room: resolvedRoom,
                        roomJoin: true,
                        roomCreate: isHost,
                        roomAdmin: isHost,
                        roomRecord: isHost && isRecordingConfigured(),
                        canPublish,
                        canSubscribe: true,
                        canPublishData: true,
                        canPublishSources: isHost
                            ? ["camera", "microphone", "screen_share", "screen_share_audio"]
                            : [
                                ...(permissions.allowStudentCamera ? ["camera"] : []),
                                ...(permissions.allowStudentMic ? ["microphone"] : []),
                                ...(permissions.allowStudentScreenShare ? ["screen_share"] : [])
                            ]
                    }
                };
                const token = jwt.sign(payload, config.LIVEKIT_API_SECRET, {
                    algorithm: "HS256",
                    expiresIn: expiresInSeconds,
                    notBefore: 0
                });
                return {
                    provider: "LIVEKIT",
                    roomName: resolvedRoom,
                    serverUrl: config.LIVEKIT_URL,
                    accessToken: token,
                    expiresInSeconds,
                    iceServers: buildIceServers(config)
                };
            }

            if (provider === "JITSI") {
                let token = null;
                if (config.JITSI_APP_ID && config.JITSI_APP_SECRET) {
                    token = jwt.sign(
                        {
                            aud: "jitsi",
                            iss: config.JITSI_APP_ID,
                            sub: config.JITSI_DOMAIN,
                            room: resolvedRoom,
                            context: {
                                user: {
                                    id: String(userId),
                                    name: userName || `${role} ${userId}`,
                                    moderator: isHost
                                }
                            }
                        },
                        config.JITSI_APP_SECRET,
                        { algorithm: "HS256", expiresIn: expiresInSeconds }
                    );
                }
                return {
                    provider: "JITSI",
                    roomName: resolvedRoom,
                    serverUrl: `https://${config.JITSI_DOMAIN}/${resolvedRoom}`,
                    accessToken: token,
                    expiresInSeconds,
                    iceServers: buildIceServers(config)
                };
            }

            // Built-in authenticated WebRTC signaling token (never uses external secrets)
            const roomTicket = crypto
                .createHmac("sha256", config.JWT_SECRET)
                .update(`rtc:${schoolId}:${sessionId}:${userId}:${role}`)
                .digest("hex")
                .slice(0, 32);

            return {
                provider: "WEBRTC_MESH",
                roomName: resolvedRoom,
                serverUrl: null,
                accessToken: roomTicket,
                expiresInSeconds,
                iceServers: buildIceServers(config),
                wsSignalingPath: `/ws/live-classroom?sessionId=${sessionId}`
            };
        },

        async startRecording({ roomName, title }) {
            if (!isRecordingConfigured()) {
                return {
                    supported: false,
                    status: "PROVIDER_UNAVAILABLE",
                    message: "Server-side recording is not configured. Set LIVE_RECORDING_ENABLED=true and LiveKit Egress credentials to enable real classroom recording."
                };
            }

            // LiveKit Egress REST API boundary (convert wss:// -> https://)
            const httpBase = config.LIVEKIT_URL.replace(/^wss:\/\//i, "https://").replace(/^ws:\/\//i, "http://").replace(/\/+$/, "");
            const apiToken = jwt.sign(
                { iss: config.LIVEKIT_API_KEY, video: { roomRecord: true, roomAdmin: true, room: roomName } },
                config.LIVEKIT_API_SECRET,
                { algorithm: "HS256", expiresIn: 300 }
            );

            try {
                const resp = await fetch(`${httpBase}/twirp/livekit.Egress/StartRoomCompositeEgress`, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        Authorization: `Bearer ${apiToken}`
                    },
                    body: JSON.stringify({
                        room_name: roomName,
                        layout: "grid",
                        file_outputs: [{ file_type: "MP4", filepath: `recordings/${roomName}-${Date.now()}.mp4` }],
                        custom_base_url: "",
                        metadata: JSON.stringify({ title })
                    }),
                    signal: AbortSignal.timeout(10_000)
                });
                if (!resp.ok) {
                    const errText = await resp.text().catch(() => "");
                    return {
                        supported: true,
                        status: "FAILED",
                        message: `LiveKit Egress rejected recording start (${resp.status}): ${errText.slice(0, 200)}`
                    };
                }
                const data = await resp.json();
                return {
                    supported: true,
                    status: "RECORDING",
                    egressId: data.egress_id || null
                };
            } catch (err) {
                return {
                    supported: true,
                    status: "FAILED",
                    message: `Could not reach LiveKit Egress service: ${err.message}`
                };
            }
        },

        async stopRecording({ egressId }) {
            if (!isRecordingConfigured() || !egressId) {
                return { supported: false, status: "PROVIDER_UNAVAILABLE", message: "No active LiveKit Egress recording to stop." };
            }
            const httpBase = config.LIVEKIT_URL.replace(/^wss:\/\//i, "https://").replace(/^ws:\/\//i, "http://").replace(/\/+$/, "");
            const apiToken = jwt.sign(
                { iss: config.LIVEKIT_API_KEY, video: { roomRecord: true, roomAdmin: true } },
                config.LIVEKIT_API_SECRET,
                { algorithm: "HS256", expiresIn: 300 }
            );
            try {
                const resp = await fetch(`${httpBase}/twirp/livekit.Egress/StopEgress`, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        Authorization: `Bearer ${apiToken}`
                    },
                    body: JSON.stringify({ egress_id: egressId }),
                    signal: AbortSignal.timeout(10_000)
                });
                if (!resp.ok) {
                    return { supported: true, status: "FAILED", message: `LiveKit Egress stop failed (${resp.status})` };
                }
                return { supported: true, status: "READY" };
            } catch (err) {
                return { supported: true, status: "FAILED", message: `Could not reach LiveKit Egress service: ${err.message}` };
            }
        }
    };
}

export const videoProviderService = createVideoProviderService();
