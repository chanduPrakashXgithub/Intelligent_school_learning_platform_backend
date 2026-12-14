import { analyticsRepository } from "../repositories/teacher-analytics.repository.js";
import {
    addDaysIsoDate,
    buildPaginationMeta,
    getSchoolDate,
    localDateTimeToUtcIso,
    paginateItems
} from "../../../core/utils/date-timezone.js";
import { ForbiddenError } from "../../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../../core/errors/not-found.error.js";

const MIN_COHORT_SAMPLE_SIZE = 3;

function round2(val) {
    return Math.round(Number(val) * 100) / 100;
}

function classifyStudentStatus(percentage, sampleSize) {
    if (!sampleSize || percentage === null || percentage === undefined) {
        return "Not assessed";
    }
    if (percentage >= 75) return "Demonstrated";
    if (percentage >= 50) return "Developing";
    return "Needs review";
}

function computeSufficiency(sampleSize, minThreshold = MIN_COHORT_SAMPLE_SIZE) {
    if (!sampleSize || sampleSize <= 0) return "NOT_ASSESSED";
    if (sampleSize < minThreshold) return "INSUFFICIENT_DATA";
    return "AVAILABLE";
}

function buildMetricEnvelope({
    formulaKey,
    numerator,
    denominator,
    sampleSize,
    minThreshold = MIN_COHORT_SAMPLE_SIZE,
    sourceAvailability = "AVAILABLE",
    unavailableReason = null
}) {
    if (sourceAvailability === "UNAVAILABLE") {
        return {
            value: null,
            numerator: null,
            denominator: null,
            sampleSize: 0,
            sufficiencyStatus: "UNAVAILABLE",
            sourceAvailability: "UNAVAILABLE",
            reason: unavailableReason || "UPSTREAM_UNAVAILABLE",
            formulaKey
        };
    }

    if (!denominator || denominator <= 0 || !sampleSize || sampleSize <= 0) {
        return {
            value: null,
            numerator: 0,
            denominator: 0,
            sampleSize: Number(sampleSize || 0),
            sufficiencyStatus: "NOT_ASSESSED",
            sourceAvailability,
            formulaKey
        };
    }

    const value = round2((Number(numerator) / Number(denominator)) * 100);
    return {
        value,
        numerator: round2(numerator),
        denominator: round2(denominator),
        sampleSize: Number(sampleSize),
        sufficiencyStatus: computeSufficiency(sampleSize, minThreshold),
        sourceAvailability,
        formulaKey
    };
}

export const METRIC_DEFINITIONS = Object.freeze([
    {
        formulaKey: "ASSESSMENT_AVERAGE",
        label: "Assessment Average",
        formula: "Sum(eligible marks awarded) / Sum(eligible max marks) * 100",
        evidenceCategory: "ASSESSMENT",
        minimumSampleThreshold: MIN_COHORT_SAMPLE_SIZE
    },
    {
        formulaKey: "ASSESSMENT_COMPLETION_RATE",
        label: "Assessment Completion Rate",
        formula: "Eligible submitted attempts / Eligible assigned students * 100",
        evidenceCategory: "ASSESSMENT",
        minimumSampleThreshold: 1
    },
    {
        formulaKey: "TOPIC_PERFORMANCE",
        label: "Topic Performance",
        formula: "Sum(attempt-pinned topic marks awarded) / Sum(topic possible marks) * 100",
        evidenceCategory: "ASSESSMENT",
        minimumSampleThreshold: MIN_COHORT_SAMPLE_SIZE
    },
    {
        formulaKey: "STUDENT_TOPIC_STATUS",
        label: "Student Topic Mastery Band",
        formula: ">=75% Demonstrated | 50%-74.99% Developing | <50% Needs review | 0 items Not assessed",
        evidenceCategory: "ASSESSMENT",
        minimumSampleThreshold: 1
    },
    {
        formulaKey: "OFFICIAL_ATTENDANCE_RATE",
        label: "Official Attendance Rate",
        formula: "Delegated to Official Attendance Domain (DOQ-012)",
        evidenceCategory: "ATTENDANCE",
        minimumSampleThreshold: 1
    },
    {
        formulaKey: "CLASSROOM_PARTICIPATION_RATE",
        label: "Classroom Activity Participation Rate",
        formula: "Deduplicated activity responses / Eligible session student-activity opportunities * 100",
        evidenceCategory: "PARTICIPATION",
        minimumSampleThreshold: 1
    },
    {
        formulaKey: "LESSON_DELIVERY_RATE",
        label: "Lesson Delivery Rate",
        formula: "Delivered/completed scheduled lessons / Total non-cancelled scheduled lessons * 100",
        evidenceCategory: "TEACHING_CONTEXT",
        minimumSampleThreshold: 1
    }
]);

