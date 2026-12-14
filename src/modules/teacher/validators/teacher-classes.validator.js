import { z } from "zod";

const positiveIdSchema = z.string().trim().regex(/^[1-9]\d*$/, "Must be a positive integer string");

const emptyBody = z.object({}).strict();
const emptyParams = z.object({}).strict();

const enrollmentStatusSchema = z.enum([
    "ACTIVE",
    "TRANSFERRED",
    "GRADUATED",
    "WITHDRAWN",
    "INACTIVE",
    "ALL"
]);

export const listClassesSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        academicYearId: positiveIdSchema.optional()
    }).strict()
});

export const classIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        classId: positiveIdSchema
    }).strict(),
    query: z.object({}).strict()
});

export const sectionSubjectsParamsSchema = z.object({
    body: emptyBody,
    params: z.object({
        classId: positiveIdSchema,
        sectionId: positiveIdSchema
    }).strict(),
    query: z.object({}).strict()
});

export const sectionStudentsSchema = z.object({
    body: emptyBody,
    params: z.object({
        sectionId: positiveIdSchema
    }).strict(),
    query: z.object({
        q: z.string().trim().max(100).optional(),
        search: z.string().trim().max(100).optional(),
        status: enrollmentStatusSchema.optional(),
        enrollmentStatus: enrollmentStatusSchema.optional(),
        academicYearId: positiveIdSchema.optional(),
        subjectId: positiveIdSchema.optional(),
        gender: z.enum(["MALE", "FEMALE", "OTHER"]).optional(),
        sortBy: z.enum(["rollNumber", "name", "admissionNumber"]).default("rollNumber"),
        sortOrder: z.enum(["asc", "desc"]).default("asc"),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(20)
    }).strict()
});

export const searchStudentsSchema = z.object({
    body: emptyBody,
    params: emptyParams,
    query: z.object({
        q: z.string().trim().max(100).optional(),
        search: z.string().trim().max(100).optional(),
        classId: positiveIdSchema.optional(),
        sectionId: positiveIdSchema.optional(),
        subjectId: positiveIdSchema.optional(),
        academicYearId: positiveIdSchema.optional(),
        status: enrollmentStatusSchema.optional(),
        enrollmentStatus: enrollmentStatusSchema.optional(),
        gender: z.enum(["MALE", "FEMALE", "OTHER"]).optional(),
        sortBy: z.enum(["rollNumber", "name", "admissionNumber"]).default("name"),
        sortOrder: z.enum(["asc", "desc"]).default("asc"),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(20)
    }).strict()
});

export const studentIdParamSchema = z.object({
    body: emptyBody,
    params: z.object({
        studentId: positiveIdSchema
    }).strict(),
    query: z.object({}).strict()
});
