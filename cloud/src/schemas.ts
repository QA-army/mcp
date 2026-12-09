import * as z from "zod";

export const workspaceIdSchema = z.string().regex(/^wsp_[a-f0-9]{32}$/, "Expected wsp_<32 hex> Workspace ID");
export const projectIdSchema = z.string().regex(/^prj_[a-f0-9]{32}$/, "Expected prj_<32 hex> Project ID");
export const groupIdSchema = z.string().regex(/^tgr_[a-f0-9]{32}$/, "Expected tgr_<32 hex> Test Group ID");
export const testIdSchema = z.string().regex(/^tst_[a-f0-9]{32}$/, "Expected tst_<32 hex> Test ID");
export const runIdSchema = z.string().regex(/^run_[a-f0-9]{32}$/, "Expected run_<32 hex> Run ID");
export const verificationIdSchema = z.string().regex(/^prv_[a-f0-9]{32}$/, "Expected prv_<32 hex> PR verification ID");
export const personaIdSchema = z.string().regex(/^per_[a-f0-9]{32}$/, "Expected per_<32 hex> Persona ID");
export const accountIdSchema = z.string().regex(/^tac_[a-f0-9]{32}$/, "Expected tac_<32 hex> Test Account ID");

export const requestKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_.:-]{8,128}$/)
  .describe("Stable caller idempotency key (8-128 chars). Reuse only when retrying the exact same request after an uncertain response.");

export const runStatusSchema = z.enum([
  "READY",
  "QUEUED",
  "PROVISIONING",
  "RUNNING",
  "PASSED",
  "FAILED",
  "ERROR",
  "CANCELLED",
]);

export const stepOutcomeSchema = z.object({
  position: z.number().int().nonnegative(),
  type: z.string(),
  instruction: z.string(),
  status: z.string(),
  duration_ms: z.number().int().nonnegative().nullable().optional(),
  summary: z.string().nullable().optional(),
});

export const evidenceItemSchema = z.object({
  evidence_id: z.string().regex(/^evd_[a-f0-9]{32}$/),
  run_id: runIdSchema,
  attempt: z.number().int().min(1).max(100),
  replay_part: z.number().int().min(1).max(128).nullable(),
  type: z.enum(["state_trace", "console", "network", "command_journal", "screenshot", "replay", "manifest"]),
  media_type: z.string().min(1).max(200),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  byte_size: z.number().int().nonnegative(),
  captured_at: z.string(),
});

export const runReceiptSchema = z.object({
  id: runIdSchema,
  status: runStatusSchema,
  workspace_id: workspaceIdSchema,
  project_id: projectIdSchema,
  test_group_id: groupIdSchema.nullable(),
  test_id: testIdSchema,
  run_url: z.url(),
  context_schema_version: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  test_version: z.number().int().positive().nullable().optional(),
  context_hash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  resolved_at: z.string(),
  started_at: z.string().nullable().optional(),
  completed_at: z.string().nullable(),
  cancellation_requested_at: z.string().nullable(),
  duration_ms: z.number().int().nonnegative().nullable().optional(),
  outcome_summary: z.string().nullable(),
  steps: z.array(stepOutcomeSchema).optional(),
  evidence_count: z.number().int().nonnegative().optional(),
});

export const runEvidenceOutputSchema = z.object({
  run_id: runIdSchema,
  evidence: z.array(evidenceItemSchema),
});

export const freeTierStatusOutputSchema = z.object({
  workspace_id: workspaceIdSchema,
  workspace_slug: z.string(),
  workspace_name: z.string(),
  workspace_url: z.url(),
  plan_name: z.string(),
  usage_status: z.string(),
  saved_tests_limit: z.number().int().positive(),
  saved_tests_used: z.number().int().nonnegative().nullable(),
  included_runs_limit: z.number().int().nonnegative().nullable(),
  runs_consumed: z.number().int().nonnegative().nullable(),
  runs_reserved: z.number().int().nonnegative().nullable(),
  runs_remaining: z.number().int().nonnegative().nullable(),
  max_concurrent_runs: z.number().int().positive(),
  max_fix_draft_prs: z.number().int().nonnegative(),
  resets_at: z.string().nullable(),
});

export const prRunSummarySchema = z.object({
  run_id: runIdSchema,
  test_id: z.string().optional(),
  test_name: z.string().optional(),
  suite: z.enum(["regression", "dynamic"]).optional(),
  status: z.string(),
  run_url: z.url().optional(),
  outcome_summary: z.string().nullable().optional(),
});