export const createAnalyticsService = ({ repository = analyticsRepository } = {}) => {
    const resolveDateWindow = async (schoolId, query = {}) => {
        const school = await repository.getSchoolContext(schoolId);
        const timezone = school?.timezone ?? "Asia/Kolkata";
        const today = getSchoolDate(timezone);
        const from = query.from || addDaysIsoDate(today, -29);
        const to = query.to || today;
        const startUtc = localDateTimeToUtcIso(from, "00:00:00", timezone).replace("T", " ").replace("Z", "");
        const endUtc = localDateTimeToUtcIso(to, "23:59:59", timezone).replace(".000Z", ".999").replace("T", " ").replace("Z", "");
        return { timezone, from, to, startUtc, endUtc };
    };

    const assertAuthorizedSection = async (schoolId, teacherId, classId, sectionId) => {
        const section = await repository.findSectionInClass(schoolId, classId, sectionId);
        if (!section) {
            throw new NotFoundError("Class section not found");
        }
        const allowed = await repository.checkTeacherSectionAccess(schoolId, teacherId, sectionId);
        if (!allowed) {
            throw new ForbiddenError("You are not authorized to view analytics for this section", "SECTION_ACCESS_DENIED");
        }
        return section;
    };

    return {
        getMetricDefinitions() {
            return {
                classificationBands: [
                    { status: "Demonstrated", minPercentage: 75, maxPercentage: 100 },
                    { status: "Developing", minPercentage: 50, maxPercentage: 74.99 },
                    { status: "Needs review", minPercentage: 0, maxPercentage: 49.99 },
                    { status: "Not assessed", sampleSize: 0 }
                ],
                sufficiencyStates: ["AVAILABLE", "INSUFFICIENT_DATA", "NOT_ASSESSED", "PARTIAL", "UNAVAILABLE"],
                minimumCohortSampleThreshold: MIN_COHORT_SAMPLE_SIZE,
                metrics: METRIC_DEFINITIONS
            };
        },

        async getDataStatus({ schoolId, teacherId }) {
            const freshness = await repository.getDataSourceFreshness(schoolId, teacherId);
            return {
                sources: {
                    assessments: { status: "AVAILABLE", ...freshness.assessments },
                    liveClassroom: { status: "AVAILABLE", ...freshness.liveClassroom },
                    teachingStudio: { status: "AVAILABLE", ...freshness.teachingStudio },
                    timetable: { status: "AVAILABLE", ...freshness.lessonSchedules },
                    officialAttendance: {
                        status: "UNAVAILABLE",
                        reason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE",
                        recordCount: 0,
                        latestAt: null
                    }
                }
            };
        },

        async getOverview({ schoolId, teacherId, query = {} }) {
            const window = await resolveDateWindow(schoolId, query);
            const sections = await repository.getAuthorizedSections(schoolId, teacherId, query);
            const sectionIds = sections.map((s) => s.sectionId);

            if (sectionIds.length === 0 && !query.sectionId) {
                return {
                    window: { from: window.from, to: window.to, timezone: window.timezone },
                    assignedSectionCount: 0,
                    sufficiencyStatus: "NOT_ASSESSED",
                    metrics: {
                        assessmentAverage: buildMetricEnvelope({ formulaKey: "ASSESSMENT_AVERAGE", numerator: 0, denominator: 0, sampleSize: 0 }),
                        assessmentCompletionRate: buildMetricEnvelope({ formulaKey: "ASSESSMENT_COMPLETION_RATE", numerator: 0, denominator: 0, sampleSize: 0 }),
                        lessonDeliveryRate: buildMetricEnvelope({ formulaKey: "LESSON_DELIVERY_RATE", numerator: 0, denominator: 0, sampleSize: 0 }),
                        classroomParticipationRate: buildMetricEnvelope({ formulaKey: "CLASSROOM_PARTICIPATION_RATE", numerator: 0, denominator: 0, sampleSize: 0 }),
                        officialAttendanceRate: buildMetricEnvelope({ formulaKey: "OFFICIAL_ATTENDANCE_RATE", sourceAvailability: "UNAVAILABLE", unavailableReason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE" })
                    },
                    reviewQueueCount: 0,
                    sourceAvailability: {
                        assessments: "AVAILABLE",
                        liveClassroom: "AVAILABLE",
                        teachingStudio: "AVAILABLE",
                        officialAttendance: "UNAVAILABLE"
                    }
                };
            }

            if (query.sectionId) {
                const secExists = sections.some((s) => s.sectionId === String(query.sectionId));
                if (!secExists) {
                    const allowed = await repository.checkTeacherSectionAccess(schoolId, teacherId, query.sectionId);
                    if (!allowed) {
                        throw new ForbiddenError("You are not authorized for this section filter", "SECTION_ACCESS_DENIED");
                    }
                }
            }

            const [assStats, deliveryStats, partStats, reviewCandidates, topicRows] = await Promise.all([
                repository.getAssessmentAggregateMetrics({ schoolId, teacherId, sectionIds, filters: query, startUtc: window.startUtc, endUtc: window.endUtc }),
                repository.getLessonDeliveryStats({ schoolId, teacherId, filters: query, startUtc: window.startUtc, endUtc: window.endUtc }),
                repository.getParticipationStats({ schoolId, teacherId, filters: query, startUtc: window.startUtc, endUtc: window.endUtc }),
                repository.getStudentNeedsReviewCandidates({ schoolId, teacherId, filters: query, startUtc: window.startUtc, endUtc: window.endUtc }),
                repository.getStudentTopicPerformance({ schoolId, teacherId, filters: query, startUtc: window.startUtc, endUtc: window.endUtc })
            ]);

            const comp = assStats.completionRows[0] ?? {};
            const sub = assStats.submissionRows[0] ?? {};
            const topicReviewCount = topicRows.filter((t) => t.possibleMarks > 0 && (t.awardedMarks / t.possibleMarks) * 100 < 50).length;

            const assessmentAverage = buildMetricEnvelope({
                formulaKey: "ASSESSMENT_AVERAGE",
                numerator: Number(sub.totalMarksAwarded ?? 0),
                denominator: Number(sub.totalPossibleMarks ?? 0),
                sampleSize: Number(sub.evaluatedAttemptCount ?? 0)
            });

            const assessmentCompletionRate = buildMetricEnvelope({
                formulaKey: "ASSESSMENT_COMPLETION_RATE",
                numerator: Number(sub.submittedStudentsCount ?? 0),
                denominator: Number(comp.eligibleAssignedCount ?? 0),
                sampleSize: Number(comp.assignmentCount ?? 0),
                minThreshold: 1
            });

            const lessonDeliveryRate = buildMetricEnvelope({
                formulaKey: "LESSON_DELIVERY_RATE",
                numerator: deliveryStats.deliveredCount,
                denominator: deliveryStats.totalScheduled,
                sampleSize: deliveryStats.totalScheduled,
                minThreshold: 1
            });

            const classroomParticipationRate = buildMetricEnvelope({
                formulaKey: "CLASSROOM_PARTICIPATION_RATE",
                numerator: partStats.deduplicatedResponses,
                denominator: partStats.eligibleOpportunities,
                sampleSize: partStats.eligibleOpportunities,
                minThreshold: 1
            });

            const officialAttendanceRate = buildMetricEnvelope({
                formulaKey: "OFFICIAL_ATTENDANCE_RATE",
                sourceAvailability: "UNAVAILABLE",
                unavailableReason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE"
            });

            const hasAnyEvidence =
                assessmentAverage.sampleSize > 0 ||
                classroomParticipationRate.sampleSize > 0 ||
                lessonDeliveryRate.sampleSize > 0;
            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                assignedSectionCount: sections.length,
                sufficiencyStatus: hasAnyEvidence ? "PARTIAL" : "NOT_ASSESSED",
                metrics: {
                    assessmentAverage,
                    assessmentCompletionRate,
                    lessonDeliveryRate,
                    classroomParticipationRate,
                    officialAttendanceRate
                },
                reviewQueueCount: reviewCandidates.length + topicReviewCount,
                sourceAvailability: {
                    assessments: "AVAILABLE",
                    liveClassroom: "AVAILABLE",
                    teachingStudio: "AVAILABLE",
                    officialAttendance: "UNAVAILABLE"
                }
            };
        },

        async getClassesRollup({ schoolId, teacherId, query = {} }) {
            const window = await resolveDateWindow(schoolId, query);
            const sections = await repository.getAuthorizedSections(schoolId, teacherId, query);
            const sectionIds = sections.map((s) => s.sectionId);
            if (sectionIds.length === 0) {
                return {
                    window: { from: window.from, to: window.to, timezone: window.timezone },
                    items: [],
                    pagination: buildPaginationMeta(query.page || 1, query.limit || 20, 0)
                };
            }

            const [{ completionRows, submissionRows }, reviewCandidates] = await Promise.all([
                repository.getAssessmentAggregateMetrics({
                    schoolId,
                    teacherId,
                    sectionIds,
                    filters: query,
                    startUtc: window.startUtc,
                    endUtc: window.endUtc,
                    groupBySection: true
                }),
                repository.getStudentNeedsReviewCandidates({ schoolId, teacherId, filters: query, startUtc: window.startUtc, endUtc: window.endUtc })
            ]);

            const compMap = new Map(completionRows.map((r) => [String(r.sectionId), r]));
            const subMap = new Map(submissionRows.map((r) => [String(r.sectionId), r]));

            const items = sections.map((sec) => {
                const comp = compMap.get(sec.sectionId) ?? {};
                const sub = subMap.get(sec.sectionId) ?? {};
                const needsReviewCount = reviewCandidates.filter((c) => c.sectionId === sec.sectionId).length;
                return {
                    classId: sec.classId,
                    className: sec.className,
                    sectionId: sec.sectionId,
                    sectionName: sec.sectionName,
                    academicYearName: sec.academicYearName,
                    assignmentCount: Number(comp.assignmentCount ?? 0),
                    assessmentAverage: buildMetricEnvelope({
                        formulaKey: "ASSESSMENT_AVERAGE",
                        numerator: Number(sub.totalMarksAwarded ?? 0),
                        denominator: Number(sub.totalPossibleMarks ?? 0),
                        sampleSize: Number(sub.evaluatedAttemptCount ?? 0)
                    }),
                    assessmentCompletionRate: buildMetricEnvelope({
                        formulaKey: "ASSESSMENT_COMPLETION_RATE",
                        numerator: Number(sub.submittedStudentsCount ?? 0),
                        denominator: Number(comp.eligibleAssignedCount ?? 0),
                        sampleSize: Number(comp.assignmentCount ?? 0),
                        minThreshold: 1
                    }),
                    needsReviewCount
                };
            });

            const paged = paginateItems(items, query.page || 1, query.limit || 20);
            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                items: paged.items,
                pagination: paged.pagination
            };
        },

        async getSectionBreakdown({ schoolId, teacherId, classId, sectionId, query = {} }) {
            const section = await assertAuthorizedSection(schoolId, teacherId, classId, sectionId);
            const window = await resolveDateWindow(schoolId, query);
            const secFilters = { ...query, classId, sectionId };

            const [assStats, partStats, topics, assignments] = await Promise.all([
                repository.getAssessmentAggregateMetrics({ schoolId, teacherId, sectionIds: [sectionId], filters: secFilters, startUtc: window.startUtc, endUtc: window.endUtc }),
                repository.getParticipationStats({ schoolId, teacherId, filters: secFilters, startUtc: window.startUtc, endUtc: window.endUtc }),
                repository.getStudentTopicPerformance({ schoolId, teacherId, filters: secFilters, startUtc: window.startUtc, endUtc: window.endUtc }),
                repository.listAssignmentsAnalytics({ schoolId, teacherId, filters: secFilters, startUtc: window.startUtc, endUtc: window.endUtc, offset: 0, limit: 10 })
            ]);

            const comp = assStats.completionRows[0] ?? {};
            const sub = assStats.submissionRows[0] ?? {};

            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                section: {
                    classId: String(section.classId),
                    className: section.className,
                    sectionId: String(section.sectionId),
                    sectionName: section.sectionName
                },
                metrics: {
                    assessmentAverage: buildMetricEnvelope({
                        formulaKey: "ASSESSMENT_AVERAGE",
                        numerator: Number(sub.totalMarksAwarded ?? 0),
                        denominator: Number(sub.totalPossibleMarks ?? 0),
                        sampleSize: Number(sub.evaluatedAttemptCount ?? 0)
                    }),
                    assessmentCompletionRate: buildMetricEnvelope({
                        formulaKey: "ASSESSMENT_COMPLETION_RATE",
                        numerator: Number(sub.submittedStudentsCount ?? 0),
                        denominator: Number(comp.eligibleAssignedCount ?? 0),
                        sampleSize: Number(comp.assignmentCount ?? 0),
                        minThreshold: 1
                    }),
                    classroomParticipationRate: buildMetricEnvelope({
                        formulaKey: "CLASSROOM_PARTICIPATION_RATE",
                        numerator: partStats.deduplicatedResponses,
                        denominator: partStats.eligibleOpportunities,
                        sampleSize: partStats.eligibleOpportunities,
                        minThreshold: 1
                    }),
                    officialAttendanceRate: buildMetricEnvelope({
                        formulaKey: "OFFICIAL_ATTENDANCE_RATE",
                        sourceAvailability: "UNAVAILABLE",
                        unavailableReason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE"
                    })
                },
                topics: topics.map((t) => {
                    const env = buildMetricEnvelope({
                        formulaKey: "TOPIC_PERFORMANCE",
                        numerator: t.awardedMarks,
                        denominator: t.possibleMarks,
                        sampleSize: t.sampleResponses
                    });
                    return {
                        topicId: t.topicId,
                        topicTitle: t.topicTitle,
                        chapterTitle: t.chapterTitle,
                        unitTitle: t.unitTitle,
                        distinctStudents: t.distinctStudents,
                        masteryStatus: classifyStudentStatus(env.value, env.sampleSize),
                        metric: env
                    };
                }),
                recentAssignments: assignments.rows.map((a) => ({
                    assignmentId: String(a.assignmentId),
                    title: a.title,
                    subjectName: a.subjectName,
                    submittedCount: Number(a.submittedCount ?? 0),
                    eligibleCount: Number(a.eligibleCount ?? 0),
                    averagePercentage: Number(a.possibleSum ?? 0) > 0 ? round2((Number(a.awardedSum) / Number(a.possibleSum)) * 100) : null
                }))
            };
        },

        async getSectionStudents({ schoolId, teacherId, userId, classId, sectionId, query = {} }) {
            await assertAuthorizedSection(schoolId, teacherId, classId, sectionId);
            const window = await resolveDateWindow(schoolId, query);
            const offset = (query.page - 1) * query.limit;
            const { rows, total } = await repository.listSectionStudentsMetrics({
                schoolId,
                teacherId,
                sectionId,
                filters: query,
                startUtc: window.startUtc,
                endUtc: window.endUtc,
                offset,
                limit: query.limit
            });

            await repository.recordAuditLog({
                schoolId,
                actorUserId: userId,
                actionType: "SECTION_STUDENTS_ANALYTICS_VIEWED",
                targetType: "SECTION",
                targetReferenceId: sectionId,
                metadata: { page: query.page, limit: query.limit }
            });

            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                items: rows.map((r) => {
                    const avgEnv = buildMetricEnvelope({
                        formulaKey: "ASSESSMENT_AVERAGE",
                        numerator: Number(r.score?.marksAwarded ?? 0),
                        denominator: Number(r.score?.totalMarks ?? 0),
                        sampleSize: Number(r.score?.evaluatedAttempts ?? 0),
                        minThreshold: 1
                    });
                    const compEnv = buildMetricEnvelope({
                        formulaKey: "ASSESSMENT_COMPLETION_RATE",
                        numerator: Number(r.score?.submittedCount ?? 0),
                        denominator: r.assignedCount,
                        sampleSize: r.assignedCount,
                        minThreshold: 1
                    });
                    const partEnv = buildMetricEnvelope({
                        formulaKey: "CLASSROOM_PARTICIPATION_RATE",
                        numerator: Number(r.participation?.responses ?? 0),
                        denominator: Number(r.participation?.opportunities ?? 0),
                        sampleSize: Number(r.participation?.opportunities ?? 0),
                        minThreshold: 1
                    });

                    return {
                        studentId: r.studentId,
                        studentName: r.studentName,
                        rollNumber: r.rollNumber,
                        masteryStatus: classifyStudentStatus(avgEnv.value, avgEnv.sampleSize),
                        assessmentAverage: avgEnv,
                        completionRate: compEnv,
                        participationRate: partEnv,
                        attendanceRate: buildMetricEnvelope({
                            formulaKey: "OFFICIAL_ATTENDANCE_RATE",
                            sourceAvailability: "UNAVAILABLE",
                            unavailableReason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE"
                        })
                    };
                }),
                pagination: buildPaginationMeta(query.page, query.limit, total)
            };
        },

        async getStudentProfile({ schoolId, teacherId, userId, studentId, query = {} }) {
            const student = await repository.findStudentInSchool(schoolId, studentId);
            if (!student) {
                throw new NotFoundError("Student not found");
            }
            const allowed = await repository.checkTeacherStudentAccess(schoolId, teacherId, studentId);
            if (!allowed) {
                throw new ForbiddenError("You are not authorized to view analytics for this student", "STUDENT_ACCESS_DENIED");
            }

            const window = await resolveDateWindow(schoolId, query);
            const [topics, history, partStats] = await Promise.all([
                repository.getStudentTopicPerformance({ schoolId, teacherId, studentId, filters: query, startUtc: window.startUtc, endUtc: window.endUtc }),
                repository.getStudentAssessmentHistory({ schoolId, teacherId, studentId, filters: query, startUtc: window.startUtc, endUtc: window.endUtc }),
                repository.getParticipationStats({ schoolId, teacherId, filters: query, startUtc: window.startUtc, endUtc: window.endUtc, studentId })
            ]);

            let awardedSum = 0;
            let possibleSum = 0;
            let evaluatedCount = 0;
            for (const h of history) {
                if (h.marksAwarded !== null && h.totalMarks !== null && h.totalMarks > 0) {
                    awardedSum += h.marksAwarded;
                    possibleSum += h.totalMarks;
                    evaluatedCount += 1;
                }
            }

            const assessmentAverage = buildMetricEnvelope({
                formulaKey: "ASSESSMENT_AVERAGE",
                numerator: awardedSum,
                denominator: possibleSum,
                sampleSize: evaluatedCount,
                minThreshold: 1
            });

            await repository.recordAuditLog({
                schoolId,
                actorUserId: userId,
                actionType: "STUDENT_ANALYTICS_VIEWED",
                targetType: "STUDENT",
                targetReferenceId: studentId
            });

            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                student: {
                    studentId: String(student.studentId),
                    studentName: student.studentName,
                    admissionNumber: student.admissionNumber ?? null
                },
                overallMasteryStatus: classifyStudentStatus(assessmentAverage.value, assessmentAverage.sampleSize),
                metrics: {
                    assessmentAverage,
                    classroomParticipationRate: buildMetricEnvelope({
                        formulaKey: "CLASSROOM_PARTICIPATION_RATE",
                        numerator: partStats.deduplicatedResponses,
                        denominator: partStats.eligibleOpportunities,
                        sampleSize: partStats.eligibleOpportunities,
                        minThreshold: 1
                    }),
                    officialAttendanceRate: buildMetricEnvelope({
                        formulaKey: "OFFICIAL_ATTENDANCE_RATE",
                        sourceAvailability: "UNAVAILABLE",
                        unavailableReason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE"
                    })
                },
                topicMastery: topics.map((t) => {
                    const env = buildMetricEnvelope({
                        formulaKey: "TOPIC_PERFORMANCE",
                        numerator: t.awardedMarks,
                        denominator: t.possibleMarks,
                        sampleSize: t.sampleResponses,
                        minThreshold: 1
                    });
                    return {
                        topicId: t.topicId,
                        topicTitle: t.topicTitle,
                        chapterTitle: t.chapterTitle,
                        unitTitle: t.unitTitle,
                        masteryStatus: classifyStudentStatus(env.value, env.sampleSize),
                        metric: env
                    };
                }),
                assessmentHistory: history
            };
        },

        async getTopicsAnalytics({ schoolId, teacherId, query = {} }) {
            const window = await resolveDateWindow(schoolId, query);
            const rows = await repository.getStudentTopicPerformance({
                schoolId,
                teacherId,
                filters: query,
                startUtc: window.startUtc,
                endUtc: window.endUtc
            });

            const items = rows.map((t) => {
                const env = buildMetricEnvelope({
                    formulaKey: "TOPIC_PERFORMANCE",
                    numerator: t.awardedMarks,
                    denominator: t.possibleMarks,
                    sampleSize: t.sampleResponses
                });
                return {
                    topicId: t.topicId,
                    topicTitle: t.topicTitle,
                    chapterTitle: t.chapterTitle,
                    unitTitle: t.unitTitle,
                    subjectId: t.subjectId,
                    distinctStudents: t.distinctStudents,
                    masteryStatus: classifyStudentStatus(env.value, env.sampleSize),
                    metric: env
                };
            });

            const paged = paginateItems(items, query.page || 1, query.limit || 20);
            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                items: paged.items,
                pagination: paged.pagination
            };
        },

        async getTopicDrilldown({ schoolId, teacherId, topicId, query = {} }) {
            const topic = await repository.findTopicInSchool(schoolId, topicId);
            if (!topic) {
                throw new NotFoundError("Curriculum topic not found");
            }
            const allowed = await repository.checkTeacherSubjectAccess(schoolId, teacherId, topic.subjectId);
            if (!allowed) {
                throw new ForbiddenError("You are not authorized to view analytics for this subject topic", "SUBJECT_ACCESS_DENIED");
            }
            const window = await resolveDateWindow(schoolId, query);
            const [summaryRows, studentRows] = await Promise.all([
                repository.getStudentTopicPerformance({ schoolId, teacherId, filters: { ...query, topicId }, startUtc: window.startUtc, endUtc: window.endUtc }),
                repository.getTopicDrilldownStudents({ schoolId, teacherId, topicId, filters: query, startUtc: window.startUtc, endUtc: window.endUtc })
            ]);
            const agg = summaryRows[0];
            const metric = agg
                ? buildMetricEnvelope({
                    formulaKey: "TOPIC_PERFORMANCE",
                    numerator: agg.awardedMarks,
                    denominator: agg.possibleMarks,
                    sampleSize: agg.sampleResponses
                })
                : buildMetricEnvelope({ formulaKey: "TOPIC_PERFORMANCE", numerator: 0, denominator: 0, sampleSize: 0 });

            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                topic: {
                    topicId: String(topic.topicId),
                    topicTitle: topic.topicTitle,
                    chapterTitle: topic.chapterTitle,
                    unitTitle: topic.unitTitle
                },
                masteryStatus: classifyStudentStatus(metric.value, metric.sampleSize),
                metric,
                students: studentRows.map((s) => {
                    const sEnv = buildMetricEnvelope({
                        formulaKey: "TOPIC_PERFORMANCE",
                        numerator: s.awardedMarks,
                        denominator: s.possibleMarks,
                        sampleSize: s.sampleResponses,
                        minThreshold: 1
                    });
                    return {
                        studentId: s.studentId,
                        studentName: s.studentName,
                        masteryStatus: classifyStudentStatus(sEnv.value, sEnv.sampleSize),
                        metric: sEnv
                    };
                })
            };
        },

        async getAssessmentsAnalytics({ schoolId, teacherId, query = {} }) {
            const window = await resolveDateWindow(schoolId, query);
            const offset = ((query.page || 1) - 1) * (query.limit || 20);
            const { rows, total } = await repository.listAssignmentsAnalytics({
                schoolId,
                teacherId,
                filters: query,
                startUtc: window.startUtc,
                endUtc: window.endUtc,
                offset,
                limit: query.limit || 20
            });

            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                items: rows.map((r) => ({
                    assignmentId: String(r.assignmentId),
                    publicId: r.publicId,
                    title: r.title,
                    assessmentType: r.assessmentType,
                    className: r.className,
                    sectionName: r.sectionName,
                    subjectName: r.subjectName,
                    assignmentStatus: r.assignmentStatus,
                    availableUntil: r.availableUntil ? new Date(r.availableUntil).toISOString() : null,
                    completionRate: buildMetricEnvelope({
                        formulaKey: "ASSESSMENT_COMPLETION_RATE",
                        numerator: Number(r.submittedCount ?? 0),
                        denominator: Number(r.eligibleCount ?? 0),
                        sampleSize: Number(r.eligibleCount ?? 0),
                        minThreshold: 1
                    }),
                    averageScore: buildMetricEnvelope({
                        formulaKey: "ASSESSMENT_AVERAGE",
                        numerator: Number(r.awardedSum ?? 0),
                        denominator: Number(r.possibleSum ?? 0),
                        sampleSize: Number(r.evaluatedCount ?? 0)
                    }),
                    scoreDistribution: {
                        band90Plus: Number(r.band90Plus ?? 0),
                        band75To89: Number(r.band75To89 ?? 0),
                        band50To74: Number(r.band50To74 ?? 0),
                        bandBelow50: Number(r.bandBelow50 ?? 0)
                    }
                })),
                pagination: buildPaginationMeta(query.page || 1, query.limit || 20, total)
            };
        },

        async getAssignmentDrilldown({ schoolId, teacherId, assignmentId, query = {} }) {
            const assignment = await repository.findAssignmentForTeacher(schoolId, teacherId, assignmentId);
            if (!assignment) {
                throw new NotFoundError("Assessment assignment not found");
            }
            if (String(assignment.teacherId) !== String(teacherId)) {
                throw new ForbiddenError("You do not own this assessment assignment", "ASSIGNMENT_OWNERSHIP_REQUIRED");
            }
            const window = query.from && query.to ? await resolveDateWindow(schoolId, query) : null;
            const questions = await repository.getAssignmentQuestionBreakdown({
                schoolId,
                assignmentId,
                startUtc: window?.startUtc ?? null,
                endUtc: window?.endUtc ?? null
            });
            return {
                assignment: {
                    assignmentId: String(assignment.assignmentId),
                    title: assignment.title,
                    assessmentType: assignment.assessmentType,
                    className: assignment.className,
                    sectionName: assignment.sectionName,
                    subjectName: assignment.subjectName,
                    totalMarks: Number(assignment.totalMarks ?? 0)
                },
                questionAnalytics: questions.map((q) => {
                    const possibleTotal = q.maxMarks * q.evaluatedResponses;
                    return {
                        questionVersionId: q.questionVersionId,
                        sortOrder: q.sortOrder,
                        questionType: q.questionType,
                        topicId: q.topicId,
                        topicTitle: q.topicTitle,
                        maxMarks: q.maxMarks,
                        evaluatedResponses: q.evaluatedResponses,
                        averagePercentage: possibleTotal > 0 ? round2((q.awardedSum / possibleTotal) * 100) : null
                    };
                })
            };
        },

        async getReviewQueue({ schoolId, teacherId, query = {} }) {
            const window = await resolveDateWindow(schoolId, query);
            const [students, topics] = await Promise.all([
                repository.getStudentNeedsReviewCandidates({ schoolId, teacherId, filters: query, startUtc: window.startUtc, endUtc: window.endUtc }),
                repository.getStudentTopicPerformance({ schoolId, teacherId, filters: query, startUtc: window.startUtc, endUtc: window.endUtc })
            ]);

            const items = [];
            for (const s of students) {
                const pct = round2((s.awardedSum / s.possibleSum) * 100);
                items.push({
                    queueType: "STUDENT_NEEDS_REVIEW",
                    studentId: s.studentId,
                    studentName: s.studentName,
                    sectionId: s.sectionId,
                    sectionName: s.sectionName,
                    className: s.className,
                    averagePercentage: pct,
                    sampleSize: s.evaluatedAttempts,
                    actionPath: `/teacher/analytics/students/${s.studentId}`
                });
            }
            for (const t of topics) {
                if (t.possibleMarks > 0) {
                    const pct = round2((t.awardedMarks / t.possibleMarks) * 100);
                    if (pct < 50) {
                        items.push({
                            queueType: "TOPIC_CONCEPT_GAP",
                            topicId: t.topicId,
                            topicTitle: t.topicTitle,
                            chapterTitle: t.chapterTitle,
                            averagePercentage: pct,
                            sampleSize: t.sampleResponses,
                            distinctStudents: t.distinctStudents,
                            actionPath: `/teacher/analytics/topics/${t.topicId}`
                        });
                    }
                }
            }

            items.sort((a, b) => a.averagePercentage - b.averagePercentage);
            const paged = paginateItems(items, query.page || 1, query.limit || 20);
            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                items: paged.items,
                pagination: paged.pagination
            };
        },

        async getTrends({ schoolId, teacherId, query = {} }) {
            const window = await resolveDateWindow(schoolId, query);
            const rows = await repository.getTrendSeriesRows({
                schoolId,
                teacherId,
                filters: query,
                startUtc: window.startUtc,
                endUtc: window.endUtc,
                granularity: query.granularity || "WEEKLY"
            });

            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                granularity: query.granularity || "WEEKLY",
                series: rows.map((r) => {
                    const avg = buildMetricEnvelope({
                        formulaKey: "ASSESSMENT_AVERAGE",
                        numerator: Number(r.awardedSum ?? 0),
                        denominator: Number(r.possibleSum ?? 0),
                        sampleSize: Number(r.evaluatedAttempts ?? 0),
                        minThreshold: 1
                    });
                    return {
                        periodBucket: r.periodBucket,
                        submittedCount: Number(r.submittedCount ?? 0),
                        assessmentAverage: avg
                    };
                })
            };
        },

        // Cross-Module Helper for Module 02 (My Classes academic-summary adapter)
        async getStudentMasterySummaryForTeacher({ schoolId, teacherId, studentId }) {
            const topics = await repository.getStudentTopicPerformance({ schoolId, teacherId, studentId });
            let awarded = 0;
            let possible = 0;
            let samples = 0;
            const conceptMastery = topics.map((t) => {
                awarded += t.awardedMarks;
                possible += t.possibleMarks;
                samples += t.sampleResponses;
                const pct = t.possibleMarks > 0 ? round2((t.awardedMarks / t.possibleMarks) * 100) : null;
                return {
                    topicId: t.topicId,
                    topicTitle: t.topicTitle,
                    percentage: pct,
                    status: classifyStudentStatus(pct, t.sampleResponses)
                };
            });
            const overallPercentage = possible > 0 ? round2((awarded / possible) * 100) : null;
            return {
                overallMasteryStatus: classifyStudentStatus(overallPercentage, samples),
                overallTopicPercentage: overallPercentage,
                conceptMastery
            };
        }
    };
};

export const analyticsService = createAnalyticsService();
