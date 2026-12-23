import { Router } from "express";

import teacherDashboardRoutes from "./routes/teacher-dashboard.routes.js";
import teacherClassesRoutes from "./routes/teacher-classes.routes.js";
import teacherTimetableRoutes from "./routes/teacher-timetable.routes.js";
import teachingStudioRoutes from "./routes/teaching-studio.routes.js";
import teacherAnalyticsRoutes from "./routes/teacher-analytics.routes.js";
import teacherProfileRoutes from "./routes/teacher-profile.routes.js";
import teacherCommunicationRoutes from "./routes/teacher-communication.routes.js";
import teachingResourcesRoutes from "./routes/teaching-resources.routes.js";
import lessonStudioRoutes from "../lesson-studio/lesson-studio.routes.js";
import teacherWorkspaceRoutes from "../lesson-studio/teacher-workspace.routes.js";

/**
 * Routes mounted under `/api/v1/teacher`.
 */
export function createTeacherRouter() {
    const router = Router();
    router.use("/dashboard", teacherDashboardRoutes);
    router.use("/analytics", teacherAnalyticsRoutes);
    router.use("/", teacherClassesRoutes);
    router.use("/", teacherTimetableRoutes);
    router.use("/", teachingStudioRoutes);
    router.use("/lesson-studio", lessonStudioRoutes);
    router.use("/workspace", teacherWorkspaceRoutes);
    router.use("/", teacherProfileRoutes);
    return router;
}

/**
 * Teacher-owned feature routes that already declare full prefixes under `/api/v1`
 * (e.g. `/teacher/communication/*`, `/teacher/resources/*`, `/content-items/*`, `/lessons/:lessonId/resource-attachments`).
 */
export function createTeacherRootRouter() {
    const router = Router();
    router.use("/", teacherCommunicationRoutes);
    router.use("/", teachingResourcesRoutes);
    return router;
}

export const teacherRouter = createTeacherRouter();
export const teacherRootRouter = createTeacherRootRouter();

export default teacherRouter;
