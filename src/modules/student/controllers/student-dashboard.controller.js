import { ApiResponse } from "../../../core/http/response.js";
import { studentDashboardService } from "../services/student-dashboard.service.js";

export const createStudentDashboardController = (service = studentDashboardService) => ({
    async getEnrollment(req, res) {
        return ApiResponse.success(res, await service.getEnrollment({
            schoolId: req.context.schoolId,
            studentId: req.user.userId
        }));
    },

    async getDashboard(req, res) {
        return ApiResponse.success(res, await service.getDashboard({
            schoolId: req.context.schoolId,
            studentId: req.user.userId,
            query: req.validated.query
        }));
    }
});

export const studentDashboardController = createStudentDashboardController();
