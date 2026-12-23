import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcrypt";

import app from "../../src/app.js";
import { closeDatabasePool } from "../../src/core/database/pool.js";
import { executeMutation, executeQuery } from "../../src/core/database/query.js";
import { websocketGateway } from "../../src/core/realtime/websocket-gateway.js";

export async function startTestServer({ withWebSockets = false } = {}) {
    let server;
    await new Promise((resolve) => {
        server = http.createServer(app);
        if (withWebSockets) {
            websocketGateway.attach(server);
        }
        server.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = server.address();
    return {
        server,
        port,
        baseUrl: `http://127.0.0.1:${port}`,
        wsBaseUrl: `ws://127.0.0.1:${port}`,
        async close() {
            if (withWebSockets) {
                websocketGateway.closeAll();
            }
            server.closeAllConnections?.();
            await new Promise((resolve) => server.close(resolve));
        }
    };
}

export async function requestJson(baseUrl, path, {
    method = "GET",
    token = null,
    body = undefined,
    rawBody = undefined,
    headers = {}
} = {}) {
    const reqHeaders = { ...headers };
    if (token) {
        reqHeaders.Authorization = `Bearer ${token}`;
    }
    let payload = rawBody;
    if (body !== undefined) {
        payload = JSON.stringify(body);
        if (!reqHeaders["Content-Type"]) {
            reqHeaders["Content-Type"] = "application/json";
        }
    }
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: reqHeaders,
        body: payload
    });
    const text = await res.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        json = null;
    }
    return { status: res.status, json, text, headers: res.headers };
}

export async function loginViaApi(baseUrl, { schoolCode, email, password = "TestPassword@123" }) {
    const res = await requestJson(baseUrl, "/api/v1/auth/login", {
        method: "POST",
        body: { schoolCode, email, password }
    });
    assert.equal(res.status, 200, `Login failed for ${email}: ${res.text}`);
    return res.json.data.accessToken;
}

