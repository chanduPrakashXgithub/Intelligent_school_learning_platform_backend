import { teacherClassesService } from "./teacher/services/teacher-classes.service.js";
import { teacherTimetableService } from "./teacher/services/teacher-timetable.service.js";
import { studioService } from "./teacher/services/teaching-studio.service.js";
import { liveClassroomService } from "./live-classroom/classroom.service.js";
import { assessmentsService } from "./assessments/assessments.service.js";
import { analyticsService } from "./teacher/services/teacher-analytics.service.js";
import { notificationsService } from "./notifications/notifications.service.js";

let initialized = false;

export function initializeModuleWiring() {
    if (initialized) {
        return;
    }

    // Wire Module 04 (Teaching Studio) & Module 05 (Live Classroom) overlays into Module 03 (Timetable)
    teacherTimetableService.setOverlayAdapters({
        studioAdapter: {
            getLessonOverlays: (args) => studioService.getLessonOverlaysForTimetable(args)
        },
        classroomAdapter: {
            getSessionOverlays: (args) => liveClassroomService.getSessionOverlaysForTimetable(args)
        }
    });

    // Wire Module 08 (Notifications) dispatcher into Module 06 (Assessments)
    assessmentsService.setNotificationDispatcher(
        (payload) => notificationsService.createAndDispatchNotification(payload)
    );

    // Wire Module 06 (Assessments) & Module 07 (Analytics) summaries into Module 02 (My Classes & Students)
    teacherClassesService.setAcademicAdapter({
        async getStudentAcademicSummary({ schoolId, teacherId, studentId }) {
            const [assessmentResult, masteryResult] = await Promise.allSettled([
                assessmentsService.getStudentAssessmentSummary({
                    schoolId,
                    studentId,
                    teacherId,
                    limit: 10
                }),
                analyticsService.getStudentMasterySummaryForTeacher({
                    schoolId,
                    teacherId,
                    studentId
                })
            ]);

            const recentAssessments = assessmentResult.status === "fulfilled"
                ? assessmentResult.value
                : [];
            const masteryData = masteryResult.status === "fulfilled"
                ? masteryResult.value
                : null;

            const scoredAssessments = recentAssessments.filter(
                (a) => a.percentage !== null && a.percentage !== undefined && ["GRADED", "RELEASED"].includes(a.resultStatus)
            );
            let overallGrade = null;
            if (scoredAssessments.length > 0) {
                const avgPct = scoredAssessments.reduce((acc, a) => acc + Number(a.percentage), 0) / scoredAssessments.length;
                overallGrade = {
                    averagePercentage: Math.round(avgPct * 100) / 100,
                    evaluatedCount: scoredAssessments.length,
                    latestGradeLabel: scoredAssessments[0].gradeLabel ?? null,
                    masteryStatus: masteryData?.overallMasteryStatus ?? null
                };
            }

            return {
                recentAssessments,
                conceptMastery: masteryData?.conceptMastery ?? [],
                overallGrade,
                sourceStatus: {
                    assessment: assessmentResult.status === "fulfilled" ? "AVAILABLE" : "UNAVAILABLE",
                    attendance: "UNAVAILABLE",
                    mastery: masteryResult.status === "fulfilled" ? "AVAILABLE" : "UNAVAILABLE"
                }
            };
        }
    });

    initialized = true;
}
