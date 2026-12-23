import dns from "node:dns/promises";
import net from "node:net";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 8000;

export function isPrivateOrReservedIp(ip) {
    if (!ip || typeof ip !== "string") return true;
    const lower = ip.toLowerCase();

    // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1
    if (lower.startsWith("::ffff:")) {
        return isPrivateOrReservedIp(lower.slice(7));
    }

    const version = net.isIP(lower);
    if (version === 4) {
        const parts = lower.split(".").map(Number);
        if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
        const [a, b] = parts;
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 169 && b === 254) return true; // link-local / cloud metadata
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
        if (a >= 224) return true; // multicast / reserved
        return false;
    }

    if (version === 6) {
        if (lower === "::1" || lower === "::") return true;
        if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA
        if (lower.startsWith("fe80") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) return true; // link-local
        if (lower.startsWith("ff")) return true; // multicast
        return false;
    }

    return true;
}

export async function validateSafeExternalUrl(rawUrl, lookupFn = dns.lookup) {
    let parsed;
    try {
        parsed = new URL(String(rawUrl).trim());
    } catch {
        throw Object.assign(new Error("Invalid URL format"), { code: "INVALID_URL", statusCode: 400 });
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw Object.assign(new Error("Only HTTP and HTTPS URLs are permitted"), { code: "SSRF_SCHEME_BLOCKED", statusCode: 400 });
    }
    if (parsed.username || parsed.password) {
        throw Object.assign(new Error("URLs with embedded credentials are not permitted"), { code: "SSRF_CREDENTIALS_BLOCKED", statusCode: 400 });
    }

    const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
        throw Object.assign(new Error("Internal or loopback hostnames are blocked"), { code: "SSRF_HOST_BLOCKED", statusCode: 403 });
    }

    if (net.isIP(hostname) !== 0) {
        if (isPrivateOrReservedIp(hostname)) {
            throw Object.assign(new Error("Private or reserved IP addresses are blocked"), { code: "SSRF_IP_BLOCKED", statusCode: 403 });
        }
        return parsed;
    }

    let records;
    try {
        records = await lookupFn(hostname, { all: true, verbatim: true });
    } catch {
        throw Object.assign(new Error("Unable to resolve host domain"), { code: "URL_DNS_FAILED", statusCode: 422 });
    }

    if (!records || records.length === 0) {
        throw Object.assign(new Error("Host domain returned no DNS records"), { code: "URL_DNS_FAILED", statusCode: 422 });
    }

    for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
            throw Object.assign(new Error("Target domain resolves to a private or reserved network address"), { code: "SSRF_IP_BLOCKED", statusCode: 403 });
        }
    }

    return parsed;
}

export function decodeHtmlEntities(input) {
    return String(input ?? "")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

export function extractSanitizedHtmlSections(html, fallbackTitle = "Imported Web Content") {
    const raw = String(html ?? "");
    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const pageTitle = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, "")).trim().slice(0, 200) : fallbackTitle;

    // Remove dangerous/non-content blocks completely
    const cleaned = raw
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
        .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
        .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, " ")
        .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, " ")
        .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, " ")
        .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, " ")
        .replace(/<!--[\s\S]*?-->/g, " ");

    const sections = [];
    const blockRegex = /<(h[1-4]|p|li|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let currentHeading = pageTitle;
    let currentLines = [];

    const flush = () => {
        const text = currentLines.join("\n").trim();
        if (text.length >= 20) {
            sections.push({
                sourceLocator: `Section ${sections.length + 1}`,
                heading: currentHeading.slice(0, 200),
                contentText: text.slice(0, 6000)
            });
        }
        currentLines = [];
    };

    let match;
    while ((match = blockRegex.exec(cleaned)) !== null && sections.length < 40) {
        const tag = match[1].toLowerCase();
        const text = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
        if (!text) continue;

        if (tag.startsWith("h")) {
            flush();
            currentHeading = text;
        } else {
            currentLines.push(tag === "li" ? `• ${text}` : text);
            if (currentLines.join("\n").length > 2500) {
                flush();
            }
        }
    }
    flush();

    if (sections.length === 0) {
        const plain = decodeHtmlEntities(cleaned.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
        if (plain.length > 0) {
            sections.push({
                sourceLocator: "Section 1",
                heading: pageTitle,
                contentText: plain.slice(0, 6000)
            });
        }
    }

    return { pageTitle, sections };
}

export async function fetchSafeExternalWebContent(rawUrl, { fetchImpl = fetch, lookupFn = dns.lookup } = {}) {
    let currentUrl = await validateSafeExternalUrl(rawUrl, lookupFn);
    let response = null;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
        try {
            response = await fetchImpl(currentUrl.toString(), {
                method: "GET",
                redirect: "manual",
                signal: controller.signal,
                headers: {
                    "User-Agent": "SchoolLearningPlatform-CurriculumImporter/1.0",
                    Accept: "text/html,text/plain;q=0.9"
                }
            });
        } catch (err) {
            clearTimeout(timer);
            if (err?.name === "AbortError") {
                throw Object.assign(new Error("Website fetch timed out"), { code: "URL_FETCH_TIMEOUT", statusCode: 504 });
            }
            throw Object.assign(new Error(`Unable to fetch website: ${err.message}`), { code: "URL_FETCH_FAILED", statusCode: 502 });
        }
        clearTimeout(timer);

        if (response.status >= 300 && response.status < 400) {
            const loc = response.headers.get("location");
            if (!loc) break;
            if (hop === MAX_REDIRECTS) {
                throw Object.assign(new Error("Too many redirects while fetching URL"), { code: "URL_TOO_MANY_REDIRECTS", statusCode: 422 });
            }
            const nextUrl = new URL(loc, currentUrl);
            currentUrl = await validateSafeExternalUrl(nextUrl.toString(), lookupFn);
            continue;
        }
        break;
    }

    if (!response || !response.ok) {
        throw Object.assign(new Error(`Remote server returned HTTP ${response?.status ?? "unknown"}`), { code: "URL_HTTP_ERROR", statusCode: 422 });
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (!contentType.includes("text/html") && !contentType.includes("text/plain")) {
        throw Object.assign(new Error("Only HTML and plain-text educational pages can be imported"), { code: "UNSUPPORTED_URL_CONTENT_TYPE", statusCode: 415 });
    }

    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > MAX_RESPONSE_BYTES) {
        throw Object.assign(new Error("Remote page exceeds maximum allowed size (2 MB)"), { code: "URL_RESPONSE_TOO_LARGE", statusCode: 413 });
    }

    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > MAX_RESPONSE_BYTES) {
        throw Object.assign(new Error("Remote page exceeds maximum allowed size (2 MB)"), { code: "URL_RESPONSE_TOO_LARGE", statusCode: 413 });
    }

    const rawText = buf.toString("utf8");
    const extracted = contentType.includes("text/plain")
        ? {
            pageTitle: currentUrl.hostname,
            sections: rawText.split(/\n{2,}/).filter((s) => s.trim().length > 10).slice(0, 40).map((s, i) => ({
                sourceLocator: `Paragraph ${i + 1}`,
                heading: currentUrl.hostname,
                contentText: s.trim().slice(0, 6000)
            }))
        }
        : extractSanitizedHtmlSections(rawText, currentUrl.hostname);

    return {
        sourceUrl: currentUrl.toString(),
        contentType,
        byteSize: buf.length,
        ...extracted
    };
}
