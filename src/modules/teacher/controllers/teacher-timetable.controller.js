import { ApiResponse } from "../../../core/http/response.js";
import { teacherTimetableService } from "../services/teacher-timetable.service.js";

export const createTeacherTimetableController = (service = teacherTimetableService) => ({
    async getTimetable(req, res) {
        const data = await service.getTimetableView({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        });
        return ApiResponse.success(res, data);
    },

    async getDayTimetable(req, res) {
        const data = await service.getDayTimetable({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        });
        return ApiResponse.success(res, data);
    },

    async getWeekTimetable(req, res) {
        const data = await service.getWeekTimetable({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        });
        return ApiResponse.success(res, data);
    },

    async getMonthCalendar(req, res) {
        const data = await service.getMonthCalendar({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        });
        return ApiResponse.success(res, data);
    },

    async getOccurrenceDetails(req, res) {
        const data = await service.getOccurrenceDetails({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            occurrenceId: req.validated.params.occurrenceId,
            date: req.validated.query.date ?? null
        });
        return ApiResponse.success(res, data);
    },

    async getExceptions(req, res) {
        const data = await service.getExceptions({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            query: req.validated.query
        });
        return ApiResponse.success(res, data);
    },

    async getFilterMetadata(req, res) {
        const data = await service.getFilterMetadata({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId
        });
        return ApiResponse.success(res, data);
    },

    async getCalendarEventDetails(req, res) {
        const data = await service.getCalendarEventDetails({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            eventId: req.validated.params.eventId
        });
        return ApiResponse.success(res, data);
    }
});

export const teacherTimetableController = createTeacherTimetableController();
