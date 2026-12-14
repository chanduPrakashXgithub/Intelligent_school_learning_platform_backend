import { teacherClassesRepository } from "../repositories/teacher-classes.repository.js";
import { buildPaginationMeta, getSchoolDate } from "../../../core/utils/date-timezone.js";
import { ForbiddenError } from "../../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../../core/errors/not-found.error.js";

const DEFAULT_ACADEMIC_ADAPTER = {
    async getStudentAcademicSummary() {
        return {
            recentAssessments: [],
            conceptMastery: [],
            overallGrade: null,
            sourceStatus: {
                assessment: "UNAVAILABLE",
                attendance: "UNAVAILABLE",
                mastery: "UNAVAILABLE"
            }
        };
    }
};

export const createTeacherClassesService = ({
    repository = teacherClassesRepository,
    academicAdapter = DEFAULT_ACADEMIC_ADAPTER
} = {}) => {
    let dynamicAcademicAdapter = academicAdapter;

    const getTodayDateForSchool = async (schoolId) => {
        const tz = await repository.getSchoolTimezone(schoolId);
        return getSchoolDate(tz);
    };

    const assertSectionAssigned = async (schoolId, teacherId, sectionId) => {
        const section = await repository.findSectionInSchool(schoolId, sectionId);
        if (!section) {
            throw new NotFoundError("Section not found");
        }
        const schoolDate = await getTodayDateForSchool(schoolId);
        const assigned = await repository.isTeacherAssignedToSection(schoolId, teacherId, sectionId, schoolDate);
        if (!assigned) {
            throw new ForbiddenError(
                "You are not assigned to this section",
                "SECTION_ASSIGNMENT_REQUIRED"
            );
        }
        return { section, schoolDate };
    };

    const assertClassAssigned = async (schoolId, teacherId, classId) => {
        const cls = await repository.findClassInSchool(schoolId, classId);
        if (!cls) {
            throw new NotFoundError("Class not found");
        }
        const schoolDate = await getTodayDateForSchool(schoolId);
        const assigned = await repository.isTeacherAssignedToClass(schoolId, teacherId, classId, schoolDate);
        if (!assigned) {
            throw new ForbiddenError(
                "You are not assigned to any active section in this class",
                "CLASS_ACCESS_DENIED"
            );
        }
        return { cls, schoolDate };
    };

    return {
        setAcademicAdapter(nextAdapter) {
            if (nextAdapter) {
                dynamicAcademicAdapter = nextAdapter;
            }
        },

        async isTeacherAssignedToSection(schoolId, teacherId, sectionId) {
            const schoolDate = await getTodayDateForSchool(schoolId);
            return repository.isTeacherAssignedToSection(schoolId, teacherId, sectionId, schoolDate);
        },

        async isTeacherAssignedToSubjectSection(schoolId, teacherId, sectionId, subjectId) {
            const schoolDate = await getTodayDateForSchool(schoolId);
            return repository.isTeacherAssignedToSubjectSection(
                schoolId,
                teacherId,
                sectionId,
                subjectId,
                schoolDate
            );
        },

        async listClasses({ schoolId, teacherId, academicYearId = null }) {
            const schoolDate = await getTodayDateForSchool(schoolId);
            const rows = await repository.listAssignedClasses({
                schoolId,
                teacherId,
                academicYearId,
                schoolDate
            });

            return rows.map((row) => ({
                classId: String(row.classId),
                className: row.className,
                displayOrder: Number(row.displayOrder),
                assignedSectionsCount: Number(row.assignedSectionsCount),
                academicYear: {
                    id: String(row.academicYearId),
                    name: row.academicYearName
                }
            }));
        },

        async getClassOverview({ schoolId, teacherId, classId }) {
            const { cls, schoolDate } = await assertClassAssigned(schoolId, teacherId, classId);
            const assignedSections = await repository.listAssignedSectionsForClass({
                schoolId,
                teacherId,
                classId,
                schoolDate
            });
            const assignedSubjects = await repository.listAssignedSubjectsForScope({
                schoolId,
                teacherId,
                classId,
                schoolDate
            });

            const totalAssignedStudents = assignedSections.reduce(
                (sum, s) => sum + Number(s.enrolledStudentsCount || 0),
                0
            );
            const firstSection = assignedSections[0] ?? null;

            return {
                classId: String(cls.id),
                className: cls.name,
                displayOrder: Number(cls.displayOrder),
                academicYear: firstSection
                    ? { id: String(firstSection.academicYearId), name: firstSection.academicYearName }
                    : null,
                assignedSections: assignedSections.map((s) => ({
                    sectionId: String(s.sectionId),
                    sectionName: s.sectionName,
                    enrolledStudentsCount: Number(s.enrolledStudentsCount || 0)
                })),
                totalAssignedStudents,
                assignedSubjects: assignedSubjects.map((sub) => ({
                    subjectId: String(sub.subjectId),
                    subjectName: sub.subjectName,
                    subjectCode: sub.subjectCode
                }))
            };
        },

        async listClassSections({ schoolId, teacherId, classId }) {
            const { schoolDate } = await assertClassAssigned(schoolId, teacherId, classId);
            const sections = await repository.listAssignedSectionsForClass({
                schoolId,
                teacherId,
                classId,
                schoolDate
            });

            return sections.map((s) => ({
                sectionId: String(s.sectionId),
                sectionName: s.sectionName,
                classId: String(s.classId),
                className: s.className,
                academicYearId: String(s.academicYearId),
                enrolledStudentsCount: Number(s.enrolledStudentsCount || 0)
            }));
        },

        async listSectionSubjects({ schoolId, teacherId, classId, sectionId }) {
            const { section, schoolDate } = await assertSectionAssigned(schoolId, teacherId, sectionId);
            if (String(section.classId) !== String(classId)) {
                throw new NotFoundError("Section does not belong to the requested class");
            }
            const subjects = await repository.listAssignedSubjectsForScope({
                schoolId,
                teacherId,
                classId,
                sectionId,
                schoolDate
            });
            return subjects.map((sub) => ({
                subjectId: String(sub.subjectId),
                subjectName: sub.subjectName,
                subjectCode: sub.subjectCode
            }));
        },

        async getSectionStudents({ schoolId, teacherId, sectionId, filters = {} }) {
            const { section, schoolDate } = await assertSectionAssigned(schoolId, teacherId, sectionId);

            const status = filters.status ?? filters.enrollmentStatus ?? "ACTIVE";
            const search = filters.search ?? filters.q ?? null;
            const page = filters.page ?? 1;
            const limit = filters.limit ?? 20;

            const { total, rows } = await repository.queryAuthorizedStudents({
                schoolId,
                teacherId,
                schoolDate,
                sectionId,
                academicYearId: filters.academicYearId ?? null,
                subjectId: filters.subjectId ?? null,
                status,
                gender: filters.gender ?? null,
                search,
                sortBy: filters.sortBy ?? "rollNumber",
                sortOrder: filters.sortOrder ?? "asc",
                page,
                limit
            });

            return {
                section: {
                    sectionId: String(section.id),
                    sectionName: section.name,
                    classId: String(section.classId),
                    className: section.className
                },
                students: rows.map((row) => ({
                    studentId: String(row.studentId),
                    admissionNumber: row.admissionNumber ?? null,
                    rollNumber: row.rollNumber ?? null,
                    name: row.name,
                    gender: row.gender ?? null,
                    enrollmentStatus: row.enrollmentStatus,
                    enrolledAt: row.enrolledAt ?? null
                })),
                pagination: buildPaginationMeta(page, limit, total)
            };
        },

        async searchStudents({ schoolId, teacherId, filters = {} }) {
            const schoolDate = await getTodayDateForSchool(schoolId);
            const status = filters.status ?? filters.enrollmentStatus ?? "ACTIVE";
            const search = filters.search ?? filters.q ?? null;
            const page = filters.page ?? 1;
            const limit = filters.limit ?? 20;

            const { total, rows } = await repository.queryAuthorizedStudents({
                schoolId,
                teacherId,
                schoolDate,
                classId: filters.classId ?? null,
                sectionId: filters.sectionId ?? null,
                subjectId: filters.subjectId ?? null,
                academicYearId: filters.academicYearId ?? null,
                status,
                gender: filters.gender ?? null,
                search,
                sortBy: filters.sortBy ?? "name",
                sortOrder: filters.sortOrder ?? "asc",
                page,
                limit
            });

            return {
                students: rows.map((row) => ({
                    studentId: String(row.studentId),
                    admissionNumber: row.admissionNumber ?? null,
                    rollNumber: row.rollNumber ?? null,
                    name: row.name,
                    gender: row.gender ?? null,
                    enrollmentStatus: row.enrollmentStatus,
                    enrolledAt: row.enrolledAt ?? null,
                    sectionId: String(row.sectionId),
                    sectionName: row.sectionName,
                    classId: String(row.classId),
                    className: row.className,
                    academicYearId: String(row.academicYearId)
                })),
                pagination: buildPaginationMeta(page, limit, total)
            };
        },

        async getStudentProfile({ schoolId, teacherId, studentId }) {
            const studentUser = await repository.findStudentInSchool(schoolId, studentId);
            if (!studentUser || Number(studentUser.isActive) !== 1) {
                throw new NotFoundError("Student not found");
            }

            const schoolDate = await getTodayDateForSchool(schoolId);
            const profile = await repository.getStudentProfileForTeacher({
                schoolId,
                teacherId,
                studentId,
                schoolDate
            });

            if (!profile) {
                throw new ForbiddenError(
                    "You do not have access to this student profile",
                    "STUDENT_ACCESS_DENIED"
                );
            }

            return {
                studentId: String(profile.studentId),
                name: profile.name,
                admissionNumber: profile.admissionNumber ?? null,
                rollNumber: profile.rollNumber ?? null,
                gender: profile.gender ?? null,
                dateOfBirth: profile.dateOfBirth ?? null,
                bloodGroup: profile.bloodGroup ?? null,
                currentClass: {
                    classId: String(profile.classId),
                    className: profile.className,
                    sectionId: String(profile.sectionId),
                    sectionName: profile.sectionName,
                    academicYearId: String(profile.academicYearId),
                    academicYearName: profile.academicYearName
                },
                guardian: {
                    name: profile.guardianName ?? null,
                    relationship: profile.guardianRelationship ?? null,
                    phone: profile.guardianPhone ?? null,
                    email: profile.guardianEmail ?? null
                },
                emergencyContact: profile.emergencyContact ?? null,
                enrollmentStatus: profile.enrollmentStatus
            };
        },

        async getStudentAcademicSummary({ schoolId, teacherId, studentId }) {
            const studentUser = await repository.findStudentInSchool(schoolId, studentId);
            if (!studentUser || Number(studentUser.isActive) !== 1) {
                throw new NotFoundError("Student not found");
            }

            const schoolDate = await getTodayDateForSchool(schoolId);
            const profile = await repository.getStudentProfileForTeacher({
                schoolId,
                teacherId,
                studentId,
                schoolDate
            });

            if (!profile) {
                throw new ForbiddenError(
                    "You do not have access to this student summary",
                    "STUDENT_ACCESS_DENIED"
                );
            }

            const academic = await dynamicAcademicAdapter.getStudentAcademicSummary({
                schoolId,
                teacherId,
                studentId,
                sectionId: String(profile.sectionId),
                academicYearId: String(profile.academicYearId)
            });

            return {
                studentId: String(profile.studentId),
                attendanceSummary: null,
                recentAssessments: academic.recentAssessments ?? [],
                conceptMastery: academic.conceptMastery ?? [],
                overallGrade: academic.overallGrade ?? null,
                sourceStatus: {
                    assessment: academic.sourceStatus?.assessment ?? "UNAVAILABLE",
                    attendance: "UNAVAILABLE",
                    mastery: academic.sourceStatus?.mastery ?? "UNAVAILABLE"
                }
            };
        }
    };
};

export const teacherClassesService = createTeacherClassesService();
