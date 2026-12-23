import { Router } from "express";

import { initializeModuleWiring } from "../../modules/wiring.js";
import healthRoutes from "../../modules/health/health.routes.js";
import authRoutes from "../../modules/auth/auth.routes.js";
import classesRoutes from "../../modules/classes/classes.routes.js";
import mediaRoutes from "../../modules/media/media.routes.js";
import liveClassroomRoutes from "../../modules/live-classroom/classroom.routes.js";
import assessmentsRoutes from "../../modules/assessments/assessments.routes.js";
import notificationsRoutes from "../../modules/notifications/notifications.routes.js";
import { teacherRouter, teacherRootRouter } from "../../modules/teacher/index.js";
import { studentRouter } from "../../modules/student/index.js";
import { courseAdminRouter } from "../../modules/course-admin/index.js";

initializeModuleWiring();

const router = Router();

// Shared infrastructure & domain entrypoints
router.use("/health", healthRoutes);
router.use("/auth", authRoutes);
router.use("/classes", classesRoutes);

// Separated Teacher, Student & Course Admin modules
router.use("/teacher", teacherRouter);
router.use("/teacher", mediaRoutes); // Shared media storage ticket endpoint preserves legacy /teacher/media/storage/:token path
router.use("/student", studentRouter);
router.use("/course-admin", courseAdminRouter);

// Root-prefixed Teacher & Shared domain routes (/api/v1/*)
router.use("/", teacherRootRouter);
router.use("/", liveClassroomRoutes);
router.use("/", assessmentsRoutes);
router.use("/", notificationsRoutes);

export default router;
