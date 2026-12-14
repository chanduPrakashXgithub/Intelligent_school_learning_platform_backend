import crypto from "node:crypto";
import { withTransaction } from "../../core/database/transaction.js";
import { assessmentsRepository } from "./assessments.repository.js";
import {
    evaluateQuestionResponse,
    hasNonEmptyStudentResponse,
    isQuestionManualByDefault,
    round2,
    sanitizePromptForStudent,
    validateQuestionDefinition
} from "./assessments.evaluators.js";
import { buildPaginationMeta, getSchoolDate, toMysqlDatetime3 } from "../../core/utils/date-timezone.js";
import { executeIdempotent } from "../../core/utils/idempotency.js";
import { ConflictError } from "../../core/errors/conflict.error.js";
import { ForbiddenError } from "../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../core/errors/unprocessable-entity.error.js";

function computeGradeLabel(percentage, passingMarks, awardedMarks) {
    if (passingMarks !== null && passingMarks !== undefined && awardedMarks < Number(passingMarks)) {
        return "NEEDS_IMPROVEMENT";
    }
    if (percentage >= 90) return "A+";
    if (percentage >= 80) return "A";
    if (percentage >= 70) return "B";
    if (percentage >= 60) return "C";
    if (percentage >= 50) return "D";
    return "E";
}

function collectMediaIdsFromPrompt(promptData) {
    const ids = [];
    if (promptData?.mediaAssetId && /^[1-9]\d*$/.test(String(promptData.mediaAssetId))) {
        ids.push(String(promptData.mediaAssetId));
    }
    if (Array.isArray(promptData?.mediaAssetIds)) {
        for (const id of promptData.mediaAssetIds) {
            if (/^[1-9]\d*$/.test(String(id))) ids.push(String(id));
        }
    }
    return [...new Set(ids)];
}

