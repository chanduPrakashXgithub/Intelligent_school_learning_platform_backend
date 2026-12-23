import { Router } from "express";
import courseAdminRoutes, { createCourseAdminRouter } from "./routes/course-admin.routes.js";
import courseAdminPlatformRoutes from "./routes/course-admin-platform.routes.js";

const combined = Router();
combined.use("/", courseAdminPlatformRoutes);
combined.use("/", courseAdminRoutes);

export const courseAdminRouter = combined;
export { createCourseAdminRouter };
export default courseAdminRouter;
