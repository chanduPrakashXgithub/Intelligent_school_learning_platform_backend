import { Router } from "express";

import studentDashboardRoutes from "./routes/student-dashboard.routes.js";
import studentProfileRoutes from "./routes/student-profile.routes.js";
import studentPreferencesRoutes from "./routes/student-preferences.routes.js";
import studentLearningRoutes from "./routes/student-learning.routes.js";
import studentAssessmentRoutes from "./routes/student-assessment.routes.js";
import studentTimetableRoutes from "./routes/student-timetable.routes.js";
import studentLiveClassRoutes from "./routes/student-live-class.routes.js";
import studentProgressRoutes from "./routes/student-progress.routes.js";
import studentNotificationRoutes from "./routes/student-notification.routes.js";

/**
 * Unified Student Module router mounted under `/api/v1/student`.
 */
export function createStudentRouter() {
    const router = Router();
    router.use("/", studentDashboardRoutes);
    router.use("/", studentProfileRoutes);
    router.use("/", studentPreferencesRoutes);
    router.use("/", studentLearningRoutes);
    router.use("/", studentAssessmentRoutes);
    router.use("/", studentTimetableRoutes);
    router.use("/", studentLiveClassRoutes);
    router.use("/", studentProgressRoutes);
    router.use("/", studentNotificationRoutes);
    return router;
}

export const studentRouter = createStudentRouter();

export default studentRouter;