export const prVerificationOutputSchema = z.object({
  id: verificationIdSchema,
  project_id: projectIdSchema,
  status: z.string(),
  verdict: z.string().nullable().optional(),
  pr_number: z.number().int().positive().nullable().optional(),
  head_sha: z.string().nullable().optional(),
  repository: z.string().nullable().optional(),
  regression_status: z.string().nullable().optional(),
  dynamic_status: z.string().nullable().optional(),
  runs: z.array(prRunSummarySchema),
  app_url: z.url(),
  human_review_note: z.string(),
});

export const projectCreateInputSchema = z.discriminatedUnion("type", [
  z.strictObject({
    workspace_id: workspaceIdSchema,
    name: z.string().min(1).max(100),
    description: z.string().max(1000).nullable().optional(),
    type: z.literal("web"),
    target: z.strictObject({ url: z.url() }),
    request_key: requestKeySchema.optional(),
  }),
  z.strictObject({
    workspace_id: workspaceIdSchema,
    name: z.string().min(1).max(100),
    description: z.string().max(1000).nullable().optional(),
    type: z.literal("mobile"),
    target: z.strictObject({
      app_name: z.string().min(1).max(100),
      binary_filename: z.string().max(255).nullable().optional(),
    }),
    request_key: requestKeySchema.optional(),
  }),
]);

