import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";

import {
    timetableViewSchema,
    dayTimetableSchema,
    weekTimetableSchema,
    monthTimetableSchema,
    occurrenceDetailSchema,
    exceptionsListSchema,
    calendarEventDetailSchema,
    timetableFiltersSchema
} from "../validators/teacher-timetable.validator.js";

import {
    teacherTimetableController,
    createTeacherTimetableController
} from "../controllers/teacher-timetable.controller.js";

export function createTeacherTimetableRouter(
    controller = teacherTimetableController,
    middlewareOverrides = {}
) {
    const router = Router();

    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeTeacher = middlewareOverrides.authorizeTeacher ?? authorizeRole(USER_ROLES.TEACHER);
    const guard = [auth, tenant, authorizeTeacher];

    router.get("/timetable", ...guard, validate(timetableViewSchema), controller.getTimetable);
    router.get("/timetable/day", ...guard, validate(dayTimetableSchema), controller.getDayTimetable);
    router.get("/timetable/week", ...guard, validate(weekTimetableSchema), controller.getWeekTimetable);
    router.get("/timetable/month", ...guard, validate(monthTimetableSchema), controller.getMonthCalendar);
    router.get("/timetable/filters", ...guard, validate(timetableFiltersSchema), controller.getFilterMetadata);
    router.get("/timetable/exceptions", ...guard, validate(exceptionsListSchema), controller.getExceptions);
    router.get("/timetable/occurrences/:occurrenceId", ...guard, validate(occurrenceDetailSchema), controller.getOccurrenceDetails);

    router.get("/calendar", ...guard, validate(monthTimetableSchema), controller.getMonthCalendar);
    router.get("/calendar/events/:eventId", ...guard, validate(calendarEventDetailSchema), controller.getCalendarEventDetails);

    return router;
}

export { createTeacherTimetableController };
export default createTeacherTimetableRouter();
