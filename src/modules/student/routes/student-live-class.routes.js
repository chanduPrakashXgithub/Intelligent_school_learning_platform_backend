import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";
import { executeQuery } from "../../../core/database/query.js";
import { ApiResponse } from "../../../core/http/response.js";

import {
    listSessionsSchema,
    sessionIdParamSchema
} from "../../live-classroom/classroom.validator.js";
import { liveClassroomController } from "../../live-classroom/classroom.controller.js";

export function createStudentLiveClassRouter(controller = liveClassroomController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeStudent = middlewareOverrides.authorizeStudent ?? authorizeRole(USER_ROLES.STUDENT);

    const guard = [auth, tenant, authorizeStudent];

    router.get("/live-classroom/sessions", ...guard, validate(listSessionsSchema), controller.listSessions);
    router.post("/live-classroom/sessions/:sessionId/join", ...guard, validate(sessionIdParamSchema), controller.joinSession);
    router.get("/live-classroom/sessions/:sessionId/summary", ...guard, validate(sessionIdParamSchema), controller.getSessionSummary);

    router.get("/live-classroom/recordings", ...guard, async (req, res, next) => {
        try {
            const sid = String(req.context.schoolId);
            const studentId = String(req.user.userId);
            const rows = await executeQuery(
                `SELECT cr.id, cr.title, cr.external_url AS externalUrl, cr.duration_seconds AS durationSeconds,
                        cr.created_at AS createdAt, cs.id AS sessionId, cs.session_title AS sessionTitle,
                        s.name AS subjectName, u.name AS teacherName
                 FROM classroom_recordings cr
                 INNER JOIN classroom_sessions cs ON cs.school_id = cr.school_id AND cs.id = cr.session_id
                 INNER JOIN student_enrollments se ON se.school_id = cs.school_id AND se.section_id = cs.section_id AND se.academic_year_id = cs.academic_year_id
                 INNER JOIN subjects s ON s.school_id = cs.school_id AND s.id = cs.subject_id
                 INNER JOIN users u ON u.school_id = cs.school_id AND u.id = cs.teacher_id
                 WHERE cr.school_id = ?
                   AND se.student_id = ?
                   AND se.status = 'ACTIVE'
                   AND cr.visibility = 'SECTION_STUDENTS'
                   AND cr.status = 'READY'
                 ORDER BY cr.created_at DESC LIMIT 50`,
                [sid, studentId]
            );
            return ApiResponse.success(res, { items: rows.map((r) => ({ ...r, id: String(r.id), sessionId: String(r.sessionId) })) });
        } catch (err) {
            return next(err);
        }
    });

    return router;
}

export default createStudentLiveClassRouter();
