import { ApiResponse } from "../../../core/http/response.js";
import { studentTimetableService } from "../services/student-timetable.service.js";

export const createStudentTimetableController = (service = studentTimetableService) => ({
    async getDayTimetable(req, res) {
        return ApiResponse.success(res, await service.getDayTimetable({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            query: req.validated.query
        }));
    },

    async getWeekTimetable(req, res) {
        return ApiResponse.success(res, await service.getWeekTimetable({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            query: req.validated.query
        }));
    },

    async getMonthTimetable(req, res) {
        return ApiResponse.success(res, await service.getMonthTimetable({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            query: req.validated.query
        }));
    },

    async getOccurrenceDetails(req, res) {
        return ApiResponse.success(res, await service.getOccurrenceDetails({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            occurrenceId: req.validated.params.occurrenceId,
            date: req.validated.query.date ?? null
        }));
    },

    async getCalendarEventDetails(req, res) {
        return ApiResponse.success(res, await service.getCalendarEventDetails({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            eventId: req.validated.params.eventId
        }));
    }
});

export const studentTimetableController = createStudentTimetableController();
