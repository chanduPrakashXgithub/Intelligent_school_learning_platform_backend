import { z } from "zod";

export const loginSchema = z.object({
    body: z.object({
        schoolCode: z.string().trim().min(1).max(50),
        email: z.string().trim().email().max(254),
        password: z.string().min(1).max(128)
    }).strict(),

    params: z.object({}).strict(),

    query: z.object({}).strict()
});

export const changePasswordSchema = z.object({
    body: z.object({
        currentPassword: z.string().min(1).max(128),
        newPassword: z.string()
            .min(10, "Password must be at least 10 characters")
            .max(128)
            .regex(/[A-Z]/, "Password must include an uppercase letter")
            .regex(/[a-z]/, "Password must include a lowercase letter")
            .regex(/\d/, "Password must include a digit")
            .regex(/[^A-Za-z0-9]/, "Password must include a special character")
    }).strict(),

    params: z.object({}).strict(),

    query: z.object({}).strict()
});

export const emptyAuthSchema = z.object({
    body: z.object({}).strict(),
    params: z.object({}).strict(),
    query: z.object({}).strict()
});
