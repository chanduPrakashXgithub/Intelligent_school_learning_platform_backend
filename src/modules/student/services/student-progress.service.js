import {
    addDaysIsoDate,
    getSchoolDate,
    localDateTimeToUtcIso,
    resolveSafeTimezone
} from "../../../core/utils/date-timezone.js";
import { ForbiddenError } from "../../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../../core/errors/not-found.error.js";
import { studentContextService } from "./student-context.service.js";
import { studentLearningRepository } from "../repositories/student-learning.repository.js";
import { studentProgressRepository } from "../repositories/student-progress.repository.js";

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

function buildMetricEnvelope({
    formulaKey,
    numerator,
    denominator,
    sampleSize,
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
    return {
        value: round2((Number(numerator) / Number(denominator)) * 100),
        numerator: round2(numerator),
        denominator: round2(denominator),
        sampleSize: Number(sampleSize),
        sufficiencyStatus: "AVAILABLE",
        sourceAvailability,
        formulaKey
    };
}

export const createStudentProgressService = ({
    contextService = studentContextService,
    learningRepo = studentLearningRepository,
    repository = studentProgressRepository
} = {}) => {
    const resolveWindow = (ctx, query = {}) => {
        const timezone = resolveSafeTimezone(ctx.school.timezone);
        const today = getSchoolDate(timezone);
        const from = query.from || addDaysIsoDate(today, -29);
        const to = query.to || today;
        const startUtc = localDateTimeToUtcIso(from, "00:00:00", timezone);
        const endUtc = new Date(Date.parse(localDateTimeToUtcIso(to, "23:59:59", timezone)) + 999).toISOString();
        return { timezone, from, to, startUtc, endUtc };
    };

    const getPermittedEnrollments = (ctx) => {
        const list = [];
        if (ctx.activeEnrollment) list.push(ctx.activeEnrollment);
        if (ctx.previousEnrollments?.length) list.push(...ctx.previousEnrollments);
        return list;
    };

    return {
        async getOverview({ schoolId, studentId, query = {} }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const window = resolveWindow(ctx, query);
            const enrollments = getPermittedEnrollments(ctx);

            const [assessments, completionStats, topicRows, participation, lessonsData] = await Promise.all([
                repository.getStudentAssessmentHistory({
                    schoolId,
                    studentId,
                    subjectId: query.subjectId ?? null,
                    startUtc: window.startUtc,
                    endUtc: window.endUtc
                }),
                repository.getStudentAssessmentCompletionStats({
                    schoolId,
                    studentId,
                    subjectId: query.subjectId ?? null
                }),
                repository.getStudentReleasedTopicPerformance({
                    schoolId,
                    studentId,
                    subjectId: query.subjectId ?? null,
                    startUtc: window.startUtc,
                    endUtc: window.endUtc
                }),
                repository.getStudentClassroomParticipation({
                    schoolId,
                    studentId,
                    subjectId: query.subjectId ?? null,
                    startUtc: window.startUtc,
                    endUtc: window.endUtc
                }),
                learningRepo.listAccessiblePublishedLessons({
                    schoolId,
                    studentId,
                    enrollments,
                    subjectId: query.subjectId ?? null,
                    offset: 0,
                    limit: 500
                })
            ]);

            const releasedAssessments = assessments.filter((a) => a.isReleased && a.totalMarks > 0);
            const awardedSum = releasedAssessments.reduce((s, a) => s + Number(a.marksAwarded ?? 0), 0);
            const possibleSum = releasedAssessments.reduce((s, a) => s + Number(a.totalMarks ?? 0), 0);

            const releasedAssessmentAverage = buildMetricEnvelope({
                formulaKey: "RELEASED_ASSESSMENT_AVERAGE",
                numerator: awardedSum,
                denominator: possibleSum,
                sampleSize: releasedAssessments.length
            });

            const assessmentCompletionRate = buildMetricEnvelope({
                formulaKey: "ASSESSMENT_COMPLETION_RATE",
                numerator: completionStats.submittedCount,
                denominator: completionStats.assignedCount,
                sampleSize: completionStats.assignedCount
            });

            const completedLessons = lessonsData.rows.filter((l) => l.progressState === "COMPLETED").length;
            const inProgressLessons = lessonsData.rows.filter((l) => l.progressState === "IN_PROGRESS").length;
            const lessonCompletionRate = buildMetricEnvelope({
                formulaKey: "LESSON_COMPLETION_RATE",
                numerator: completedLessons,
                denominator: lessonsData.total,
                sampleSize: lessonsData.total
            });

            const classroomParticipationRate = buildMetricEnvelope({
                formulaKey: "CLASSROOM_PARTICIPATION_RATE",
                numerator: participation.responses,
                denominator: participation.opportunities,
                sampleSize: participation.opportunities
            });

            const officialAttendanceRate = buildMetricEnvelope({
                formulaKey: "OFFICIAL_ATTENDANCE_RATE",
                sourceAvailability: "UNAVAILABLE",
                unavailableReason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE"
            });

            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                accessStatus: ctx.accessStatus,
                activeEnrollment: ctx.activeEnrollment,
                overallMasteryStatus: classifyStudentStatus(
                    releasedAssessmentAverage.value,
                    releasedAssessmentAverage.sampleSize
                ),
                metrics: {
                    releasedAssessmentAverage,
                    assessmentCompletionRate,
                    lessonCompletionRate,
                    classroomParticipationRate,
                    officialAttendanceRate
                },
                lessonCounts: {
                    totalAccessible: lessonsData.total,
                    completed: completedLessons,
                    inProgress: inProgressLessons,
                    notStarted: Math.max(0, lessonsData.total - completedLessons - inProgressLessons)
                },
                topicMastery: topicRows.map((t) => {
                    const metric = buildMetricEnvelope({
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
                        masteryStatus: classifyStudentStatus(metric.value, metric.sampleSize),
                        metric
                    };
                }),
                recentAssessments: assessments.slice(0, 15),
                recentLessons: lessonsData.rows
                    .filter((l) => l.progressState !== "NOT_STARTED")
                    .slice(0, 10)
            };
        },

        async getSubjectsProgress({ schoolId, studentId, query = {} }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const window = resolveWindow(ctx, query);
            const enrollments = getPermittedEnrollments(ctx);

            const [assessments, lessonsData] = await Promise.all([
                repository.getStudentAssessmentHistory({
                    schoolId,
                    studentId,
                    startUtc: window.startUtc,
                    endUtc: window.endUtc
                }),
                learningRepo.listAccessiblePublishedLessons({
                    schoolId,
                    studentId,
                    enrollments,
                    offset: 0,
                    limit: 500
                })
            ]);

            const subjectMap = new Map();
            const ensureSubject = (id, name, code) => {
                if (!subjectMap.has(id)) {
                    subjectMap.set(id, {
                        subjectId: id,
                        subjectName: name,
                        subjectCode: code,
                        awardedSum: 0,
                        possibleSum: 0,
                        releasedCount: 0,
                        lessonsTotal: 0,
                        lessonsCompleted: 0,
                        lessonsInProgress: 0,
                        topicIds: new Set()
                    });
                }
                return subjectMap.get(id);
            };

            for (const l of lessonsData.rows) {
                const sub = ensureSubject(l.subjectId, l.subjectName, l.subjectCode);
                sub.lessonsTotal += 1;
                if (l.progressState === "COMPLETED") sub.lessonsCompleted += 1;
                if (l.progressState === "IN_PROGRESS") sub.lessonsInProgress += 1;
                if (l.primaryTopicId) sub.topicIds.add(l.primaryTopicId);
            }

            for (const a of assessments) {
                const sub = ensureSubject(a.subjectId, a.subjectName, a.subjectCode);
                if (a.isReleased && a.totalMarks > 0) {
                    sub.awardedSum += Number(a.marksAwarded ?? 0);
                    sub.possibleSum += Number(a.totalMarks ?? 0);
                    sub.releasedCount += 1;
                }
            }

            const subjects = [...subjectMap.values()]
                .map((s) => {
                    const avg = buildMetricEnvelope({
                        formulaKey: "RELEASED_ASSESSMENT_AVERAGE",
                        numerator: s.awardedSum,
                        denominator: s.possibleSum,
                        sampleSize: s.releasedCount
                    });
                    return {
                        subjectId: s.subjectId,
                        subjectName: s.subjectName,
                        subjectCode: s.subjectCode,
                        masteryStatus: classifyStudentStatus(avg.value, avg.sampleSize),
                        releasedAssessmentAverage: avg,
                        lessonsTotal: s.lessonsTotal,
                        lessonsCompleted: s.lessonsCompleted,
                        lessonsInProgress: s.lessonsInProgress,
                        topicCount: s.topicIds.size
                    };
                })
                .sort((a, b) => a.subjectName.localeCompare(b.subjectName));

            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                accessStatus: ctx.accessStatus,
                subjects
            };
        },

        async getTopicProgress({ schoolId, studentId, topicId, query = {} }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const topic = await repository.findTopicWithHierarchy(schoolId, topicId);
            if (!topic) {
                throw new NotFoundError("Curriculum topic not found");
            }

            const enrollments = getPermittedEnrollments(ctx);
            const classAllowed = enrollments.some((e) => String(e.classId) === String(topic.classId));
            if (!classAllowed) {
                throw new ForbiddenError("You do not have access to progress for this topic", "TOPIC_ACCESS_DENIED");
            }

            const restrictionMap = await learningRepo.listSectionAssignedSubjectIds(schoolId, enrollments);
            const subjectAllowed = enrollments.some((e) => {
                if (String(e.classId) !== String(topic.classId)) return false;
                const allowed = restrictionMap.get(`${e.sectionId}:${e.academicYearId}`);
                return allowed === null || (allowed && allowed.has(String(topic.subjectId)));
            });
            if (!subjectAllowed) {
                throw new ForbiddenError("You do not have access to progress for this subject topic", "TOPIC_ACCESS_DENIED");
            }

            const window = resolveWindow(ctx, query);
            const [topicPerf, lessonsData] = await Promise.all([
                repository.getStudentReleasedTopicPerformance({
                    schoolId,
                    studentId,
                    topicId,
                    startUtc: window.startUtc,
                    endUtc: window.endUtc
                }),
                learningRepo.listAccessiblePublishedLessons({
                    schoolId,
                    studentId,
                    enrollments,
                    topicId,
                    offset: 0,
                    limit: 100
                })
            ]);

            const agg = topicPerf[0] ?? null;
            const assessmentEvidence = agg
                ? buildMetricEnvelope({
                    formulaKey: "TOPIC_PERFORMANCE",
                    numerator: agg.awardedMarks,
                    denominator: agg.possibleMarks,
                    sampleSize: agg.sampleResponses
                })
                : buildMetricEnvelope({
                    formulaKey: "TOPIC_PERFORMANCE",
                    numerator: 0,
                    denominator: 0,
                    sampleSize: 0
                });

            return {
                window: { from: window.from, to: window.to, timezone: window.timezone },
                topic: {
                    topicId: topic.topicId,
                    topicTitle: topic.topicTitle,
                    description: topic.description ?? null,
                    chapterTitle: topic.chapterTitle,
                    unitTitle: topic.unitTitle,
                    subjectId: topic.subjectId,
                    subjectName: topic.subjectName,
                    subjectCode: topic.subjectCode
                },
                masteryStatus: classifyStudentStatus(assessmentEvidence.value, assessmentEvidence.sampleSize),
                assessmentEvidence,
                objectives: topic.objectives,
                lessons: lessonsData.rows
            };
        }
    };
};

export const studentProgressService = createStudentProgressService();
