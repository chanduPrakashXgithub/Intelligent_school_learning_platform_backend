import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";

import {
    listClassesSchema,
    classIdParamSchema,
    sectionSubjectsParamsSchema,
    sectionStudentsSchema,
    searchStudentsSchema,
    studentIdParamSchema
} from "../validators/teacher-classes.validator.js";

import {
    teacherClassesController,
    createTeacherClassesController
} from "../controllers/teacher-classes.controller.js";

export function createTeacherClassesRouter(
    controller = teacherClassesController,
    middlewareOverrides = {}
) {
    const router = Router();

    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeTeacher = middlewareOverrides.authorizeTeacher ?? authorizeRole(USER_ROLES.TEACHER);
    const guard = [auth, tenant, authorizeTeacher];

    router.get(
        "/classes",
        ...guard,
        validate(listClassesSchema),
        controller.listClasses
    );

    router.get(
        "/classes/:classId",
        ...guard,
        validate(classIdParamSchema),
        controller.getClassOverview
    );

    router.get(
        "/classes/:classId/sections",
        ...guard,
        validate(classIdParamSchema),
        controller.listClassSections
    );

    router.get(
        "/classes/:classId/sections/:sectionId/subjects",
        ...guard,
        validate(sectionSubjectsParamsSchema),
        controller.listSectionSubjects
    );

    router.get(
        "/sections/:sectionId/students",
        ...guard,
        validate(sectionStudentsSchema),
        controller.getSectionStudents
    );

    router.get(
        "/students",
        ...guard,
        validate(searchStudentsSchema),
        controller.searchStudents
    );

    router.get(
        "/students/:studentId",
        ...guard,
        validate(studentIdParamSchema),
        controller.getStudentProfile
    );

    router.get(
        "/students/:studentId/academic-summary",
        ...guard,
        validate(studentIdParamSchema),
        controller.getStudentAcademicSummary
    );

    return router;
}

export { createTeacherClassesController };
export default createTeacherClassesRouter();
