import { NotFoundError } from "../../../core/errors/not-found.error.js";
import { resolveSafeTimezone } from "../../../core/utils/date-timezone.js";
import { studentContextRepository } from "../repositories/student-context.repository.js";

const REVISION_ELIGIBLE_STATUSES = new Set(["ACTIVE", "GRADUATED", "TRANSFERRED"]);

export const createStudentContextService = ({
    repository = studentContextRepository
} = {}) => ({
    async getStudentContext({ schoolId, studentId }) {
        const [studentRow, enrollments] = await Promise.all([
            repository.findStudentAndSchool(schoolId, studentId),
            repository.listStudentEnrollments(schoolId, studentId)
        ]);

        if (!studentRow) {
            throw new NotFoundError("Authenticated student context could not be resolved");
        }

        const timezone = resolveSafeTimezone(studentRow.schoolTimezone);
        const activeRow = enrollments.find(
            (e) => e.status === "ACTIVE" && e.isCurrentAcademicYear
        ) ?? null;

        const activeEnrollment = activeRow
            ? {
                enrollmentId: activeRow.enrollmentId,
                academicYearId: activeRow.academicYearId,
                academicYearName: activeRow.academicYearName,
                classId: activeRow.classId,
                className: activeRow.className,
                sectionId: activeRow.sectionId,
                sectionName: activeRow.sectionName,
                rollNumber: activeRow.rollNumber,
                status: activeRow.status,
                enrolledAt: activeRow.enrolledAt
            }
            : null;

        const previousEnrollments = enrollments
            .filter((e) => {
                if (activeRow && e.enrollmentId === activeRow.enrollmentId) {
                    return false;
                }
                return !e.isCurrentAcademicYear && REVISION_ELIGIBLE_STATUSES.has(e.status);
            })
            .map((e) => ({
                enrollmentId: e.enrollmentId,
                academicYearId: e.academicYearId,
                academicYearName: e.academicYearName,
                classId: e.classId,
                className: e.className,
                sectionId: e.sectionId,
                sectionName: e.sectionName,
                rollNumber: e.rollNumber,
                status: e.status,
                enrolledAt: e.enrolledAt
            }));

        return {
            student: {
                userId: String(studentRow.userId),
                name: studentRow.name,
                preferredName: studentRow.preferredName ?? null,
                email: studentRow.email,
                admissionNumber: studentRow.admissionNumber ?? null,
                lastLoginAt: studentRow.lastLoginAt ? new Date(studentRow.lastLoginAt).toISOString() : null
            },
            school: {
                schoolId: String(studentRow.schoolId),
                schoolCode: studentRow.schoolCode,
                schoolName: studentRow.schoolName,
                timezone
            },
            profileMeta: {
                bio: studentRow.bio ?? null,
                profileMediaAssetId: studentRow.profileMediaAssetId ? String(studentRow.profileMediaAssetId) : null,
                version: Number(studentRow.profileVersion ?? 1),
                updatedAt: studentRow.profileUpdatedAt ? new Date(studentRow.profileUpdatedAt).toISOString() : null
            },
            activeEnrollment,
            previousEnrollments,
            accessStatus: activeEnrollment ? "ACTIVE_ENROLLMENT" : "NO_ACTIVE_ENROLLMENT"
        };
    }
});

export const studentContextService = createStudentContextService();
