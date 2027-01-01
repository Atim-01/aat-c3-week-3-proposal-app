import { z } from "zod";

const email = z.string().trim().email().max(320).transform((v) => v.toLowerCase());
const password = z.string().min(12).max(128);
const confirmedPassword = z.object({ password, confirmPassword: password }).refine((value) => value.password === value.confirmPassword, { path: ["confirmPassword"], message: "Passwords do not match." });
export const registerSchema = z.object({ email, fullName: z.string().trim().min(1).max(120) }).and(confirmedPassword);
export const loginSchema = z.object({ email, password: z.string().min(1).max(128) });
export const emailSchema = z.object({ email });
export const passwordSchema = confirmedPassword;
export const organizationSchema = z.object({ name: z.string().trim().min(2).max(100) });
export const inviteSchema = z.object({ email, role: z.enum(["admin", "manager", "sales_rep"]) });
export const memberSchema = z.object({ userId: z.string().uuid(), role: z.enum(["admin", "manager", "sales_rep"]).nullable(), status: z.enum(["active", "deactivated"]).nullable() }).refine((x) => x.role !== null || x.status !== null);
