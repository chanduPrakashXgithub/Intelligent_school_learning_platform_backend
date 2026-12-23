import PDFDocument from "pdfkit";
import PptxGenJS from "pptxgenjs";

const NAVY = "#14213D";
const CREAM = "#F4EDE0";
const CORAL = "#FF6B5B";
const SLATE = "#475569";

function safeFilename(raw, ext) {
    const base = String(raw || "lesson")
        .replace(/[^a-zA-Z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 60);
    return `${base || "lesson"}.${ext}`;
}

function normalizeText(val) {
    return String(val ?? "")
        .replace(/\r\n/g, "\n")
        .replace(/<[^>]*>/g, "")
        .trim();
}

export async function generateLessonPdfBuffer({ lesson, sections = [], sources = [] }) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({
            size: "A4",
            margin: 50,
            info: {
                Title: String(lesson.title || "Lesson"),
                Author: String(lesson.teacherName || "School Learning Platform"),
                Subject: `${lesson.className || ""} ${lesson.subjectName || ""}`.trim()
            }
        });

        const chunks = [];
        doc.on("data", (chunk) => chunks.push(chunk));
        doc.on("end", () => resolve({
            buffer: Buffer.concat(chunks),
            filename: safeFilename(lesson.title, "pdf"),
            mimeType: "application/pdf"
        }));
        doc.on("error", reject);

        // Cover banner (Navy + Coral accent)
        doc.rect(0, 0, doc.page.width, 155).fill(NAVY);
        doc.rect(0, 155, doc.page.width, 6).fill(CORAL);

        doc.fillColor(CREAM).fontSize(11).font("Helvetica-Bold")
            .text(`${lesson.className || "Class"}  •  ${lesson.subjectName || "Subject"}${lesson.topicTitle ? `  •  ${lesson.topicTitle}` : ""}`, 50, 42);

        doc.fillColor("#FFFFFF").fontSize(22).font("Helvetica-Bold")
            .text(normalizeText(lesson.title), 50, 66, { width: doc.page.width - 100 });

        doc.fillColor(CREAM).fontSize(10).font("Helvetica")
            .text(
                `Teaching Style: ${String(lesson.teachingStyle || "STEP_BY_STEP").replaceAll("_", " ")}   |   Duration: ${lesson.durationMinutes || 45} min`,
                50, 126
            );

        doc.y = 185;
        doc.fillColor(NAVY);

        if (lesson.description) {
            doc.fontSize(11).font("Helvetica-Oblique").fillColor(SLATE)
                .text(normalizeText(lesson.description), { width: doc.page.width - 100 });
            doc.moveDown(1);
        }

        if (sources.length > 0) {
            doc.fontSize(10).font("Helvetica-Bold").fillColor(NAVY).text("Approved Source References");
            doc.fontSize(9).font("Helvetica").fillColor(SLATE);
            for (const src of sources) {
                doc.text(`• ${src.resourceTitle || src.title || "Source"} (v${src.currentVersion || 1})${src.sourceLocator ? ` — ${src.sourceLocator}` : ""}`);
            }
            doc.moveDown(1.2);
        }

        if (sections.length === 0) {
            doc.fontSize(11).font("Helvetica").fillColor(SLATE).text("No lesson sections have been authored yet.");
        } else {
            sections.forEach((sec, idx) => {
                if (doc.y > doc.page.height - 160) {
                    doc.addPage();
                }

                // Section badge
                const label = `${idx + 1}. ${String(sec.sectionType || "SECTION").replaceAll("_", " ")}  •  ${sec.origin || "TEACHER_AUTHORED"}`;
                doc.fontSize(8.5).font("Helvetica-Bold").fillColor(CORAL).text(label);
                doc.fontSize(14).font("Helvetica-Bold").fillColor(NAVY).text(normalizeText(sec.title));

                doc.moveTo(50, doc.y + 3).lineTo(doc.page.width - 50, doc.y + 3).strokeColor(CREAM).lineWidth(1.5).stroke();
                doc.moveDown(0.5);

                const body = normalizeText(sec.contentText) || "(No content written yet for this section.)";
                doc.fontSize(10.5).font("Helvetica").fillColor("#1E293B")
                    .text(body, { width: doc.page.width - 100, lineGap: 3 });

                if (sec.sourceLocator) {
                    doc.moveDown(0.3);
                    doc.fontSize(8.5).font("Helvetica-Oblique").fillColor(SLATE)
                        .text(`Source Reference: ${sec.sourceLocator}`);
                }

                doc.moveDown(1.2);
            });
        }

        doc.end();
    });
}

