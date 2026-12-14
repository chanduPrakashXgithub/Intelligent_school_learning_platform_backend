import crypto from "node:crypto";
import http from "node:http";

import app from "../../app.js";
import { executeMutation, executeQuery } from "../../core/database/query.js";
import { getIsoWeekday, getSchoolDate } from "../../core/utils/date-timezone.js";

// Deterministic password hashes matching 001_pilot_school_seed.sql (Teacher@12345 / Student@12345)
const TEACHER_PASS_HASH = "$2b$12$JVACGtFEeIfMNF7MtWfD5u5XTsYEz4KnziJsIX03mYeEdMlUtMqU2";
const STUDENT_PASS_HASH = "$2b$12$pvOfOegWhFIyPqKhp.D4t.kK1tHZUIlfofq27Hldz8EAvE17XF2fG";

export const DEV_SEED_ACCOUNTS = Object.freeze({
    schoolCode: "PILOT-001",
    admin: { email: "admin@pilotschool.example", role: "SCHOOL_ADMIN" },
    teachers: [
        { email: "teacher@pilotschool.example", role: "TEACHER", scope: "Class 1 Section A (MATH, SCI, ENG, CS, PHY, ART)" },
        { email: "anita.sharma@pilotschool.example", role: "TEACHER", scope: "Class 1 Section A (SOC, EVS) & Class 2 Section A" }
    ],
    students: [
        { email: "student@pilotschool.example", role: "STUDENT", scope: "Class 1 Section A (Roll 1 - Primary Pilot Student)" },
        { email: "aarav.verma@pilotschool.example", role: "STUDENT", scope: "Class 1 Section A (Roll 2)" },
        { email: "diya.patel@pilotschool.example", role: "STUDENT", scope: "Class 1 Section A (Roll 3)" },
        { email: "kabir.nair@pilotschool.example", role: "STUDENT", scope: "Class 1 Section A (Roll 4)" },
        { email: "meera.iyer@pilotschool.example", role: "STUDENT", scope: "Class 1 Section A (Roll 5)" },
        { email: "rohan.kapoor@pilotschool.example", role: "STUDENT", scope: "Class 2 Section A (Roll 1)" }
    ]
});

