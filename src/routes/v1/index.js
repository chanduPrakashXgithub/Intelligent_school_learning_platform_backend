import { Router } from "express";

import { initializeModuleWiring } from "../../modules/wiring.js";
import healthRoutes from "../../modules/health/health.routes.js";
import authRoutes from "../../modules/auth/auth.routes.js";
import classesRoutes from "../../modules/classes/classes.routes.js";
import teacherDashboardRoutes from "../../modules/teacher-dashboard/dashboard.routes.js";
import teacherClassesRoutes from "../../modules/teacher-classes/classes.routes.js";
import teacherTimetableRoutes from "../../modules/teacher-timetable/timetable.routes.js";
import teachingStudioRoutes from "../../modules/teaching-studio/studio.routes.js";
import mediaRoutes from "../../modules/media/media.routes.js";
import analyticsRoutes from "../../modules/analytics/analytics.routes.js";
import teacherProfileRoutes from "../../modules/teacher-profile/profile.routes.js";
import liveClassroomRoutes from "../../modules/live-classroom/classroom.routes.js";
import assessmentsRoutes from "../../modules/assessments/assessments.routes.js";
import notificationsRoutes from "../../modules/notifications/notifications.routes.js";
import communicationRoutes from "../../modules/communication/communication.routes.js";
import teachingResourcesRoutes from "../../modules/teaching-resources/resources.routes.js";

initializeModuleWiring();

const router = Router();

router.use("/health", healthRoutes);
router.use("/auth", authRoutes);
router.use("/classes", classesRoutes);
router.use("/teacher/dashboard", teacherDashboardRoutes);
router.use("/teacher/analytics", analyticsRoutes);

router.use("/teacher", mediaRoutes);
router.use("/teacher", teacherClassesRoutes);
router.use("/teacher", teacherTimetableRoutes);
router.use("/teacher", teachingStudioRoutes);
router.use("/teacher", teacherProfileRoutes);

router.use("/", liveClassroomRoutes);
router.use("/", assessmentsRoutes);
router.use("/", notificationsRoutes);
router.use("/", communicationRoutes);
router.use("/", teachingResourcesRoutes);

export default router;