import * as z from "zod/v4";
import { executionPlatformSchema } from "./execution-platform.js";
import { journeyComposition } from "./journey.js";

const accountId = z.string().regex(/^tac_[a-f0-9]{32}$/);
const stepFields = { instruction: z.string().min(1).max(10_000), enabled: z.boolean() };
const protectedStepFields = {
  ...stepFields,
  account_id: accountId.nullable().optional().describe("Required for enabled protected steps. Use a governed Project Test Account."),
};
const verification = z.strictObject({
  expectation: z.string().min(1).max(1000),
  timeout_ms: z.number().int().min(1000).max(120000).optional(),
  checks: z.array(z.strictObject({ query: z.string().min(1).max(500), equals: z.union([z.string().max(500), z.number(), z.boolean()]) })).max(8).optional(),
}).describe("Expected product outcome for ACT. Omit to infer and freeze the outcome before execution.");
const httpsUrl = z.url().max(2048).regex(/^https:\/\//);
const label = z.string().min(1).max(150);
const mailFields = {
  sender: z.email().max(150),
  subject: label,
  success_text: label,
};
const step = z.discriminatedUnion("type", [
  z.strictObject({ ...stepFields, type: z.literal("act"), account_id: z.null().optional(), verification: verification.optional() }),
  z.strictObject({
    ...stepFields,
    type: z.enum(["assert", "files", "screenshot"]).describe(
      "Step type: 'assert' checks visible UI state; 'files' attaches a zero-setup built-in synthetic fixture file (mention sample.pdf, sample.png, sample.csv, sample.json, or sample.txt in instruction — no prior file upload required); 'screenshot' captures an explicit evidence frame.",
    ),
    account_id: z.null().optional(),
  }),
  z.strictObject({ ...protectedStepFields, type: z.literal("login") }),
  z.strictObject({ ...protectedStepFields, type: z.literal("signup"), onboarding: z.strictObject({
    url: httpsUrl, email_label: label, password_label: label, submit_label: label,
  }) }),
  z.strictObject({ ...protectedStepFields, type: z.literal("verify_otp"), onboarding: z.strictObject({
    ...mailFields, url: httpsUrl, code_label: label, submit_label: label,
    mail_profile: z.enum(["VERIFICATION_MARKER_V1", "QA_ARMY_COGNITO_CODE_V1"]),
  }) }),
  z.strictObject({ ...protectedStepFields, type: z.literal("verify_link"), onboarding: z.strictObject({
    ...mailFields, origin: httpsUrl, path: z.string().max(1000).regex(/^\/[A-Za-z0-9/_-]*$/),
    mail_profile: z.literal("VERIFICATION_MARKER_V1"),
  }) }),
]).refine(s => !s.enabled || !["login", "signup", "verify_otp", "verify_link"].includes(s.type) || !!s.account_id,
  { path: ["account_id"], message: "Enabled protected steps require an assigned Test Account" });

export const saveTestFields = z.strictObject({
  name: z.string().min(1).max(100),
  description: z.string().max(1000).nullable().optional(),
  group_id: z.string().regex(/^tgr_[a-f0-9]{32}$/).nullable().optional(),
  enabled: z.boolean(),
  allow_web_search: z.boolean(),
  deep_thinking: z.boolean(),
  ephemeral_created_resource_cleanup: z.boolean().optional(),
  location_override: z.string().max(100).nullable().optional(),
  viewport: z.strictObject({
    width: z.number().int().min(320).max(3840),
    height: z.number().int().min(320).max(2160),
  }).nullable().optional(),
  device_name: z.string().max(100).nullable().optional(),
  platform: executionPlatformSchema.optional().describe(
    "Execution platform accepted on every plan: web, ios, android, desktop, or mac. Omit to keep the platform implied by native_target (web when that binding is absent). ios, android, desktop, and mac require the matching native_target. Saving does not start a Run. Server validation errors are returned as-is.",
  ),
  native_target: z.strictObject({
    build_id: z.string().regex(/^nbd_[a-f0-9]{32}$/),
    profile_id: z.enum(["android-pixel9pro-15", "ios-iphone16pro-18.2", "desktop-linux-1440x900", "desktop-macos-arm64"]),
  }).nullable().optional(),
  steps: z.array(step).min(1).max(50)
    .refine(steps => steps.filter(s => s.type === "login" && s.enabled).length <= 1, "Only one enabled login step is allowed"),
  execution_runtime: z.enum(["e2e"]).nullable().optional()
    .describe("Per-Test runtime for manual and scheduled Web Runs: \"e2e\" runs the saved steps with e2e (e2e.com); null restores the default. PR and deployment Runs always use the default. Omit to keep the current value."),
  journey: journeyComposition.nullable().optional(),
});

export const sourceTest = z.strictObject({
  id: z.string().regex(/^tst_[a-f0-9]{32}$/),
  version: z.number().int().positive(),
  step_id: z.string().regex(/^stp_[a-f0-9]{32}$/),
}).describe("Optional create-only precondition for a source step from the same Project and exact Test version.");
