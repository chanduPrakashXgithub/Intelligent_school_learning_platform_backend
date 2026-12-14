import { addDaysIsoDate, getSchoolDate, resolveSafeTimezone } from "../../../core/utils/date-timezone.js";
import { studentContextService } from "./student-context.service.js";
import { studentTimetableService } from "./student-timetable.service.js";
import { studentLearningService } from "./student-learning.service.js";
import { assessmentsService } from "../../assessments/assessments.service.js";
import { liveClassroomService } from "../../live-classroom/classroom.service.js";
import { notificationsService } from "../../notifications/notifications.service.js";
import { studentProgressService } from "./student-progress.service.js";

export const createStudentDashboardService = ({
    contextService = studentContextService,
    adapters = {}
} = {}) => {
    const resolvedAdapters = {
        getTodaySchedule: (schoolId, studentId, date) =>
            studentTimetableService.getTodayScheduleForDashboard(schoolId, studentId, date),
        getUpcomingSchedule: (schoolId, studentId, fromDate, days) =>
            studentTimetableService.getUpcomingScheduleForDashboard(schoolId, studentId, fromDate, days),
        getContinueLearning: (schoolId, studentId) =>
            studentLearningService.getResumeItem({ schoolId, studentId }),
        getEnrolledSubjects: (schoolId, studentId) =>
            studentLearningService.listSubjects({ schoolId, studentId, query: { learningScope: "CURRENT" } }),
        getAssessments: (schoolId, studentId) =>
            assessmentsService.listStudentAssessments({
                schoolId,
                studentId,
                query: { status: "ALL", page: 1, limit: 10 }
            }),
        getLiveSessions: (schoolId, studentId) =>
            liveClassroomService.listSessions({
                schoolId,
                userId: studentId,
                role: "STUDENT",
                query: { status: "ALL", page: 1, limit: 10 }
            }),
        getNotifications: (schoolId, studentId) =>
            notificationsService.getRecentAlertsForDashboard(schoolId, studentId, 5),
        getProgressOverview: (schoolId, studentId) =>
            studentProgressService.getOverview({ schoolId, studentId, query: {} }),
        ...adapters
    };

    return {
        async getEnrollment({ schoolId, studentId }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            return {
                student: {
                    userId: ctx.student.userId,
                    name: ctx.student.name,
                    preferredName: ctx.student.preferredName,
                    email: ctx.student.email,
                    admissionNumber: ctx.student.admissionNumber
                },
                school: ctx.school,
                activeEnrollment: ctx.activeEnrollment,
                previousEnrollments: ctx.previousEnrollments,
                accessStatus: ctx.accessStatus
            };
        },

        async getDashboard({ schoolId, studentId, query = {} }) {
            const ctx = await contextService.getStudentContext({ schoolId, studentId });
            const schoolTimezone = resolveSafeTimezone(ctx.school.timezone);
            const resolvedDate = query.date || getSchoolDate(schoolTimezone);
            const upcomingDays = query.upcomingDays ?? 7;

            const [
                todayRes,
                upcomingRes,
                resumeRes,
                subjectsRes,
                assessmentsRes,
                sessionsRes,
                notificationsRes,
                progressRes
            ] = await Promise.allSettled([
                ctx.activeEnrollment
                    ? resolvedAdapters.getTodaySchedule(schoolId, studentId, resolvedDate)
                    : Promise.resolve([]),
                ctx.activeEnrollment
                    ? resolvedAdapters.getUpcomingSchedule(schoolId, studentId, addDaysIsoDate(resolvedDate, 1), upcomingDays)
                    : Promise.resolve([]),
                resolvedAdapters.getContinueLearning(schoolId, studentId),
                ctx.activeEnrollment
                    ? resolvedAdapters.getEnrolledSubjects(schoolId, studentId)
                    : Promise.resolve({ subjects: [] }),
                resolvedAdapters.getAssessments(schoolId, studentId),
                ctx.activeEnrollment
                    ? resolvedAdapters.getLiveSessions(schoolId, studentId)
                    : Promise.resolve({ sessions: [] }),
                resolvedAdapters.getNotifications(schoolId, studentId),
                resolvedAdapters.getProgressOverview(schoolId, studentId)
            ]);

            const timetableAvailable = todayRes.status === "fulfilled" && upcomingRes.status === "fulfilled";
            const timetableStatus = (todayRes.status === "rejected" && upcomingRes.status === "rejected")
                ? "UNAVAILABLE"
                : (timetableAvailable ? "AVAILABLE" : "PARTIAL");

            const todayClasses = todayRes.status === "fulfilled" ? todayRes.value : [];
            const upcomingClasses = upcomingRes.status === "fulfilled" ? upcomingRes.value : [];

            const learningAvailable = resumeRes.status === "fulfilled" && subjectsRes.status === "fulfilled";
            const learningStatus = (resumeRes.status === "rejected" && subjectsRes.status === "rejected")
                ? "UNAVAILABLE"
                : (learningAvailable ? "AVAILABLE" : "PARTIAL");
            const continueLearning = resumeRes.status === "fulfilled" ? (resumeRes.value?.item ?? null) : null;
            const enrolledSubjects = subjectsRes.status === "fulfilled" ? (subjectsRes.value?.subjects ?? []) : [];

            const assessmentsAvailable = assessmentsRes.status === "fulfilled";
            const upcomingAssessments = assessmentsAvailable
                ? (assessmentsRes.value?.items || [])
                    .filter((a) => ["SCHEDULED", "ACTIVE"].includes(a.assignmentStatus))
                    .slice(0, 6)
                : [];

            const liveAvailable = sessionsRes.status === "fulfilled";
            const liveSessions = liveAvailable
                ? (sessionsRes.value?.sessions || [])
                    .filter((s) => ["CREATED", "WAITING", "LIVE", "RECONNECTING"].includes(s.sessionStatus))
                    .slice(0, 6)
                : [];

            const notificationsAvailable = notificationsRes.status === "fulfilled";
            const recentNotifications = notificationsAvailable ? (notificationsRes.value?.items ?? []) : [];
            const unreadNotificationsCount = notificationsAvailable
                ? Number(notificationsRes.value?.unreadCount ?? 0)
                : null;

            const progressAvailable = progressRes.status === "fulfilled";
            const progressOverview = progressAvailable ? progressRes.value : null;
            const progressSummary = progressAvailable
                ? {
                    overallMasteryStatus: progressOverview.overallMasteryStatus,
                    releasedAssessmentsAverage: progressOverview.metrics?.releasedAssessmentAverage?.value ?? null,
                    releasedAssessmentsCount: progressOverview.metrics?.releasedAssessmentAverage?.sampleSize ?? 0,
                    completedLessonsCount: progressOverview.lessonCounts?.completed ?? 0,
                    inProgressLessonsCount: progressOverview.lessonCounts?.inProgress ?? 0,
                    officialAttendance: {
                        status: "UNAVAILABLE",
                        reason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE"
                    }
                }
                : {
                    overallMasteryStatus: null,
                    releasedAssessmentsAverage: null,
                    releasedAssessmentsCount: null,
                    completedLessonsCount: null,
                    inProgressLessonsCount: null,
                    officialAttendance: {
                        status: "UNAVAILABLE",
                        reason: "OFFICIAL_ATTENDANCE_OUT_OF_SCOPE"
                    }
                };

            return {
                student: {
                    userId: ctx.student.userId,
                    name: ctx.student.name,
                    preferredName: ctx.student.preferredName,
                    admissionNumber: ctx.student.admissionNumber
                },
                schoolTimezone,
                date: resolvedDate,
                accessStatus: ctx.accessStatus,
                activeEnrollment: ctx.activeEnrollment,
                enrolledSubjects,
                todayClasses,
                upcomingClasses,
                continueLearning,
                upcomingAssessments,
                liveSessions,
                recentNotifications,
                unreadNotificationsCount,
                progressSummary,
                sources: {
                    timetable: timetableStatus,
                    learning: learningStatus,
                    assessments: assessmentsAvailable ? "AVAILABLE" : "UNAVAILABLE",
                    liveClassroom: liveAvailable ? "AVAILABLE" : "UNAVAILABLE",
                    notifications: notificationsAvailable ? "AVAILABLE" : "UNAVAILABLE",
                    progress: progressAvailable ? "AVAILABLE" : "UNAVAILABLE"
                },
                generatedAt: new Date().toISOString()
            };
        }
    };
};

export const studentDashboardService = createStudentDashboardService();