export async function generateLessonPptxBuffer({ lesson, sections = [], sources = [] }) {
    const pptx = new PptxGenJS();
    pptx.layout = "LAYOUT_16x9";
    pptx.author = String(lesson.teacherName || "School Learning Platform");
    pptx.subject = `${lesson.className || ""} ${lesson.subjectName || ""}`.trim();
    pptx.title = String(lesson.title || "Lesson Presentation");

    // Title Slide (Navy background with Cream/Coral typography)
    const cover = pptx.addSlide();
    cover.background = { color: "14213D" };
    cover.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 10, h: 0.14, fill: { color: "FF6B5B" } });
    cover.addText(
        `${lesson.className || "Class"}  •  ${lesson.subjectName || "Subject"}${lesson.topicTitle ? `  •  ${lesson.topicTitle}` : ""}`,
        { x: 0.7, y: 1.5, w: 8.6, h: 0.4, fontSize: 13, bold: true, color: "FF6B5B" }
    );
    cover.addText(normalizeText(lesson.title), {
        x: 0.7, y: 2.0, w: 8.6, h: 1.5, fontSize: 32, bold: true, color: "FFFFFF"
    });
    if (lesson.description) {
        cover.addText(normalizeText(lesson.description).slice(0, 260), {
            x: 0.7, y: 3.6, w: 8.6, h: 0.8, fontSize: 14, color: "F4EDE0"
        });
    }
    cover.addText(
        `Teaching Style: ${String(lesson.teachingStyle || "STEP_BY_STEP").replaceAll("_", " ")}  |  Duration: ${lesson.durationMinutes || 45} min`,
        { x: 0.7, y: 4.9, w: 8.6, h: 0.35, fontSize: 11, color: "CBD5E1" }
    );

    // Optional Sources Slide
    if (sources.length > 0) {
        const srcSlide = pptx.addSlide();
        srcSlide.background = { color: "F4EDE0" };
        srcSlide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 10, h: 0.75, fill: { color: "14213D" } });
        srcSlide.addText("Approved Curriculum Source References", {
            x: 0.6, y: 0.18, w: 8.8, h: 0.4, fontSize: 20, bold: true, color: "FFFFFF"
        });
        const rows = sources.slice(0, 12).map((s) => ({
            text: `${s.resourceTitle || s.title || "Source"} (v${s.currentVersion || 1})${s.sourceLocator ? ` — ${s.sourceLocator}` : ""}`,
            options: { bullet: true, breakLine: true }
        }));
        srcSlide.addText(rows, { x: 0.7, y: 1.15, w: 8.6, h: 4.0, fontSize: 14, color: "14213D", paraSpaceAfter: 8 });
    }

    // Content Slides (one or more slides per section if long text)
    const sectionList = sections.length > 0 ? sections : [{
        sectionType: "OVERVIEW",
        title: lesson.title || "Lesson Overview",
        contentText: lesson.description || "No lesson sections authored yet.",
        origin: "TEACHER_AUTHORED"
    }];

    for (let i = 0; i < sectionList.length; i += 1) {
        const sec = sectionList[i];
        const rawText = normalizeText(sec.contentText) || "(No content written yet for this section.)";
        const paragraphs = rawText.split(/\n+/).filter(Boolean);

        // Chunk paragraphs into slides (~900 chars per slide so slides stay readable during screen share!)
        const chunks = [];
        let buf = "";
        for (const p of paragraphs) {
            if ((buf.length + p.length) > 900 && buf.length > 0) {
                chunks.push(buf.trim());
                buf = p;
            } else {
                buf = buf ? `${buf}\n${p}` : p;
            }
        }
        if (buf.trim()) chunks.push(buf.trim());
        if (chunks.length === 0) chunks.push(rawText);

        chunks.forEach((chunk, cIdx) => {
            const slide = pptx.addSlide();
            slide.background = { color: "FFFFFF" };
            slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 10, h: 0.9, fill: { color: "14213D" } });
            slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0.9, w: 10, h: 0.06, fill: { color: "FF6B5B" } });

            slide.addText(
                `${i + 1}. ${String(sec.sectionType || "SECTION").replaceAll("_", " ")}  •  ${sec.origin || "TEACHER_AUTHORED"}`,
                { x: 0.55, y: 0.14, w: 8.9, h: 0.25, fontSize: 10, bold: true, color: "FF6B5B" }
            );
            slide.addText(
                `${normalizeText(sec.title)}${chunks.length > 1 ? ` (${cIdx + 1}/${chunks.length})` : ""}`,
                { x: 0.55, y: 0.36, w: 8.9, h: 0.45, fontSize: 20, bold: true, color: "FFFFFF" }
            );

            slide.addText(chunk, {
                x: 0.65, y: 1.25, w: 8.7, h: 3.7, fontSize: 15, color: "1E293B", valign: "top", lineSpacingMultiple: 1.25
            });

            slide.addText(
                `${lesson.title || "Lesson"}${sec.sourceLocator ? `  |  Ref: ${sec.sourceLocator}` : ""}`,
                { x: 0.55, y: 5.2, w: 8.9, h: 0.3, fontSize: 9, color: "64748B" }
            );
        });
    }

    const buffer = await pptx.write({ outputType: "nodebuffer" });
    return {
        buffer: Buffer.from(buffer),
        filename: safeFilename(lesson.title, "pptx"),
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    };
}