export function createRawWsClient(wsUrl, token) {
    const url = new URL(wsUrl);
    const messages = [];
    const waiters = [];
    let socket = null;
    let buffer = Buffer.alloc(0);
    let closed = false;
    let closeInfo = null;

    function notifyWaiters() {
        for (let i = waiters.length - 1; i >= 0; i--) {
            const w = waiters[i];
            const idx = messages.findIndex(w.predicate);
            if (idx >= 0) {
                const [match] = messages.splice(idx, 1);
                waiters.splice(i, 1);
                clearTimeout(w.timer);
                w.resolve(match);
            }
        }
    }

    function sendFrame(opcode, data = Buffer.alloc(0)) {
        if (!socket || closed) return;
        const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
        const mask = crypto.randomBytes(4);
        const len = payload.length;
        let header;
        if (len < 126) {
            header = Buffer.alloc(2);
            header[0] = 0x80 | opcode;
            header[1] = 0x80 | len;
        } else if (len < 65536) {
            header = Buffer.alloc(4);
            header[0] = 0x80 | opcode;
            header[1] = 0x80 | 126;
            header.writeUInt16BE(len, 2);
        } else {
            throw new Error("Test WS client payload too large");
        }
        const masked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) {
            masked[i] = payload[i] ^ mask[i % 4];
        }
        socket.write(Buffer.concat([header, mask, masked]));
    }

    function drainFrames() {
        while (buffer.length >= 2) {
            const b0 = buffer[0];
            const b1 = buffer[1];
            const opcode = b0 & 0x0f;
            let payloadLen = b1 & 0x7f;
            let offset = 2;
            if (payloadLen === 126) {
                if (buffer.length < 4) return;
                payloadLen = buffer.readUInt16BE(2);
                offset = 4;
            } else if (payloadLen === 127) {
                if (buffer.length < 10) return;
                payloadLen = Number(buffer.readBigUInt64BE(2));
                offset = 10;
            }
            if (buffer.length < offset + payloadLen) return;
            const payload = buffer.subarray(offset, offset + payloadLen);
            buffer = buffer.subarray(offset + payloadLen);

            if (opcode === 0x8) {
                const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
                closeInfo = { code };
                closed = true;
                socket?.end();
            } else if (opcode === 0x9) {
                sendFrame(0x0a, payload);
            } else if (opcode === 0x01) {
                const txt = payload.toString("utf8");
                try {
                    messages.push(JSON.parse(txt));
                } catch {
                    messages.push({ raw: txt });
                }
                notifyWaiters();
            }
        }
    }

    return {
        async connect() {
            const key = crypto.randomBytes(16).toString("base64");
            return new Promise((resolve, reject) => {
                let upgraded = false;
                socket = net.connect(Number(url.port), url.hostname, () => {
                    const req = [
                        `GET ${url.pathname}${url.search} HTTP/1.1`,
                        `Host: ${url.host}`,
                        "Upgrade: websocket",
                        "Connection: Upgrade",
                        `Sec-WebSocket-Key: ${key}`,
                        "Sec-WebSocket-Version: 13",
                        `Authorization: Bearer ${token}`,
                        "",
                        ""
                    ].join("\r\n");
                    socket.write(req);
                });
                socket.on("error", (err) => {
                    if (!upgraded) reject(err);
                });
                socket.on("data", (chunk) => {
                    if (!upgraded) {
                        buffer = Buffer.concat([buffer, chunk]);
                        const idx = buffer.indexOf("\r\n\r\n");
                        if (idx === -1) return;
                        const headerStr = buffer.subarray(0, idx).toString("utf8");
                        buffer = buffer.subarray(idx + 4);
                        const statusLine = headerStr.split("\r\n")[0];
                        if (!statusLine.includes("101")) {
                            const statusCode = Number(statusLine.split(" ")[1] || 500);
                            socket.destroy();
                            const err = new Error(`WS upgrade failed: ${statusLine}`);
                            err.statusCode = statusCode;
                            reject(err);
                            return;
                        }
                        upgraded = true;
                        drainFrames();
                        resolve();
                    } else {
                        buffer = Buffer.concat([buffer, chunk]);
                        drainFrames();
                    }
                });
            });
        },
        sendJson(obj) {
            sendFrame(0x01, JSON.stringify(obj));
        },
        waitForEvent(predicate, timeoutMs = 4000) {
            const idx = messages.findIndex(predicate);
            if (idx >= 0) {
                return Promise.resolve(messages.splice(idx, 1)[0]);
            }
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    const pos = waiters.findIndex((w) => w.resolve === resolve);
                    if (pos >= 0) waiters.splice(pos, 1);
                    reject(new Error(`Timed out waiting for WS event after ${timeoutMs}ms; queued=${JSON.stringify(messages)}`));
                }, timeoutMs);
                waiters.push({ predicate, resolve, reject, timer });
            });
        },
        getCloseInfo() {
            return closeInfo;
        },
        async close() {
            if (!socket || closed) return;
            try {
                sendFrame(0x08);
            } catch {
                // ignore
            }
            closed = true;
            socket.destroy();
        }
    };
}

