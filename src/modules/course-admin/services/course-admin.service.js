import { withTransaction } from "../../../core/database/transaction.js";
import { buildPaginationMeta } from "../../../core/utils/date-timezone.js";
import { ConflictError } from "../../../core/errors/conflict.error.js";
import { ForbiddenError } from "../../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../../core/errors/unprocessable-entity.error.js";
import { changeUserPassword } from "../../auth/auth.service.js";
import { notificationsService } from "../../notifications/notifications.service.js";
import { courseAdminRepository } from "../repositories/course-admin.repository.js";

function mapDbError(error, duplicateMessage = "Record already exists") {
    if (error?.code === "ER_DUP_ENTRY" || error?.errno === 1062) {
        return new ConflictError(duplicateMessage, "DUPLICATE_RECORD");
    }
    return error;
}

export const createCourseAdminService = ({
    repository = courseAdminRepository,
    notifier = notificationsService,
    changePasswordFn = changeUserPassword
} = {}) => {
    async function resolveScope(schoolId, userId) {
        const profile = await repository.getAdminScopeProfile(schoolId, userId);
        if (!profile) {
            throw new NotFoundError("Course Admin profile not found", "COURSE_ADMIN_NOT_FOUND");
        }
        const allowedSubjectIds = profile.isSchoolWide
            ? null
            : profile.scopes.map((s) => s.subjectId);
        return { profile, allowedSubjectIds, scopeMap: new Map(profile.scopes.map((s) => [s.subjectId, s])) };
    }

    function assertCourseInScope(scope, courseId, capability = null) {
        if (scope.profile.isSchoolWide) return;
        const entry = scope.scopeMap.get(String(courseId));
        if (!entry) {
            throw new ForbiddenError("You are not authorized to manage this course", "COURSE_SCOPE_DENIED");
        }
        if (capability && !entry[capability]) {
            throw new ForbiddenError(`Missing course permission: ${capability}`, "COURSE_CAPABILITY_DENIED");
        }
    }

    async function audit(schoolId, actorUserId, action, entityType, entityId, details = null, requestId = null, executor = null) {
        await repository.writeAuditLog({ schoolId, actorUserId, action, entityType, entityId, details, requestId }, executor);
    }

    return {
        async getDashboard({ schoolId, userId }) {
            const scope = await resolveScope(schoolId, userId);
            if (!scope.profile.isSchoolWide && scope.allowedSubjectIds.length === 0) {
                return {
                    profile: {
                        name: scope.profile.name,
                        jobTitle: scope.profile.jobTitle,
                        department: scope.profile.department,
                        schoolName: scope.profile.schoolName,
                        isSchoolWide: false,
                        assignedCourseCount: 0
                    },
                    summary: {
                        coursesTotal: 0, coursesPublished: 0, coursesDraft: 0, coursesArchived: 0,
                        lessonsTotal: 0, lessonsPublished: 0, lessonsDraft: 0,
                        pendingReviews: 0, approvedReviews: 0, rejectedReviews: 0,
                        assignedTeachers: 0, activeEnrollments: 0, lessonCompletionRate: 0
                    },
                    courses: [],
                    recentActivity: []
                };
            }
            const metrics = await repository.getDashboardMetrics(schoolId, scope.allowedSubjectIds);
            return {
                profile: {
                    name: scope.profile.name,
                    jobTitle: scope.profile.jobTitle,
                    department: scope.profile.department,
                    schoolName: scope.profile.schoolName,
                    isSchoolWide: scope.profile.isSchoolWide,
                    assignedCourseCount: scope.allowedSubjectIds ? scope.allowedSubjectIds.length : metrics.summary.coursesTotal
                },
                ...metrics
            };
        },

        async getReferenceData({ schoolId, userId }) {
            await resolveScope(schoolId, userId);
            return repository.getReferenceData(schoolId);
        },

        async getAnalytics({ schoolId, userId, query }) {
            const scope = await resolveScope(schoolId, userId);
            if (query.courseId) {
                assertCourseInScope(scope, query.courseId);
            }
            return repository.getCourseAnalytics(schoolId, {
                courseId: query.courseId,
                classId: query.classId,
                allowedSubjectIds: scope.allowedSubjectIds
            });
        },

        async listAuditLogs({ schoolId, userId, query }) {
            await resolveScope(schoolId, userId);
            const offset = (query.page - 1) * query.limit;
            const { total, items } = await repository.listAuditLogs(schoolId, {
                entityType: query.entityType,
                offset,
                limit: query.limit
            });
            return { items, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        // --- Courses ---
        async listCourses({ schoolId, userId, query }) {
            const scope = await resolveScope(schoolId, userId);
            const offset = (query.page - 1) * query.limit;
            const { total, items } = await repository.listCourses(schoolId, {
                search: query.search,
                status: query.status,
                category: query.category,
                offset,
                limit: query.limit,
                allowedSubjectIds: scope.allowedSubjectIds
            });
            return { items, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        async getCourseDetail({ schoolId, userId, courseId }) {
            const scope = await resolveScope(schoolId, userId);
            const course = await repository.findCourseById(schoolId, courseId);
            if (!course) throw new NotFoundError("Course not found", "COURSE_NOT_FOUND");
            assertCourseInScope(scope, courseId);
            const [curriculum, teachers, lessons] = await Promise.all([
                repository.getCourseCurriculumTree(schoolId, courseId),
                repository.listTeacherAssignments(schoolId, { courseId, offset: 0, limit: 100, allowedSubjectIds: scope.allowedSubjectIds }),
                repository.listLessons(schoolId, { courseId, status: "ALL", offset: 0, limit: 50, allowedSubjectIds: scope.allowedSubjectIds })
            ]);
            return {
                course,
                curriculum,
                teacherAssignments: teachers.items,
                lessons: lessons.items
            };
        },

        async createCourse({ schoolId, userId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            if (!scope.profile.isSchoolWide) {
                throw new ForbiddenError("Only school-wide Course Admins can create new courses", "COURSE_CREATE_DENIED");
            }
            try {
                const courseId = await withTransaction(async (conn) => {
                    const id = await repository.createCourse({
                        schoolId,
                        name: body.name,
                        code: body.code,
                        description: body.description,
                        category: body.category,
                        status: body.status,
                        visibility: body.visibility,
                        ownerUserId: userId
                    }, conn);
                    await audit(schoolId, userId, "COURSE_CREATED", "SUBJECT", id, { name: body.name, code: body.code.toUpperCase(), status: body.status }, requestId, conn);
                    return id;
                });
                return repository.findCourseById(schoolId, courseId);
            } catch (err) {
                throw mapDbError(err, `A course with code "${body.code.toUpperCase()}" already exists`);
            }
        },

        async updateCourse({ schoolId, userId, courseId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const existing = await repository.findCourseById(schoolId, courseId);
            if (!existing) throw new NotFoundError("Course not found", "COURSE_NOT_FOUND");
            assertCourseInScope(scope, courseId);
            try {
                await withTransaction(async (conn) => {
                    await repository.updateCourse(schoolId, courseId, body, conn);
                    await audit(schoolId, userId, "COURSE_UPDATED", "SUBJECT", courseId, body, requestId, conn);
                });
                return repository.findCourseById(schoolId, courseId);
            } catch (err) {
                throw mapDbError(err, "Course code is already in use");
            }
        },

        async changeCourseStatus({ schoolId, userId, courseId, status, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const existing = await repository.findCourseById(schoolId, courseId);
            if (!existing) throw new NotFoundError("Course not found", "COURSE_NOT_FOUND");
            assertCourseInScope(scope, courseId, "canPublish");
            await withTransaction(async (conn) => {
                await repository.updateCourse(schoolId, courseId, { status }, conn);
                await audit(schoolId, userId, `COURSE_${status}`, "SUBJECT", courseId, { previousStatus: existing.status, status }, requestId, conn);
            });
            return repository.findCourseById(schoolId, courseId);
        },

        // --- Curriculum ---
        async getCurriculum({ schoolId, userId, courseId, classId }) {
            const scope = await resolveScope(schoolId, userId);
            const course = await repository.findCourseById(schoolId, courseId);
            if (!course) throw new NotFoundError("Course not found", "COURSE_NOT_FOUND");
            assertCourseInScope(scope, courseId);
            const units = await repository.getCourseCurriculumTree(schoolId, courseId, classId);
            return { course, units };
        },

        async createUnit({ schoolId, userId, courseId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const course = await repository.findCourseById(schoolId, courseId);
            if (!course) throw new NotFoundError("Course not found", "COURSE_NOT_FOUND");
            assertCourseInScope(scope, courseId);
            const cls = await repository.findClassById(schoolId, body.classId);
            if (!cls) throw new NotFoundError("Class not found", "CLASS_NOT_FOUND");
            const unitId = await withTransaction(async (conn) => {
                const id = await repository.createUnit({ schoolId, subjectId: courseId, ...body }, conn);
                await audit(schoolId, userId, "UNIT_CREATED", "CURRICULUM_UNIT", id, { courseId, title: body.title }, requestId, conn);
                return id;
            });
            return repository.findUnitById(schoolId, unitId);
        },

        async updateUnit({ schoolId, userId, unitId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const unit = await repository.findUnitById(schoolId, unitId);
            if (!unit) throw new NotFoundError("Module/Unit not found", "UNIT_NOT_FOUND");
            assertCourseInScope(scope, unit.subjectId);
            await withTransaction(async (conn) => {
                await repository.updateUnit(schoolId, unitId, body, conn);
                await audit(schoolId, userId, "UNIT_UPDATED", "CURRICULUM_UNIT", unitId, body, requestId, conn);
            });
            return repository.findUnitById(schoolId, unitId);
        },

        async deleteUnit({ schoolId, userId, unitId, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const unit = await repository.findUnitById(schoolId, unitId);
            if (!unit) throw new NotFoundError("Module/Unit not found", "UNIT_NOT_FOUND");
            assertCourseInScope(scope, unit.subjectId);
            const children = await repository.countUnitChildren(schoolId, unitId);
            if (children > 0) {
                throw new ConflictError("Cannot delete a module that still contains chapters. Remove or archive its chapters first.", "UNIT_HAS_CHILDREN");
            }
            await withTransaction(async (conn) => {
                await repository.deleteUnit(schoolId, unitId, conn);
                await audit(schoolId, userId, "UNIT_DELETED", "CURRICULUM_UNIT", unitId, { title: unit.title }, requestId, conn);
            });
            return { deleted: true, unitId };
        },

        async createChapter({ schoolId, userId, unitId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const unit = await repository.findUnitById(schoolId, unitId);
            if (!unit) throw new NotFoundError("Module/Unit not found", "UNIT_NOT_FOUND");
            assertCourseInScope(scope, unit.subjectId);
            const chapterId = await withTransaction(async (conn) => {
                const id = await repository.createChapter({ schoolId, unitId, subjectId: unit.subjectId, classId: unit.classId, ...body }, conn);
                await audit(schoolId, userId, "CHAPTER_CREATED", "CURRICULUM_CHAPTER", id, { unitId, title: body.title }, requestId, conn);
                return id;
            });
            return repository.findChapterById(schoolId, chapterId);
        },

        async updateChapter({ schoolId, userId, chapterId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const chapter = await repository.findChapterById(schoolId, chapterId);
            if (!chapter) throw new NotFoundError("Chapter not found", "CHAPTER_NOT_FOUND");
            assertCourseInScope(scope, chapter.subjectId);
            await withTransaction(async (conn) => {
                await repository.updateChapter(schoolId, chapterId, body, conn);
                await audit(schoolId, userId, "CHAPTER_UPDATED", "CURRICULUM_CHAPTER", chapterId, body, requestId, conn);
            });
            return repository.findChapterById(schoolId, chapterId);
        },

        async deleteChapter({ schoolId, userId, chapterId, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const chapter = await repository.findChapterById(schoolId, chapterId);
            if (!chapter) throw new NotFoundError("Chapter not found", "CHAPTER_NOT_FOUND");
            assertCourseInScope(scope, chapter.subjectId);
            const children = await repository.countChapterChildren(schoolId, chapterId);
            if (children > 0) {
                throw new ConflictError("Cannot delete a chapter that still contains topics. Remove its topics first.", "CHAPTER_HAS_CHILDREN");
            }
            await withTransaction(async (conn) => {
                await repository.deleteChapter(schoolId, chapterId, conn);
                await audit(schoolId, userId, "CHAPTER_DELETED", "CURRICULUM_CHAPTER", chapterId, { title: chapter.title }, requestId, conn);
            });
            return { deleted: true, chapterId };
        },

        async createTopic({ schoolId, userId, chapterId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const chapter = await repository.findChapterById(schoolId, chapterId);
            if (!chapter) throw new NotFoundError("Chapter not found", "CHAPTER_NOT_FOUND");
            assertCourseInScope(scope, chapter.subjectId);
            const topicId = await withTransaction(async (conn) => {
                const id = await repository.createTopic({ schoolId, chapterId, ...body }, conn);
                await audit(schoolId, userId, "TOPIC_CREATED", "CURRICULUM_TOPIC", id, { chapterId, title: body.title }, requestId, conn);
                return id;
            });
            return repository.findTopicById(schoolId, topicId);
        },

        async updateTopic({ schoolId, userId, topicId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const topic = await repository.findTopicById(schoolId, topicId);
            if (!topic) throw new NotFoundError("Topic not found", "TOPIC_NOT_FOUND");
            assertCourseInScope(scope, topic.subjectId);
            await withTransaction(async (conn) => {
                await repository.updateTopic(schoolId, topicId, body, conn);
                await audit(schoolId, userId, "TOPIC_UPDATED", "CURRICULUM_TOPIC", topicId, body, requestId, conn);
            });
            return repository.findTopicById(schoolId, topicId);
        },

        async deleteTopic({ schoolId, userId, topicId, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const topic = await repository.findTopicById(schoolId, topicId);
            if (!topic) throw new NotFoundError("Topic not found", "TOPIC_NOT_FOUND");
            assertCourseInScope(scope, topic.subjectId);
            const refs = await repository.countTopicReferences(schoolId, topicId);
            if (refs > 0) {
                throw new ConflictError("Cannot delete a topic referenced by lessons, objectives, or resources.", "TOPIC_IN_USE");
            }
            await withTransaction(async (conn) => {
                await repository.deleteTopic(schoolId, topicId, conn);
                await audit(schoolId, userId, "TOPIC_DELETED", "CURRICULUM_TOPIC", topicId, { title: topic.title }, requestId, conn);
            });
            return { deleted: true, topicId };
        },

        async createObjective({ schoolId, userId, topicId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const topic = await repository.findTopicById(schoolId, topicId);
            if (!topic) throw new NotFoundError("Topic not found", "TOPIC_NOT_FOUND");
            assertCourseInScope(scope, topic.subjectId);
            const id = await withTransaction(async (conn) => {
                const oid = await repository.createObjective({ schoolId, topicId, ...body }, conn);
                await audit(schoolId, userId, "OBJECTIVE_CREATED", "LEARNING_OBJECTIVE", oid, { topicId }, requestId, conn);
                return oid;
            });
            return { id, topicId, ...body };
        },

        async deleteObjective({ schoolId, userId, objectiveId, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const obj = await repository.findObjectiveById(schoolId, objectiveId);
            if (!obj) throw new NotFoundError("Learning objective not found", "OBJECTIVE_NOT_FOUND");
            assertCourseInScope(scope, obj.subjectId);
            await withTransaction(async (conn) => {
                await repository.deleteObjective(schoolId, objectiveId, conn);
                await audit(schoolId, userId, "OBJECTIVE_DELETED", "LEARNING_OBJECTIVE", objectiveId, null, requestId, conn);
            });
            return { deleted: true, objectiveId };
        },

        // --- Lessons ---
        async listLessons({ schoolId, userId, query }) {
            const scope = await resolveScope(schoolId, userId);
            if (query.courseId) assertCourseInScope(scope, query.courseId);
            const offset = (query.page - 1) * query.limit;
            const { total, items } = await repository.listLessons(schoolId, {
                ...query,
                offset,
                limit: query.limit,
                allowedSubjectIds: scope.allowedSubjectIds
            });
            return { items, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        async getLessonDetail({ schoolId, userId, lessonId }) {
            const scope = await resolveScope(schoolId, userId);
            const lesson = await repository.getLessonWithStages(schoolId, lessonId);
            if (!lesson) throw new NotFoundError("Lesson not found", "LESSON_NOT_FOUND");
            assertCourseInScope(scope, lesson.courseId);
            return lesson;
        },

        async createLesson({ schoolId, userId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            assertCourseInScope(scope, body.courseId);
            const [course, cls] = await Promise.all([
                repository.findCourseById(schoolId, body.courseId),
                repository.findClassById(schoolId, body.classId)
            ]);
            if (!course) throw new NotFoundError("Course not found", "COURSE_NOT_FOUND");
            if (!cls) throw new NotFoundError("Class not found", "CLASS_NOT_FOUND");

            const academicYearId = body.academicYearId ?? (await repository.getActiveAcademicYear(schoolId))?.id;
            if (!academicYearId) throw new UnprocessableEntityError("No active academic year found for this school", "NO_ACTIVE_ACADEMIC_YEAR");

            if (body.primaryTopicId) {
                const topic = await repository.findTopicById(schoolId, body.primaryTopicId);
                if (!topic || topic.subjectId !== String(body.courseId)) {
                    throw new UnprocessableEntityError("Primary topic does not belong to the selected course", "INVALID_TOPIC_SCOPE");
                }
            }

            const lessonId = await withTransaction(async (conn) => {
                const id = await repository.createLessonWithDraft({
                    schoolId,
                    academicYearId,
                    createdBy: userId,
                    classId: body.classId,
                    courseId: body.courseId,
                    primaryTopicId: body.primaryTopicId,
                    title: body.title,
                    description: body.description,
                    durationMinutes: body.durationMinutes,
                    initialStageTitle: body.initialStageTitle
                }, conn);
                await audit(schoolId, userId, "LESSON_CREATED", "LESSON", id, { courseId: body.courseId, title: body.title }, requestId, conn);
                return id;
            });
            return repository.getLessonWithStages(schoolId, lessonId);
        },

        async updateLesson({ schoolId, userId, lessonId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const lesson = await repository.findLessonById(schoolId, lessonId);
            if (!lesson) throw new NotFoundError("Lesson not found", "LESSON_NOT_FOUND");
            assertCourseInScope(scope, lesson.courseId);
            if (body.primaryTopicId) {
                const topic = await repository.findTopicById(schoolId, body.primaryTopicId);
                if (!topic || topic.subjectId !== String(lesson.courseId)) {
                    throw new UnprocessableEntityError("Topic does not belong to this lesson's course", "INVALID_TOPIC_SCOPE");
                }
            }
            await withTransaction(async (conn) => {
                await repository.updateLessonMetadata(schoolId, lessonId, lesson.currentDraftVersionId, body, conn);
                await audit(schoolId, userId, "LESSON_UPDATED", "LESSON", lessonId, body, requestId, conn);
            });
            return repository.getLessonWithStages(schoolId, lessonId);
        },

        async addLessonStage({ schoolId, userId, lessonId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const lesson = await repository.findLessonById(schoolId, lessonId);
            if (!lesson) throw new NotFoundError("Lesson not found", "LESSON_NOT_FOUND");
            assertCourseInScope(scope, lesson.courseId);
            const versionId = lesson.currentDraftVersionId;
            if (!versionId) {
                throw new ConflictError("This lesson has no open draft version to edit", "NO_DRAFT_VERSION");
            }
            await withTransaction(async (conn) => {
                const stageId = await repository.createLessonStage({ schoolId, versionId, ...body }, conn);
                await audit(schoolId, userId, "LESSON_STAGE_CREATED", "LESSON_STAGE", stageId, { lessonId, title: body.title }, requestId, conn);
            });
            return repository.getLessonWithStages(schoolId, lessonId);
        },

        async addLessonBlock({ schoolId, userId, lessonId, stageId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const lesson = await repository.findLessonById(schoolId, lessonId);
            if (!lesson) throw new NotFoundError("Lesson not found", "LESSON_NOT_FOUND");
            assertCourseInScope(scope, lesson.courseId);
            const versionId = lesson.currentDraftVersionId;
            if (!versionId) {
                throw new ConflictError("This lesson has no open draft version to edit", "NO_DRAFT_VERSION");
            }
            const belongs = await repository.stageBelongsToVersion(schoolId, stageId, versionId);
            if (!belongs) throw new NotFoundError("Stage not found in lesson draft", "STAGE_NOT_FOUND");

            const contentData = body.blockType === "EXTERNAL_LINK" && body.externalUrl
                ? { url: body.externalUrl, text: body.bodyText ?? "" }
                : { text: body.bodyText ?? "", url: body.externalUrl ?? null };

            await withTransaction(async (conn) => {
                const blockId = await repository.createLessonBlock({
                    schoolId,
                    stageId,
                    blockType: body.blockType,
                    title: body.title,
                    visibility: body.visibility,
                    durationMinutes: body.durationMinutes,
                    contentData
                }, conn);
                await audit(schoolId, userId, "LESSON_BLOCK_CREATED", "LESSON_BLOCK", blockId, { lessonId, stageId, title: body.title }, requestId, conn);
            });
            return repository.getLessonWithStages(schoolId, lessonId);
        },

        async publishLesson({ schoolId, userId, lessonId, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const lesson = await repository.findLessonById(schoolId, lessonId);
            if (!lesson) throw new NotFoundError("Lesson not found", "LESSON_NOT_FOUND");
            assertCourseInScope(scope, lesson.courseId, "canPublish");
            if (!lesson.currentDraftVersionId) {
                throw new ConflictError("Lesson is already published with no pending draft version", "NO_DRAFT_TO_PUBLISH");
            }
            await withTransaction(async (conn) => {
                await repository.publishLessonDraft(schoolId, lessonId, lesson.currentDraftVersionId, userId, conn);
                await audit(schoolId, userId, "LESSON_PUBLISHED", "LESSON", lessonId, { versionId: String(lesson.currentDraftVersionId) }, requestId, conn);
            });
            return repository.getLessonWithStages(schoolId, lessonId);
        },

        async archiveLesson({ schoolId, userId, lessonId, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const lesson = await repository.findLessonById(schoolId, lessonId);
            if (!lesson) throw new NotFoundError("Lesson not found", "LESSON_NOT_FOUND");
            assertCourseInScope(scope, lesson.courseId);
            await withTransaction(async (conn) => {
                await repository.archiveLesson(schoolId, lessonId, conn);
                await audit(schoolId, userId, "LESSON_ARCHIVED", "LESSON", lessonId, { title: lesson.title }, requestId, conn);
            });
            return { archived: true, lessonId };
        },

        // --- Resources & Reviews ---
        async listResources({ schoolId, userId, query }) {
            const scope = await resolveScope(schoolId, userId);
            if (query.courseId) assertCourseInScope(scope, query.courseId);
            const offset = (query.page - 1) * query.limit;
            const { total, items } = await repository.listResources(schoolId, {
                ...query,
                offset,
                limit: query.limit,
                allowedSubjectIds: scope.allowedSubjectIds
            });
            return { items, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        async createResource({ schoolId, userId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            assertCourseInScope(scope, body.courseId);
            const course = await repository.findCourseById(schoolId, body.courseId);
            if (!course) throw new NotFoundError("Course not found", "COURSE_NOT_FOUND");
            const id = await withTransaction(async (conn) => {
                const resId = await repository.createResource({ schoolId, ...body, createdBy: userId }, conn);
                await audit(schoolId, userId, "RESOURCE_CREATED", "CONTENT_ITEM", resId, { courseId: body.courseId, title: body.title }, requestId, conn);
                return resId;
            });
            return repository.findResourceById(schoolId, id);
        },

        async updateResource({ schoolId, userId, contentItemId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const resource = await repository.findResourceById(schoolId, contentItemId);
            if (!resource) throw new NotFoundError("Resource not found", "RESOURCE_NOT_FOUND");
            assertCourseInScope(scope, resource.courseId);
            await withTransaction(async (conn) => {
                await repository.updateResource(schoolId, contentItemId, body, conn);
                await audit(schoolId, userId, "RESOURCE_UPDATED", "CONTENT_ITEM", contentItemId, body, requestId, conn);
            });
            return repository.findResourceById(schoolId, contentItemId);
        },

        async archiveResource({ schoolId, userId, contentItemId, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const resource = await repository.findResourceById(schoolId, contentItemId);
            if (!resource) throw new NotFoundError("Resource not found", "RESOURCE_NOT_FOUND");
            assertCourseInScope(scope, resource.courseId);
            await withTransaction(async (conn) => {
                await repository.archiveResource(schoolId, contentItemId, conn);
                await audit(schoolId, userId, "RESOURCE_ARCHIVED", "CONTENT_ITEM", contentItemId, { title: resource.title }, requestId, conn);
            });
            return { archived: true, contentItemId };
        },

        async listResourceReviews({ schoolId, userId, query }) {
            const scope = await resolveScope(schoolId, userId);
            const offset = (query.page - 1) * query.limit;
            const { total, items } = await repository.listResourceReviews(schoolId, {
                status: query.status,
                offset,
                limit: query.limit,
                allowedSubjectIds: scope.allowedSubjectIds
            });
            return { items, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        async decideResourceReview({ schoolId, userId, reviewRequestId, decision, feedback, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const review = await repository.findReviewRequestById(schoolId, reviewRequestId);
            if (!review) throw new NotFoundError("Resource review request not found", "REVIEW_NOT_FOUND");
            assertCourseInScope(scope, review.courseId, "canPublish");
            if (review.reviewStatus !== "PENDING_REVIEW") {
                throw new ConflictError("This review request has already been decided", "REVIEW_ALREADY_DECIDED");
            }
            await withTransaction(async (conn) => {
                await repository.decideReviewRequest({
                    schoolId,
                    reviewRequestId,
                    contentItemId: review.contentItemId,
                    contentItemVersionId: review.contentItemVersionId,
                    decision,
                    reviewerId: userId,
                    feedback
                }, conn);
                await audit(schoolId, userId, `RESOURCE_REVIEW_${decision}`, "RESOURCE_REVIEW", reviewRequestId, { contentItemId: review.contentItemId, feedback }, requestId, conn);
            });
            // Notify submitting teacher (best effort — never fails transaction)
            await notifier.createAndDispatchNotification({
                schoolId,
                recipientUserIds: [review.submittedBy],
                category: "RESOURCE",
                eventType: decision === "APPROVED" ? "RESOURCE_APPROVED" : "RESOURCE_REJECTED",
                title: decision === "APPROVED" ? `Resource approved: ${review.resourceTitle}` : `Resource requires revision: ${review.resourceTitle}`,
                body: feedback || (decision === "APPROVED" ? "Your submitted teaching resource is now approved for school use." : "Please review feedback and resubmit."),
                sourceType: "CONTENT_ITEM",
                sourceId: review.contentItemId,
                actionPath: "/teacher/resources",
                sourceEventId: `review:${reviewRequestId}:${decision}`
            }).catch(() => {});
            return { reviewRequestId, decision, feedback: feedback ?? null };
        },

        // --- Teacher Assignments ---
        async listTeacherAssignments({ schoolId, userId, query }) {
            const scope = await resolveScope(schoolId, userId);
            if (query.courseId) assertCourseInScope(scope, query.courseId);
            const offset = (query.page - 1) * query.limit;
            const { total, items } = await repository.listTeacherAssignments(schoolId, {
                ...query,
                offset,
                limit: query.limit,
                allowedSubjectIds: scope.allowedSubjectIds
            });
            return { items, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        async createTeacherAssignment({ schoolId, userId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            assertCourseInScope(scope, body.courseId, "canAssignTeachers");
            const [teacher, course, section] = await Promise.all([
                repository.findTeacherInSchool(schoolId, body.teacherId),
                repository.findCourseById(schoolId, body.courseId),
                repository.findSectionById(schoolId, body.sectionId)
            ]);
            if (!teacher) throw new NotFoundError("Teacher not found in school", "TEACHER_NOT_FOUND");
            if (!course) throw new NotFoundError("Course not found", "COURSE_NOT_FOUND");
            if (!section) throw new NotFoundError("Section not found", "SECTION_NOT_FOUND");
            if (body.startDate && body.endDate && body.endDate < body.startDate) {
                throw new UnprocessableEntityError("End date must be on or after start date", "INVALID_DATE_RANGE");
            }
            const academicYearId = body.academicYearId ?? section.academicYearId;
            try {
                const assignmentId = await withTransaction(async (conn) => {
                    const id = await repository.createTeacherAssignment({
                        schoolId,
                        teacherId: body.teacherId,
                        courseId: body.courseId,
                        sectionId: body.sectionId,
                        academicYearId,
                        startDate: body.startDate,
                        endDate: body.endDate
                    }, conn);
                    await audit(schoolId, userId, "TEACHER_ASSIGNED_COURSE", "TEACHER_SUBJECT_ASSIGNMENT", id, { teacherId: body.teacherId, courseId: body.courseId, sectionId: body.sectionId }, requestId, conn);
                    return id;
                });
                await notifier.createAndDispatchNotification({
                    schoolId,
                    recipientUserIds: [body.teacherId],
                    category: "SYSTEM",
                    eventType: "COURSE_ASSIGNED",
                    title: `New course assignment: ${course.name}`,
                    body: `You have been assigned to teach ${course.name} (${course.code}).`,
                    sourceType: "SUBJECT",
                    sourceId: course.id,
                    actionPath: "/teacher/classes",
                    sourceEventId: `tsa:${assignmentId}`
                }).catch(() => {});
                return { id: assignmentId, teacherId: body.teacherId, courseId: body.courseId, sectionId: body.sectionId, academicYearId, isActive: true };
            } catch (err) {
                throw mapDbError(err, "This teacher is already assigned to this course and section");
            }
        },

        async updateTeacherAssignment({ schoolId, userId, assignmentId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const existing = await repository.findTeacherAssignmentById(schoolId, assignmentId);
            if (!existing) throw new NotFoundError("Teacher course assignment not found", "ASSIGNMENT_NOT_FOUND");
            assertCourseInScope(scope, existing.courseId, "canAssignTeachers");
            await withTransaction(async (conn) => {
                await repository.updateTeacherAssignment(schoolId, assignmentId, body, conn);
                await audit(schoolId, userId, "TEACHER_ASSIGNMENT_UPDATED", "TEACHER_SUBJECT_ASSIGNMENT", assignmentId, body, requestId, conn);
            });
            return repository.findTeacherAssignmentById(schoolId, assignmentId);
        },

        async deleteTeacherAssignment({ schoolId, userId, assignmentId, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            const existing = await repository.findTeacherAssignmentById(schoolId, assignmentId);
            if (!existing) throw new NotFoundError("Teacher course assignment not found", "ASSIGNMENT_NOT_FOUND");
            assertCourseInScope(scope, existing.courseId, "canAssignTeachers");
            await withTransaction(async (conn) => {
                await repository.deleteTeacherAssignment(schoolId, assignmentId, conn);
                await audit(schoolId, userId, "TEACHER_ASSIGNMENT_REMOVED", "TEACHER_SUBJECT_ASSIGNMENT", assignmentId, { teacherId: existing.teacherId, courseId: existing.courseId }, requestId, conn);
            });
            return { deleted: true, assignmentId };
        },

        // --- Enrollments ---
        async listEnrollments({ schoolId, userId, query }) {
            await resolveScope(schoolId, userId);
            const offset = (query.page - 1) * query.limit;
            const { total, items } = await repository.listEnrollments(schoolId, { ...query, offset, limit: query.limit });
            return { items, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        async createEnrollment({ schoolId, userId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            if (!scope.profile.isSchoolWide && !scope.profile.scopes.some((s) => s.canManageEnrollments)) {
                throw new ForbiddenError("You do not have permission to manage student enrollments", "ENROLLMENT_PERMISSION_DENIED");
            }
            const [student, section] = await Promise.all([
                repository.findStudentInSchool(schoolId, body.studentId),
                repository.findSectionById(schoolId, body.sectionId)
            ]);
            if (!student) throw new NotFoundError("Student not found in school", "STUDENT_NOT_FOUND");
            if (!section) throw new NotFoundError("Section not found", "SECTION_NOT_FOUND");
            const academicYearId = body.academicYearId ?? section.academicYearId;
            try {
                const enrollmentId = await withTransaction(async (conn) => {
                    const id = await repository.createEnrollment({
                        schoolId,
                        studentId: body.studentId,
                        sectionId: body.sectionId,
                        academicYearId,
                        rollNumber: body.rollNumber
                    }, conn);
                    await audit(schoolId, userId, "STUDENT_ENROLLED", "STUDENT_ENROLLMENT", id, { studentId: body.studentId, sectionId: body.sectionId }, requestId, conn);
                    return id;
                });
                return repository.findEnrollmentById(schoolId, enrollmentId);
            } catch (err) {
                throw mapDbError(err, "Student is already enrolled for this academic year");
            }
        },

        async updateEnrollment({ schoolId, userId, enrollmentId, body, requestId }) {
            const scope = await resolveScope(schoolId, userId);
            if (!scope.profile.isSchoolWide && !scope.profile.scopes.some((s) => s.canManageEnrollments)) {
                throw new ForbiddenError("You do not have permission to manage student enrollments", "ENROLLMENT_PERMISSION_DENIED");
            }
            const existing = await repository.findEnrollmentById(schoolId, enrollmentId);
            if (!existing) throw new NotFoundError("Enrollment record not found", "ENROLLMENT_NOT_FOUND");
            if (body.sectionId) {
                const sec = await repository.findSectionById(schoolId, body.sectionId);
                if (!sec) throw new NotFoundError("Target section not found", "SECTION_NOT_FOUND");
            }
            await withTransaction(async (conn) => {
                await repository.updateEnrollment(schoolId, enrollmentId, body, conn);
                await audit(schoolId, userId, "STUDENT_ENROLLMENT_UPDATED", "STUDENT_ENROLLMENT", enrollmentId, body, requestId, conn);
            });
            return repository.findEnrollmentById(schoolId, enrollmentId);
        },

        // --- Announcements ---
        async listAnnouncements({ schoolId, userId, query }) {
            await resolveScope(schoolId, userId);
            const offset = (query.page - 1) * query.limit;
            const { total, items } = await repository.listAnnouncements(schoolId, { ...query, offset, limit: query.limit });
            return { items, pagination: buildPaginationMeta(query.page, query.limit, total) };
        },

        async createAnnouncement({ schoolId, userId, body, requestId }) {
            await resolveScope(schoolId, userId);
            if (body.audienceScope === "SECTION") {
                if (!body.sectionId) throw new UnprocessableEntityError("Section ID is required for section-scoped announcements", "SECTION_REQUIRED");
                const sec = await repository.findSectionById(schoolId, body.sectionId);
                if (!sec) throw new NotFoundError("Section not found", "SECTION_NOT_FOUND");
            }
            const activeYear = await repository.getActiveAcademicYear(schoolId);
            if (!activeYear) throw new UnprocessableEntityError("No active academic year found for this school", "NO_ACTIVE_ACADEMIC_YEAR");
            const announcementId = await withTransaction(async (conn) => {
                const id = await repository.createAnnouncement({
                    schoolId,
                    academicYearId: activeYear.id,
                    authorUserId: userId,
                    title: body.title,
                    body: body.body,
                    audienceScope: body.audienceScope,
                    sectionId: body.audienceScope === "SECTION" ? body.sectionId : null,
                    priority: body.priority,
                    publishNow: body.publishNow
                }, conn);
                await audit(schoolId, userId, "ANNOUNCEMENT_CREATED", "ANNOUNCEMENT", id, { title: body.title, audienceScope: body.audienceScope }, requestId, conn);
                return id;
            });

            if (body.publishNow) {
                const recipients = await repository.listAudienceUserIds(schoolId, body.audienceScope, body.sectionId);
                await notifier.createAndDispatchNotification({
                    schoolId,
                    recipientUserIds: recipients,
                    category: "COMMUNICATION",
                    eventType: "ANNOUNCEMENT_PUBLISHED",
                    title: body.title,
                    body: body.body.slice(0, 220),
                    sourceType: "ANNOUNCEMENT",
                    sourceId: announcementId,
                    sourceEventId: `course-admin-ann:${announcementId}`
                }).catch(() => {});
            }

            return { id: announcementId, title: body.title, status: body.publishNow ? "PUBLISHED" : "DRAFT", audienceScope: body.audienceScope };
        },

        async archiveAnnouncement({ schoolId, userId, announcementId, requestId }) {
            await resolveScope(schoolId, userId);
            const ok = await repository.archiveAnnouncement(schoolId, announcementId);
            if (!ok) throw new NotFoundError("Announcement not found", "ANNOUNCEMENT_NOT_FOUND");
            await audit(schoolId, userId, "ANNOUNCEMENT_ARCHIVED", "ANNOUNCEMENT", announcementId, null, requestId);
            return { archived: true, announcementId };
        },

        // --- Profile, Preferences & Security ---
        async getProfile({ schoolId, userId }) {
            const { profile } = await resolveScope(schoolId, userId);
            return profile;
        },

        async updateProfile({ schoolId, userId, body, requestId }) {
            const { profile } = await resolveScope(schoolId, userId);
            if (body.expectedVersion !== undefined && Number(body.expectedVersion) !== Number(profile.version)) {
                throw new ConflictError("Profile was modified in another session. Please refresh.", "PROFILE_VERSION_CONFLICT");
            }
            return withTransaction(async (conn) => {
                const updated = await repository.upsertProfile(schoolId, userId, body, conn);
                await audit(schoolId, userId, "PROFILE_UPDATED", "USER_PROFILE", userId, body, requestId, conn);
                return updated;
            });
        },

        async getPreferences({ schoolId, userId }) {
            return repository.getUserPreferences(schoolId, userId);
        },

        async patchPreferences({ schoolId, userId, body }) {
            return repository.patchUserPreferences(schoolId, userId, body);
        },

        async listSessions({ schoolId, userId }) {
            return { sessions: await repository.listActiveSessions(schoolId, userId) };
        },

        async changePassword({ schoolId, userId, currentPassword, newPassword, requestId }) {
            const result = await changePasswordFn({
                schoolId,
                userId,
                currentPassword,
                newPassword
            });
            await audit(schoolId, userId, "PASSWORD_CHANGED", "USER_SECURITY", userId, null, requestId);
            return result;
        }
    };
};

export const courseAdminService = createCourseAdminService();
