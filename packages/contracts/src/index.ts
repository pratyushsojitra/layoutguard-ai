import { z } from 'zod';

export const memberRoleSchema = z.enum(['owner', 'admin', 'member']);
export type MemberRole = z.infer<typeof memberRoleSchema>;

export const signupSchema = z
  .object({
    email: z.string().email().max(254),
    password: z.string().min(10).max(128),
    displayName: z.string().trim().min(1).max(120),
  })
  .strict();

export const loginSchema = z
  .object({
    email: z.string().email().max(254),
    password: z.string().min(1).max(128),
  })
  .strict();

export const tokenOnlySchema = z
  .object({
    token: z.string().min(16).max(256),
  })
  .strict();

export const forgotPasswordSchema = z
  .object({
    email: z.string().email().max(254),
  })
  .strict();

export const resetPasswordSchema = z
  .object({
    token: z.string().min(16).max(256),
    newPassword: z.string().min(10).max(128),
  })
  .strict();

export const createWorkspaceSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: z
      .string()
      .trim()
      .min(2)
      .max(80)
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Slug must be lowercase alphanumeric with hyphens'),
    timezone: z.string().min(1).max(64).default('UTC'),
  })
  .strict();

export const createProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    siteOrigin: z.string().url().max(512),
  })
  .strict();

export const createPageSchema = z
  .object({
    url: z.string().url().max(2048),
    label: z.string().trim().min(1).max(120).optional(),
    scheduleCron: z.string().trim().min(1).max(100).optional(),
    timezone: z.string().min(1).max(64).default('UTC'),
    maskSelectors: z.array(z.string().trim().min(1).max(256)).max(20).default([]),
    criticalSelectors: z.array(z.string().trim().min(1).max(256)).max(20).default([]),
    thresholdPct: z.number().min(0).max(100).default(0.5),
    authorizedTarget: z.literal(true),
  })
  .strict();

export const visionSeveritySchema = z.enum(['critical', 'high', 'medium', 'low', 'none']);
export const visionCategorySchema = z.enum([
  'layout',
  'missing_element',
  'overlap',
  'responsive',
  'visual_style',
  'functional_signal',
  'dynamic_noise',
  'unknown',
]);

export const visionFindingSchema = z
  .object({
    severity: visionSeveritySchema,
    category: visionCategorySchema,
    isDynamicNoise: z.boolean(),
    boundingRegion: z
      .object({
        x: z.number(),
        y: z.number(),
        width: z.number(),
        height: z.number(),
      })
      .strict()
      .nullable(),
    humanSummary: z.string().min(1).max(1000),
    suggestedFix: z.string().max(1000).nullable(),
    confidence: z.number().min(0).max(1),
  })
  .strict();

export type VisionFinding = z.infer<typeof visionFindingSchema>;
export * from './plans.js';