export async function cleanupSchoolsByIds(schoolIds) {
    const ids = [...new Set((schoolIds || []).filter(Boolean).map(String))];
    if (ids.length === 0) return;

    const placeholders = ids.map(() => "?").join(", ");
    const nullifyStatements = [
        `UPDATE assessments SET current_draft_version_id = NULL, current_published_version_id = NULL WHERE school_id IN (${placeholders})`,
        `UPDATE lessons SET current_draft_version_id = NULL, current_published_version_id = NULL WHERE school_id IN (${placeholders})`,
        `UPDATE content_items SET current_published_version_id = NULL WHERE school_id IN (${placeholders})`,
        `UPDATE communication_conversations SET last_message_id = NULL WHERE school_id IN (${placeholders})`,
        `UPDATE communication_messages SET reply_to_message_id = NULL WHERE school_id IN (${placeholders})`,
        `UPDATE teacher_profiles SET profile_media_asset_id = NULL WHERE school_id IN (${placeholders})`,
        `UPDATE student_profiles SET profile_media_asset_id = NULL WHERE school_id IN (${placeholders})`,
        `UPDATE course_admin_profiles SET profile_media_asset_id = NULL WHERE school_id IN (${placeholders})`,
        `UPDATE subjects SET owner_user_id = NULL WHERE school_id IN (${placeholders})`
    ];
    for (const sql of nullifyStatements) {
        await executeMutation(sql, ids);
    }

    const orderedDeleteTables = [
        "analytics_audit_logs",
        "lesson_publications",
        "teacher_lesson_sections",
        "teacher_lesson_profiles",
        "teacher_resource_notes",
        "classroom_recordings",
        "animated_video_jobs",
        "lesson_generation_jobs",
        "lesson_source_references",
        "extracted_content_chunks",
        "content_processing_jobs",
        "curriculum_source_versions",
        "curriculum_source_resources",
        "curriculum_versions",
        "class_subject_mappings",
        "course_admin_audit_logs",
        "course_admin_course_scopes",
        "course_admin_profiles",
        "announcement_acknowledgments",
        "announcements",
        "notification_deliveries",
        "notification_preferences",
        "notifications",
        "communication_audit_logs",
        "communication_message_reports",
        "communication_message_attachments",
        "communication_read_states",
        "communication_messages",
        "communication_participants",
        "communication_conversations",
        "assessment_audit_logs",
        "assessment_grades",
        "assessment_results",
        "assessment_responses",
        "assessment_attempts",
        "assessment_assignment_students",
        "assessment_assignments",
        "assessment_version_topics",
        "assessment_version_questions",
        "assessment_versions",
        "assessments",
        "assessment_question_versions",
        "assessment_questions",
        "assessment_rubric_versions",
        "assessment_rubrics",
        "classroom_session_audit_logs",
        "classroom_session_events",
        "classroom_activity_responses",
        "classroom_activity_instances",
        "classroom_questions",
        "classroom_chat_messages",
        "classroom_session_state",
        "classroom_session_participants",
        "classroom_sessions",
        "teacher_resource_favorites",
        "teacher_resource_collection_items",
        "teacher_resource_collections",
        "resource_review_requests",
        "student_lesson_progress_events",
        "student_lesson_progress",
        "lesson_block_resource_refs",
        "slide_element_media_refs",
        "lesson_block_media_refs",
        "slide_elements",
        "presentation_slides",
        "presentations",
        "lesson_blocks",
        "lesson_stages",
        "lesson_objectives",
        "lesson_version_topics",
        "lesson_edit_locks",
        "lesson_schedules",
        "lesson_versions",
        "lessons",
        "content_item_versions",
        "content_items",
        "timetable_exceptions",
        "timetable_entries",
        "calendar_events",
        "learning_objectives",
        "curriculum_topics",
        "curriculum_chapters",
        "curriculum_units",
        "student_enrollments",
        "student_profile_audit",
        "student_profiles",
        "teacher_subject_assignments",
        "teacher_assignments",
        "teacher_profile_audit",
        "teacher_profiles",
        "user_preferences",
        "idempotency_keys",
        "auth_sessions",
        "media_assets",
        "sections",
        "subjects",
        "classes",
        "academic_years",
        "users"
    ];

    for (const tbl of orderedDeleteTables) {
        await executeMutation(`DELETE FROM ${tbl} WHERE school_id IN (${placeholders})`, ids);
    }
    await executeMutation(`DELETE FROM schools WHERE id IN (${placeholders})`, ids);

    const helpersDir = path.dirname(fileURLToPath(import.meta.url));
    const privateStorageRoot = path.resolve(helpersDir, "../../storage/private");
    for (const id of ids) {
        await fs.rm(path.join(privateStorageRoot, `school_${id}`), { recursive: true, force: true }).catch(() => {});
    }
}

