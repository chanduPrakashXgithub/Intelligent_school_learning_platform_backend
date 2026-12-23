import zlib from "node:zlib";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_ENTRY_BYTES = 10 * 1024 * 1024; // 10 MB per extracted XML entry

function estimateTokens(text) {
    const words = String(text ?? "").trim().split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.round(words * 1.3));
}

function unescapeXml(str) {
    return String(str ?? "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

/**
 * Minimal pure-Node ZIP central directory reader supporting STORE (0) & DEFLATE (8).
 * Safely bounds entry counts and decompressed byte size (zip-bomb protection).
 */
export function readZipEntries(buffer) {
    const entries = new Map();
    if (!Buffer.isBuffer(buffer) || buffer.length < 22) return entries;

    // Locate End of Central Directory (0x06054b50)
    let eocdOffset = -1;
    const minSearch = Math.max(0, buffer.length - 65558);
    for (let i = buffer.length - 22; i >= minSearch; i -= 1) {
        if (buffer.readUInt32LE(i) === 0x06054b50) {
            eocdOffset = i;
            break;
        }
    }
    if (eocdOffset < 0) return entries;

    const totalEntries = Math.min(buffer.readUInt16LE(eocdOffset + 10), MAX_ZIP_ENTRIES);
    let cdOffset = buffer.readUInt32LE(eocdOffset + 16);

    for (let i = 0; i < totalEntries; i += 1) {
        if (cdOffset + 46 > buffer.length) break;
        if (buffer.readUInt32LE(cdOffset) !== 0x02014b50) break;

        const method = buffer.readUInt16LE(cdOffset + 10);
        const compressedSize = buffer.readUInt32LE(cdOffset + 20);
        const uncompressedSize = buffer.readUInt32LE(cdOffset + 24);
        const nameLen = buffer.readUInt16LE(cdOffset + 28);
        const extraLen = buffer.readUInt16LE(cdOffset + 30);
        const commentLen = buffer.readUInt16LE(cdOffset + 32);
        const localHeaderOffset = buffer.readUInt32LE(cdOffset + 42);
        const fileName = buffer.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString("utf8");
        cdOffset += 46 + nameLen + extraLen + commentLen;

        if (uncompressedSize > MAX_ZIP_ENTRY_BYTES) continue;
        if (localHeaderOffset + 30 > buffer.length) continue;
        if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

        const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
        const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > buffer.length) continue;

        const rawSlice = buffer.subarray(dataStart, dataEnd);
        try {
            if (method === 0) {
                entries.set(fileName, Buffer.from(rawSlice));
            } else if (method === 8) {
                const inflated = zlib.inflateRawSync(rawSlice, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
                entries.set(fileName, inflated);
            }
        } catch {
            // Skip unreadable/oversized entry
        }
    }
    return entries;
}

export function extractCsvTables(buffer, sheetName = "Sheet1") {
    const text = buffer.toString("utf8").replace(/^\uFEFF/, "");
    const rows = [];
    let current = [];
    let field = "";
    let inQuotes = false;

    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        const next = text[i + 1];
        if (inQuotes) {
            if (ch === '"' && next === '"') {
                field += '"';
                i += 1;
            } else if (ch === '"') {
                inQuotes = false;
            } else {
                field += ch;
            }
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === ",") {
            current.push(field.trim());
            field = "";
        } else if (ch === "\r" && next === "\n") {
            current.push(field.trim());
            if (current.some((c) => c.length > 0)) rows.push(current);
            current = [];
            field = "";
            i += 1;
        } else if (ch === "\n" || ch === "\r") {
            current.push(field.trim());
            if (current.some((c) => c.length > 0)) rows.push(current);
            current = [];
            field = "";
        } else {
            field += ch;
        }
    }
    if (field.length > 0 || current.length > 0) {
        current.push(field.trim());
        if (current.some((c) => c.length > 0)) rows.push(current);
    }

    const headers = rows[0] ?? [];
    const dataRows = rows.slice(1, 501);
    const previewText = rows.slice(0, 50).map((r) => r.join(" | ")).join("\n");

    return {
        chunks: [{
            chunkIndex: 0,
            sourceLocator: `Sheet: ${sheetName}`,
            heading: sheetName,
            contentText: previewText || "(Empty CSV sheet)",
            structuredJson: { sheetName, headers, rows: dataRows, totalRows: rows.length - 1 },
            tokenEstimate: estimateTokens(previewText)
        }],
        metadata: { sheets: [{ name: sheetName, rowCount: Math.max(0, rows.length - 1), columnCount: headers.length }] }
    };
}

export function extractDocxContent(buffer) {
    const entries = readZipEntries(buffer);
    const docXml = entries.get("word/document.xml")?.toString("utf8");
    if (!docXml) {
        return { chunks: [], warnings: ["DOCX_XML_MISSING"] };
    }

    const paragraphs = [];
    const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
    let m;
    while ((m = pRegex.exec(docXml)) !== null) {
        const isHeading = /<w:pStyle\s+w:val="Heading/i.test(m[1]);
        const texts = [];
        const tRegex = /<w:t[^>]*>([\s\S]*?)<\/w:t>/g;
        let tm;
        while ((tm = tRegex.exec(m[1])) !== null) texts.push(unescapeXml(tm[1]));
        const line = texts.join("").trim();
        if (line) paragraphs.push({ isHeading, text: line });
    }

    const chunks = [];
    let heading = "Document Content";
    let buf = [];
    const flush = () => {
        const contentText = buf.join("\n").trim();
        if (contentText) {
            chunks.push({
                chunkIndex: chunks.length,
                sourceLocator: `Section ${chunks.length + 1}`,
                heading: heading.slice(0, 200),
                contentText,
                structuredJson: null,
                tokenEstimate: estimateTokens(contentText)
            });
        }
        buf = [];
    };

    for (const p of paragraphs) {
        if (p.isHeading) {
            flush();
            heading = p.text;
        } else {
            buf.push(p.text);
            if (buf.join("\n").length > 2200) flush();
        }
    }
    flush();

    return { chunks, metadata: { paragraphCount: paragraphs.length } };
}

export function extractPptxContent(buffer) {
    const entries = readZipEntries(buffer);
    const slideNames = [...entries.keys()]
        .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
        .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));

    const chunks = [];
    for (const name of slideNames) {
        const num = name.match(/\d+/)[0];
        const xml = entries.get(name)?.toString("utf8") || "";
        const texts = [];
        const tRegex = /<a:t[^>]*>([\s\S]*?)<\/a:t>/g;
        let m;
        while ((m = tRegex.exec(xml)) !== null) {
            const val = unescapeXml(m[1]).trim();
            if (val) texts.push(val);
        }
        if (texts.length === 0) continue;
        const contentText = texts.join("\n");
        chunks.push({
            chunkIndex: chunks.length,
            sourceLocator: `Slide ${num}`,
            heading: texts[0].slice(0, 200),
            contentText,
            structuredJson: { slideNumber: Number(num), lines: texts },
            tokenEstimate: estimateTokens(contentText)
        });
    }
    return { chunks, metadata: { slideCount: slideNames.length } };
}

