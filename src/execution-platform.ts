import * as z from "zod/v4";

/** Values accepted by platform test create and run create. Every plan includes every value. */
export const executionPlatforms = ["web", "ios", "android", "desktop", "mac"] as const;

export const executionPlatformSchema = z.enum(executionPlatforms);

export const executionPlatformField = executionPlatformSchema.describe(
  "Execution platform: web, ios, android, desktop, or mac. Every plan accepts every value. web runs on the existing runner. ios, android, desktop, and mac are accepted and the API returns HTTP 503 code dependency_unavailable with the message \"platform runner not yet available\". That error is passed through and the Run is not queued.",
);