export async function createSchoolSandbox(tag = "mod") {
    const suffix = `${tag}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`.toUpperCase();
    const passwordHash = await bcrypt.hash("TestPassword@123", 4);

    const schoolARes = await executeMutation(
        `INSERT INTO schools (name, code, email, timezone, is_active) VALUES (?, ?, ?, 'Asia/Kolkata', 1)`,
        [`Sandbox School A ${suffix}`, `SBA-${suffix}`, `admin-${suffix}@test.example`]
    );
    const schoolId = String(schoolARes.insertId);

    const schoolBRes = await executeMutation(
        `INSERT INTO schools (name, code, email, timezone, is_active) VALUES (?, ?, ?, 'America/New_York', 1)`,
        [`Sandbox School B ${suffix}`, `SBB-${suffix}`, `adminb-${suffix}@test.example`]
    );
    const schoolBId = String(schoolBRes.insertId);

    const insertUser = async (sId, name, email, role) => {
        const res = await executeMutation(
            `INSERT INTO users (school_id, name, email, password_hash, role, is_active, token_version)
             VALUES (?, ?, ?, ?, ?, 1, 1)`,
            [String(sId), name, email, passwordHash, role]
        );
        return String(res.insertId);
    };

    const adminId = await insertUser(schoolId, `Admin ${suffix}`, `admin-${suffix}@test.example`, "SCHOOL_ADMIN");
    const teacher1Id = await insertUser(schoolId, `Teacher One ${suffix}`, `teacher1-${suffix}@test.example`, "TEACHER");
    const teacher2Id = await insertUser(schoolId, `Teacher Two ${suffix}`, `teacher2-${suffix}@test.example`, "TEACHER");
    const student1Id = await insertUser(schoolId, `Student One ${suffix}`, `student1-${suffix}@test.example`, "STUDENT");
    const student2Id = await insertUser(schoolId, `Student Two ${suffix}`, `student2-${suffix}@test.example`, "STUDENT");
    const student3Id = await insertUser(schoolId, `Student Three ${suffix}`, `student3-${suffix}@test.example`, "STUDENT");
    const contentAdminId = await insertUser(schoolId, `Content Admin ${suffix}`, `content-${suffix}@test.example`, "CONTENT_ADMIN");
    const schoolBTeacherId = await insertUser(schoolBId, `Other School Teacher ${suffix}`, `other-${suffix}@test.example`, "TEACHER");

    const ayRes = await executeMutation(
        `INSERT INTO academic_years (school_id, name, start_date, end_date, is_current)
         VALUES (?, '2026-2027', '2026-06-01', '2027-05-31', 1)`,
        [schoolId]
    );
    const academicYearId = String(ayRes.insertId);

    const clsRes = await executeMutation(
        `INSERT INTO classes (school_id, name, display_order) VALUES (?, 'Class 8', 8)`,
        [schoolId]
    );
    const classId = String(clsRes.insertId);

    const sec1Res = await executeMutation(
        `INSERT INTO sections (school_id, class_id, academic_year_id, name) VALUES (?, ?, ?, 'A')`,
        [schoolId, classId, academicYearId]
    );
    const section1Id = String(sec1Res.insertId);

    const sec2Res = await executeMutation(
        `INSERT INTO sections (school_id, class_id, academic_year_id, name) VALUES (?, ?, ?, 'B')`,
        [schoolId, classId, academicYearId]
    );
    const section2Id = String(sec2Res.insertId);

    const sub1Res = await executeMutation(
        `INSERT INTO subjects (school_id, name, code) VALUES (?, 'Mathematics', ?)`,
        [schoolId, `MATH-${suffix.slice(-6)}`]
    );
    const subject1Id = String(sub1Res.insertId);

    const sub2Res = await executeMutation(
        `INSERT INTO subjects (school_id, name, code) VALUES (?, 'Science', ?)`,
        [schoolId, `SCI-${suffix.slice(-6)}`]
    );
    const subject2Id = String(sub2Res.insertId);

    const ta1Res = await executeMutation(
        `INSERT INTO teacher_assignments (school_id, teacher_id, section_id, is_active, start_date, end_date)
         VALUES (?, ?, ?, 1, '2026-06-01', '2027-05-31')`,
        [schoolId, teacher1Id, section1Id]
    );
    const ta2Res = await executeMutation(
        `INSERT INTO teacher_assignments (school_id, teacher_id, section_id, is_active, start_date, end_date)
         VALUES (?, ?, ?, 1, '2026-06-01', '2027-05-31')`,
        [schoolId, teacher2Id, section2Id]
    );

    await executeMutation(
        `INSERT INTO teacher_subject_assignments (school_id, teacher_id, section_id, subject_id, academic_year_id, is_active, start_date, end_date)
         VALUES (?, ?, ?, ?, ?, 1, '2026-06-01', '2027-05-31')`,
        [schoolId, teacher1Id, section1Id, subject1Id, academicYearId]
    );
    await executeMutation(
        `INSERT INTO teacher_subject_assignments (school_id, teacher_id, section_id, subject_id, academic_year_id, is_active, start_date, end_date)
         VALUES (?, ?, ?, ?, ?, 1, '2026-06-01', '2027-05-31')`,
        [schoolId, teacher2Id, section2Id, subject2Id, academicYearId]
    );

    const enrollStudent = async (stuId, secId, roll, adm) => {
        await executeMutation(
            `INSERT INTO student_profiles (school_id, user_id, admission_number, gender, guardian_name, guardian_phone)
             VALUES (?, ?, ?, 'FEMALE', 'Parent Name', '9876543210')`,
            [schoolId, stuId, adm]
        );
        const enRes = await executeMutation(
            `INSERT INTO student_enrollments (school_id, student_id, section_id, academic_year_id, roll_number, status, enrolled_at)
             VALUES (?, ?, ?, ?, ?, 'ACTIVE', '2026-06-02')`,
            [schoolId, stuId, secId, academicYearId, roll]
        );
        return String(enRes.insertId);
    };

    const enrollment1Id = await enrollStudent(student1Id, section1Id, "101", `ADM1-${suffix.slice(-6)}`);
    const enrollment2Id = await enrollStudent(student2Id, section1Id, "102", `ADM2-${suffix.slice(-6)}`);
    const enrollment3Id = await enrollStudent(student3Id, section2Id, "201", `ADM3-${suffix.slice(-6)}`);

    const unitRes = await executeMutation(
        `INSERT INTO curriculum_units (school_id, subject_id, class_id, title, code, display_order, is_active)
         VALUES (?, ?, ?, 'Algebra Foundations', 'U1', 1, 1)`,
        [schoolId, subject1Id, classId]
    );
    const unitId = String(unitRes.insertId);

    const chapRes = await executeMutation(
        `INSERT INTO curriculum_chapters (school_id, unit_id, subject_id, class_id, title, display_order, is_active)
         VALUES (?, ?, ?, ?, 'Linear Equations', 1, 1)`,
        [schoolId, unitId, subject1Id, classId]
    );
    const chapterId = String(chapRes.insertId);

    const topicRes = await executeMutation(
        `INSERT INTO curriculum_topics (school_id, chapter_id, title, description, display_order, estimated_minutes, is_active)
         VALUES (?, ?, 'One-Variable Equations', 'Solve ax + b = c', 1, 40, 1)`,
        [schoolId, chapterId]
    );
    const topicId = String(topicRes.insertId);

    const objRes = await executeMutation(
        `INSERT INTO learning_objectives (school_id, topic_id, code, objective_text, bloom_level, display_order)
         VALUES (?, ?, 'LO-1', 'Solve one-step and two-step linear equations accurately', 'APPLY', 1)`,
        [schoolId, topicId]
    );
    const objectiveId = String(objRes.insertId);

    return {
        schoolId,
        schoolCode: `SBA-${suffix}`,
        schoolBId,
        schoolBCode: `SBB-${suffix}`,
        academicYearId,
        classId,
        section1Id,
        section2Id,
        subject1Id,
        subject2Id,
        teacherAssignment1Id: String(ta1Res.insertId),
        teacherAssignment2Id: String(ta2Res.insertId),
        admin: { id: adminId, email: `admin-${suffix}@test.example` },
        teacher1: { id: teacher1Id, email: `teacher1-${suffix}@test.example` },
        teacher2: { id: teacher2Id, email: `teacher2-${suffix}@test.example` },
        student1: { id: student1Id, email: `student1-${suffix}@test.example`, enrollmentId: enrollment1Id },
        student2: { id: student2Id, email: `student2-${suffix}@test.example`, enrollmentId: enrollment2Id },
        student3: { id: student3Id, email: `student3-${suffix}@test.example`, enrollmentId: enrollment3Id },
        contentAdmin: { id: contentAdminId, email: `content-${suffix}@test.example` },
        otherSchoolTeacher: { id: schoolBTeacherId, email: `other-${suffix}@test.example` },
        curriculum: { unitId, chapterId, topicId, objectiveId },
        async cleanup() {
            await cleanupSchoolsByIds([schoolId, schoolBId]);
        }
    };
}

export async function shutdownDb() {
    await closeDatabasePool();
}