export function extractXlsxContent(buffer) {
    const entries = readZipEntries(buffer);
    const sharedStrings = [];
    const ssXml = entries.get("xl/sharedStrings.xml")?.toString("utf8") || "";
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let sim;
    while ((sim = siRegex.exec(ssXml)) !== null) {
        const parts = [];
        const tRegex = /<t[^>]*>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRegex.exec(sim[1])) !== null) parts.push(unescapeXml(tm[1]));
        sharedStrings.push(parts.join(""));
    }

    const wbXml = entries.get("xl/workbook.xml")?.toString("utf8") || "";
    const sheetNames = [];
    const shRegex = /<sheet\b[^>]*name="([^"]+)"[^>]*\/?>/g;
    let shm;
    while ((shm = shRegex.exec(wbXml)) !== null) sheetNames.push(unescapeXml(shm[1]));

    const sheetKeys = [...entries.keys()]
        .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
        .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));

    const chunks = [];
    const sheetMeta = [];
    for (let idx = 0; idx < sheetKeys.length; idx += 1) {
        const sheetName = sheetNames[idx] || `Sheet${idx + 1}`;
        const xml = entries.get(sheetKeys[idx])?.toString("utf8") || "";
        const rows = [];
        const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
        let rm;
        while ((rm = rowRegex.exec(xml)) !== null && rows.length < 501) {
            const cells = [];
            const cRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
            let cm;
            while ((cm = cRegex.exec(rm[1])) !== null) {
                const attrs = cm[1];
                const body = cm[2];
                const vMatch = body.match(/<v[^>]*>([\s\S]*?)<\/v>/);
                const tMatch = body.match(/<t[^>]*>([\s\S]*?)<\/t>/);
                let val = "";
                if (/\bt="s"/.test(attrs) && vMatch) {
                    val = sharedStrings[Number(vMatch[1])] ?? "";
                } else if (vMatch) {
                    val = unescapeXml(vMatch[1]);
                } else if (tMatch) {
                    val = unescapeXml(tMatch[1]);
                }
                cells.push(val.trim());
            }
            if (cells.some((c) => c.length > 0)) rows.push(cells);
        }
        const headers = rows[0] ?? [];
        const dataRows = rows.slice(1);
        const previewText = rows.slice(0, 50).map((r) => r.join(" | ")).join("\n");
        sheetMeta.push({ name: sheetName, rowCount: dataRows.length, columnCount: headers.length });
        chunks.push({
            chunkIndex: chunks.length,
            sourceLocator: `Sheet: ${sheetName}`,
            heading: sheetName,
            contentText: previewText || "(Empty worksheet)",
            structuredJson: { sheetName, headers, rows: dataRows, totalRows: dataRows.length },
            tokenEstimate: estimateTokens(previewText)
        });
    }

    return { chunks, metadata: { sheets: sheetMeta } };
}