export const createAssessmentsService = ({
    repository = assessmentsRepository
} = {}) => {
    let notificationDispatcher = null;

    const dispatchNotificationSafe = async (payload) => {
        if (!notificationDispatcher) return;
        try {
            await notificationDispatcher(payload);
        } catch {
            // Notification delivery failure must not rollback committed academic transactions
        }
    };

    const getSchoolDateNow = async (schoolId, executor = null) => {
        const tz = await repository.getSchoolTimezone(schoolId, executor);
        return { tz, schoolDate: getSchoolDate(tz) };
    };

    const assertOwnedAssessment = async (schoolId, teacherId, assessmentId, executor = null, { forUpdate = false } = {}) => {
        const assessment = await repository.findAssessmentById(schoolId, assessmentId, executor, { forUpdate });
        if (!assessment) {
            throw new NotFoundError("Assessment not found");
        }
        if (String(assessment.createdBy) !== String(teacherId)) {
            throw new ForbiddenError("You do not own this assessment", "ASSESSMENT_OWNERSHIP_REQUIRED");
        }
        return assessment;
    };

    const assertOwnedAssignment = async (schoolId, teacherId, assignmentId, executor = null, { forUpdate = false } = {}) => {
        const assignment = await repository.findAssignmentById(schoolId, assignmentId, executor, { forUpdate });
        if (!assignment) {
            throw new NotFoundError("Assessment assignment not found");
        }
        if (String(assignment.teacherId) !== String(teacherId)) {
            throw new ForbiddenError("You do not own this assessment assignment", "ASSIGNMENT_OWNERSHIP_REQUIRED");
        }
        return assignment;
    };

    const assertEditableDraft = (version) => {
        if (!version) {
            throw new NotFoundError("Assessment version not found");
        }
        if (version.versionStatus !== "DRAFT" && version.versionStatus !== "READY") {
            throw new ConflictError(
                "Published or archived assessment versions are immutable; create a new draft version to edit",
                null,
                "VERSION_IMMUTABLE"
            );
        }
    };

    const validateQuestionDependencies = async ({ schoolId, classId, subjectId, q, executor }) => {
        validateQuestionDefinition({
            questionType: q.questionType,
            promptData: q.promptData,
            answerConfig: q.answerConfig ?? null,
            evaluationConfig: q.evaluationConfig ?? null,
            marks: q.marks,
            negativeMarks: q.negativeMarks ?? 0
        });

        if (q.topicId) {
            const matched = await repository.validateTopicsInSchool(schoolId, [q.topicId], { classId, subjectId }, executor);
            if (matched.length === 0) {
                throw new UnprocessableEntityError("Invalid topicId for class and subject", "INVALID_TOPIC_SCOPE");
            }
        }
        if (q.rubricVersionId) {
            const rubric = await repository.findRubricVersionInSchool(schoolId, q.rubricVersionId, executor);
            if (!rubric) {
                throw new UnprocessableEntityError("Rubric version not found in school", "RUBRIC_NOT_FOUND");
            }
        }
        const mediaIds = collectMediaIdsFromPrompt(q.promptData);
        for (const mediaId of mediaIds) {
            const asset = await repository.findMediaAssetReadyInSchool(schoolId, mediaId, executor);
            if (!asset || asset.processingStatus === "DELETED" || asset.processingStatus === "QUARANTINED") {
                throw new UnprocessableEntityError(`Referenced media asset ${mediaId} is unavailable`, "INVALID_MEDIA_ASSET");
            }
        }
    };

    const validateRubricBreakdown = async ({ schoolId, rubricVersionId, rubricBreakdown, maxMarks, connection }) => {
        if (!rubricBreakdown || rubricBreakdown.length === 0) return;
        if (!rubricVersionId) {
            throw new UnprocessableEntityError("rubricBreakdown cannot be supplied for a question without a rubric", "RUBRIC_NOT_ATTACHED");
        }
        const rubric = await repository.findRubricVersionInSchool(schoolId, rubricVersionId, connection);
        if (!rubric) {
            throw new UnprocessableEntityError("Associated rubric version not found", "RUBRIC_NOT_FOUND");
        }
        const criteriaMap = new Map((rubric.criteriaData || []).map((c) => [String(c.criterionId), c]));
        let total = 0;
        for (const entry of rubricBreakdown) {
            const criterion = criteriaMap.get(String(entry.criterionId));
            if (!criterion) {
                throw new UnprocessableEntityError(`Unknown rubric criterion ${entry.criterionId}`, "INVALID_RUBRIC_CRITERION");
            }
            if (Number(entry.marksAwarded) < 0 || Number(entry.marksAwarded) > Number(criterion.maxMarks)) {
                throw new UnprocessableEntityError(
                    `Marks for rubric criterion ${entry.criterionId} must be between 0 and ${criterion.maxMarks}`,
                    "RUBRIC_MARKS_OUT_OF_RANGE"
                );
            }
            total += Number(entry.marksAwarded);
        }
        if (round2(total) > Number(maxMarks)) {
            throw new UnprocessableEntityError(`Total rubric marks (${round2(total)}) cannot exceed question maxMarks (${maxMarks})`, "RUBRIC_MARKS_OUT_OF_RANGE");
        }
    };

    const createQuestionAndVersion = async ({ schoolId, teacherId, subjectId, classId, q, executor }) => {
        await validateQuestionDependencies({ schoolId, classId, subjectId, q, executor });
        const questionId = await repository.insertBankQuestion(
            {
                publicId: crypto.randomUUID(),
                schoolId,
                createdBy: teacherId,
                subjectId,
                classId: classId ?? null,
                topicId: q.topicId ?? null,
                questionStatus: q.saveToBank === false ? "ARCHIVED" : "ACTIVE"
            },
            executor
        );
        const questionVersionId = await repository.insertQuestionVersion(
            {
                publicId: crypto.randomUUID(),
                schoolId,
                questionId,
                versionNumber: 1,
                questionType: q.questionType,
                topicId: q.topicId ?? null,
                rubricVersionId: q.rubricVersionId ?? null,
                promptData: q.promptData,
                answerConfig: q.answerConfig ?? null,
                evaluationConfig: q.evaluationConfig ?? null,
                marks: q.marks,
                negativeMarks: q.negativeMarks ?? 0,
                createdBy: teacherId
            },
            executor
        );
        return { questionId, questionVersionId };
    };

    const runVersionValidation = async (schoolId, version, executor = null) => {
        const questions = await repository.listVersionQuestions(schoolId, version.id, executor);
        const issues = [];

        if (!version.title || version.title.trim().length < 2) {
            issues.push({ field: "title", message: "Assessment title must be at least 2 characters" });
        }
        if (questions.length === 0) {
            issues.push({ field: "questions", message: "Assessment must contain at least one question before publishing" });
        }

        let computedTotal = 0;
        for (const q of questions) {
            computedTotal += Number(q.effectiveMarks);
            try {
                validateQuestionDefinition({
                    questionType: q.questionType,
                    promptData: q.promptData,
                    answerConfig: q.answerConfig,
                    evaluationConfig: q.evaluationConfig,
                    marks: q.effectiveMarks,
                    negativeMarks: q.negativeMarks
                });
            } catch (err) {
                issues.push({
                    field: `questions[${q.sortOrder}]`,
                    versionQuestionId: String(q.versionQuestionId),
                    message: err.message
                });
            }
        }
        computedTotal = round2(computedTotal);

        if (computedTotal <= 0) {
            issues.push({ field: "totalMarks", message: "Total assessment marks must be greater than 0" });
        }
        if (version.passingMarks !== null && Number(version.passingMarks) > computedTotal) {
            issues.push({ field: "passingMarks", message: "Passing marks cannot exceed total marks" });
        }

        return {
            valid: issues.length === 0,
            totalMarks: computedTotal,
            questionCount: questions.length,
            issues
        };
    };

    const serializeStudentAttemptDetail = async ({ schoolId, assignment, attempt, responses, versionQuestions }) => {
        const result = await repository.findResultByAttemptId(schoolId, attempt.id);
        const isReleased = Boolean(result?.isReleased);
        const showCorrect = isReleased && assignment.includeCorrectAnswers;
        const showFeedback = isReleased && assignment.includeTeacherFeedback;
        const shuffleOptions = Boolean(assignment.versionSettings?.shuffleOptions);

        const responseByQv = new Map(responses.map((r) => [String(r.questionVersionId), r]));
        const items = versionQuestions.map((vq) => {
            const resp = responseByQv.get(String(vq.questionVersionId));
            const baseItem = {
                versionQuestionId: String(vq.versionQuestionId),
                questionVersionId: String(vq.questionVersionId),
                sortOrder: vq.sortOrder,
                sectionLabel: vq.sectionLabel,
                questionType: vq.questionType,
                marks: vq.effectiveMarks,
                negativeMarks: vq.negativeMarks,
                isRequired: vq.isRequired,
                promptData: sanitizePromptForStudent(vq.questionType, vq.promptData, shuffleOptions),
                response: resp
                    ? {
                        responseId: String(resp.id),
                        responseData: resp.responseData,
                        answerStatus: resp.answerStatus,
                        responseRevision: resp.responseRevision,
                        lastSavedAt: resp.lastSavedAt
                    }
                    : null
            };
            if (isReleased && resp) {
                baseItem.response.scoreAwarded = resp.finalScore;
                if (showFeedback) {
                    baseItem.response.feedback = resp.feedback;
                }
            }
            if (showCorrect) {
                baseItem.answerConfig = vq.answerConfig;
            }
            return baseItem;
        });

        const base = {
            attempt: {
                id: String(attempt.id),
                publicId: attempt.publicId,
                assignmentId: String(attempt.assignmentId),
                attemptNumber: attempt.attemptNumber,
                attemptStatus: attempt.attemptStatus,
                startedAt: attempt.startedAt,
                deadlineAt: attempt.deadlineAt,
                submittedAt: attempt.submittedAt
            },
            assignment: {
                id: String(assignment.id),
                title: assignment.assessmentTitle,
                assessmentType: assignment.assessmentType,
                instructions: assignment.instructions,
                durationMinutes: assignment.durationMinutes,
                totalMarks: assignment.totalMarks,
                passingMarks: isReleased ? assignment.passingMarks : null,
                availableFrom: assignment.availableFrom,
                availableUntil: assignment.availableUntil,
                resultReleaseMode: assignment.resultReleaseMode
            },
            result: isReleased
                ? {
                    resultStatus: result.resultStatus,
                    isReleased: true,
                    totalMarks: result.totalMarks,
                    marksAwarded: result.marksAwarded,
                    percentage: result.percentage,
                    gradeLabel: result.gradeLabel,
                    releasedAt: result.releasedAt
                }
                : {
                    resultStatus: result ? result.resultStatus : "NOT_GRADED",
                    isReleased: false,
                    marksAwarded: null,
                    percentage: null,
                    gradeLabel: null
                },
            questions: items
        };
        return base;
    };

    const recomputeAttemptScoresInTx = async ({ schoolId, attempt, assignment, versionQuestions, graderId, releaseNow = false }, connection) => {
        const responses = await repository.listAttemptResponses(schoolId, attempt.id, connection);
        const respByQv = new Map(responses.map((r) => [String(r.questionVersionId), r]));

        let autoSum = 0;
        let manualSum = 0;
        let hasManual = false;
        let ungradedManualCount = 0;
        let totalMaxMarks = 0;

        for (const vq of versionQuestions) {
            totalMaxMarks += Number(vq.effectiveMarks);
            const resp = respByQv.get(String(vq.questionVersionId));
            const manual = isQuestionManualByDefault(vq.questionType, vq.evaluationConfig, vq.answerConfig);

            if (resp && resp.manualScore !== null) {
                manualSum += Number(resp.manualScore);
                hasManual = true;
            } else if (resp && resp.autoScore !== null) {
                autoSum += Number(resp.autoScore);
            } else if (manual) {
                hasManual = true;
                ungradedManualCount += 1;
            }
        }

        totalMaxMarks = round2(totalMaxMarks);
        autoSum = round2(autoSum);
        manualSum = round2(manualSum);

        const allGraded = ungradedManualCount === 0;
        const rawCombined = round2(autoSum + manualSum);
        const finalScore = allGraded ? Math.max(0, rawCombined) : null;
        const nextStatus = allGraded
            ? (hasManual ? "GRADED" : "AUTO_GRADED")
            : "PENDING_MANUAL_GRADING";

        await repository.updateAttemptFields(
            schoolId,
            attempt.id,
            {
                attemptStatus: nextStatus,
                autoScore: autoSum,
                manualScore: hasManual ? manualSum : null,
                finalScore
            },
            connection
        );

        const awardedForResult = finalScore !== null ? finalScore : Math.max(0, rawCombined);
        const percentage = totalMaxMarks > 0 ? round2((awardedForResult / totalMaxMarks) * 100) : 0;
        const gradeLabel = allGraded ? computeGradeLabel(percentage, assignment.passingMarks, awardedForResult) : null;

        const existingResult = await repository.findResultByAttemptId(schoolId, attempt.id, connection);
        const afterClosingAllowed =
            assignment.resultReleaseMode === "AFTER_CLOSING" &&
            (assignment.assignmentStatus === "CLOSED" || Date.now() >= new Date(assignment.availableUntil).getTime());
        const shouldAutoRelease =
            allGraded &&
            (existingResult?.isReleased ||
                assignment.resultReleaseMode === "AUTO_AFTER_GRADING" ||
                (releaseNow && afterClosingAllowed));

        const resultStatus = !allGraded
            ? (responses.some((r) => r.finalScore !== null) ? "PARTIALLY_GRADED" : "NOT_GRADED")
            : (shouldAutoRelease ? "RELEASED" : "GRADED");

        await repository.upsertResult(
            {
                schoolId,
                attemptId: attempt.id,
                totalMarks: totalMaxMarks,
                marksAwarded: awardedForResult,
                percentage,
                gradeLabel,
                resultStatus,
                isReleased: Boolean(shouldAutoRelease),
                releasedBy: shouldAutoRelease ? graderId : null,
                releasedAt: shouldAutoRelease ? toMysqlDatetime3(new Date()) : null
            },
            connection
        );

        return {
            attemptStatus: nextStatus,
            autoScore: autoSum,
            manualScore: hasManual ? manualSum : null,
            finalScore,
            totalMarks: totalMaxMarks,
            percentage,
            gradeLabel,
            resultStatus,
            isReleased: Boolean(shouldAutoRelease),
            ungradedManualCount
        };
    };

    return {
        setNotificationDispatcher(fn) {
            notificationDispatcher = fn;
        },

        // AM-01: List Assessments
        async listAssessments({ schoolId, teacherId, query }) {
            const offset = (query.page - 1) * query.limit;
            const { rows, total } = await repository.listAssessments({
                schoolId,
                teacherId,
                filters: query,
                offset,
                limit: query.limit
            });
            return {
                items: rows.map((r) => ({
                    ...r,
                    id: String(r.id),
                    academicYearId: String(r.academicYearId),
                    classId: String(r.classId),
                    subjectId: String(r.subjectId),
                    currentDraftVersionId: r.currentDraftVersionId ? String(r.currentDraftVersionId) : null,
                    currentPublishedVersionId: r.currentPublishedVersionId ? String(r.currentPublishedVersionId) : null,
                    totalMarks: Number(r.totalMarks)
                })),
                pagination: buildPaginationMeta(query.page, query.limit, total)
            };
        },

        // AM-02: Create Assessment (+ v1 DRAFT)
        async createAssessment({ schoolId, teacherId, payload, idempotencyKey = null }) {
            return withTransaction(async (connection) => {
                return executeIdempotent({
                    schoolId,
                    userId: teacherId,
                    endpointKey: "ASSESSMENT_CREATE",
                    idempotencyKey,
                    requestPayload: payload,
                    connection,
                    handler: async () => {
                        const { schoolDate } = await getSchoolDateNow(schoolId, connection);
                        const pair = await repository.findClassSubjectInSchool(schoolId, payload.classId, payload.subjectId, connection);
                        if (!pair) {
                            throw new NotFoundError("Class or subject not found in school");
                        }

                        const year = payload.academicYearId
                            ? await repository.findAcademicYearInSchool(schoolId, payload.academicYearId, connection)
                            : await repository.findActiveAcademicYear(schoolId, connection);
                        if (!year) {
                            throw new NotFoundError("Academic year not found");
                        }

                        const authorized = await repository.isTeacherAuthorizedForClassSubject(
                            schoolId,
                            teacherId,
                            payload.classId,
                            payload.subjectId,
                            schoolDate,
                            connection
                        );
                        if (!authorized) {
                            throw new ForbiddenError(
                                "You are not assigned to teach this subject in the selected class",
                                "SECTION_SUBJECT_ASSIGNMENT_REQUIRED"
                            );
                        }

                        const topicIds = [...new Set([...(payload.topicIds ?? []), ...(payload.primaryTopicId ? [payload.primaryTopicId] : [])].map(String))];
                        if (topicIds.length > 0) {
                            const matched = await repository.validateTopicsInSchool(
                                schoolId,
                                topicIds,
                                { classId: payload.classId, subjectId: payload.subjectId },
                                connection
                            );
                            if (matched.length !== topicIds.length) {
                                throw new UnprocessableEntityError("One or more curriculum topics do not match the selected class/subject", "INVALID_TOPIC_SCOPE");
                            }
                        }

                        const assessmentId = await repository.insertAssessment(
                            {
                                publicId: crypto.randomUUID(),
                                schoolId,
                                academicYearId: year.id,
                                createdBy: teacherId,
                                classId: payload.classId,
                                subjectId: payload.subjectId,
                                status: "ACTIVE"
                            },
                            connection
                        );

                        const versionId = await repository.insertAssessmentVersion(
                            {
                                publicId: crypto.randomUUID(),
                                schoolId,
                                assessmentId,
                                versionNumber: 1,
                                revisionNumber: 1,
                                versionStatus: "DRAFT",
                                assessmentType: payload.assessmentType ?? "FORMATIVE",
                                title: payload.title,
                                description: payload.description ?? null,
                                instructions: payload.instructions ?? null,
                                durationMinutes: payload.durationMinutes ?? 30,
                                totalMarks: 0,
                                passingMarks: payload.passingMarks ?? null,
                                settings: payload.settings ?? {},
                                createdBy: teacherId
                            },
                            connection
                        );

                        await repository.updateAssessmentFields(schoolId, assessmentId, { currentDraftVersionId: versionId }, connection);
                        if (topicIds.length > 0) {
                            await repository.replaceVersionTopics(schoolId, versionId, topicIds, payload.primaryTopicId ?? topicIds[0], connection);
                        }

                        await repository.insertAuditLog(
                            {
                                schoolId,
                                actorUserId: teacherId,
                                actionType: "ASSESSMENT_CREATED",
                                entityType: "ASSESSMENT",
                                entityId: assessmentId,
                                metadata: { versionId }
                            },
                            connection
                        );

                        return {
                            statusCode: 201,
                            body: {
                                assessment: await repository.findAssessmentById(schoolId, assessmentId, connection),
                                version: await repository.findVersionById(schoolId, assessmentId, versionId, connection)
                            }
                        };
                    }
                });
            });
        },

        async getAssessmentDetails({ schoolId, teacherId, assessmentId }) {
            const assessment = await assertOwnedAssessment(schoolId, teacherId, assessmentId);
            const versions = await repository.listVersionsByAssessment(schoolId, assessmentId);
            const activeVersionId = assessment.currentDraftVersionId ?? assessment.currentPublishedVersionId;
            const questions = activeVersionId ? await repository.listVersionQuestions(schoolId, activeVersionId) : [];
            const topics = activeVersionId ? await repository.listVersionTopics(schoolId, activeVersionId) : [];
            return {
                assessment,
                versions,
                activeVersionQuestions: questions,
                activeVersionTopics: topics
            };
        },

        async updateAssessment({ schoolId, teacherId, assessmentId, payload }) {
            return withTransaction(async (connection) => {
                const assessment = await assertOwnedAssessment(schoolId, teacherId, assessmentId, connection, { forUpdate: true });
                if (payload.status) {
                    await repository.updateAssessmentFields(schoolId, assessmentId, { status: payload.status }, connection);
                }

                const metaFields = ["title", "description", "instructions", "assessmentType", "durationMinutes", "passingMarks", "settings"];
                const hasMeta = metaFields.some((f) => payload[f] !== undefined);
                if (hasMeta) {
                    if (!assessment.currentDraftVersionId) {
                        throw new ConflictError("No editable draft version exists; create a new draft version first", null, "VERSION_IMMUTABLE");
                    }
                    await repository.updateDraftVersionFields(schoolId, assessment.currentDraftVersionId, payload, connection);
                    if (payload.passingMarks !== undefined) {
                        const updatedDraft = await repository.findVersionById(schoolId, assessmentId, assessment.currentDraftVersionId, connection);
                        if (updatedDraft && updatedDraft.passingMarks !== null && updatedDraft.totalMarks > 0 && updatedDraft.passingMarks > updatedDraft.totalMarks) {
                            throw new UnprocessableEntityError("passingMarks cannot exceed totalMarks", "INVALID_PASSING_MARKS");
                        }
                    }
                }

                await repository.insertAuditLog(
                    {
                        schoolId,
                        actorUserId: teacherId,
                        actionType: "ASSESSMENT_UPDATED",
                        entityType: "ASSESSMENT",
                        entityId: assessmentId,
                        metadata: { updatedFields: Object.keys(payload) }
                    },
                    connection
                );

                return {
                    assessment: await repository.findAssessmentById(schoolId, assessmentId, connection),
                    versions: await repository.listVersionsByAssessment(schoolId, assessmentId, connection)
                };
            });
        },

        async setAssessmentArchived({ schoolId, teacherId, assessmentId }) {
            return this.updateAssessment({ schoolId, teacherId, assessmentId, payload: { status: "ARCHIVED" } });
        },

        async duplicateAssessment({ schoolId, teacherId, assessmentId, payload }) {
            return withTransaction(async (connection) => {
                const source = await assertOwnedAssessment(schoolId, teacherId, assessmentId, connection);
                const sourceVersionId = payload.sourceVersionId ?? source.currentPublishedVersionId ?? source.currentDraftVersionId;
                const sourceVersion = await repository.findVersionById(schoolId, assessmentId, sourceVersionId, connection);
                if (!sourceVersion) {
                    throw new NotFoundError("Source version not found for duplication");
                }

                const newAssessmentId = await repository.insertAssessment(
                    {
                        publicId: crypto.randomUUID(),
                        schoolId,
                        academicYearId: source.academicYearId,
                        createdBy: teacherId,
                        classId: source.classId,
                        subjectId: source.subjectId,
                        status: "ACTIVE"
                    },
                    connection
                );

                const newTitle = payload.title ?? `${sourceVersion.title} (Copy)`.slice(0, 255);
                const newVersionId = await repository.insertAssessmentVersion(
                    {
                        publicId: crypto.randomUUID(),
                        schoolId,
                        assessmentId: newAssessmentId,
                        versionNumber: 1,
                        revisionNumber: 1,
                        versionStatus: "DRAFT",
                        assessmentType: sourceVersion.assessmentType,
                        title: newTitle,
                        description: sourceVersion.description,
                        instructions: sourceVersion.instructions,
                        durationMinutes: sourceVersion.durationMinutes,
                        totalMarks: sourceVersion.totalMarks,
                        passingMarks: sourceVersion.passingMarks,
                        settings: sourceVersion.settings,
                        changeSummary: `Cloned from assessment ${assessmentId} v${sourceVersion.versionNumber}`,
                        createdBy: teacherId
                    },
                    connection
                );

                await repository.updateAssessmentFields(schoolId, newAssessmentId, { currentDraftVersionId: newVersionId }, connection);

                const sourceTopics = await repository.listVersionTopics(schoolId, sourceVersion.id, connection);
                if (sourceTopics.length > 0) {
                    const primary = sourceTopics.find((t) => t.isPrimary)?.topicId ?? sourceTopics[0].topicId;
                    await repository.replaceVersionTopics(schoolId, newVersionId, sourceTopics.map((t) => t.topicId), primary, connection);
                }

                const sourceQuestions = await repository.listVersionQuestions(schoolId, sourceVersion.id, connection);
                for (const q of sourceQuestions) {
                    await repository.insertVersionQuestion(
                        {
                            schoolId,
                            assessmentVersionId: newVersionId,
                            questionVersionId: q.questionVersionId,
                            sortOrder: q.sortOrder,
                            sectionLabel: q.sectionLabel,
                            marksOverride: q.marksOverride,
                            isRequired: q.isRequired
                        },
                        connection
                    );
                }
                await repository.recomputeVersionTotalMarks(schoolId, newVersionId, connection);

                return {
                    assessment: await repository.findAssessmentById(schoolId, newAssessmentId, connection),
                    version: await repository.findVersionById(schoolId, newAssessmentId, newVersionId, connection)
                };
            });
        },

        // AM-07: Versioning
        async listVersions({ schoolId, teacherId, assessmentId }) {
            await assertOwnedAssessment(schoolId, teacherId, assessmentId);
            return repository.listVersionsByAssessment(schoolId, assessmentId);
        },

        async createDraftVersion({ schoolId, teacherId, assessmentId, payload }) {
            return withTransaction(async (connection) => {
                const assessment = await assertOwnedAssessment(schoolId, teacherId, assessmentId, connection, { forUpdate: true });
                const existingDraft = await repository.findActiveDraftVersion(schoolId, assessmentId, connection);
                if (existingDraft) {
                    throw new ConflictError(
                        "An active draft version already exists for this assessment",
                        { draftVersionId: String(existingDraft.id) },
                        "DRAFT_ALREADY_EXISTS"
                    );
                }

                const sourceVersionId = payload.sourceVersionId ?? assessment.currentPublishedVersionId;
                const sourceVersion = sourceVersionId
                    ? await repository.findVersionById(schoolId, assessmentId, sourceVersionId, connection)
                    : null;
                if (!sourceVersion) {
                    throw new NotFoundError("Source version not found to branch a new draft");
                }

                const nextNum = await repository.getNextVersionNumber(schoolId, assessmentId, connection);
                const newVersionId = await repository.insertAssessmentVersion(
                    {
                        publicId: crypto.randomUUID(),
                        schoolId,
                        assessmentId,
                        versionNumber: nextNum,
                        revisionNumber: 1,
                        versionStatus: "DRAFT",
                        assessmentType: sourceVersion.assessmentType,
                        title: sourceVersion.title,
                        description: sourceVersion.description,
                        instructions: sourceVersion.instructions,
                        durationMinutes: sourceVersion.durationMinutes,
                        totalMarks: sourceVersion.totalMarks,
                        passingMarks: sourceVersion.passingMarks,
                        settings: sourceVersion.settings,
                        changeSummary: payload.changeSummary ?? `Draft v${nextNum} from v${sourceVersion.versionNumber}`,
                        createdBy: teacherId
                    },
                    connection
                );

                await repository.updateAssessmentFields(schoolId, assessmentId, { currentDraftVersionId: newVersionId }, connection);

                const sourceTopics = await repository.listVersionTopics(schoolId, sourceVersion.id, connection);
                if (sourceTopics.length > 0) {
                    const primary = sourceTopics.find((t) => t.isPrimary)?.topicId ?? sourceTopics[0].topicId;
                    await repository.replaceVersionTopics(schoolId, newVersionId, sourceTopics.map((t) => t.topicId), primary, connection);
                }
                const sourceQuestions = await repository.listVersionQuestions(schoolId, sourceVersion.id, connection);
                for (const q of sourceQuestions) {
                    await repository.insertVersionQuestion(
                        {
                            schoolId,
                            assessmentVersionId: newVersionId,
                            questionVersionId: q.questionVersionId,
                            sortOrder: q.sortOrder,
                            sectionLabel: q.sectionLabel,
                            marksOverride: q.marksOverride,
                            isRequired: q.isRequired
                        },
                        connection
                    );
                }
                await repository.recomputeVersionTotalMarks(schoolId, newVersionId, connection);

                return {
                    version: await repository.findVersionById(schoolId, assessmentId, newVersionId, connection),
                    questions: await repository.listVersionQuestions(schoolId, newVersionId, connection)
                };
            });
        },

        async getVersionDetails({ schoolId, teacherId, assessmentId, versionId }) {
            const assessment = await assertOwnedAssessment(schoolId, teacherId, assessmentId);
            const version = await repository.findVersionById(schoolId, assessmentId, versionId);
            if (!version) {
                throw new NotFoundError("Assessment version not found");
            }
            const [questions, topics] = await Promise.all([
                repository.listVersionQuestions(schoolId, versionId),
                repository.listVersionTopics(schoolId, versionId)
            ]);
            return { assessment, version, questions, topics };
        },

        async saveWholeDraftVersion({ schoolId, teacherId, assessmentId, versionId, payload }) {
            return withTransaction(async (connection) => {
                const assessment = await assertOwnedAssessment(schoolId, teacherId, assessmentId, connection);
                const version = await repository.findVersionById(schoolId, assessmentId, versionId, connection, { forUpdate: true });
                assertEditableDraft(version);

                if (Number(payload.expectedRevision) !== Number(version.revisionNumber)) {
                    throw new ConflictError(
                        "Assessment draft has been modified by a newer revision",
                        { currentRevision: version.revisionNumber },
                        "STALE_DRAFT_REVISION"
                    );
                }

                if (payload.topicIds !== undefined || payload.primaryTopicId !== undefined) {
                    const topicIds = [...new Set([...(payload.topicIds ?? []), ...(payload.primaryTopicId ? [payload.primaryTopicId] : [])].map(String))];
                    if (topicIds.length > 0) {
                        const matched = await repository.validateTopicsInSchool(
                            schoolId,
                            topicIds,
                            { classId: assessment.classId, subjectId: assessment.subjectId },
                            connection
                        );
                        if (matched.length !== topicIds.length) {
                            throw new UnprocessableEntityError("One or more topics do not belong to the class and subject", "INVALID_TOPIC_SCOPE");
                        }
                    }
                    await repository.replaceVersionTopics(schoolId, versionId, topicIds, payload.primaryTopicId ?? topicIds[0] ?? null, connection);
                }

                await repository.updateDraftVersionFields(
                    schoolId,
                    versionId,
                    {
                        assessmentType: payload.assessmentType,
                        title: payload.title,
                        description: payload.description,
                        instructions: payload.instructions,
                        durationMinutes: payload.durationMinutes,
                        passingMarks: payload.passingMarks,
                        settings: payload.settings,
                        changeSummary: payload.changeSummary
                    },
                    connection
                );

                if (payload.questions !== undefined) {
                    await repository.deleteAllVersionQuestions(schoolId, versionId, connection);
                    let nextSort = 1;
                    for (const item of payload.questions) {
                        let qvId;
                        if (item.questionVersionId) {
                            const existingQv = await repository.findQuestionVersionById(schoolId, item.questionVersionId, connection);
                            if (!existingQv) {
                                throw new UnprocessableEntityError(`Question version ${item.questionVersionId} not found in school`, "INVALID_QUESTION_VERSION");
                            }
                            if (existingQv.questionStatus !== "ACTIVE") {
                                throw new ConflictError("Archived bank question cannot be added to an assessment", null, "QUESTION_ARCHIVED");
                            }
                            if (String(existingQv.createdBy) !== String(teacherId)) {
                                throw new ForbiddenError("You do not own this bank question", "QUESTION_OWNERSHIP_REQUIRED");
                            }
                            if (String(existingQv.subjectId) !== String(assessment.subjectId)) {
                                throw new UnprocessableEntityError("Imported bank question subject does not match assessment subject", "SUBJECT_MISMATCH");
                            }
                            qvId = existingQv.id;
                        } else {
                            const created = await createQuestionAndVersion({
                                schoolId,
                                teacherId,
                                subjectId: item.question.subjectId ?? assessment.subjectId,
                                classId: item.question.classId ?? assessment.classId,
                                q: item.question,
                                executor: connection
                            });
                            qvId = created.questionVersionId;
                        }

                        await repository.insertVersionQuestion(
                            {
                                schoolId,
                                assessmentVersionId: versionId,
                                questionVersionId: qvId,
                                sortOrder: item.sortOrder ?? nextSort,
                                sectionLabel: item.sectionLabel ?? null,
                                marksOverride: item.marksOverride ?? null,
                                isRequired: item.isRequired ?? true
                            },
                            connection
                        );
                        nextSort += 1;
                    }
                    await repository.recomputeVersionTotalMarks(schoolId, versionId, connection);
                }

                const updatedVersion = await repository.findVersionById(schoolId, assessmentId, versionId, connection);
                if (updatedVersion.passingMarks !== null && updatedVersion.totalMarks > 0 && updatedVersion.passingMarks > updatedVersion.totalMarks) {
                    throw new UnprocessableEntityError("Passing marks cannot exceed total marks", "INVALID_PASSING_MARKS");
                }

                return {
                    version: updatedVersion,
                    questions: await repository.listVersionQuestions(schoolId, versionId, connection),
                    topics: await repository.listVersionTopics(schoolId, versionId, connection)
                };
            });
        },

        async validateVersion({ schoolId, teacherId, assessmentId, versionId }) {
            await assertOwnedAssessment(schoolId, teacherId, assessmentId);
            const version = await repository.findVersionById(schoolId, assessmentId, versionId);
            if (!version) throw new NotFoundError("Assessment version not found");
            return runVersionValidation(schoolId, version);
        },

        async previewVersion({ schoolId, teacherId, assessmentId, versionId }) {
            const assessment = await assertOwnedAssessment(schoolId, teacherId, assessmentId);
            const version = await repository.findVersionById(schoolId, assessmentId, versionId);
            if (!version) throw new NotFoundError("Assessment version not found");
            const questions = await repository.listVersionQuestions(schoolId, versionId);
            const validation = await runVersionValidation(schoolId, version);
            return {
                assessment,
                version,
                validation,
                teacherQuestions: questions,
                studentPreviewQuestions: questions.map((q) => ({
                    versionQuestionId: String(q.versionQuestionId),
                    questionVersionId: String(q.questionVersionId),
                    sortOrder: q.sortOrder,
                    sectionLabel: q.sectionLabel,
                    questionType: q.questionType,
                    marks: q.effectiveMarks,
                    negativeMarks: q.negativeMarks,
                    isRequired: q.isRequired,
                    promptData: sanitizePromptForStudent(q.questionType, q.promptData, Boolean(version.settings?.shuffleOptions))
                }))
            };
        },

        // AM-08: Publish immutable version
        async publishVersion({ schoolId, teacherId, assessmentId, versionId, payload = {} }) {
            return withTransaction(async (connection) => {
                await assertOwnedAssessment(schoolId, teacherId, assessmentId, connection, { forUpdate: true });
                const version = await repository.findVersionById(schoolId, assessmentId, versionId, connection, { forUpdate: true });
                if (!version) {
                    throw new NotFoundError("Assessment version not found");
                }
                if (version.versionStatus === "PUBLISHED") {
                    throw new ConflictError("Assessment version is already published", null, "VERSION_ALREADY_PUBLISHED");
                }
                if (version.versionStatus === "ARCHIVED") {
                    throw new ConflictError("Archived assessment version cannot be published", null, "VERSION_ARCHIVED");
                }

                const validation = await runVersionValidation(schoolId, version, connection);
                if (!validation.valid) {
                    throw new UnprocessableEntityError(
                        "Assessment draft failed readiness validation before publish",
                        "ASSESSMENT_VALIDATION_FAILED",
                        validation.issues
                    );
                }

                await repository.sealVersionPublished(
                    {
                        schoolId,
                        assessmentId,
                        versionId,
                        publishedBy: teacherId,
                        totalMarks: validation.totalMarks,
                        changeSummary: payload.changeSummary ?? null
                    },
                    connection
                );

                await repository.updateAssessmentFields(
                    schoolId,
                    assessmentId,
                    {
                        currentDraftVersionId: null,
                        currentPublishedVersionId: versionId
                    },
                    connection
                );

                await repository.insertAuditLog(
                    {
                        schoolId,
                        actorUserId: teacherId,
                        actionType: "ASSESSMENT_VERSION_PUBLISHED",
                        entityType: "ASSESSMENT_VERSION",
                        entityId: versionId,
                        metadata: { assessmentId, totalMarks: validation.totalMarks, questionCount: validation.questionCount }
                    },
                    connection
                );

                return {
                    assessment: await repository.findAssessmentById(schoolId, assessmentId, connection),
                    version: await repository.findVersionById(schoolId, assessmentId, versionId, connection),
                    questions: await repository.listVersionQuestions(schoolId, versionId, connection)
                };
            });
        },

        // AM-06: Question Bank + Rubrics
        async listBankQuestions({ schoolId, teacherId, query }) {
            const offset = (query.page - 1) * query.limit;
            const { rows, total } = await repository.listBankQuestions({
                schoolId,
                teacherId,
                filters: query,
                offset,
                limit: query.limit
            });
            return {
                items: rows,
                pagination: buildPaginationMeta(query.page, query.limit, total)
            };
        },

        async createBankQuestion({ schoolId, teacherId, payload }) {
            return withTransaction(async (connection) => {
                const { schoolDate } = await getSchoolDateNow(schoolId, connection);
                const subject = await repository.findSubjectInSchool(schoolId, payload.subjectId, connection);
                if (!subject) {
                    throw new NotFoundError("Subject not found");
                }
                if (payload.classId) {
                    const authorized = await repository.isTeacherAuthorizedForClassSubject(
                        schoolId,
                        teacherId,
                        payload.classId,
                        payload.subjectId,
                        schoolDate,
                        connection
                    );
                    if (!authorized) {
                        throw new ForbiddenError("You are not assigned to teach this class and subject", "SECTION_SUBJECT_ASSIGNMENT_REQUIRED");
                    }
                } else {
                    const authorized = await repository.isTeacherAuthorizedForSubject(
                        schoolId,
                        teacherId,
                        payload.subjectId,
                        schoolDate,
                        connection
                    );
                    if (!authorized) {
                        throw new ForbiddenError("You are not assigned to teach this subject", "SECTION_SUBJECT_ASSIGNMENT_REQUIRED");
                    }
                }

                const { questionId, questionVersionId } = await createQuestionAndVersion({
                    schoolId,
                    teacherId,
                    subjectId: payload.subjectId,
                    classId: payload.classId ?? null,
                    q: { ...payload, saveToBank: true },
                    executor: connection
                });

                return {
                    question: await repository.findQuestionById(schoolId, questionId, connection),
                    latestVersion: await repository.findQuestionVersionById(schoolId, questionVersionId, connection)
                };
            });
        },

        async getBankQuestionDetails({ schoolId, teacherId, questionId }) {
            const question = await repository.findQuestionById(schoolId, questionId);
            if (!question) {
                throw new NotFoundError("Bank question not found");
            }
            if (String(question.createdBy) !== String(teacherId)) {
                throw new ForbiddenError("You do not own this bank question", "QUESTION_OWNERSHIP_REQUIRED");
            }
            const versions = await repository.listQuestionVersions(schoolId, questionId);
            return { question, versions };
        },

        async updateBankQuestion({ schoolId, teacherId, questionId, payload }) {
            return withTransaction(async (connection) => {
                const question = await repository.findQuestionById(schoolId, questionId, connection);
                if (!question) {
                    throw new NotFoundError("Bank question not found");
                }
                if (String(question.createdBy) !== String(teacherId)) {
                    throw new ForbiddenError("You do not own this bank question", "QUESTION_OWNERSHIP_REQUIRED");
                }
                const effectiveTopicId = payload.topicId !== undefined ? payload.topicId : question.topicId;
                const effectiveClassId = payload.classId !== undefined ? payload.classId : question.classId;
                if (payload.classId) {
                    const { schoolDate } = await getSchoolDateNow(schoolId, connection);
                    const authorized = await repository.isTeacherAuthorizedForClassSubject(
                        schoolId,
                        teacherId,
                        payload.classId,
                        question.subjectId,
                        schoolDate,
                        connection
                    );
                    if (!authorized) {
                        throw new ForbiddenError("You are not assigned to teach this class and subject", "SECTION_SUBJECT_ASSIGNMENT_REQUIRED");
                    }
                }
                if (effectiveTopicId && (payload.topicId !== undefined || payload.classId !== undefined)) {
                    const matched = await repository.validateTopicsInSchool(
                        schoolId,
                        [effectiveTopicId],
                        { classId: effectiveClassId, subjectId: question.subjectId },
                        connection
                    );
                    if (matched.length === 0) {
                        throw new UnprocessableEntityError("Topic does not match question subject/class scope", "INVALID_TOPIC_SCOPE");
                    }
                }
                await repository.updateBankQuestion(schoolId, questionId, payload, connection);
                return repository.findQuestionById(schoolId, questionId, connection);
            });
        },

        async createBankQuestionVersion({ schoolId, teacherId, questionId, payload }) {
            return withTransaction(async (connection) => {
                const question = await repository.findQuestionById(schoolId, questionId, connection);
                if (!question) {
                    throw new NotFoundError("Bank question not found");
                }
                if (String(question.createdBy) !== String(teacherId)) {
                    throw new ForbiddenError("You do not own this bank question", "QUESTION_OWNERSHIP_REQUIRED");
                }
                const existingVersions = await repository.listQuestionVersions(schoolId, questionId, connection);
                const latest = existingVersions[0];
                const questionType = payload.questionType ?? latest?.questionType;
                await validateQuestionDependencies({
                    schoolId,
                    classId: question.classId,
                    subjectId: question.subjectId,
                    q: { ...payload, questionType },
                    executor: connection
                });

                const nextVersionNumber = await repository.getNextQuestionVersionNumber(schoolId, questionId, connection);
                const qvId = await repository.insertQuestionVersion(
                    {
                        publicId: crypto.randomUUID(),
                        schoolId,
                        questionId,
                        versionNumber: nextVersionNumber,
                        questionType,
                        topicId: payload.topicId ?? latest?.topicId ?? question.topicId,
                        rubricVersionId: payload.rubricVersionId ?? null,
                        promptData: payload.promptData,
                        answerConfig: payload.answerConfig ?? null,
                        evaluationConfig: payload.evaluationConfig ?? null,
                        marks: payload.marks,
                        negativeMarks: payload.negativeMarks ?? 0,
                        createdBy: teacherId
                    },
                    connection
                );

                return repository.findQuestionVersionById(schoolId, qvId, connection);
            });
        },

        async archiveBankQuestion({ schoolId, teacherId, questionId }) {
            return this.updateBankQuestion({ schoolId, teacherId, questionId, payload: { questionStatus: "ARCHIVED" } });
        },

        async listRubrics({ schoolId, query }) {
            const offset = (query.page - 1) * query.limit;
            const { rows, total } = await repository.listRubrics({ schoolId, offset, limit: query.limit });
            return { items: rows, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        async createRubric({ schoolId, teacherId, payload }) {
            return withTransaction(async (connection) => {
                const totalMarks = round2(payload.criteria.reduce((sum, c) => sum + Number(c.maxMarks), 0));
                const rubricId = await repository.insertRubric(
                    { publicId: crypto.randomUUID(), schoolId, createdBy: teacherId, title: payload.title },
                    connection
                );
                const versionId = await repository.insertRubricVersion(
                    { schoolId, rubricId, versionNumber: 1, criteriaData: payload.criteria, totalMarks },
                    connection
                );
                return repository.findRubricVersionInSchool(schoolId, versionId, connection);
            });
        },

        // AM-04: Draft Version Questions CRUD & Reorder
        async addQuestionToVersion({ schoolId, teacherId, assessmentId, versionId, payload }) {
            return withTransaction(async (connection) => {
                const assessment = await assertOwnedAssessment(schoolId, teacherId, assessmentId, connection);
                const version = await repository.findVersionById(schoolId, assessmentId, versionId, connection, { forUpdate: true });
                assertEditableDraft(version);

                let qvId;
                if (payload.questionVersionId) {
                    const existingQv = await repository.findQuestionVersionById(schoolId, payload.questionVersionId, connection);
                    if (!existingQv) {
                        throw new NotFoundError("Question version not found in school");
                    }
                    if (existingQv.questionStatus !== "ACTIVE") {
                        throw new ConflictError("Archived bank question cannot be added to an assessment", null, "QUESTION_ARCHIVED");
                    }
                    if (String(existingQv.createdBy) !== String(teacherId)) {
                        throw new ForbiddenError("You do not own this bank question", "QUESTION_OWNERSHIP_REQUIRED");
                    }
                    if (String(existingQv.subjectId) !== String(assessment.subjectId)) {
                        throw new UnprocessableEntityError("Imported bank question subject does not match assessment subject", "SUBJECT_MISMATCH");
                    }
                    qvId = existingQv.id;
                } else {
                    const created = await createQuestionAndVersion({
                        schoolId,
                        teacherId,
                        subjectId: payload.question.subjectId ?? assessment.subjectId,
                        classId: payload.question.classId ?? assessment.classId,
                        q: payload.question,
                        executor: connection
                    });
                    qvId = created.questionVersionId;
                }

                const existingList = await repository.listVersionQuestions(schoolId, versionId, connection);
                if (existingList.some((item) => String(item.questionVersionId) === String(qvId))) {
                    throw new ConflictError("This question version is already present in the draft", null, "DUPLICATE_VERSION_QUESTION");
                }
                const sortOrder = payload.sortOrder ?? existingList.length + 1;

                const versionQuestionId = await repository.insertVersionQuestion(
                    {
                        schoolId,
                        assessmentVersionId: versionId,
                        questionVersionId: qvId,
                        sortOrder,
                        sectionLabel: payload.sectionLabel ?? null,
                        marksOverride: payload.marksOverride ?? null,
                        isRequired: payload.isRequired ?? true
                    },
                    connection
                );

                const totalMarks = await repository.recomputeVersionTotalMarks(schoolId, versionId, connection);
                await repository.updateDraftVersionFields(schoolId, versionId, {}, connection);

                return {
                    added: await repository.findVersionQuestionById(schoolId, versionId, versionQuestionId, connection),
                    totalMarks
                };
            });
        },

        async updateVersionQuestion({ schoolId, teacherId, assessmentId, versionId, versionQuestionId, payload }) {
            return withTransaction(async (connection) => {
                const assessment = await assertOwnedAssessment(schoolId, teacherId, assessmentId, connection);
                const version = await repository.findVersionById(schoolId, assessmentId, versionId, connection, { forUpdate: true });
                assertEditableDraft(version);

                const existing = await repository.findVersionQuestionById(schoolId, versionId, versionQuestionId, connection);
                if (!existing) {
                    throw new NotFoundError("Version question not found");
                }

                let nextQvId = existing.questionVersionId;
                if (payload.question) {
                    const merged = {
                        questionType: existing.questionType,
                        topicId: payload.question.topicId !== undefined ? payload.question.topicId : existing.topicId,
                        rubricVersionId: payload.question.rubricVersionId !== undefined ? payload.question.rubricVersionId : existing.rubricVersionId,
                        promptData: payload.question.promptData ?? existing.promptData,
                        answerConfig: payload.question.answerConfig !== undefined ? payload.question.answerConfig : existing.answerConfig,
                        evaluationConfig: payload.question.evaluationConfig !== undefined ? payload.question.evaluationConfig : existing.evaluationConfig,
                        marks: payload.question.marks ?? existing.baseMarks,
                        negativeMarks: payload.question.negativeMarks ?? existing.negativeMarks
                    };
                    await validateQuestionDependencies({
                        schoolId,
                        classId: assessment.classId,
                        subjectId: assessment.subjectId,
                        q: merged,
                        executor: connection
                    });
                    // Insert new immutable question_version instead of mutating published snapshots
                    const nextNum = await repository.getNextQuestionVersionNumber(schoolId, existing.questionId, connection);
                    nextQvId = await repository.insertQuestionVersion(
                        {
                            publicId: crypto.randomUUID(),
                            schoolId,
                            questionId: existing.questionId,
                            versionNumber: nextNum,
                            questionType: merged.questionType,
                            topicId: merged.topicId ?? null,
                            rubricVersionId: merged.rubricVersionId ?? null,
                            promptData: merged.promptData,
                            answerConfig: merged.answerConfig ?? null,
                            evaluationConfig: merged.evaluationConfig ?? null,
                            marks: merged.marks,
                            negativeMarks: merged.negativeMarks,
                            createdBy: teacherId
                        },
                        connection
                    );
                }

                await repository.updateVersionQuestionFields(
                    schoolId,
                    versionQuestionId,
                    {
                        questionVersionId: nextQvId !== existing.questionVersionId ? nextQvId : undefined,
                        sortOrder: payload.sortOrder,
                        sectionLabel: payload.sectionLabel,
                        marksOverride: payload.marksOverride,
                        isRequired: payload.isRequired
                    },
                    connection
                );

                const totalMarks = await repository.recomputeVersionTotalMarks(schoolId, versionId, connection);
                await repository.updateDraftVersionFields(schoolId, versionId, {}, connection);

                return {
                    question: await repository.findVersionQuestionById(schoolId, versionId, versionQuestionId, connection),
                    totalMarks
                };
            });
        },

        async removeVersionQuestion({ schoolId, teacherId, assessmentId, versionId, versionQuestionId }) {
            return withTransaction(async (connection) => {
                await assertOwnedAssessment(schoolId, teacherId, assessmentId, connection);
                const version = await repository.findVersionById(schoolId, assessmentId, versionId, connection, { forUpdate: true });
                assertEditableDraft(version);

                const deleted = await repository.deleteVersionQuestion(schoolId, versionId, versionQuestionId, connection);
                if (!deleted) {
                    throw new NotFoundError("Version question not found");
                }
                const remaining = await repository.listVersionQuestions(schoolId, versionId, connection);
                let order = 1;
                for (const item of remaining) {
                    if (item.sortOrder !== order) {
                        await repository.updateVersionQuestionFields(schoolId, item.versionQuestionId, { sortOrder: order }, connection);
                    }
                    order += 1;
                }
                const totalMarks = await repository.recomputeVersionTotalMarks(schoolId, versionId, connection);
                await repository.updateDraftVersionFields(schoolId, versionId, {}, connection);
                return { removed: true, totalMarks };
            });
        },

        async reorderVersionQuestions({ schoolId, teacherId, assessmentId, versionId, payload }) {
            return withTransaction(async (connection) => {
                await assertOwnedAssessment(schoolId, teacherId, assessmentId, connection);
                const version = await repository.findVersionById(schoolId, assessmentId, versionId, connection, { forUpdate: true });
                assertEditableDraft(version);

                const existing = await repository.listVersionQuestions(schoolId, versionId, connection);
                const existingIds = new Set(existing.map((q) => String(q.versionQuestionId)));
                const providedIds = payload.orderedVersionQuestionIds.map(String);

                if (providedIds.length !== existingIds.size || new Set(providedIds).size !== existingIds.size || !providedIds.every((id) => existingIds.has(id))) {
                    throw new UnprocessableEntityError("orderedVersionQuestionIds must be an exact permutation of draft questions", "INVALID_REORDER_SET");
                }

                let idx = 1;
                for (const id of providedIds) {
                    await repository.updateVersionQuestionFields(schoolId, id, { sortOrder: idx }, connection);
                    idx += 1;
                }
                await repository.updateDraftVersionFields(schoolId, versionId, {}, connection);

                return repository.listVersionQuestions(schoolId, versionId, connection);
            });
        },

        // AM-09 & AM-10: Assign Published Assessment Version to Section + Snapshot Roster
        async createAssignment({ schoolId, teacherId, assessmentId, versionId, payload }) {
            const fromMs = Date.parse(payload.availableFrom);
            const untilMs = Date.parse(payload.availableUntil);
            if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs) || untilMs <= fromMs) {
                throw new UnprocessableEntityError("availableUntil must be strictly after availableFrom", "INVALID_ASSIGNMENT_WINDOW");
            }

            const result = await withTransaction(async (connection) => {
                const { schoolDate } = await getSchoolDateNow(schoolId, connection);
                const assessment = await assertOwnedAssessment(schoolId, teacherId, assessmentId, connection);
                const version = await repository.findVersionById(schoolId, assessmentId, versionId, connection);
                if (!version) {
                    throw new NotFoundError("Assessment version not found");
                }
                if (version.versionStatus !== "PUBLISHED") {
                    throw new UnprocessableEntityError("Only PUBLISHED assessment versions can be assigned to a section", "PUBLISHED_VERSION_REQUIRED");
                }

                const section = await repository.findSectionInSchool(schoolId, payload.sectionId, connection);
                if (!section) {
                    throw new NotFoundError("Section not found");
                }
                if (String(section.classId) !== String(assessment.classId)) {
                    throw new UnprocessableEntityError("Section class does not match assessment class", "CLASS_SECTION_MISMATCH");
                }
                if (String(section.academicYearId) !== String(assessment.academicYearId)) {
                    throw new UnprocessableEntityError("Section academic year does not match assessment academic year", "YEAR_MISMATCH");
                }

                const authScope = await repository.findTeacherSectionSubjectAuthorization(
                    schoolId,
                    teacherId,
                    payload.sectionId,
                    assessment.subjectId,
                    schoolDate,
                    connection
                );
                if (!authScope) {
                    throw new ForbiddenError(
                        "You are not assigned to teach this subject in the selected section",
                        "SECTION_SUBJECT_ASSIGNMENT_REQUIRED"
                    );
                }

                const initialStatus = payload.assignmentStatus ?? (fromMs > Date.now() ? "SCHEDULED" : "ACTIVE");

                const assignmentId = await repository.insertAssignment(
                    {
                        publicId: crypto.randomUUID(),
                        schoolId,
                        academicYearId: assessment.academicYearId,
                        assessmentId,
                        assessmentVersionId: versionId,
                        teacherAssignmentId: authScope.teacherAssignmentId,
                        teacherId,
                        classId: assessment.classId,
                        sectionId: payload.sectionId,
                        subjectId: assessment.subjectId,
                        availableFrom: toMysqlDatetime3(fromMs),
                        availableUntil: toMysqlDatetime3(untilMs),
                        assignmentStatus: initialStatus,
                        attemptLimit: payload.attemptLimit ?? 1,
                        resultReleaseMode: payload.resultReleaseMode ?? "MANUAL",
                        includeCorrectAnswers: payload.includeCorrectAnswers ?? false,
                        includeTeacherFeedback: payload.includeTeacherFeedback ?? true,
                        createdBy: teacherId
                    },
                    connection
                );

                // AM-10: Snapshot currently active enrolled students in section
                const roster = await repository.listActiveSectionStudents(schoolId, payload.sectionId, assessment.academicYearId, connection);
                const exemptSet = new Set((payload.exemptStudentIds ?? []).map(String));
                const snapshotRows = roster.map((stu) => ({
                    schoolId,
                    assignmentId,
                    studentId: stu.studentId,
                    enrollmentId: stu.enrollmentId,
                    eligibilityStatus: exemptSet.has(String(stu.studentId)) ? "EXEMPT" : "ELIGIBLE"
                }));
                await repository.bulkInsertAssignmentStudents(snapshotRows, connection);

                await repository.insertAuditLog(
                    {
                        schoolId,
                        actorUserId: teacherId,
                        actionType: "ASSESSMENT_ASSIGNED",
                        entityType: "ASSESSMENT_ASSIGNMENT",
                        entityId: assignmentId,
                        metadata: { sectionId: payload.sectionId, snapshotCount: snapshotRows.length }
                    },
                    connection
                );

                return {
                    assignment: await repository.findAssignmentById(schoolId, assignmentId, connection),
                    students: await repository.listAssignmentStudents(schoolId, assignmentId, connection),
                    eligibleStudentUserIds: snapshotRows
                        .filter((s) => s.eligibilityStatus === "ELIGIBLE")
                        .map((s) => String(s.studentId))
                };
            });

            if (result.assignment.assignmentStatus === "ACTIVE" && result.eligibleStudentUserIds.length > 0) {
                await dispatchNotificationSafe({
                    schoolId,
                    recipientUserIds: result.eligibleStudentUserIds,
                    category: "ASSESSMENT",
                    eventType: "ASSESSMENT_ASSIGNED",
                    title: `New Assessment: ${result.assignment.assessmentTitle}`,
                    body: `A new assessment has been assigned to ${result.assignment.className} - ${result.assignment.sectionName}.`,
                    sourceType: "ASSESSMENT_ASSIGNMENT",
                    sourceId: result.assignment.id,
                    sourceEventId: `assessment_assigned_${result.assignment.id}`
                });
            }

            return {
                assignment: result.assignment,
                students: result.students
            };
        },

        async listAssignments({ schoolId, teacherId, query }) {
            const offset = (query.page - 1) * query.limit;
            const { rows, total } = await repository.listAssignments({
                schoolId,
                teacherId,
                filters: query,
                offset,
                limit: query.limit
            });
            return { items: rows, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        async getAssignmentDetails({ schoolId, teacherId, assignmentId }) {
            const assignment = await assertOwnedAssignment(schoolId, teacherId, assignmentId);
            const students = await repository.listAssignmentStudents(schoolId, assignmentId);
            return { assignment, students };
        },

        async updateAssignment({ schoolId, teacherId, assignmentId, payload }) {
            return withTransaction(async (connection) => {
                const existing = await assertOwnedAssignment(schoolId, teacherId, assignmentId, connection, { forUpdate: true });
                if (existing.assignmentStatus === "CANCELLED" || existing.assignmentStatus === "CLOSED") {
                    throw new ConflictError(`Assignment in status ${existing.assignmentStatus} cannot be modified`, null, "ASSIGNMENT_LOCKED");
                }
                const nextFrom = payload.availableFrom ? toMysqlDatetime3(payload.availableFrom) : existing.availableFrom;
                const nextUntil = payload.availableUntil ? toMysqlDatetime3(payload.availableUntil) : existing.availableUntil;
                if (new Date(nextUntil).getTime() <= new Date(nextFrom).getTime()) {
                    throw new UnprocessableEntityError("availableUntil must be after availableFrom", "INVALID_ASSIGNMENT_WINDOW");
                }
                await repository.updateAssignmentFields(
                    schoolId,
                    assignmentId,
                    {
                        availableFrom: payload.availableFrom ? nextFrom : undefined,
                        availableUntil: payload.availableUntil ? nextUntil : undefined,
                        attemptLimit: payload.attemptLimit,
                        resultReleaseMode: payload.resultReleaseMode,
                        includeCorrectAnswers: payload.includeCorrectAnswers,
                        includeTeacherFeedback: payload.includeTeacherFeedback
                    },
                    connection
                );
                return repository.findAssignmentById(schoolId, assignmentId, connection);
            });
        },

        async transitionAssignment({ schoolId, teacherId, assignmentId, action }) {
            const transitionOut = await withTransaction(async (connection) => {
                const existing = await assertOwnedAssignment(schoolId, teacherId, assignmentId, connection, { forUpdate: true });
                const transitions = {
                    activate: { from: ["SCHEDULED"], to: "ACTIVE" },
                    close: { from: ["ACTIVE", "SCHEDULED"], to: "CLOSED" },
                    cancel: { from: ["SCHEDULED", "ACTIVE"], to: "CANCELLED" }
                };
                const rule = transitions[action];
                if (!rule || !rule.from.includes(existing.assignmentStatus)) {
                    throw new ConflictError(
                        `Cannot ${action} assignment from status ${existing.assignmentStatus}`,
                        null,
                        "INVALID_STATUS_TRANSITION"
                    );
                }

                await repository.updateAssignmentFields(schoolId, assignmentId, { assignmentStatus: rule.to }, connection);
                await repository.insertAuditLog(
                    {
                        schoolId,
                        actorUserId: teacherId,
                        actionType: `ASSESSMENT_ASSIGNMENT_${rule.to}`,
                        entityType: "ASSESSMENT_ASSIGNMENT",
                        entityId: assignmentId
                    },
                    connection
                );
                const updated = await repository.findAssignmentById(schoolId, assignmentId, connection);
                const eligibleStudentUserIds = rule.to === "ACTIVE"
                    ? await repository.listEligibleStudentUserIds(schoolId, assignmentId, connection)
                    : [];
                return { updated, newStatus: rule.to, eligibleStudentUserIds };
            });

            if (transitionOut.newStatus === "ACTIVE" && transitionOut.eligibleStudentUserIds.length > 0) {
                await dispatchNotificationSafe({
                    schoolId,
                    recipientUserIds: transitionOut.eligibleStudentUserIds,
                    category: "ASSESSMENT",
                    eventType: "ASSESSMENT_ASSIGNED",
                    title: `New Assessment: ${transitionOut.updated.assessmentTitle}`,
                    body: `A new assessment has been assigned to ${transitionOut.updated.className} - ${transitionOut.updated.sectionName}.`,
                    sourceType: "ASSESSMENT_ASSIGNMENT",
                    sourceId: transitionOut.updated.id,
                    sourceEventId: `assessment_assigned_${transitionOut.updated.id}`
                });
            }

            return transitionOut.updated;
        },

        async updateAssignmentStudentEligibility({ schoolId, teacherId, assignmentId, studentId, payload }) {
            return withTransaction(async (connection) => {
                const existing = await assertOwnedAssignment(schoolId, teacherId, assignmentId, connection);
                if (existing.assignmentStatus === "CANCELLED" || existing.assignmentStatus === "CLOSED") {
                    throw new ConflictError("Cannot update student eligibility for closed or cancelled assignment", null, "ASSIGNMENT_LOCKED");
                }
                const updated = await repository.updateAssignmentStudentEligibility(
                    schoolId,
                    assignmentId,
                    studentId,
                    payload.eligibilityStatus,
                    connection
                );
                if (!updated) {
                    throw new NotFoundError("Student snapshot record not found for assignment");
                }
                return repository.findAssignmentStudent(schoolId, assignmentId, studentId, connection);
            });
        },

        // AM-11: Submissions & Teacher Review Queue
        async listAssignmentSubmissions({ schoolId, teacherId, assignmentId, query }) {
            await assertOwnedAssignment(schoolId, teacherId, assignmentId);
            const offset = (query.page - 1) * query.limit;
            const { rows, total } = await repository.listSubmissionsForAssignment({
                schoolId,
                assignmentId,
                filters: query,
                offset,
                limit: query.limit
            });
            return { items: rows, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        async getAttemptReviewForTeacher({ schoolId, teacherId, attemptId }) {
            const attempt = await repository.findAttemptById(schoolId, attemptId);
            if (!attempt) {
                throw new NotFoundError("Assessment attempt not found");
            }
            const assignment = await assertOwnedAssignment(schoolId, teacherId, attempt.assignmentId);
            const [versionQuestions, responses, grades, result] = await Promise.all([
                repository.listVersionQuestions(schoolId, attempt.assessmentVersionId),
                repository.listAttemptResponses(schoolId, attemptId),
                repository.listGradesForAttempt(schoolId, attemptId),
                repository.findResultByAttemptId(schoolId, attemptId)
            ]);
            const respByQv = new Map(responses.map((r) => [String(r.questionVersionId), r]));
            const items = versionQuestions.map((vq) => ({
                ...vq,
                studentResponse: respByQv.get(String(vq.questionVersionId)) ?? null
            }));
            return { assignment, attempt, result, items, gradesHistory: grades };
        },

        // AM-12: Manual Grading & Finalize & Regrade
        async gradeResponse({ schoolId, teacherId, responseId, payload }) {
            return withTransaction(async (connection) => {
                const resp = await repository.findResponseById(schoolId, responseId, connection);
                if (!resp) {
                    throw new NotFoundError("Assessment response not found");
                }
                if (String(resp.teacherId) !== String(teacherId)) {
                    throw new ForbiddenError("You are not the assigned teacher for this assessment response", "ASSIGNMENT_OWNERSHIP_REQUIRED");
                }
                if (resp.attemptStatus === "IN_PROGRESS" || resp.attemptStatus === "VOIDED") {
                    throw new ConflictError(`Cannot grade an attempt in status ${resp.attemptStatus}`, null, "INVALID_ATTEMPT_STATE");
                }

                const minAllowed = resp.negativeMarks > 0 ? -Number(resp.negativeMarks) : 0;
                if (payload.marksAwarded < minAllowed || payload.marksAwarded > resp.maxMarks) {
                    throw new UnprocessableEntityError(
                        `marksAwarded must be between ${minAllowed} and ${resp.maxMarks}`,
                        "MARKS_OUT_OF_RANGE"
                    );
                }

                await validateRubricBreakdown({
                    schoolId,
                    rubricVersionId: resp.rubricVersionId,
                    rubricBreakdown: payload.rubricBreakdown,
                    maxMarks: resp.maxMarks,
                    connection
                });

                const nextRev = await repository.getNextGradingRevision(schoolId, responseId, connection);
                await repository.insertGradeRecord(
                    {
                        schoolId,
                        responseId,
                        graderId: teacherId,
                        gradingMethod: nextRev > 1 ? "REGRADE" : "MANUAL",
                        marksAwarded: round2(payload.marksAwarded),
                        feedback: payload.feedback ?? null,
                        rubricBreakdown: payload.rubricBreakdown ?? null,
                        reason: payload.reason ?? null,
                        gradingRevision: nextRev
                    },
                    connection
                );

                await repository.updateResponseGrading(
                    schoolId,
                    responseId,
                    {
                        manualScore: round2(payload.marksAwarded),
                        finalScore: round2(payload.marksAwarded),
                        feedback: payload.feedback !== undefined ? payload.feedback : resp.feedback
                    },
                    connection
                );

                const attempt = await repository.findAttemptById(schoolId, resp.attemptId, connection, { forUpdate: true });
                const assignment = await repository.findAssignmentById(schoolId, resp.assignmentId, connection);
                const versionQuestions = await repository.listVersionQuestions(schoolId, attempt.assessmentVersionId, connection);
                const recomputed = await recomputeAttemptScoresInTx(
                    { schoolId, attempt, assignment, versionQuestions, graderId: teacherId },
                    connection
                );

                return {
                    response: await repository.findResponseById(schoolId, responseId, connection),
                    attemptSummary: recomputed
                };
            });
        },

        async finalizeAttemptGrade({ schoolId, teacherId, attemptId, payload = {} }) {
            const finalized = await withTransaction(async (connection) => {
                const attempt = await repository.findAttemptById(schoolId, attemptId, connection, { forUpdate: true });
                if (!attempt) {
                    throw new NotFoundError("Assessment attempt not found");
                }
                const assignment = await assertOwnedAssignment(schoolId, teacherId, attempt.assignmentId, connection);
                if (attempt.attemptStatus === "IN_PROGRESS" || attempt.attemptStatus === "VOIDED") {
                    throw new ConflictError(`Cannot finalize attempt in status ${attempt.attemptStatus}`, null, "INVALID_ATTEMPT_STATE");
                }

                const priorResult = await repository.findResultByAttemptId(schoolId, attemptId, connection);
                const wasReleased = Boolean(priorResult?.isReleased);

                const versionQuestions = await repository.listVersionQuestions(schoolId, attempt.assessmentVersionId, connection);
                const summary = await recomputeAttemptScoresInTx(
                    {
                        schoolId,
                        attempt,
                        assignment,
                        versionQuestions,
                        graderId: teacherId,
                        releaseNow: Boolean(payload.releaseIfAllowed)
                    },
                    connection
                );
                if (summary.ungradedManualCount > 0) {
                    throw new UnprocessableEntityError(
                        `${summary.ungradedManualCount} manual question(s) still require grading before finalizing`,
                        "UNGRADED_RESPONSES_REMAIN"
                    );
                }
                if (payload.gradeLabel) {
                    await repository.upsertResult(
                        {
                            schoolId,
                            attemptId,
                            totalMarks: summary.totalMarks,
                            marksAwarded: summary.finalScore,
                            percentage: summary.percentage,
                            gradeLabel: payload.gradeLabel,
                            resultStatus: summary.resultStatus,
                            isReleased: summary.isReleased,
                            releasedBy: summary.isReleased ? teacherId : null,
                            releasedAt: summary.isReleased ? toMysqlDatetime3(new Date()) : null
                        },
                        connection
                    );
                }

                await repository.insertAuditLog(
                    {
                        schoolId,
                        actorUserId: teacherId,
                        actionType: "ATTEMPT_GRADE_FINALIZED",
                        entityType: "ASSESSMENT_ATTEMPT",
                        entityId: attemptId,
                        metadata: { finalScore: summary.finalScore, resultStatus: summary.resultStatus }
                    },
                    connection
                );

                return {
                    assignment,
                    studentId: String(attempt.studentId),
                    newlyReleased: !wasReleased && summary.isReleased,
                    attempt: await repository.findAttemptById(schoolId, attemptId, connection),
                    result: await repository.findResultByAttemptId(schoolId, attemptId, connection)
                };
            });

            if (finalized.newlyReleased) {
                await dispatchNotificationSafe({
                    schoolId,
                    recipientUserIds: [finalized.studentId],
                    category: "ASSESSMENT",
                    eventType: "ASSESSMENT_RESULTS_RELEASED",
                    title: `Results Released: ${finalized.assignment.assessmentTitle}`,
                    body: `Your results for ${finalized.assignment.assessmentTitle} are now available.`,
                    sourceType: "ASSESSMENT_ASSIGNMENT",
                    sourceId: finalized.assignment.id,
                    sourceEventId: `results_released_attempt_${attemptId}`
                });
            }

            return {
                attempt: finalized.attempt,
                result: finalized.result
            };
        },

        async regradeAttempt({ schoolId, teacherId, attemptId, payload }) {
            return withTransaction(async (connection) => {
                const attempt = await repository.findAttemptById(schoolId, attemptId, connection, { forUpdate: true });
                if (!attempt) {
                    throw new NotFoundError("Assessment attempt not found");
                }
                const assignment = await assertOwnedAssignment(schoolId, teacherId, attempt.assignmentId, connection);
                if (attempt.attemptStatus === "IN_PROGRESS" || attempt.attemptStatus === "VOIDED") {
                    throw new ConflictError(`Cannot regrade attempt in status ${attempt.attemptStatus}`, null, "INVALID_ATTEMPT_STATE");
                }

                const versionQuestions = await repository.listVersionQuestions(schoolId, attempt.assessmentVersionId, connection);
                const vqByQv = new Map(versionQuestions.map((vq) => [String(vq.questionVersionId), vq]));

                if (payload.recalculateAuto) {
                    const responses = await repository.listAttemptResponses(schoolId, attemptId, connection);
                    for (const resp of responses) {
                        const vq = vqByQv.get(String(resp.questionVersionId));
                        if (!vq) continue;
                        const evalResult = evaluateQuestionResponse({
                            questionType: vq.questionType,
                            marks: vq.effectiveMarks,
                            negativeMarks: vq.negativeMarks,
                            answerConfig: vq.answerConfig ?? {},
                            evaluationConfig: vq.evaluationConfig ?? {},
                            responseData: resp.responseData
                        });
                        if (evalResult.gradingMode === "AUTO") {
                            const nextRev = await repository.getNextGradingRevision(schoolId, resp.id, connection);
                            await repository.insertGradeRecord(
                                {
                                    schoolId,
                                    responseId: resp.id,
                                    graderId: teacherId,
                                    gradingMethod: "REGRADE",
                                    marksAwarded: evalResult.marksAwarded,
                                    reason: payload.reason,
                                    gradingRevision: nextRev
                                },
                                connection
                            );
                            await repository.updateResponseGrading(
                                schoolId,
                                resp.id,
                                {
                                    autoScore: evalResult.marksAwarded,
                                    manualScore: null,
                                    finalScore: evalResult.marksAwarded
                                },
                                connection
                            );
                        }
                    }
                }

                if (Array.isArray(payload.responseGrades)) {
                    for (const rg of payload.responseGrades) {
                        const resp = await repository.findResponseById(schoolId, rg.responseId, connection);
                        if (!resp || String(resp.attemptId) !== String(attemptId)) {
                            throw new UnprocessableEntityError(`Response ${rg.responseId} does not belong to attempt ${attemptId}`, "INVALID_RESPONSE_ID");
                        }
                        const minAllowed = resp.negativeMarks > 0 ? -Number(resp.negativeMarks) : 0;
                        if (rg.marksAwarded < minAllowed || rg.marksAwarded > resp.maxMarks) {
                            throw new UnprocessableEntityError(`marksAwarded out of bounds for response ${rg.responseId}`, "MARKS_OUT_OF_RANGE");
                        }
                        await validateRubricBreakdown({
                            schoolId,
                            rubricVersionId: resp.rubricVersionId,
                            rubricBreakdown: rg.rubricBreakdown,
                            maxMarks: resp.maxMarks,
                            connection
                        });
                        const nextRev = await repository.getNextGradingRevision(schoolId, resp.id, connection);
                        await repository.insertGradeRecord(
                            {
                                schoolId,
                                responseId: resp.id,
                                graderId: teacherId,
                                gradingMethod: "REGRADE",
                                marksAwarded: round2(rg.marksAwarded),
                                feedback: rg.feedback ?? null,
                                rubricBreakdown: rg.rubricBreakdown ?? null,
                                reason: payload.reason,
                                gradingRevision: nextRev
                            },
                            connection
                        );
                        await repository.updateResponseGrading(
                            schoolId,
                            resp.id,
                            {
                                manualScore: round2(rg.marksAwarded),
                                finalScore: round2(rg.marksAwarded),
                                feedback: rg.feedback !== undefined ? rg.feedback : resp.feedback
                            },
                            connection
                        );
                    }
                }

                const summary = await recomputeAttemptScoresInTx(
                    { schoolId, attempt, assignment, versionQuestions, graderId: teacherId },
                    connection
                );

                await repository.insertAuditLog(
                    {
                        schoolId,
                        actorUserId: teacherId,
                        actionType: "ATTEMPT_REGRADED",
                        entityType: "ASSESSMENT_ATTEMPT",
                        entityId: attemptId,
                        metadata: { reason: payload.reason, finalScore: summary.finalScore }
                    },
                    connection
                );

                return {
                    attempt: await repository.findAttemptById(schoolId, attemptId, connection),
                    result: await repository.findResultByAttemptId(schoolId, attemptId, connection),
                    gradesHistory: await repository.listGradesForAttempt(schoolId, attemptId, connection)
                };
            });
        },

        // AM-13 & AM-14: Results & Release
        async getAssignmentResults({ schoolId, teacherId, assignmentId }) {
            const assignment = await assertOwnedAssignment(schoolId, teacherId, assignmentId);
            const rows = await repository.listResultsForAssignment(schoolId, assignmentId);
            return { assignment, items: rows };
        },

        async releaseAssignmentResults({ schoolId, teacherId, assignmentId, payload = {} }) {
            const releaseOut = await withTransaction(async (connection) => {
                const assignment = await assertOwnedAssignment(schoolId, teacherId, assignmentId, connection, { forUpdate: true });
                if (payload.includeCorrectAnswers !== undefined || payload.includeTeacherFeedback !== undefined) {
                    await repository.updateAssignmentFields(
                        schoolId,
                        assignmentId,
                        {
                            includeCorrectAnswers: payload.includeCorrectAnswers,
                            includeTeacherFeedback: payload.includeTeacherFeedback
                        },
                        connection
                    );
                }
                const releasedCount = await repository.releaseResultsForAssignment(schoolId, assignmentId, teacherId, connection);
                const studentIds = await repository.listReleasedStudentUserIdsForAssignment(schoolId, assignmentId, connection);

                await repository.insertAuditLog(
                    {
                        schoolId,
                        actorUserId: teacherId,
                        actionType: "RESULTS_RELEASED",
                        entityType: "ASSESSMENT_ASSIGNMENT",
                        entityId: assignmentId,
                        metadata: { releasedCount }
                    },
                    connection
                );

                return {
                    assignment: await repository.findAssignmentById(schoolId, assignmentId, connection),
                    releasedCount,
                    studentIds
                };
            });

            if (releaseOut.releasedCount > 0 && releaseOut.studentIds.length > 0) {
                await dispatchNotificationSafe({
                    schoolId,
                    recipientUserIds: releaseOut.studentIds,
                    category: "ASSESSMENT",
                    eventType: "ASSESSMENT_RESULTS_RELEASED",
                    title: `Results Released: ${releaseOut.assignment.assessmentTitle}`,
                    body: `Your results for ${releaseOut.assignment.assessmentTitle} are now available.`,
                    sourceType: "ASSESSMENT_ASSIGNMENT",
                    sourceId: releaseOut.assignment.id,
                    sourceEventId: `results_released_${releaseOut.assignment.id}_${Date.now()}`
                });
            }

            return {
                assignment: releaseOut.assignment,
                releasedCount: releaseOut.releasedCount
            };
        },

        // Student Delivery Endpoints
        async listStudentAssessments({ schoolId, studentId, query }) {
            const offset = (query.page - 1) * query.limit;
            const { rows, total } = await repository.listStudentAssignments({
                schoolId,
                studentId,
                filters: query,
                offset,
                limit: query.limit
            });
            return { items: rows, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        async getStudentAssignmentDetails({ schoolId, studentId, assignmentId }) {
            const membership = await repository.findAssignmentStudent(schoolId, assignmentId, studentId);
            if (!membership || membership.eligibilityStatus !== "ELIGIBLE") {
                throw new NotFoundError("Assessment assignment not found");
            }
            const assignment = await repository.findAssignmentById(schoolId, assignmentId);
            if (!assignment || assignment.assignmentStatus === "CANCELLED") {
                throw new NotFoundError("Assessment assignment not found");
            }
            const attempts = await repository.listStudentAttemptsForAssignment(schoolId, assignmentId, studentId);
            return {
                assignment: {
                    id: String(assignment.id),
                    publicId: assignment.publicId,
                    title: assignment.assessmentTitle,
                    assessmentType: assignment.assessmentType,
                    instructions: assignment.instructions,
                    durationMinutes: assignment.durationMinutes,
                    totalMarks: assignment.totalMarks,
                    className: assignment.className,
                    sectionName: assignment.sectionName,
                    subjectName: assignment.subjectName,
                    availableFrom: assignment.availableFrom,
                    availableUntil: assignment.availableUntil,
                    assignmentStatus: assignment.assignmentStatus,
                    attemptLimit: assignment.attemptLimit,
                    resultReleaseMode: assignment.resultReleaseMode
                },
                attempts: attempts.map((a) => ({
                    id: String(a.id),
                    attemptNumber: a.attemptNumber,
                    attemptStatus: a.attemptStatus,
                    startedAt: a.startedAt,
                    deadlineAt: a.deadlineAt,
                    submittedAt: a.submittedAt
                }))
            };
        },

        async startStudentAttempt({ schoolId, studentId, assignmentId }) {
            return withTransaction(async (connection) => {
                const membership = await repository.findAssignmentStudent(schoolId, assignmentId, studentId, connection);
                if (!membership || membership.eligibilityStatus !== "ELIGIBLE") {
                    throw new NotFoundError("Assessment assignment not found");
                }
                const assignment = await repository.findAssignmentById(schoolId, assignmentId, connection);
                if (!assignment || assignment.assignmentStatus === "CANCELLED") {
                    throw new NotFoundError("Assessment assignment not found");
                }
                if (assignment.assignmentStatus !== "ACTIVE") {
                    throw new ConflictError(`Assessment assignment is ${assignment.assignmentStatus} and cannot be started`, null, "ASSESSMENT_NOT_OPEN");
                }

                const nowMs = Date.now();
                const fromMs = new Date(assignment.availableFrom).getTime();
                const untilMs = new Date(assignment.availableUntil).getTime();
                if (nowMs < fromMs) {
                    throw new ConflictError("Assessment window has not opened yet", null, "ASSESSMENT_NOT_OPEN");
                }
                if (nowMs > untilMs && !assignment.versionSettings?.allowLateSubmission) {
                    throw new ConflictError("Assessment submission window has closed", null, "ASSESSMENT_WINDOW_CLOSED");
                }

                const existingAttempts = await repository.listStudentAttemptsForAssignment(
                    schoolId,
                    assignmentId,
                    studentId,
                    connection,
                    { forUpdate: true }
                );
                const openAttempt = existingAttempts.find((a) => a.attemptStatus === "IN_PROGRESS");
                if (openAttempt) {
                    throw new ConflictError(
                        "An attempt is already in progress; resume the active attempt",
                        { attemptId: String(openAttempt.id) },
                        "ATTEMPT_ALREADY_IN_PROGRESS"
                    );
                }

                const activeCount = existingAttempts.filter((a) => a.attemptStatus !== "VOIDED").length;
                if (activeCount >= Number(assignment.attemptLimit)) {
                    throw new ConflictError("Maximum attempt limit reached for this assessment", null, "ATTEMPT_LIMIT_REACHED");
                }

                const durationDeadlineMs = assignment.durationMinutes
                    ? nowMs + Number(assignment.durationMinutes) * 60_000
                    : untilMs;
                const effectiveDeadlineMs = assignment.versionSettings?.allowLateSubmission
                    ? durationDeadlineMs
                    : Math.min(untilMs, durationDeadlineMs);

                const attemptNumber = existingAttempts.length > 0
                    ? Math.max(...existingAttempts.map((a) => Number(a.attemptNumber))) + 1
                    : 1;

                const attemptId = await repository.insertAttempt(
                    {
                        publicId: crypto.randomUUID(),
                        schoolId,
                        assignmentId,
                        studentId,
                        attemptNumber,
                        assessmentVersionId: assignment.assessmentVersionId,
                        deadlineAt: toMysqlDatetime3(effectiveDeadlineMs)
                    },
                    connection
                );

                const attempt = await repository.findAttemptById(schoolId, attemptId, connection);
                const versionQuestions = await repository.listVersionQuestions(schoolId, assignment.assessmentVersionId, connection);

                return serializeStudentAttemptDetail({
                    schoolId,
                    assignment,
                    attempt,
                    responses: [],
                    versionQuestions
                });
            });
        },

        async resumeStudentAttempt({ schoolId, studentId, attemptId }) {
            const attempt = await repository.findAttemptById(schoolId, attemptId);
            if (!attempt || String(attempt.studentId) !== String(studentId)) {
                throw new NotFoundError("Assessment attempt not found");
            }
            if (attempt.attemptStatus !== "IN_PROGRESS") {
                throw new ConflictError("Only IN_PROGRESS attempts can be resumed", null, "ATTEMPT_NOT_IN_PROGRESS");
            }
            const membership = await repository.findAssignmentStudent(schoolId, attempt.assignmentId, studentId);
            if (!membership || membership.eligibilityStatus !== "ELIGIBLE") {
                throw new ForbiddenError("You are not eligible for this assessment assignment", "STUDENT_NOT_ELIGIBLE");
            }
            const assignment = await repository.findAssignmentById(schoolId, attempt.assignmentId);
            if (!assignment || assignment.assignmentStatus === "CANCELLED") {
                throw new ConflictError("Assessment assignment has been cancelled", null, "ASSESSMENT_CANCELLED");
            }
            const [versionQuestions, responses] = await Promise.all([
                repository.listVersionQuestions(schoolId, attempt.assessmentVersionId),
                repository.listAttemptResponses(schoolId, attemptId)
            ]);
            return serializeStudentAttemptDetail({ schoolId, assignment, attempt, responses, versionQuestions });
        },

        async saveStudentResponse({ schoolId, studentId, attemptId, payload }) {
            return withTransaction(async (connection) => {
                const attempt = await repository.findAttemptById(schoolId, attemptId, connection, { forUpdate: true });
                if (!attempt || String(attempt.studentId) !== String(studentId)) {
                    throw new NotFoundError("Assessment attempt not found");
                }
                if (attempt.attemptStatus !== "IN_PROGRESS") {
                    throw new ConflictError("Cannot save responses after attempt submission", null, "ATTEMPT_ALREADY_SUBMITTED");
                }
                const assignment = await repository.findAssignmentById(schoolId, attempt.assignmentId, connection);
                if (assignment.assignmentStatus === "CANCELLED") {
                    throw new ConflictError("Assessment assignment has been cancelled", null, "ASSESSMENT_CANCELLED");
                }
                if (Date.now() > new Date(attempt.deadlineAt).getTime() && !assignment.versionSettings?.allowLateSubmission) {
                    throw new ConflictError("Attempt deadline has expired", null, "ATTEMPT_DEADLINE_EXPIRED");
                }

                const versionQuestions = await repository.listVersionQuestions(schoolId, attempt.assessmentVersionId, connection);
                const belongs = versionQuestions.some((q) => String(q.questionVersionId) === String(payload.questionVersionId));
                if (!belongs) {
                    throw new UnprocessableEntityError("Question does not belong to this assessment attempt", "QUESTION_NOT_IN_ATTEMPT");
                }

                if (payload.expectedRevision !== undefined) {
                    const currentResp = await repository.findAttemptResponse(schoolId, attemptId, payload.questionVersionId, connection);
                    const currentRev = currentResp ? currentResp.responseRevision : 0;
                    if (payload.expectedRevision !== currentRev) {
                        throw new ConflictError("Response has a newer saved revision", { currentRevision: currentRev }, "STALE_RESPONSE_REVISION");
                    }
                }

                const answerStatus = hasNonEmptyStudentResponse(payload.responseData) ? "ANSWERED" : "UNANSWERED";
                return repository.upsertResponse(
                    {
                        schoolId,
                        attemptId,
                        questionVersionId: payload.questionVersionId,
                        responseData: payload.responseData ?? null,
                        answerStatus
                    },
                    connection
                );
            });
        },

        async submitStudentAttempt({ schoolId, studentId, attemptId, payload = {}, idempotencyKey = null }) {
            const submittedOut = await withTransaction(async (connection) => {
                const attempt = await repository.findAttemptById(schoolId, attemptId, connection, { forUpdate: true });
                if (!attempt || String(attempt.studentId) !== String(studentId)) {
                    throw new NotFoundError("Assessment attempt not found");
                }
                const assignment = await repository.findAssignmentById(schoolId, attempt.assignmentId, connection);
                if (!assignment || assignment.assignmentStatus === "CANCELLED") {
                    throw new ConflictError("Assessment assignment has been cancelled", null, "ASSESSMENT_CANCELLED");
                }
                const versionQuestions = await repository.listVersionQuestions(schoolId, attempt.assessmentVersionId, connection);

                if (attempt.attemptStatus !== "IN_PROGRESS") {
                    if (idempotencyKey && attempt.submitIdempotencyKey === idempotencyKey) {
                        const responses = await repository.listAttemptResponses(schoolId, attemptId, connection);
                        return {
                            alreadyProcessed: true,
                            response: await serializeStudentAttemptDetail({ schoolId, assignment, attempt, responses, versionQuestions })
                        };
                    }
                    throw new ConflictError("Attempt has already been submitted", null, "ATTEMPT_ALREADY_SUBMITTED");
                }

                // Grace window 60s for network latency at timer expiration
                if (Date.now() > new Date(attempt.deadlineAt).getTime() + 60_000 && !assignment.versionSettings?.allowLateSubmission) {
                    throw new ConflictError("Attempt deadline expired before submission", null, "ATTEMPT_DEADLINE_EXPIRED");
                }

                const submittedAt = toMysqlDatetime3(new Date());
                if (Array.isArray(payload.responses)) {
                    const allowedQvs = new Set(versionQuestions.map((q) => String(q.questionVersionId)));
                    for (const item of payload.responses) {
                        if (!allowedQvs.has(String(item.questionVersionId))) {
                            throw new UnprocessableEntityError("Invalid questionVersionId in submission payload", "QUESTION_NOT_IN_ATTEMPT");
                        }
                        await repository.upsertResponse(
                            {
                                schoolId,
                                attemptId,
                                questionVersionId: item.questionVersionId,
                                responseData: item.responseData ?? null,
                                answerStatus: hasNonEmptyStudentResponse(item.responseData) ? "ANSWERED" : "UNANSWERED",
                                submittedAt
                            },
                            connection
                        );
                    }
                }

                // Ensure response rows exist for every question & evaluate objective questions
                const currentResponses = await repository.listAttemptResponses(schoolId, attemptId, connection);
                const respMap = new Map(currentResponses.map((r) => [String(r.questionVersionId), r]));

                for (const vq of versionQuestions) {
                    let resp = respMap.get(String(vq.questionVersionId));
                    if (!resp) {
                        const inserted = await repository.upsertResponse(
                            {
                                schoolId,
                                attemptId,
                                questionVersionId: vq.questionVersionId,
                                responseData: null,
                                answerStatus: "UNANSWERED",
                                submittedAt
                            },
                            connection
                        );
                        resp = {
                            id: inserted.id,
                            questionVersionId: vq.questionVersionId,
                            responseData: null
                        };
                    } else {
                        await repository.updateResponseGrading(schoolId, resp.id, { submittedAt }, connection);
                    }

                    const evalResult = evaluateQuestionResponse({
                        questionType: vq.questionType,
                        marks: vq.effectiveMarks,
                        negativeMarks: vq.negativeMarks,
                        answerConfig: vq.answerConfig ?? {},
                        evaluationConfig: vq.evaluationConfig ?? {},
                        responseData: resp.responseData
                    });

                    if (evalResult.gradingMode === "AUTO") {
                        await repository.updateResponseGrading(
                            schoolId,
                            resp.id,
                            {
                                autoScore: evalResult.marksAwarded,
                                finalScore: evalResult.marksAwarded
                            },
                            connection
                        );
                        await repository.insertGradeRecord(
                            {
                                schoolId,
                                responseId: resp.id,
                                graderId: null,
                                gradingMethod: "AUTO",
                                marksAwarded: evalResult.marksAwarded,
                                gradingRevision: 1
                            },
                            connection
                        );
                    }
                }

                await repository.updateAttemptFields(
                    schoolId,
                    attemptId,
                    { submittedAt, submitIdempotencyKey: idempotencyKey },
                    connection
                );

                const refreshedAttempt = await repository.findAttemptById(schoolId, attemptId, connection);
                const summary = await recomputeAttemptScoresInTx(
                    {
                        schoolId,
                        attempt: refreshedAttempt,
                        assignment,
                        versionQuestions,
                        graderId: assignment.teacherId
                    },
                    connection
                );

                const finalAttempt = await repository.findAttemptById(schoolId, attemptId, connection);
                const finalResponses = await repository.listAttemptResponses(schoolId, attemptId, connection);

                return {
                    alreadyProcessed: false,
                    assignment,
                    summary,
                    response: await serializeStudentAttemptDetail({
                        schoolId,
                        assignment,
                        attempt: finalAttempt,
                        responses: finalResponses,
                        versionQuestions
                    })
                };
            });

            if (!submittedOut.alreadyProcessed && submittedOut.summary?.ungradedManualCount > 0) {
                await dispatchNotificationSafe({
                    schoolId,
                    recipientUserIds: [submittedOut.assignment.teacherId],
                    category: "ASSESSMENT",
                    eventType: "ASSESSMENT_NEEDS_GRADING",
                    title: `Submission Ready for Grading`,
                    body: `A student submitted '${submittedOut.assignment.assessmentTitle}' requiring manual grading.`,
                    sourceType: "ASSESSMENT_ATTEMPT",
                    sourceId: attemptId,
                    sourceEventId: `attempt_needs_grading_${attemptId}`
                });
            }

            return submittedOut.response;
        },

        async getStudentAttemptSummary({ schoolId, studentId, attemptId }) {
            const attempt = await repository.findAttemptById(schoolId, attemptId);
            if (!attempt || String(attempt.studentId) !== String(studentId)) {
                throw new NotFoundError("Assessment attempt not found");
            }
            if (attempt.attemptStatus === "IN_PROGRESS" || attempt.attemptStatus === "VOIDED") {
                throw new ConflictError(`Attempt summary is not available in status ${attempt.attemptStatus}`, null, "INVALID_ATTEMPT_STATE");
            }
            const membership = await repository.findAssignmentStudent(schoolId, attempt.assignmentId, studentId);
            if (!membership || membership.eligibilityStatus !== "ELIGIBLE") {
                throw new ForbiddenError("You are not eligible for this assessment assignment", "STUDENT_NOT_ELIGIBLE");
            }
            const assignment = await repository.findAssignmentById(schoolId, attempt.assignmentId);
            if (!assignment || assignment.assignmentStatus === "CANCELLED") {
                throw new ConflictError("Assessment assignment has been cancelled", null, "ASSESSMENT_CANCELLED");
            }
            const [versionQuestions, responses] = await Promise.all([
                repository.listVersionQuestions(schoolId, attempt.assessmentVersionId),
                repository.listAttemptResponses(schoolId, attemptId)
            ]);
            const detail = await serializeStudentAttemptDetail({ schoolId, assignment, attempt, responses, versionQuestions });
            if (!detail.result.isReleased) {
                throw new ForbiddenError("Assessment results have not been released yet", "RESULTS_NOT_RELEASED");
            }
            return detail;
        },

        // Admin Read-Only Monitoring
        async listAdminMonitoring({ schoolId, query }) {
            const offset = (query.page - 1) * query.limit;
            const { rows, total } = await repository.listAdminMonitoring({
                schoolId,
                filters: query,
                offset,
                limit: query.limit
            });
            return { items: rows, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        // Cross-module integration methods for Dashboard (Mod 01) and My Classes (Mod 02)
        async getGradingMetricsForDashboard(schoolId, teacherId) {
            return repository.getDashboardAssessmentCounts(schoolId, teacherId);
        },

        async getPendingGradingTasksForDashboard(schoolId, teacherId, limit = 10) {
            return repository.listPendingGradingQueueForDashboard(schoolId, teacherId, limit);
        },

        async getStudentAssessmentSummary({ schoolId, studentId, teacherId, limit = 10 }) {
            return repository.getStudentAssessmentSummaryForTeacher({ schoolId, studentId, teacherId, limit });
        }
    };
};

export const assessmentsService = createAssessmentsService();