const stepFields = {
  instruction: z
    .string()
    .min(1)
    .max(10_000)
    .describe("Human-readable action or assertion for this step (for example, 'Open /login and sign in')."),
  enabled: z.boolean().describe("Whether the step executes during a Run (true) or is skipped (false)."),
};
const protectedStepFields = {
  ...stepFields,
  account_id: accountIdSchema
    .nullable()
    .optional()
    .describe("Test Account ID (tac_<32 hex>) used for credentialed or disposable-inbox steps; required when enabled."),
};
const verificationSchema = z.strictObject({
  expectation: z
    .string()
    .min(1)
    .max(1000)
    .describe("Natural-language post-condition that must hold after the step completes (for example, 'Dashboard heading is visible')."),
  timeout_ms: z
    .number()
    .int()
    .min(1000)
    .max(120_000)
    .optional()
    .describe("Optional verification timeout in milliseconds (1000-120000). Defaults to the runner step timeout when omitted."),
  checks: z
    .array(
      z.strictObject({
        query: z
          .string()
          .min(1)
          .max(500)
          .describe("Target page query expression such as a CSS selector text/attribute lookup ('h1', '[data-testid=status]') or URL property ('location.pathname')."),
        equals: z
          .union([z.string().max(500), z.number(), z.boolean()])
          .describe("Exact string, number, or boolean value the query result must equal."),
      }),
    )
    .max(8)
    .optional()
    .describe("Optional deterministic post-step checks (max 8). Each item asserts that query evaluates to the exact primitive equals value."),
});
const httpsUrl = z.url().max(2048).regex(/^https:\/\//);
const labelSchema = z.string().min(1).max(150);
const mailFields = {
  sender: z.email().max(150).describe("Expected verification email sender address."),
  subject: labelSchema.describe("Expected subject substring matching the verification email."),
  success_text: labelSchema.describe("Visible UI text confirming verification succeeded on the target page."),
};

export const testStepSchema = z
  .discriminatedUnion("type", [
    z.strictObject({
      ...stepFields,
      type: z.literal("act").describe("Interactive browser or device action executed against the target URL (may submit forms or mutate target state)."),
      account_id: z.null().optional(),
      verification: verificationSchema.optional().describe("Optional post-action verification expectation and deterministic checks."),
    }),
    z.strictObject({
      ...stepFields,
      type: z.enum(["assert", "files", "screenshot", "microphone"]).describe("Non-navigation check, file upload, screenshot capture, or microphone prompt step."),
      account_id: z.null().optional(),
    }),
    z.strictObject({
      ...protectedStepFields,
      type: z.literal("login").describe("Sign-in step using an assigned Test Account on the target app."),
    }),
    z.strictObject({
      ...protectedStepFields,
      type: z.literal("signup").describe("Account registration step executing signup flows against the target URL using a Test Account or disposable @qa.army address."),
      onboarding: z.strictObject({
        url: httpsUrl.describe("HTTPS signup URL on the target application."),
        email_label: labelSchema.describe("Accessible label of the email input field."),
        password_label: labelSchema.describe("Accessible label of the password input field."),
        submit_label: labelSchema.describe("Accessible label of the signup submit button."),
      }),
    }),
    z.strictObject({
      ...protectedStepFields,
      type: z.literal("verify_otp").describe("Email one-time passcode verification step reading from the Test Account's disposable @qa.army inbox."),
      onboarding: z.strictObject({
        ...mailFields,
        url: httpsUrl.describe("HTTPS OTP verification page URL."),
        code_label: labelSchema.describe("Accessible label of the OTP code input field."),
        submit_label: labelSchema.describe("Accessible label of the OTP submit button."),
        mail_profile: z
          .enum(["VERIFICATION_MARKER_V1", "QA_ARMY_COGNITO_CODE_V1"])
          .describe("Email parser profile: 'QA_ARMY_COGNITO_CODE_V1' for AWS Cognito 6-digit code emails; 'VERIFICATION_MARKER_V1' for generic app verification emails containing an OTP marker."),
      }),
    }),
    z.strictObject({
      ...protectedStepFields,
      type: z.literal("verify_link").describe("Email verification-link click step reading from the Test Account's disposable @qa.army inbox."),
      onboarding: z.strictObject({
        ...mailFields,
        origin: httpsUrl.describe("Expected HTTPS origin of the verification link."),
        path: z.string().max(1000).regex(/^\/[A-Za-z0-9/_-]*$/).describe("Expected path prefix of the verification link (must start with '/')."),
        mail_profile: z
          .literal("VERIFICATION_MARKER_V1")
          .describe("Email parser profile for verification-link extraction. Only 'VERIFICATION_MARKER_V1' is supported for verify_link."),
      }),
    }),
  ])
  .refine(
    (step) => !step.enabled || !["login", "signup", "verify_otp", "verify_link"].includes(step.type) || !!step.account_id,
    { path: ["account_id"], message: "Enabled protected steps require an assigned Test Account" },
  );

export const testsCreateInputSchema = z.strictObject({
  project_id: projectIdSchema,
  name: z.string().min(1).max(100).describe("Short action-oriented Test title (for example, 'Open Project Integrations')."),
  description: z.string().max(1000).nullable().optional().describe("Optional summary of the user journey and starting conditions."),
  group_id: groupIdSchema.nullable().optional().describe("Optional Test Group ID (tgr_<32 hex>) organizing related Tests."),
  enabled: z.boolean().describe("Whether the saved Test is active and eligible for regression or manual Runs."),
  allow_web_search: z.boolean().default(false).describe("Allow web search during AI planning (default false; keep false for deterministic target tests)."),
  deep_thinking: z.boolean().default(false).describe("Enable extended reasoning for multi-step UI navigation (default false)."),
  ephemeral_created_resource_cleanup: z
    .boolean()
    .optional()
    .describe("Optional cleanup toggle (default false). When true, QA.army cleans up disposable signup/fixture resources created during an isolated Run after completion; leave false for standard read-only checks."),
  location_override: z
    .string()
    .max(100)
    .nullable()
    .optional()
    .describe("Optional geographic runner region override (for example, 'us-west-2' or 'eu-west-1'). Omit or pass null to use the Project's default region."),
  viewport: z
    .strictObject({
      width: z.number().int().min(320).max(3840),
      height: z.number().int().min(320).max(2160),
    })
    .nullable()
    .optional()
    .describe("Optional viewport size in pixels overriding the Project default (for example, { width: 1440, height: 900 }). Omit or pass null for default."),
  device_name: z
    .string()
    .max(100)
    .nullable()
    .optional()
    .describe("Optional mobile device profile name (for example, 'iPhone 15') for Mobile Projects; omit or pass null for Web Projects or Project defaults."),
  execution_runtime: z
    .enum(["e2e"])
    .nullable()
    .optional()
    .describe("Optional runner runtime override. Only 'e2e' is accepted; omit or pass null to use the Project default runtime."),
  steps: z
    .array(testStepSchema)
    .min(1)
    .max(50)
    .refine((steps) => steps.filter((s) => s.type === "login" && s.enabled).length <= 1, "Only one enabled login step is allowed")
    .describe("Ordered list of 1-50 Test steps."),
  request_key: requestKeySchema.optional(),
});

export const genericRecordOutputSchema = z.looseObject({});
