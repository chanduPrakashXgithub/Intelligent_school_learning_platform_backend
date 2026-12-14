import { ApiResponse } from "../../../core/http/response.js";
import { teacherClassesService } from "../services/teacher-classes.service.js";

export const createTeacherClassesController = (service = teacherClassesService) => ({
    async listClasses(req, res) {
        const data = await service.listClasses({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            academicYearId: req.validated.query.academicYearId ?? null
        });
        return ApiResponse.success(res, data);
    },

    async getClassOverview(req, res) {
        const data = await service.getClassOverview({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            classId: req.validated.params.classId
        });
        return ApiResponse.success(res, data);
    },

    async listClassSections(req, res) {
        const data = await service.listClassSections({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            classId: req.validated.params.classId
        });
        return ApiResponse.success(res, data);
    },

    async listSectionSubjects(req, res) {
        const data = await service.listSectionSubjects({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            classId: req.validated.params.classId,
            sectionId: req.validated.params.sectionId
        });
        return ApiResponse.success(res, data);
    },

    async getSectionStudents(req, res) {
        const data = await service.getSectionStudents({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            sectionId: req.validated.params.sectionId,
            filters: req.validated.query
        });
        return ApiResponse.success(res, data);
    },

    async searchStudents(req, res) {
        const data = await service.searchStudents({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            filters: req.validated.query
        });
        return ApiResponse.success(res, data);
    },

    async getStudentProfile(req, res) {
        const data = await service.getStudentProfile({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            studentId: req.validated.params.studentId
        });
        return ApiResponse.success(res, data);
    },

    async getStudentAcademicSummary(req, res) {
        const data = await service.getStudentAcademicSummary({
            schoolId: req.context.schoolId,
            teacherId: req.user.teacherId,
            studentId: req.validated.params.studentId
        });
        return ApiResponse.success(res, data);
    }
});

export const teacherClassesController = createTeacherClassesController();
