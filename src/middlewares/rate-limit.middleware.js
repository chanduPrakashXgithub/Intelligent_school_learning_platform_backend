import { RateLimitError } from "../core/errors/rate-limit.error.js";

/**
 * Lightweight sliding-window rate limiter safe for modular monolith Express routes and tests.
 */
export function createRateLimiter({
    windowMs = 60_000,
    maxRequests = 60,
    keyPrefix = "default",
    keyGenerator = null
} = {}) {
    const buckets = new Map();

    const middleware = (req, res, next) => {
        const now = Date.now();
        const identityPart = keyGenerator
            ? keyGenerator(req)
            : (req.user?.userId ? `user:${req.user.userId}` : `ip:${req.ip || "local"}`);
        const key = `${keyPrefix}:${identityPart}`;

        const timestamps = buckets.get(key) || [];
        const cutoff = now - windowMs;
        const recent = timestamps.filter((ts) => ts > cutoff);

        if (recent.length >= maxRequests) {
            buckets.set(key, recent);
            return next(
                new RateLimitError(
                    "Rate limit exceeded for this action",
                    "RATE_LIMITED",
                    { retryAfterSeconds: Math.ceil(windowMs / 1000) }
                )
            );
        }

        recent.push(now);
        buckets.set(key, recent);

        if (buckets.size > 5000) {
            for (const [bucketKey, bucketTimes] of buckets.entries()) {
                if (bucketTimes.length === 0 || bucketTimes[bucketTimes.length - 1] <= cutoff) {
                    buckets.delete(bucketKey);
                }
            }
        }

        return next();
    };

    middleware.reset = () => buckets.clear();
    return middleware;
}