/**
 * Pure-Node PDF text extractor handling uncompressed & FlateDecode content streams.
 * Honest OCR boundary: if no text operators exist (e.g. scanned PDF), flags requiresOcr=true.
 */
export function extractPdfContent(buffer) {
    const raw = buffer.toString("latin1");
    const texts = [];
    const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let pageHint = 1;
    let match;

    while ((match = streamRegex.exec(raw)) !== null && texts.length < 150) {
        const streamBytes = Buffer.from(match[1], "latin1");
        let decoded = match[1];
        try {
            decoded = zlib.inflateSync(streamBytes).toString("latin1");
        } catch {
            // Leave raw if stream is not FlateDecode
        }
        const lineParts = [];
        const tjRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
        let tm;
        while ((tm = tjRegex.exec(decoded)) !== null) {
            const clean = tm[1].replace(/\\([()\\])/g, "$1").replace(/\\n/g, " ").trim();
            if (clean) lineParts.push(clean);
        }
        const tjArrRegex = /\[([\s\S]*?)\]\s*TJ/g;
        while ((tm = tjArrRegex.exec(decoded)) !== null) {
            const inner = [];
            const strRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
            let sm;
            while ((sm = strRegex.exec(tm[1])) !== null) {
                inner.push(sm[1].replace(/\\([()\\])/g, "$1"));
            }
            const joined = inner.join("").trim();
            if (joined) lineParts.push(joined);
        }
        if (lineParts.length > 0) {
            const text = lineParts.join(" ").replace(/\s+/g, " ").trim();
            if (text.length >= 4) {
                texts.push({ pageNumber: pageHint, text });
                pageHint += 1;
            }
        }
    }

    if (texts.length === 0) {
        return {
            chunks: [],
            requiresOcr: true,
            warnings: ["OCR_PROVIDER_NOT_CONFIGURED: No selectable text found in PDF. Configure an OCR provider to process scanned PDFs."],
            metadata: { pageCount: Math.max(1, (raw.match(/\/Type\s*\/Page\b/g) || []).length), requiresOcr: true }
        };
    }

    return {
        chunks: texts.map((p, idx) => ({
            chunkIndex: idx,
            sourceLocator: `Page ${p.pageNumber}`,
            heading: `Page ${p.pageNumber}`,
            contentText: p.text.slice(0, 6000),
            structuredJson: { pageNumber: p.pageNumber },
            tokenEstimate: estimateTokens(p.text)
        })),
        requiresOcr: false,
        metadata: { pageCount: texts.length, requiresOcr: false }
    };
}

export function extractPlainTextChunks(text, defaultHeading = "Content") {
    const clean = String(text ?? "").replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<[^>]+>/g, " ").replace(/\r\n/g, "\n").trim();
    if (!clean) return { chunks: [], metadata: { charCount: 0 } };

    const blocks = clean.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
    const chunks = [];
    let current = [];
    const flush = () => {
        const body = current.join("\n\n").trim();
        if (body) {
            chunks.push({
                chunkIndex: chunks.length,
                sourceLocator: `Section ${chunks.length + 1}`,
                heading: chunks.length === 0 ? defaultHeading : `${defaultHeading} (Part ${chunks.length + 1})`,
                contentText: body.slice(0, 6000),
                structuredJson: null,
                tokenEstimate: estimateTokens(body)
            });
        }
        current = [];
    };
    for (const b of blocks) {
        current.push(b);
        if (current.join("\n\n").length > 2000) flush();
    }
    flush();
    return { chunks, metadata: { charCount: clean.length, sectionCount: chunks.length } };
}

export async function probeVideoMetadataWithFfprobe(filePath) {
    try {
        const { stdout } = await execFileAsync("ffprobe", [
            "-v", "quiet",
            "-print_format", "json",
            "-show_format",
            "-show_streams",
            filePath
        ], { timeout: 10_000 });
        const info = JSON.parse(stdout || "{}");
        const videoStream = (info.streams || []).find((s) => s.codec_type === "video");
        const audioStream = (info.streams || []).find((s) => s.codec_type === "audio");
        return {
            available: true,
            durationSeconds: info.format?.duration ? Math.round(Number(info.format.duration)) : null,
            width: videoStream?.width ?? null,
            height: videoStream?.height ?? null,
            videoCodec: videoStream?.codec_name ?? null,
            audioCodec: audioStream?.codec_name ?? null,
            transcriptionStatus: "TRANSCRIPTION_PROVIDER_NOT_CONFIGURED"
        };
    } catch {
        return {
            available: false,
            transcriptionStatus: "TRANSCRIPTION_PROVIDER_NOT_CONFIGURED"
        };
    }
}