function addDaysIso(isoDate, deltaDays) {
    const dt = new Date(`${isoDate}T00:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + deltaDays);
    return dt.toISOString().slice(0, 10);
}

async function startEphemeralServer() {
    let server = null;
    await new Promise((resolve, reject) => {
        server = http.createServer(app);
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const addr = server.address();
    return {
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((resolve) => server.close(resolve))
    };
}

async function apiJson(baseUrl, path, { method = "GET", token = null, body = undefined, headers = {} } = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
            ...headers
        },
        body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        json = { raw: text };
    }
    if (!res.ok) {
        throw new Error(`Seed API ${method} ${path} failed (${res.status}): ${JSON.stringify(json)}`);
    }
    return json;
}

async function loginSeedUser(baseUrl, schoolCode, email, password) {
    const res = await apiJson(baseUrl, "/api/v1/auth/login", {
        method: "POST",
        body: { schoolCode, email, password }
    });
    return res.data.accessToken;
}

async function getOrCreateUser({ schoolId, name, email, passwordHash, role }) {
    await executeMutation(
        `INSERT INTO users (school_id, name, email, password_hash, role, is_active)
         VALUES (?, ?, ?, ?, ?, TRUE)
         ON DUPLICATE KEY UPDATE
            name = VALUES(name),
            password_hash = VALUES(password_hash),
            role = VALUES(role),
            is_active = TRUE`,
        [schoolId, name, email, passwordHash, role]
    );
    const [row] = await executeQuery(
        `SELECT id, name, email, role FROM users WHERE school_id = ? AND email = ? LIMIT 1`,
        [schoolId, email]
    );
    return { id: String(row.id), name: row.name, email: row.email, role: row.role };
}

async function getOrCreateSubject(schoolId, name, code) {
    await executeMutation(
        `INSERT INTO subjects (school_id, name, code)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE name = VALUES(name)`,
        [schoolId, name, code]
    );
    const [row] = await executeQuery(
        `SELECT id, name, code FROM subjects WHERE school_id = ? AND code = ? LIMIT 1`,
        [schoolId, code]
    );
    return { id: String(row.id), name: row.name, code: row.code };
}

async function ensureCurriculumTree(schoolId, classId, subjectId, tree) {
    const topicMap = {};
    let unitOrder = 1;
    for (const unitDef of tree) {
        let [unitRow] = await executeQuery(
            `SELECT id FROM curriculum_units WHERE school_id = ? AND subject_id = ? AND class_id = ? AND title = ? LIMIT 1`,
            [schoolId, subjectId, classId, unitDef.title]
        );
        if (!unitRow) {
            const ins = await executeMutation(
                `INSERT INTO curriculum_units (school_id, subject_id, class_id, title, code, display_order, is_active)
                 VALUES (?, ?, ?, ?, ?, ?, TRUE)`,
                [schoolId, subjectId, classId, unitDef.title, unitDef.code, unitOrder]
            );
            unitRow = { id: ins.insertId };
        }
        unitOrder += 1;

        let chapOrder = 1;
        for (const chapDef of unitDef.chapters) {
            let [chapRow] = await executeQuery(
                `SELECT id FROM curriculum_chapters WHERE school_id = ? AND unit_id = ? AND subject_id = ? AND class_id = ? AND title = ? LIMIT 1`,
                [schoolId, unitRow.id, subjectId, classId, chapDef.title]
            );
            if (!chapRow) {
                const ins = await executeMutation(
                    `INSERT INTO curriculum_chapters (school_id, unit_id, subject_id, class_id, title, display_order, is_active)
                     VALUES (?, ?, ?, ?, ?, ?, TRUE)`,
                    [schoolId, unitRow.id, subjectId, classId, chapDef.title, chapOrder]
                );
                chapRow = { id: ins.insertId };
            }
            chapOrder += 1;

            let topicOrder = 1;
            for (const topicDef of chapDef.topics) {
                let [topicRow] = await executeQuery(
                    `SELECT id FROM curriculum_topics WHERE school_id = ? AND chapter_id = ? AND title = ? LIMIT 1`,
                    [schoolId, chapRow.id, topicDef.title]
                );
                if (!topicRow) {
                    const ins = await executeMutation(
                        `INSERT INTO curriculum_topics (school_id, chapter_id, title, description, display_order, estimated_minutes, is_active)
                         VALUES (?, ?, ?, ?, ?, ?, TRUE)`,
                        [schoolId, chapRow.id, topicDef.title, topicDef.description, topicOrder, topicDef.minutes ?? 45]
                    );
                    topicRow = { id: ins.insertId };
                }
                topicOrder += 1;

                const topicId = String(topicRow.id);
                topicMap[topicDef.key] = topicId;

                let objOrder = 1;
                for (const objText of topicDef.objectives) {
                    const [existingObj] = await executeQuery(
                        `SELECT id FROM learning_objectives WHERE school_id = ? AND topic_id = ? AND objective_text = ? LIMIT 1`,
                        [schoolId, topicId, objText]
                    );
                    if (!existingObj) {
                        await executeMutation(
                            `INSERT INTO learning_objectives (school_id, topic_id, code, objective_text, bloom_level, display_order)
                             VALUES (?, ?, ?, ?, ?, ?)`,
                            [schoolId, topicId, `${topicDef.key}-${objOrder}`, objText, objOrder === 1 ? "Understand" : "Apply", objOrder]
                        );
                    }
                    objOrder += 1;
                }
            }
        }
    }
    return topicMap;
}

async function ensurePublishedOrDraftLesson(baseUrl, teacherToken, { schoolId, academicYearId, classId, subjectId, topicId, title, description, durationMinutes, stages, publish }) {
    const [existing] = await executeQuery(
        `SELECT id, current_published_version_id AS publishedVersionId FROM lessons WHERE school_id = ? AND title = ? LIMIT 1`,
        [schoolId, title]
    );
    if (existing) {
        const stageRows = existing.publishedVersionId
            ? await executeQuery(
                `SELECT ls.id AS stageId, lb.id AS blockId, lb.block_type AS blockType, p.id AS presentationId
                 FROM lesson_stages ls
                 LEFT JOIN lesson_blocks lb ON lb.lesson_stage_id = ls.id AND lb.school_id = ls.school_id
                 LEFT JOIN presentations p ON p.lesson_block_id = lb.id AND p.school_id = lb.school_id
                 WHERE ls.school_id = ? AND ls.lesson_version_id = ?
                 ORDER BY ls.sort_order ASC, lb.sort_order ASC`,
                [schoolId, existing.publishedVersionId]
            )
            : [];
        return {
            lessonId: String(existing.id),
            publishedVersionId: existing.publishedVersionId ? String(existing.publishedVersionId) : null,
            firstStageId: stageRows[0]?.stageId ? String(stageRows[0].stageId) : null,
            firstBlockId: stageRows[0]?.blockId ? String(stageRows[0].blockId) : null,
            presentationId: stageRows.find((r) => r.presentationId)?.presentationId ? String(stageRows.find((r) => r.presentationId).presentationId) : null
        };
    }

    const created = await apiJson(baseUrl, "/api/v1/teacher/lessons", {
        method: "POST",
        token: teacherToken,
        body: {
            academicYearId: String(academicYearId),
            classId: String(classId),
            subjectId: String(subjectId),
            primaryTopicId: topicId ? String(topicId) : null,
            title,
            description,
            durationMinutes
        }
    });

    const lessonId = String(created.data.lessonId);
    const defaultStageId = String(created.data.draft.stages[0].id);
    let firstBlockId = null;
    let presentationId = null;

    for (let sIdx = 0; sIdx < stages.length; sIdx += 1) {
        const stDef = stages[sIdx];
        let stageId = defaultStageId;
        if (sIdx === 0) {
            await apiJson(baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages/${stageId}`, {
                method: "PATCH",
                token: teacherToken,
                body: { title: stDef.title, description: stDef.description, estimatedDurationMinutes: stDef.durationMinutes ?? 15 }
            });
        } else {
            const stRes = await apiJson(baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages`, {
                method: "POST",
                token: teacherToken,
                body: {
                    stageType: stDef.stageType || "CONCEPT",
                    title: stDef.title,
                    description: stDef.description,
                    estimatedDurationMinutes: stDef.durationMinutes ?? 15
                }
            });
            stageId = String(stRes.data.stageId);
        }

        for (const blkDef of stDef.blocks) {
            const blkRes = await apiJson(baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/stages/${stageId}/blocks`, {
                method: "POST",
                token: teacherToken,
                body: {
                    blockType: blkDef.blockType,
                    title: blkDef.title,
                    visibility: blkDef.visibility ?? "ALL",
                    durationMinutes: blkDef.durationMinutes ?? 8,
                    contentData: blkDef.contentData ?? {}
                }
            });
            if (!firstBlockId) firstBlockId = String(blkRes.data.blockId);
            if (blkRes.data.presentationId) {
                presentationId = String(blkRes.data.presentationId);
                for (const slide of blkDef.slides ?? []) {
                    await apiJson(baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/presentations/${presentationId}/slides`, {
                        method: "POST",
                        token: teacherToken,
                        body: {
                            title: slide.title,
                            layout: slide.layout || "DEFAULT",
                            speakerNotes: slide.speakerNotes ?? null,
                            isHidden: Boolean(slide.isHidden)
                        }
                    });
                }
            }
        }
    }

    let publishedVersionId = null;
    if (publish) {
        const pubRes = await apiJson(baseUrl, `/api/v1/teacher/lessons/${lessonId}/draft/publish`, {
            method: "POST",
            token: teacherToken,
            body: { changeSummary: "Initial pilot curriculum release" }
        });
        publishedVersionId = String(pubRes.data.publishedVersionId);
    }

    return { lessonId, publishedVersionId, firstStageId: defaultStageId, firstBlockId, presentationId };
}

async function ensureLessonSchedule(baseUrl, teacherToken, { schoolId, lessonId, publishedVersionId, sectionId, startsAtIso, endsAtIso }) {
    if (!publishedVersionId) return;
    const [existing] = await executeQuery(
        `SELECT id FROM lesson_schedules
         WHERE school_id = ? AND lesson_id = ? AND section_id = ? AND schedule_status <> 'CANCELLED'
         LIMIT 1`,
        [schoolId, lessonId, sectionId]
    );
    if (existing) return String(existing.id);
    const res = await apiJson(baseUrl, `/api/v1/teacher/lessons/${lessonId}/schedules`, {
        method: "POST",
        token: teacherToken,
        body: {
            lessonVersionId: String(publishedVersionId),
            sectionId: String(sectionId),
            startsAt: startsAtIso,
            endsAt: endsAtIso
        }
    });
    return String(res.data.scheduleId);
}

async function ensureResourceItem(baseUrl, teacherToken, adminToken, { schoolId, subjectId, topicId, resourceType, title, description, keywords, externalUrl, contentData, approve }) {
    const [existing] = await executeQuery(
        `SELECT id, current_published_version_id AS versionId FROM content_items WHERE school_id = ? AND title = ? LIMIT 1`,
        [schoolId, title]
    );
    if (existing) return { contentItemId: String(existing.id), versionId: String(existing.versionId) };

    const createRes = await apiJson(baseUrl, "/api/v1/teacher/my-resources", {
        method: "POST",
        token: teacherToken,
        body: {
            subjectId: String(subjectId),
            topicId: topicId ? String(topicId) : null,
            resourceType,
            title,
            description,
            keywords,
            visibility: approve ? "SCHOOL" : "PRIVATE",
            ...(externalUrl ? { externalUrl } : {}),
            contentData
        }
    });
    const contentItemId = String(createRes.data.contentItemId);
    const versionId = String(createRes.data.versionId);

    if (approve) {
        const sub = await apiJson(baseUrl, `/api/v1/teacher/resources/${contentItemId}/submit-for-review`, {
            method: "POST",
            token: teacherToken,
            body: {}
        });
        await apiJson(baseUrl, `/api/v1/admin/resource-reviews/${sub.data.reviewRequestId}/approve`, {
            method: "POST",
            token: adminToken,
            body: { feedback: "Approved for pilot term repository" }
        });
    }

    return { contentItemId, versionId };
}

async function ensureAssessmentWithAssignment(baseUrl, teacherToken, { schoolId, academicYearId, classId, sectionId, subjectId, topicId, title, description, instructions, assessmentType, durationMinutes, passingMarks, questions, assignment }) {
    const [existing] = await executeQuery(
        `SELECT a.id AS assessmentId, a.current_published_version_id AS versionId, aa.id AS assignmentId
         FROM assessments a
         INNER JOIN assessment_versions av ON av.assessment_id = a.id AND av.school_id = a.school_id
         LEFT JOIN assessment_assignments aa ON aa.assessment_id = a.id AND aa.school_id = a.school_id
         WHERE a.school_id = ? AND av.title = ?
         ORDER BY a.id ASC LIMIT 1`,
        [schoolId, title]
    );
    if (existing && existing.assignmentId) {
        const qRows = await executeQuery(
            `SELECT avq.question_version_id AS qvId, aqv.question_type AS questionType
             FROM assessment_version_questions avq
             INNER JOIN assessment_question_versions aqv ON aqv.id = avq.question_version_id AND aqv.school_id = avq.school_id
             WHERE avq.school_id = ? AND avq.assessment_version_id = ?
             ORDER BY avq.sort_order ASC`,
            [schoolId, existing.versionId]
        );
        return {
            assessmentId: String(existing.assessmentId),
            versionId: String(existing.versionId),
            assignmentId: String(existing.assignmentId),
            questionVersions: qRows.map((q) => ({ qvId: String(q.qvId), questionType: q.questionType }))
        };
    }

    const createRes = await apiJson(baseUrl, "/api/v1/teacher/assessments", {
        method: "POST",
        token: teacherToken,
        body: {
            academicYearId: String(academicYearId),
            classId: String(classId),
            subjectId: String(subjectId),
            assessmentType,
            title,
            description,
            instructions,
            durationMinutes,
            passingMarks,
            primaryTopicId: topicId ? String(topicId) : null
        }
    });
    const assessmentId = String(createRes.data.assessment.id);
    const versionId = String(createRes.data.assessment.currentDraftVersionId);
    const rev = createRes.data.version.revisionNumber;

    const saved = await apiJson(baseUrl, `/api/v1/assessments/${assessmentId}/versions/${versionId}`, {
        method: "PUT",
        token: teacherToken,
        body: {
            expectedRevision: rev,
            title,
            description,
            instructions,
            durationMinutes,
            passingMarks,
            primaryTopicId: topicId ? String(topicId) : null,
            questions: questions.map((q, idx) => ({
                sortOrder: idx + 1,
                question: {
                    topicId: topicId ? String(topicId) : null,
                    questionType: q.questionType,
                    promptData: q.promptData,
                    answerConfig: q.answerConfig ?? null,
                    evaluationConfig: q.evaluationConfig ?? null,
                    marks: q.marks,
                    negativeMarks: q.negativeMarks ?? 0
                }
            }))
        }
    });

    await apiJson(baseUrl, `/api/v1/assessments/${assessmentId}/versions/${versionId}/publish`, {
        method: "POST",
        token: teacherToken,
        body: {}
    });

    const assignRes = await apiJson(baseUrl, `/api/v1/assessments/${assessmentId}/versions/${versionId}/assignments`, {
        method: "POST",
        token: teacherToken,
        body: {
            sectionId: String(sectionId),
            availableFrom: assignment.availableFrom,
            availableUntil: assignment.availableUntil,
            assignmentStatus: assignment.assignmentStatus,
            attemptLimit: assignment.attemptLimit ?? 1,
            resultReleaseMode: assignment.resultReleaseMode ?? "MANUAL",
            includeCorrectAnswers: assignment.includeCorrectAnswers ?? true,
            includeTeacherFeedback: true
        }
    });

    return {
        assessmentId,
        versionId,
        assignmentId: String(assignRes.data.assignment.id),
        questionVersions: (saved.data.questions || []).map((q) => ({ qvId: String(q.questionVersionId), questionType: q.questionType }))
    };
}

async function ensureStudentAttemptState(baseUrl, studentToken, studentId, schoolId, assignmentId, qvs, answers, actionMode) {
    const [existing] = await executeQuery(
        `SELECT id, attempt_status AS status FROM assessment_attempts WHERE school_id = ? AND assignment_id = ? AND student_id = ? LIMIT 1`,
        [schoolId, assignmentId, studentId]
    );
    if (existing) {
        return { attemptId: String(existing.id), status: existing.status, existed: true };
    }

    const started = await apiJson(baseUrl, `/api/v1/student/assessments/${assignmentId}/attempts`, {
        method: "POST",
        token: studentToken,
        body: {}
    });
    const attemptId = String(started.data.attempt.id);

    for (let i = 0; i < answers.length; i += 1) {
        if (answers[i] === undefined || answers[i] === null) continue;
        await apiJson(baseUrl, `/api/v1/student/attempts/${attemptId}/responses`, {
            method: "PUT",
            token: studentToken,
            body: {
                questionVersionId: String(qvs[i].qvId),
                responseData: answers[i]
            }
        });
    }

    if (actionMode === "SUBMIT") {
        const sub = await apiJson(baseUrl, `/api/v1/student/attempts/${attemptId}/submit`, {
            method: "POST",
            token: studentToken,
            headers: { "Idempotency-Key": `seed-sub-${assignmentId}-${studentId}` },
            body: {}
        });
        return { attemptId, status: sub.data.attempt.attemptStatus, existed: false };
    }

    return { attemptId, status: "IN_PROGRESS", existed: false };
}

export async function seedRichDevelopmentData() {
    const [schoolRow] = await executeQuery(
        `SELECT id, timezone FROM schools WHERE code = 'PILOT-001' LIMIT 1`
    );
    if (!schoolRow) {
        throw new Error("PILOT-001 school not found; run 001_pilot_school_seed.sql first.");
    }
    const schoolId = String(schoolRow.id);
    const schoolTz = schoolRow.timezone || "Asia/Kolkata";
    const todayIso = getSchoolDate(schoolTz);
    const tomorrowIso = addDaysIso(todayIso, 1);

    const [yearRow] = await executeQuery(
        `SELECT id FROM academic_years WHERE school_id = ? AND is_current = 1 LIMIT 1`,
        [schoolId]
    );
    const academicYearId = String(yearRow.id);

    const [class1] = await executeQuery(`SELECT id FROM classes WHERE school_id = ? AND display_order = 1 LIMIT 1`, [schoolId]);
    const [class2] = await executeQuery(`SELECT id FROM classes WHERE school_id = ? AND display_order = 2 LIMIT 1`, [schoolId]);
    const class1Id = String(class1.id);
    const class2Id = String(class2.id);

    const [sec1] = await executeQuery(`SELECT id FROM sections WHERE school_id = ? AND class_id = ? AND name = 'A' LIMIT 1`, [schoolId, class1Id]);
    const [sec2] = await executeQuery(`SELECT id FROM sections WHERE school_id = ? AND class_id = ? AND name = 'A' LIMIT 1`, [schoolId, class2Id]);
    const section1Id = String(sec1.id); // Class 1 Section A (id=1)
    const section2Id = String(sec2.id); // Class 2 Section A (id=2 - KEEP teacher@pilotschool.example unassigned!)

    // 1. Expand Subjects from 5 to 8 rich subjects
    const subjects = {
        MATH: await getOrCreateSubject(schoolId, "Mathematics", "MATH"),
        SCI: await getOrCreateSubject(schoolId, "Science", "SCI"),
        ENG: await getOrCreateSubject(schoolId, "English", "ENG"),
        SOC: await getOrCreateSubject(schoolId, "Social Studies", "SOC"),
        CS: await getOrCreateSubject(schoolId, "Computer Science", "CS"),
        PHY: await getOrCreateSubject(schoolId, "Physics & Mechanics", "PHY"),
        ART: await getOrCreateSubject(schoolId, "Art & Visual Design", "ART"),
        EVS: await getOrCreateSubject(schoolId, "Environmental Studies", "EVS")
    };

    // 2. Ensure Users (1 primary admin, 2 teachers, 6 students)
    const [adminUser] = await executeQuery(
        `SELECT id, email FROM users WHERE school_id = ? AND email = 'admin@pilotschool.example' LIMIT 1`,
        [schoolId]
    );
    const [teacher1] = await executeQuery(
        `SELECT id, email FROM users WHERE school_id = ? AND email = 'teacher@pilotschool.example' LIMIT 1`,
        [schoolId]
    );
    const teacher2 = await getOrCreateUser({
        schoolId,
        name: "Dr. Anita Sharma",
        email: "anita.sharma@pilotschool.example",
        passwordHash: TEACHER_PASS_HASH,
        role: "TEACHER"
    });

    const student1 = await getOrCreateUser({
        schoolId,
        name: "Pilot Student",
        email: "student@pilotschool.example",
        passwordHash: STUDENT_PASS_HASH,
        role: "STUDENT"
    });
    const extraStudentsSpec = [
        { name: "Aarav Verma", email: "aarav.verma@pilotschool.example", adm: "ADM-2026-002", roll: "2", secId: section1Id, gender: "MALE" },
        { name: "Diya Patel", email: "diya.patel@pilotschool.example", adm: "ADM-2026-003", roll: "3", secId: section1Id, gender: "FEMALE" },
        { name: "Kabir Nair", email: "kabir.nair@pilotschool.example", adm: "ADM-2026-004", roll: "4", secId: section1Id, gender: "MALE" },
        { name: "Meera Iyer", email: "meera.iyer@pilotschool.example", adm: "ADM-2026-005", roll: "5", secId: section1Id, gender: "FEMALE" },
        { name: "Rohan Kapoor", email: "rohan.kapoor@pilotschool.example", adm: "ADM-2026-006", roll: "1", secId: section2Id, gender: "MALE" }
    ];
    const extraStudents = {};
    for (const spec of extraStudentsSpec) {
        const u = await getOrCreateUser({
            schoolId,
            name: spec.name,
            email: spec.email,
            passwordHash: STUDENT_PASS_HASH,
            role: "STUDENT"
        });
        await executeMutation(
            `INSERT INTO student_profiles (school_id, user_id, admission_number, preferred_name, gender, bio)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE preferred_name = COALESCE(preferred_name, VALUES(preferred_name)), gender = VALUES(gender)`,
            [schoolId, u.id, spec.adm, spec.name.split(" ")[0], spec.gender, `Active learner enrolled in Pilot School (${spec.adm}).`]
        );
        await executeMutation(
            `INSERT INTO student_enrollments (school_id, student_id, section_id, academic_year_id, roll_number, status)
             VALUES (?, ?, ?, ?, ?, 'ACTIVE')
             ON DUPLICATE KEY UPDATE section_id = VALUES(section_id), roll_number = VALUES(roll_number), status = 'ACTIVE'`,
            [schoolId, u.id, spec.secId, academicYearId, spec.roll]
        );
        extraStudents[spec.email] = u;
    }

    // Enrich primary pilot student profile & teacher profiles + preferences
    await executeMutation(
        `UPDATE student_profiles
         SET preferred_name = COALESCE(preferred_name, 'Pilot Student'),
             bio = COALESCE(bio, 'Curious Grade 1 scholar exploring Math, Science, and Coding.'),
             gender = COALESCE(gender, 'OTHER'),
             date_of_birth = COALESCE(date_of_birth, '2019-04-18'),
             blood_group = COALESCE(blood_group, 'O+'),
             guardian_name = COALESCE(guardian_name, 'Ramesh Nair'),
             guardian_relationship = COALESCE(guardian_relationship, 'Father'),
             guardian_phone = COALESCE(guardian_phone, '+91-9876543210'),
             guardian_email = COALESCE(guardian_email, 'guardian.pilot@example.com'),
             emergency_contact = COALESCE(emergency_contact, '+91-9876501234'),
             address = COALESCE(address, '42 Learning Avenue, Bengaluru')
         WHERE school_id = ? AND user_id = ?`,
        [schoolId, student1.id]
    );
    await executeMutation(
        `INSERT INTO teacher_profiles (school_id, user_id, professional_biography, qualifications)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE professional_biography = COALESCE(professional_biography, VALUES(professional_biography))`,
        [schoolId, teacher1.id, "Lead STEM & Foundational Studies educator focused on interactive visual pedagogy.", "M.Sc. Mathematics, B.Ed."]
    );
    await executeMutation(
        `INSERT INTO teacher_profiles (school_id, user_id, professional_biography, qualifications)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE professional_biography = COALESCE(professional_biography, VALUES(professional_biography))`,
        [schoolId, teacher2.id, "Social Sciences & Environmental Sustainability specialist.", "Ph.D. Education"]
    );

    // 3. Teacher assignments: KEEP teacher1 strictly on section1 ONLY!
    await executeMutation(
        `INSERT INTO teacher_assignments (school_id, teacher_id, section_id, is_active, start_date, end_date)
         VALUES (?, ?, ?, TRUE, '2026-06-01', '2027-05-31')
         ON DUPLICATE KEY UPDATE is_active = TRUE`,
        [schoolId, teacher1.id, section1Id]
    );
    await executeMutation(
        `INSERT INTO teacher_assignments (school_id, teacher_id, section_id, is_active, start_date, end_date)
         VALUES (?, ?, ?, TRUE, '2026-06-01', '2027-05-31')
         ON DUPLICATE KEY UPDATE is_active = TRUE`,
        [schoolId, teacher2.id, section1Id]
    );
    await executeMutation(
        `INSERT INTO teacher_assignments (school_id, teacher_id, section_id, is_active, start_date, end_date)
         VALUES (?, ?, ?, TRUE, '2026-06-01', '2027-05-31')
         ON DUPLICATE KEY UPDATE is_active = TRUE`,
        [schoolId, teacher2.id, section2Id]
    );

    for (const code of ["MATH", "SCI", "ENG", "CS", "PHY", "ART"]) {
        await executeMutation(
            `INSERT INTO teacher_subject_assignments (school_id, teacher_id, section_id, subject_id, academic_year_id, is_active, start_date, end_date)
             VALUES (?, ?, ?, ?, ?, TRUE, '2026-06-01', '2027-05-31')
             ON DUPLICATE KEY UPDATE is_active = TRUE`,
            [schoolId, teacher1.id, section1Id, subjects[code].id, academicYearId]
        );
    }
    for (const code of ["SOC", "EVS"]) {
        await executeMutation(
            `INSERT INTO teacher_subject_assignments (school_id, teacher_id, section_id, subject_id, academic_year_id, is_active, start_date, end_date)
             VALUES (?, ?, ?, ?, ?, TRUE, '2026-06-01', '2027-05-31')
             ON DUPLICATE KEY UPDATE is_active = TRUE`,
            [schoolId, teacher2.id, section1Id, subjects[code].id, academicYearId]
        );
    }

    // 4. Curriculum Hierarchy across ALL 8 subjects for Class 1
    const topicIds = {};
    const curriculumCatalog = [
        {
            code: "MATH",
            tree: [
                {
                    code: "U1", title: "Number Sense & Arithmetic",
                    chapters: [
                        {
                            title: "Fractions & Decimals",
                            topics: [
                                { key: "MATH_FRAC", title: "Equivalent Fractions", description: "Visualize halves, quarters, and comparing like denominators.", objectives: ["Identify equivalent fraction models", "Add and compare unit fractions"] },
                                { key: "MATH_DEC", title: "Decimal Place Value", description: "Convert tenths and hundredths between fractions and decimals.", objectives: ["Represent tenths on number lines"] }
                            ]
                        },
                        {
                            title: "Mental Operations & Patterns",
                            topics: [
                                { key: "MATH_PAT", title: "Number Sequences", description: "Recognize arithmetic step rules and skip counting.", objectives: ["Predict missing numbers in step patterns"] }
                            ]
                        }
                    ]
                }
            ]
        },
        {
            code: "SCI",
            tree: [
                {
                    code: "U1", title: "Living Systems & Inquiry",
                    chapters: [
                        {
                            title: "Plant Biology & Habitats",
                            topics: [
                                { key: "SCI_PHOTO", title: "Photosynthesis Basics", description: "How leaves capture sunlight, water, and carbon dioxide.", objectives: ["Explain the inputs and outputs of photosynthesis"] },
                                { key: "SCI_ECO", title: "Food Chains & Producers", description: "Trace energy flow from plants to consumers.", objectives: ["Classify producers and primary consumers"] }
                            ]
                        },
                        {
                            title: "Matter & States",
                            topics: [
                                { key: "SCI_STATES", title: "Solids, Liquids & Gases", description: "Observe particle arrangement and state transitions.", objectives: ["Identify melting, evaporation, and condensation"] }
                            ]
                        }
                    ]
                }
            ]
        },
        {
            code: "ENG",
            tree: [
                {
                    code: "U1", title: "Reading & Expression",
                    chapters: [
                        {
                            title: "Grammar Foundations",
                            topics: [
                                { key: "ENG_PARTS", title: "Nouns, Verbs & Adjectives", description: "Construct descriptive clauses using vivid modifiers.", objectives: ["Classify parts of speech in short passages"] }
                            ]
                        },
                        {
                            title: "Reading Comprehension",
                            topics: [
                                { key: "ENG_MAIN", title: "Main Idea & Inference", description: "Identify central themes and supporting evidence.", objectives: ["Summarize paragraph intent accurately"] }
                            ]
                        }
                    ]
                }
            ]
        },
        {
            code: "SOC",
            tree: [
                {
                    code: "U1", title: "Communities & Geography",
                    chapters: [
                        {
                            title: "Maps & Landforms",
                            topics: [
                                { key: "SOC_MAPS", title: "Cardinal Directions & Legends", description: "Read symbols, compass roses, and map scales.", objectives: ["Locate landmarks using compass directions"] }
                            ]
                        }
                    ]
                }
            ]
        },
        {
            code: "CS",
            tree: [
                {
                    code: "U1", title: "Computational Thinking",
                    chapters: [
                        {
                            title: "Algorithms & Logic",
                            topics: [
                                { key: "CS_ALGO", title: "Sequences & Loops", description: "Break multi-step problems into repeatable instructions.", objectives: ["Trace loop iteration counts cleanly", "Debug off-by-one step sequences"] },
                                { key: "CS_BIN", title: "Binary Representation", description: "Encode small numbers using 0 and 1 bits.", objectives: ["Convert 4-bit binary patterns to decimal"] }
                            ]
                        }
                    ]
                }
            ]
        },
        {
            code: "PHY",
            tree: [
                {
                    code: "U1", title: "Forces & Motion",
                    chapters: [
                        {
                            title: "Push, Pull & Friction",
                            topics: [
                                { key: "PHY_FORCE", title: "Balanced & Unbalanced Forces", description: "How net force alters object speed and direction.", objectives: ["Predict motion under net unbalanced force"] },
                                { key: "PHY_SIMPLE", title: "Levers & Pulleys", description: "Simple machines reducing human effort.", objectives: ["Identify fulcrum position in class-1 levers"] }
                            ]
                        }
                    ]
                }
            ]
        },
        {
            code: "ART",
            tree: [
                {
                    code: "U1", title: "Color & Composition",
                    chapters: [
                        {
                            title: "Color Theory",
                            topics: [
                                { key: "ART_COLOR", title: "Primary & Complementary Colors", description: "Contrast warm navy, coral, and cream palettes.", objectives: ["Mix secondary hues from primary pigments"] }
                            ]
                        }
                    ]
                }
            ]
        },
        {
            code: "EVS",
            tree: [
                {
                    code: "U1", title: "Earth & Sustainability",
                    chapters: [
                        {
                            title: "Water Cycle & Conservation",
                            topics: [
                                { key: "EVS_WATER", title: "Evaporation, Condensation & Rain", description: "Natural freshwater circulation and conservation habits.", objectives: ["Diagram the four stages of the water cycle"] }
                            ]
                        }
                    ]
                }
            ]
        }
    ];
    for (const cat of curriculumCatalog) {
        Object.assign(topicIds, await ensureCurriculumTree(schoolId, class1Id, subjects[cat.code].id, cat.tree));
    }

    // 5. Weekly Timetable (Mon-Sat, Periods 1-5) for Section 1 (Class 1 A) + Today's & Tomorrow's Events
    const timetablePlan = [
        // day 1..6 (Mon..Sat), 4-5 periods per day cycling all 8 subjects cleanly
        [1, 1, "MATH", teacher1.id, "09:00:00", "09:45:00", "Room 101"],
        [1, 2, "SCI", teacher1.id, "10:00:00", "10:45:00", "Science Lab A"],
        [1, 3, "ENG", teacher1.id, "11:00:00", "11:45:00", "Room 101"],
        [1, 4, "CS", teacher1.id, "13:00:00", "13:45:00", "Computer Studio"],
        [2, 1, "PHY", teacher1.id, "09:00:00", "09:45:00", "Physics Lab"],
        [2, 2, "MATH", teacher1.id, "10:00:00", "10:45:00", "Room 101"],
        [2, 3, "SOC", teacher2.id, "11:00:00", "11:45:00", "Room 104"],
        [2, 4, "ART", teacher1.id, "13:00:00", "13:45:00", "Design Studio"],
        [3, 1, "SCI", teacher1.id, "09:00:00", "09:45:00", "Science Lab A"],
        [3, 2, "ENG", teacher1.id, "10:00:00", "10:45:00", "Room 101"],
        [3, 3, "EVS", teacher2.id, "11:00:00", "11:45:00", "Eco Courtyard"],
        [3, 4, "CS", teacher1.id, "13:00:00", "13:45:00", "Computer Studio"],
        [4, 1, "MATH", teacher1.id, "09:00:00", "09:45:00", "Room 101"],
        [4, 2, "PHY", teacher1.id, "10:00:00", "10:45:00", "Physics Lab"],
        [4, 3, "SOC", teacher2.id, "11:00:00", "11:45:00", "Room 104"],
        [4, 4, "ART", teacher1.id, "13:00:00", "13:45:00", "Design Studio"],
        [5, 1, "CS", teacher1.id, "09:00:00", "09:45:00", "Computer Studio"],
        [5, 2, "SCI", teacher1.id, "10:00:00", "10:45:00", "Science Lab A"],
        [5, 3, "ENG", teacher1.id, "11:00:00", "11:45:00", "Room 101"],
        [5, 4, "EVS", teacher2.id, "13:00:00", "13:45:00", "Eco Courtyard"],
        [6, 1, "MATH", teacher1.id, "09:30:00", "10:15:00", "Room 101"],
        [6, 2, "ART", teacher1.id, "10:30:00", "11:15:00", "Design Studio"],
        // Section 2 (Class 2 A) for Teacher 2
        [getIsoWeekday(todayIso), 1, "SOC", teacher2.id, "09:00:00", "09:45:00", "Room 201"]
    ];

    let firstTodayEntryId = null;
    const todayDow = getIsoWeekday(todayIso);
    for (const [dow, period, subjCode, tId, startTime, endTime, roomName] of timetablePlan) {
        const targetSec = (subjCode === "SOC" && tId === teacher2.id && dow === todayDow && roomName === "Room 201")
            ? section2Id
            : section1Id;
        const [ex] = await executeQuery(
            `SELECT id FROM timetable_entries
             WHERE school_id = ? AND academic_year_id = ? AND section_id = ? AND day_of_week = ? AND period_number = ? LIMIT 1`,
            [schoolId, academicYearId, targetSec, dow, period]
        );
        let entryId;
        if (ex) {
            entryId = String(ex.id);
        } else {
            const ins = await executeMutation(
                `INSERT INTO timetable_entries (
                    school_id, academic_year_id, section_id, subject_id, teacher_id,
                    day_of_week, period_number, start_time, end_time, room_name, effective_from, effective_to, is_active
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-06-01', '2027-05-31', 1)`,
                [schoolId, academicYearId, targetSec, subjects[subjCode].id, tId, dow, period, startTime, endTime, roomName]
            );
            entryId = String(ins.insertId);
        }
        if (targetSec === section1Id && dow === getIsoWeekday(tomorrowIso) && period === 1 && !firstTodayEntryId) {
            firstTodayEntryId = entryId;
        }
    }

    if (firstTodayEntryId) {
        const [exTex] = await executeQuery(
            `SELECT id FROM timetable_exceptions WHERE school_id = ? AND timetable_entry_id = ? AND exception_date = ? LIMIT 1`,
            [schoolId, firstTodayEntryId, tomorrowIso]
        );
        if (!exTex) {
            await executeMutation(
                `INSERT INTO timetable_exceptions (school_id, timetable_entry_id, exception_date, exception_type, revised_room_name, reason)
                 VALUES (?, ?, ?, 'ROOM_CHANGED', 'Smart Hall B', 'Smartboard demonstration session')`,
                [schoolId, firstTodayEntryId, tomorrowIso]
            );
        }
    }

    const calEvents = [
        {
            title: "Pilot STEM Discovery Showcase",
            description: "Hands-on science & robotics demonstrations across Class 1 & Class 2.",
            eventType: "EVENT",
            startDate: addDaysIso(todayIso, 2),
            endDate: addDaysIso(todayIso, 2),
            scope: "SCHOOL_WIDE",
            classId: null,
            sectionId: null
        },
        {
            title: "Section A Mathematics Problem-Solving Circle",
            description: "Bring fraction strips and geometry kit.",
            eventType: "EVENT",
            startDate: todayIso,
            endDate: todayIso,
            scope: "SECTION",
            classId: class1Id,
            sectionId: section1Id
        },
        {
            title: "Physics Motion Assessment Window",
            description: "Scheduled formative assessment check-in.",
            eventType: "EXAM",
            startDate: addDaysIso(todayIso, 5),
            endDate: addDaysIso(todayIso, 6),
            scope: "CLASS",
            classId: class1Id,
            sectionId: null
        }
    ];
    for (const ev of calEvents) {
        const [exEv] = await executeQuery(
            `SELECT id FROM calendar_events WHERE school_id = ? AND title = ? LIMIT 1`,
            [schoolId, ev.title]
        );
        if (!exEv) {
            await executeMutation(
                `INSERT INTO calendar_events (school_id, academic_year_id, title, description, event_type, start_date, end_date, scope, class_id, section_id, is_published)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
                [schoolId, academicYearId, ev.title, ev.description, ev.eventType, ev.startDate, ev.endDate, ev.scope, ev.classId, ev.sectionId]
            );
        }
    }

    // 6. Launch Ephemeral API Server to run real service workflows (Studio, Resources, Assessments, Live Classes, Notifications, Conversations)
    const server = await startEphemeralServer();
    try {
        const adminToken = await loginSeedUser(server.baseUrl, "PILOT-001", "admin@pilotschool.example", "Admin@12345");
        const teacher1Token = await loginSeedUser(server.baseUrl, "PILOT-001", "teacher@pilotschool.example", "Teacher@12345");
        const teacher2Token = await loginSeedUser(server.baseUrl, "PILOT-001", "anita.sharma@pilotschool.example", "Teacher@12345");
        const student1Token = await loginSeedUser(server.baseUrl, "PILOT-001", "student@pilotschool.example", "Student@12345");
        const aaravToken = await loginSeedUser(server.baseUrl, "PILOT-001", "aarav.verma@pilotschool.example", "Student@12345");
        const diyaToken = await loginSeedUser(server.baseUrl, "PILOT-001", "diya.patel@pilotschool.example", "Student@12345");

        // 6A. Teaching Resources (Approved library items + Collection + Favorites)
        const resources = [
            await ensureResourceItem(server.baseUrl, teacher1Token, adminToken, {
                schoolId, subjectId: subjects.MATH.id, topicId: topicIds.MATH_FRAC,
                resourceType: "WORKSHEET", title: "Visual Fraction Strips Practice Pack",
                description: "Printable equivalent-fraction comparison exercises for Grade 1.",
                keywords: ["fractions", "worksheet", "math"], contentData: { summary: "12 guided fraction strip challenges." }, approve: true
            }),
            await ensureResourceItem(server.baseUrl, teacher1Token, adminToken, {
                schoolId, subjectId: subjects.SCI.id, topicId: topicIds.SCI_PHOTO,
                resourceType: "DIAGRAM", title: "Chloroplast & Leaf Energy Flow Diagram",
                description: "Labeled cutaway illustration of sunlight, water, and glucose conversion.",
                keywords: ["photosynthesis", "biology", "diagram"], contentData: { summary: "Step-by-step photosynthesis flowchart." }, approve: true
            }),
            await ensureResourceItem(server.baseUrl, teacher1Token, adminToken, {
                schoolId, subjectId: subjects.CS.id, topicId: topicIds.CS_ALGO,
                resourceType: "EXTERNAL_LINK", title: "Interactive Loop Visualizer Guide",
                description: "Reference sandbox illustrating loop iterations and branching.",
                keywords: ["algorithms", "loops", "cs"], externalUrl: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Loops_and_iteration",
                contentData: { note: "Safe external reference" }, approve: true
            }),
            await ensureResourceItem(server.baseUrl, teacher1Token, adminToken, {
                schoolId, subjectId: subjects.PHY.id, topicId: topicIds.PHY_FORCE,
                resourceType: "PRESENTATION", title: "Balanced vs Unbalanced Force Examples",
                description: "Classroom examples comparing push/pull vectors and friction.",
                keywords: ["physics", "forces"], contentData: { slideCount: 6 }, approve: false
            })
        ];

        const [exColl] = await executeQuery(
            `SELECT id FROM teacher_resource_collections WHERE school_id = ? AND owner_teacher_id = ? AND title = 'Term 1 Core Packet' LIMIT 1`,
            [schoolId, teacher1.id]
        );
        if (!exColl && resources[0]?.contentItemId) {
            const col = await apiJson(server.baseUrl, "/api/v1/teacher/resource-collections", {
                method: "POST",
                token: teacher1Token,
                body: { title: "Term 1 Core Packet", description: "Essential STEM practice sheets and diagrams." }
            });
            for (const r of resources.slice(0, 2)) {
                await apiJson(server.baseUrl, `/api/v1/teacher/resource-collections/${col.data.collectionId}/items`, {
                    method: "POST",
                    token: teacher1Token,
                    body: { contentItemId: r.contentItemId }
                });
            }
            await apiJson(server.baseUrl, "/api/v1/teacher/resource-favorites", {
                method: "POST",
                token: teacher1Token,
                body: { contentItemId: resources[0].contentItemId }
            });
        }

        // 6B. Teaching Studio Lessons (8 Published across all 8 subjects + 2 Drafts)
        const lessonSpecs = [
            {
                key: "MATH_1", subjectId: subjects.MATH.id, topicId: topicIds.MATH_FRAC, token: teacher1Token, publish: true,
                title: "Exploring Equivalent Fractions", durationMinutes: 40,
                description: "Visual intuition for halves, quarters, and eighths using bar models.",
                stages: [
                    {
                        stageType: "WARMUP", title: "Fraction Pizza Intuition", description: "Notice how 1/2 matches 2/4.", durationMinutes: 10,
                        blocks: [
                            { blockType: "TEXT", title: "Why Fractions Matter", visibility: "ALL", contentData: { text: "Two equal quarters cover the exact same area as one half. Let us compare numerators and denominators!", teacherNotes: "CONFIDENTIAL_TEACHER_GUIDE: Ask students to fold paper strips twice." } },
                            { blockType: "FORMULA", title: "Equivalence Rule", visibility: "ALL", contentData: { formula: "a / b = (a * k) / (b * k)", explanation: "Multiplying numerator and denominator by the same whole number preserves value." } }
                        ]
                    },
                    {
                        stageType: "PRACTICE", title: "Guided Fraction Slides & Check", description: "Interactive slide deck and quick check.", durationMinutes: 15,
                        blocks: [
                            {
                                blockType: "PRESENTATION", title: "Fraction Visual Deck", visibility: "ALL",
                                slides: [
                                    { title: "Splitting the Bar Model", layout: "TITLE_AND_BODY", speakerNotes: "Teacher note: point to shaded regions." },
                                    { title: "Comparing 2/4 and 3/6", layout: "TWO_COLUMN", speakerNotes: "Keep hidden speaker hint private." }
                                ]
                            },
                            { blockType: "TEXT", title: "Teacher Answer Key Memo", visibility: "TEACHER", contentData: { text: "Internal rubric for fraction folding activity." } }
                        ]
                    }
                ]
            },
            {
                key: "SCI_1", subjectId: subjects.SCI.id, topicId: topicIds.SCI_PHOTO, token: teacher1Token, publish: true,
                title: "How Plants Capture Sunlight", durationMinutes: 45,
                description: "Investigate chlorophyll, stomata, water uptake, and oxygen release.",
                stages: [
                    {
                        stageType: "CONCEPT", title: "Inputs & Outputs of Photosynthesis", description: "Sunlight + Water + CO2 -> Glucose + Oxygen.", durationMinutes: 20,
                        blocks: [
                            { blockType: "TEXT", title: "Inside the Green Leaf", visibility: "ALL", contentData: { text: "Leaves act like solar kitchens. Chlorophyll absorbs light energy while roots supply water through xylem vessels." } },
                            { blockType: "FORMULA", title: "Word Equation", visibility: "ALL", contentData: { formula: "6CO2 + 6H2O + Light -> C6H12O6 + 6O2" } }
                        ]
                    }
                ]
            },
            {
                key: "ENG_1", subjectId: subjects.ENG.id, topicId: topicIds.ENG_PARTS, token: teacher1Token, publish: true,
                title: "Building Vivid Sentences with Parts of Speech", durationMinutes: 35,
                description: "Transform simple sentences by pairing strong verbs and sensory adjectives.",
                stages: [
                    {
                        stageType: "CONCEPT", title: "Nouns, Action Verbs & Adjectives", description: "Spot descriptive words in stories.", durationMinutes: 15,
                        blocks: [
                            { blockType: "TEXT", title: "Sentence Upgrade Workshop", visibility: "ALL", contentData: { text: "Compare 'The bird flew' with 'The emerald hummingbird darted swiftly over the blooming garden.'" } }
                        ]
                    }
                ]
            },
            {
                key: "CS_1", subjectId: subjects.CS.id, topicId: topicIds.CS_ALGO, token: teacher1Token, publish: true,
                title: "Loops, Steps & Algorithmic Thinking", durationMinutes: 40,
                description: "Design clear step-by-step instructions and trace repeat loops accurately.",
                stages: [
                    {
                        stageType: "CONCEPT", title: "From Sequences to Repeat Loops", description: "Spot repeated instructions and compress them.", durationMinutes: 20,
                        blocks: [
                            { blockType: "TEXT", title: "Why Computers Love Loops", visibility: "ALL", contentData: { text: "Instead of writing 'step forward' 8 times, a repeat(8) loop expresses the pattern cleanly with zero repetition." } }
                        ]
                    }
                ]
            },
            {
                key: "PHY_1", subjectId: subjects.PHY.id, topicId: topicIds.PHY_FORCE, token: teacher1Token, publish: true,
                title: "Forces in Everyday Motion", durationMinutes: 45,
                description: "Explore push, pull, gravity, and surface friction through real experiments.",
                stages: [
                    {
                        stageType: "WARMUP", title: "Balanced vs Unbalanced Forces", description: "Why objects start or stop moving.", durationMinutes: 20,
                        blocks: [
                            {
                                blockType: "PRESENTATION", title: "Forces & Vectors Deck", visibility: "ALL",
                                slides: [
                                    { title: "Push, Pull & Gravity", layout: "DEFAULT" },
                                    { title: "Friction in Real Life", layout: "TWO_COLUMN" }
                                ]
                            }
                        ]
                    }
                ]
            },
            {
                key: "ART_1", subjectId: subjects.ART.id, topicId: topicIds.ART_COLOR, token: teacher1Token, publish: true,
                title: "Color Harmony: Navy, Cream & Coral", durationMinutes: 35,
                description: "Understand warm/cool contrast and visual hierarchy in design.",
                stages: [
                    {
                        stageType: "CONCEPT", title: "Primary & Complementary Contrast", description: "Using accent colors sparingly for clarity.", durationMinutes: 15,
                        blocks: [
                            { blockType: "TEXT", title: "Designing Readable Posters", visibility: "ALL", contentData: { text: "Pair calm warm neutrals with high-contrast navy typography and reserve coral accents for focal elements." } }
                        ]
                    }
                ]
            },
            {
                key: "SOC_1", subjectId: subjects.SOC.id, topicId: topicIds.SOC_MAPS, token: teacher2Token, publish: true,
                title: "Reading Maps & Compass Directions", durationMinutes: 35,
                description: "Navigate neighborhoods using map legends, scales, and North-South-East-West cues.",
                stages: [
                    {
                        stageType: "CONCEPT", title: "Compass Rose & Map Legends", description: "Decode map symbols cleanly.", durationMinutes: 15,
                        blocks: [
                            { blockType: "TEXT", title: "Finding Your Way", visibility: "ALL", contentData: { text: "Every reliable map includes a title, legend, scale bar, and compass rose showing cardinal directions." } }
                        ]
                    }
                ]
            },
            {
                key: "EVS_1", subjectId: subjects.EVS.id, topicId: topicIds.EVS_WATER, token: teacher2Token, publish: true,
                title: "The Earth Water Cycle & Conservation", durationMinutes: 35,
                description: "Follow water droplets through evaporation, condensation, precipitation, and collection.",
                stages: [
                    {
                        stageType: "CONCEPT", title: "Four Stages of the Water Cycle", description: "Trace freshwater circulation.", durationMinutes: 15,
                        blocks: [
                            { blockType: "TEXT", title: "Conserving Every Drop", visibility: "ALL", contentData: { text: "Solar heat warms ocean water into vapor, which cools into clouds and falls back as rain." } }
                        ]
                    }
                ]
            },
            {
                key: "DRAFT_MATH", subjectId: subjects.MATH.id, topicId: topicIds.MATH_DEC, token: teacher1Token, publish: false,
                title: "Draft: Decimal Number Line Lab (Unpublished)", durationMinutes: 40,
                description: "Work-in-progress lesson draft visible exclusively in Teacher Studio.",
                stages: [
                    {
                        stageType: "WARMUP", title: "Tenths Grid Draft", description: "Draft stage.", durationMinutes: 10,
                        blocks: [
                            { blockType: "TEXT", title: "Draft Notes", visibility: "ALL", contentData: { text: "Pending teacher review before publishing to students." } }
                        ]
                    }
                ]
            },
            {
                key: "DRAFT_CS", subjectId: subjects.CS.id, topicId: topicIds.CS_BIN, token: teacher1Token, publish: false,
                title: "Draft: Secret Binary Cards Workshop", durationMinutes: 40,
                description: "Unpublished CS binary card game activity.",
                stages: [
                    {
                        stageType: "CONCEPT", title: "Binary Bits Draft", description: "Draft stage.", durationMinutes: 10,
                        blocks: [
                            { blockType: "TEXT", title: "Work in progress", visibility: "ALL", contentData: { text: "Hidden from students until published." } }
                        ]
                    }
                ]
            }
        ];

        const seededLessons = {};
        for (const lSpec of lessonSpecs) {
            seededLessons[lSpec.key] = await ensurePublishedOrDraftLesson(server.baseUrl, lSpec.token, {
                schoolId,
                academicYearId,
                classId: class1Id,
                subjectId: lSpec.subjectId,
                topicId: lSpec.topicId,
                title: lSpec.title,
                description: lSpec.description,
                durationMinutes: lSpec.durationMinutes,
                stages: lSpec.stages,
                publish: lSpec.publish
            });
        }

        // Schedule 4 upcoming/today lessons cleanly (at distinct evening slots so no timetable conflict!)
        await ensureLessonSchedule(server.baseUrl, teacher1Token, {
            schoolId, lessonId: seededLessons.MATH_1.lessonId, publishedVersionId: seededLessons.MATH_1.publishedVersionId,
            sectionId: section1Id, startsAtIso: `${todayIso}T16:00:00Z`, endsAtIso: `${todayIso}T16:40:00Z`
        });
        await ensureLessonSchedule(server.baseUrl, teacher1Token, {
            schoolId, lessonId: seededLessons.SCI_1.lessonId, publishedVersionId: seededLessons.SCI_1.publishedVersionId,
            sectionId: section1Id, startsAtIso: `${tomorrowIso}T15:00:00Z`, endsAtIso: `${tomorrowIso}T15:45:00Z`
        });
        await ensureLessonSchedule(server.baseUrl, teacher1Token, {
            schoolId, lessonId: seededLessons.CS_1.lessonId, publishedVersionId: seededLessons.CS_1.publishedVersionId,
            sectionId: section1Id, startsAtIso: `${addDaysIso(todayIso, 2)}T15:00:00Z`, endsAtIso: `${addDaysIso(todayIso, 2)}T15:40:00Z`
        });
        await ensureLessonSchedule(server.baseUrl, teacher2Token, {
            schoolId, lessonId: seededLessons.SOC_1.lessonId, publishedVersionId: seededLessons.SOC_1.publishedVersionId,
            sectionId: section1Id, startsAtIso: `${addDaysIso(todayIso, 3)}T15:00:00Z`, endsAtIso: `${addDaysIso(todayIso, 3)}T15:35:00Z`
        });

        // 6C. Student Lesson Progress (2 COMPLETED, 1 IN_PROGRESS)
        for (const [key, eventType] of [["MATH_1", "COMPLETED"], ["SCI_1", "COMPLETED"], ["CS_1", "STARTED"]]) {
            const ls = seededLessons[key];
            if (ls?.publishedVersionId && ls?.firstStageId) {
                await apiJson(server.baseUrl, `/api/v1/student/learning/lessons/${ls.lessonId}/progress`, {
                    method: "POST",
                    token: student1Token,
                    body: {
                        publishedVersionId: ls.publishedVersionId,
                        stageId: ls.firstStageId,
                        eventType,
                        clientEventId: `seed-progress-${key}-${ls.publishedVersionId}`
                    }
                });
            }
        }

        // 6D. Rich Assessments covering ALL Student & Teacher workflow states
        const nowMs = Date.now();
        const pastWindow = { availableFrom: new Date(nowMs - 7 * 86_400_000).toISOString(), availableUntil: new Date(nowMs + 7 * 86_400_000).toISOString(), assignmentStatus: "ACTIVE" };
        const futureWindow = { availableFrom: new Date(nowMs + 3 * 86_400_000).toISOString(), availableUntil: new Date(nowMs + 10 * 86_400_000).toISOString(), assignmentStatus: "SCHEDULED" };

        const mathQuiz = await ensureAssessmentWithAssignment(server.baseUrl, teacher1Token, {
            schoolId, academicYearId, classId: class1Id, sectionId: section1Id, subjectId: subjects.MATH.id, topicId: topicIds.MATH_FRAC,
            title: "Mathematics Diagnostic Quiz",
            description: "Covers equivalent fractions, unit fractions, and numerical comparison.",
            instructions: "Answer all 4 questions carefully. Auto-graded upon submission.",
            assessmentType: "FORMATIVE", durationMinutes: 20, passingMarks: 8,
            questions: [
                { questionType: "MCQ", promptData: { questionText: "Which fraction is equivalent to 1/2?", options: [{ id: "a", text: "2/4" }, { id: "b", text: "2/3" }, { id: "c", text: "3/5" }] }, answerConfig: { correctOptionId: "a" }, marks: 5 },
                { questionType: "MULTI_SELECT", promptData: { questionText: "Select ALL fractions equal to 1/4:", options: [{ id: "a", text: "2/8" }, { id: "b", text: "3/12" }, { id: "c", text: "2/6" }] }, answerConfig: { correctOptionIds: ["a", "b"] }, marks: 5 },
                { questionType: "TRUE_FALSE", promptData: { questionText: "True or False: 3/4 is greater than 1/2." }, answerConfig: { correctAnswer: true }, marks: 5 },
                { questionType: "NUMERICAL", promptData: { questionText: "What numerator completes 3/5 = ?/10 ?" }, answerConfig: { expectedValue: 6, tolerance: 0 }, marks: 5 }
            ],
            assignment: { ...pastWindow, attemptLimit: 1, resultReleaseMode: "MANUAL", includeCorrectAnswers: true }
        });

        // Student 1 (Pilot Student) scored 15/20 & RELEASED; Aarav scored 20/20 & RELEASED; Diya scored 10/20 & RELEASED
        const s1Math = await ensureStudentAttemptState(server.baseUrl, student1Token, student1.id, schoolId, mathQuiz.assignmentId, mathQuiz.questionVersions, [
            { selectedOptionId: "a" }, { selectedOptionIds: ["a", "b"] }, { selectedAnswer: true }, { numericValue: 5 }
        ], "SUBMIT");
        await ensureStudentAttemptState(server.baseUrl, aaravToken, extraStudents["aarav.verma@pilotschool.example"].id, schoolId, mathQuiz.assignmentId, mathQuiz.questionVersions, [
            { selectedOptionId: "a" }, { selectedOptionIds: ["a", "b"] }, { selectedAnswer: true }, { numericValue: 6 }
        ], "SUBMIT");
        await ensureStudentAttemptState(server.baseUrl, diyaToken, extraStudents["diya.patel@pilotschool.example"].id, schoolId, mathQuiz.assignmentId, mathQuiz.questionVersions, [
            { selectedOptionId: "a" }, { selectedOptionIds: ["a"] }, { selectedAnswer: true }, { numericValue: 4 }
        ], "SUBMIT");
        if (!s1Math.existed) {
            await apiJson(server.baseUrl, `/api/v1/teacher/assessment-assignments/${mathQuiz.assignmentId}/release-results`, {
                method: "POST", token: teacher1Token, body: {}
            });
        }

        // Assessment 2: Available (NOT_STARTED for Pilot Student), Pending Manual Grading for Aarav!
        const sciCheckpoint = await ensureAssessmentWithAssignment(server.baseUrl, teacher1Token, {
            schoolId, academicYearId, classId: class1Id, sectionId: section1Id, subjectId: subjects.SCI.id, topicId: topicIds.SCI_PHOTO,
            title: "Science Lab Checkpoint",
            description: "Photosynthesis inputs, outputs, and short explanation.",
            instructions: "Complete the multiple-choice and short-answer explanation.",
            assessmentType: "PRACTICE", durationMinutes: 25, passingMarks: 5,
            questions: [
                { questionType: "MCQ", promptData: { questionText: "Which gas do plants release during photosynthesis?", options: [{ id: "a", text: "Oxygen" }, { id: "b", text: "Nitrogen" }] }, answerConfig: { correctOptionId: "a" }, marks: 5 },
                { questionType: "SHORT_ANSWER", promptData: { questionText: "Briefly describe why sunlight and chlorophyll are essential for leaves." }, answerConfig: {}, evaluationConfig: { mode: "MANUAL" }, marks: 5 }
            ],
            assignment: { ...pastWindow, attemptLimit: 2, resultReleaseMode: "MANUAL", includeCorrectAnswers: true }
        });
        await ensureStudentAttemptState(server.baseUrl, aaravToken, extraStudents["aarav.verma@pilotschool.example"].id, schoolId, sciCheckpoint.assignmentId, sciCheckpoint.questionVersions, [
            { selectedOptionId: "a" }, { text: "Chlorophyll absorbs sunlight energy to combine water and CO2 into glucose." }
        ], "SUBMIT");

        // Assessment 3: IN_PROGRESS attempt for Pilot Student (Resume Attempt ready!)
        const csSprint = await ensureAssessmentWithAssignment(server.baseUrl, teacher1Token, {
            schoolId, academicYearId, classId: class1Id, sectionId: section1Id, subjectId: subjects.CS.id, topicId: topicIds.CS_ALGO,
            title: "Computer Science Logic Sprint",
            description: "Loops, iteration counts, and step sequencing.",
            instructions: "Trace each loop carefully before submitting.",
            assessmentType: "FORMATIVE", durationMinutes: 30, passingMarks: 6,
            questions: [
                { questionType: "NUMERICAL", promptData: { questionText: "If a loop repeats 4 times and adds 3 each time starting from 0, what is the final sum?" }, answerConfig: { expectedValue: 12, tolerance: 0 }, marks: 4 },
                { questionType: "TRUE_FALSE", promptData: { questionText: "True or False: Loops help eliminate duplicate code." }, answerConfig: { correctAnswer: true }, marks: 3 },
                { questionType: "MCQ", promptData: { questionText: "Which construct runs instructions repeatedly?", options: [{ id: "a", text: "Loop" }, { id: "b", text: "Comment" }] }, answerConfig: { correctOptionId: "a" }, marks: 3 }
            ],
            assignment: { ...pastWindow, attemptLimit: 1, resultReleaseMode: "AUTO_AFTER_GRADING", includeCorrectAnswers: true }
        });
        await ensureStudentAttemptState(server.baseUrl, student1Token, student1.id, schoolId, csSprint.assignmentId, csSprint.questionVersions, [
            { numericValue: 12 }, undefined, undefined
        ], "SAVE_ONLY");

        // Assessment 4: SUBMITTED / AUTO_GRADED awaiting Teacher Release for Pilot Student!
        const engQuiz = await ensureAssessmentWithAssignment(server.baseUrl, teacher1Token, {
            schoolId, academicYearId, classId: class1Id, sectionId: section1Id, subjectId: subjects.ENG.id, topicId: topicIds.ENG_PARTS,
            title: "English Grammar & Comprehension",
            description: "Parts of speech identification and reading accuracy.",
            instructions: "Select the best grammatical classification for each question.",
            assessmentType: "SUMMATIVE", durationMinutes: 20, passingMarks: 5,
            questions: [
                { questionType: "MCQ", promptData: { questionText: "In 'The bright comet streaked past', what part of speech is 'bright'?", options: [{ id: "a", text: "Adjective" }, { id: "b", text: "Verb" }] }, answerConfig: { correctOptionId: "a" }, marks: 5 },
                { questionType: "TRUE_FALSE", promptData: { questionText: "True or False: A verb expresses an action or state of being." }, answerConfig: { correctAnswer: true }, marks: 5 }
            ],
            assignment: { ...pastWindow, attemptLimit: 1, resultReleaseMode: "MANUAL", includeCorrectAnswers: false }
        });
        await ensureStudentAttemptState(server.baseUrl, student1Token, student1.id, schoolId, engQuiz.assignmentId, engQuiz.questionVersions, [
            { selectedOptionId: "a" }, { selectedAnswer: true }
        ], "SUBMIT");

        // Assessment 5: SCHEDULED Upcoming Assessment
        await ensureAssessmentWithAssignment(server.baseUrl, teacher1Token, {
            schoolId, academicYearId, classId: class1Id, sectionId: section1Id, subjectId: subjects.PHY.id, topicId: topicIds.PHY_FORCE,
            title: "Physics Motion Midterm",
            description: "Upcoming graded evaluation on balanced forces and simple machines.",
            instructions: "Review the Physics lesson slides before the assessment window opens.",
            assessmentType: "SUMMATIVE", durationMinutes: 35, passingMarks: 5,
            questions: [
                { questionType: "MCQ", promptData: { questionText: "Which force opposes motion between two touching surfaces?", options: [{ id: "a", text: "Friction" }, { id: "b", text: "Buoyancy" }] }, answerConfig: { correctOptionId: "a" }, marks: 5 },
                { questionType: "TRUE_FALSE", promptData: { questionText: "True or False: Unbalanced forces cause acceleration." }, answerConfig: { correctAnswer: true }, marks: 5 }
            ],
            assignment: { ...futureWindow, attemptLimit: 1, resultReleaseMode: "MANUAL", includeCorrectAnswers: true }
        });

        // 6E. Live Classroom Sessions (COMPLETED, LIVE + poll + Q&A + chat, WAITING, CREATED)
        const ensureLiveSession = async ({ sessionTitle, subjectId, lesson, targetStatus }) => {
            const [ex] = await executeQuery(
                `SELECT id FROM classroom_sessions WHERE school_id = ? AND session_title = ? LIMIT 1`,
                [schoolId, sessionTitle]
            );
            if (ex) return String(ex.id);
            const created = await apiJson(server.baseUrl, "/api/v1/teacher/live-classroom/sessions", {
                method: "POST",
                token: teacher1Token,
                body: {
                    sectionId: section1Id,
                    subjectId: String(subjectId),
                    lessonId: lesson?.lessonId || null,
                    lessonVersionId: lesson?.publishedVersionId || null,
                    sessionTitle,
                    waitingRoomEnabled: targetStatus === "WAITING",
                    scheduledStartAt: targetStatus === "CREATED" ? new Date(nowMs + 86_400_000).toISOString() : new Date(nowMs + 300_000).toISOString()
                }
            });
            const sessionId = String(created.data.sessionId ?? created.data.id);

            if (targetStatus === "WAITING" || targetStatus === "LIVE" || targetStatus === "COMPLETED") {
                await apiJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/open-lobby`, {
                    method: "POST", token: teacher1Token, body: {}
                });
            }
            if (targetStatus === "LIVE" || targetStatus === "COMPLETED") {
                await apiJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/start`, {
                    method: "POST", token: teacher1Token, body: {}
                });
                const blockId = lesson?.firstBlockId || "0";
                const act = await apiJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/activities/${blockId}/start`, {
                    method: "POST",
                    token: teacher1Token,
                    body: {
                        activityType: "POLL",
                        activityConfig: {
                            question: "Quick Pulse Check: How confident do you feel on this topic?",
                            options: ["Very Confident", "Need One More Example", "Let's Practice Together"],
                            showResultsToStudents: true
                        }
                    }
                });
                const actId = String(act.data.activityId ?? act.data.id);
                await apiJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/messages`, {
                    method: "POST",
                    token: teacher1Token,
                    body: { messageType: "ANNOUNCEMENT", messageText: `Welcome to ${sessionTitle}! Feel free to post questions in Q&A.` }
                });
                await apiJson(server.baseUrl, `/api/v1/student/live-classroom/sessions/${sessionId}/join`, {
                    method: "POST", token: aaravToken, body: {}
                });
                await apiJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/activities/${actId}/responses`, {
                    method: "POST",
                    token: aaravToken,
                    body: { responsePayload: { selectedOption: "Very Confident" } }
                });
                await apiJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/questions`, {
                    method: "POST", token: aaravToken, body: { questionText: "Could we review the diagram example once more?", visibility: "CLASS" }
                });

                if (targetStatus === "COMPLETED") {
                    await apiJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/activities/${actId}/close`, {
                        method: "POST", token: teacher1Token, body: {}
                    });
                    await apiJson(server.baseUrl, `/api/v1/live-classroom/sessions/${sessionId}/end`, {
                        method: "POST", token: teacher1Token, body: { reason: "Completed planned pilot session" }
                    });
                }
            }
            return sessionId;
        };

        await ensureLiveSession({ sessionTitle: "Fractions Mastery Live Lab", subjectId: subjects.MATH.id, lesson: seededLessons.MATH_1, targetStatus: "COMPLETED" });
        await ensureLiveSession({ sessionTitle: "Forces & Motion Interactive Class", subjectId: subjects.PHY.id, lesson: seededLessons.PHY_1, targetStatus: "LIVE" });
        await ensureLiveSession({ sessionTitle: "Python Algorithms Workshop", subjectId: subjects.CS.id, lesson: seededLessons.CS_1, targetStatus: "WAITING" });
        await ensureLiveSession({ sessionTitle: "Solar System Virtual Tour", subjectId: subjects.SCI.id, lesson: seededLessons.SCI_1, targetStatus: "CREATED" });

        // 6F. Admin Announcements (SCHOOL_WIDE & SECTION)
        for (const ann of [
            {
                title: "Welcome to Pilot School Term 2026-27",
                body: "All enrolled students now have full access to My Learning modules, timetable schedules, and live interactive sessions.",
                priority: "HIGH", audienceScope: "SCHOOL_WIDE", sectionId: null, requiresAcknowledgment: true
            },
            {
                title: "Class 1 Section A Science Lab Safety Note",
                body: "Please review the chloroplast & leaf energy diagram before Friday's lab session.",
                priority: "NORMAL", audienceScope: "SECTION", sectionId: section1Id, requiresAcknowledgment: false
            }
        ]) {
            const [exAnn] = await executeQuery(
                `SELECT id FROM announcements WHERE school_id = ? AND title = ? LIMIT 1`,
                [schoolId, ann.title]
            );
            if (!exAnn) {
                await apiJson(server.baseUrl, "/api/v1/admin/announcements", {
                    method: "POST",
                    token: adminToken,
                    body: { academicYearId, ...ann }
                });
            }
        }

        // 6G. Teacher-Student Direct Thread & Class Broadcast Message
        const [exConv] = await executeQuery(
            `SELECT id FROM communication_conversations WHERE school_id = ? AND title = 'Weekly Study Check-In: Fractions & Science' LIMIT 1`,
            [schoolId]
        );
        if (!exConv) {
            await apiJson(server.baseUrl, "/api/v1/teacher/conversations", {
                method: "POST",
                token: teacher1Token,
                body: {
                    conversationType: "DIRECT",
                    recipientUserId: student1.id,
                    sectionId: section1Id,
                    title: "Weekly Study Check-In: Fractions & Science",
                    initialMessage: "Great progress on Exploring Equivalent Fractions! Let me know if you want extra practice before Friday."
                }
            });
            await apiJson(server.baseUrl, "/api/v1/teacher/class-messages", {
                method: "POST",
                token: teacher1Token,
                body: {
                    sectionId: section1Id,
                    title: "Class 1 Section A — Weekly Prep Reminder",
                    body: "Review Lesson 1 (Fractions) and join Forces & Motion Interactive Class in Live Classes."
                }
            });
        }

        // 6H. Deterministic Student & Teacher Direct Notifications (via uq_notifications_dedup)
        const notifSpecs = [
            {
                recipientId: student1.id, category: "ASSESSMENT", eventType: "SEED_QUIZ_RELEASED",
                sourceEventId: "seed-notif-s1-math-rel", title: "Results Released: Mathematics Diagnostic Quiz",
                body: "Your score for Mathematics Diagnostic Quiz has been released by Pilot Teacher.",
                actionPath: `/student/assessments/${mathQuiz.assignmentId}`
            },
            {
                recipientId: student1.id, category: "CLASSROOM", eventType: "SEED_LIVE_NOW",
                sourceEventId: "seed-notif-s1-live-phy", title: "Live Now: Forces & Motion Interactive Class",
                body: "Pilot Teacher started Forces & Motion Interactive Class. Join now from Live Classes.",
                actionPath: "/student/live-classes"
            },
            {
                recipientId: student1.id, category: "TIMETABLE", eventType: "SEED_ROOM_CHANGE",
                sourceEventId: "seed-notif-s1-tt-room", title: "Tomorrow Period 1 Moved to Smart Hall B",
                body: "Your first period tomorrow was updated to Smart Hall B for a smartboard demo.",
                actionPath: "/student/timetable"
            },
            {
                recipientId: teacher1.id, category: "ASSESSMENT", eventType: "SEED_PENDING_GRADE",
                sourceEventId: "seed-notif-t1-sci-grade", title: "Submission Ready for Review: Science Lab Checkpoint",
                body: "Aarav Verma submitted Science Lab Checkpoint short-answer response for manual grading.",
                actionPath: "/teacher/assessments"
            }
        ];
        for (const n of notifSpecs) {
            await executeMutation(
                `INSERT INTO notifications (
                    public_id, school_id, recipient_user_id, category, event_type, title, body,
                    source_type, action_path, source_event_id, is_read
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, 'SEED', ?, ?, FALSE)
                 ON DUPLICATE KEY UPDATE title = VALUES(title), body = VALUES(body), action_path = VALUES(action_path)`,
                [crypto.randomUUID(), schoolId, n.recipientId, n.category, n.eventType, n.title, n.body, n.actionPath, n.sourceEventId]
            );
        }

        void adminUser;
    } finally {
        await server.close();
    }
}
