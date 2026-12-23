
import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const envSchema = z.object({
    NODE_ENV: z.enum([
        "development",
        "production",
        "test"
    ]).default("development"),

    PORT: z.coerce.number()
        .int()
        .min(1)
        .max(65535)
        .default(5000),

    CORS_ORIGINS: z.string()
        .default("http://localhost:3000"),

    DB_HOST: z.string().min(1),

    DB_PORT: z.coerce.number()
        .int()
        .min(1)
        .max(65535)
        .default(3306),

    DB_USER: z.string().min(1),

    DB_PASSWORD: z.string(),

    DB_NAME: z.string().min(1),

    JWT_SECRET: z.string().min(32),

    JWT_EXPIRES_IN: z.string().default("15m"),

    // Live Classroom video provider configuration (optional; defaults to built-in WebRTC signaling)
    VIDEO_PROVIDER: z.enum(["auto", "webrtc_mesh", "livekit", "jitsi"]).default("auto"),
    LIVEKIT_URL: z.string().optional().default(""),
    LIVEKIT_API_KEY: z.string().optional().default(""),
    LIVEKIT_API_SECRET: z.string().optional().default(""),
    JITSI_DOMAIN: z.string().optional().default(""),
    JITSI_APP_ID: z.string().optional().default(""),
    JITSI_APP_SECRET: z.string().optional().default(""),
    WEBRTC_ICE_SERVERS_JSON: z.string().optional().default(""),
    TURN_URL: z.string().optional().default(""),
    TURN_USERNAME: z.string().optional().default(""),
    TURN_CREDENTIAL: z.string().optional().default(""),
    LIVE_RECORDING_ENABLED: z.enum(["true", "false"]).optional().default("false"),

    // Google Gemini AI configuration (backend only; never expose to frontend)
    AI_PROVIDER: z.enum(["gemini", "auto"]).optional().default("gemini"),
    GEMINI_API_KEY: z.string().optional().default(""),
    GEMINI_MODEL: z.string().optional().default(""),
    AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(5000).max(180000).optional().default(60000),
    AI_TEACHER_HOURLY_LIMIT: z.coerce.number().int().min(1).max(500).optional().default(30),
    AI_STUDENT_HOURLY_LIMIT: z.coerce.number().int().min(1).max(500).optional().default(20)
});

const result = envSchema.safeParse(process.env);

if (!result.success) {
    console.error("Environment configuration error:");

    console.error(
        result.error.flatten().fieldErrors
    );

    process.exit(1);
}

export const env = Object.freeze({
    ...result.data,

    CORS_ORIGINS: result.data.CORS_ORIGINS
        .split(",")
        .map(origin => origin.trim())
        .filter(Boolean)
});
