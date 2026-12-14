import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";

import {
    studentDayTimetableSchema,
    studentWeekTimetableSchema,
    studentMonthTimetableSchema,
    studentOccurrenceDetailSchema,
    studentCalendarEventDetailSchema
} from "../validators/student-timetable.validator.js";
import { studentTimetableController } from "../controllers/student-timetable.controller.js";

export function createStudentTimetableRouter(controller = studentTimetableController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeStudent = middlewareOverrides.authorizeStudent ?? authorizeRole(USER_ROLES.STUDENT);

    const guard = [auth, tenant, authorizeStudent];

    router.get("/timetable/day", ...guard, validate(studentDayTimetableSchema), controller.getDayTimetable);
    router.get("/timetable/week", ...guard, validate(studentWeekTimetableSchema), controller.getWeekTimetable);
    router.get("/timetable/month", ...guard, validate(studentMonthTimetableSchema), controller.getMonthTimetable);
    router.get("/timetable/occurrences/:occurrenceId", ...guard, validate(studentOccurrenceDetailSchema), controller.getOccurrenceDetails);
    router.get("/timetable/events/:eventId", ...guard, validate(studentCalendarEventDetailSchema), controller.getCalendarEventDetails);

    return router;
}

export default createStudentTimetableRouter();
