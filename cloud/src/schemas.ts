import * as z from "zod";

export const workspaceIdSchema = z
  .string()
  .regex(/^wsp_[a-f0-9]{32}$/, "Expected wsp_<32 hex> Workspace ID")
  .describe("Authorized Workspace ID (wsp_<32 hex>).");
export const projectIdSchema = z
  .string()
  .regex(/^prj_[a-f0-9]{32}$/, "Expected prj_<32 hex> Project ID")
  .describe("Authorized Project ID (prj_<32 hex>).");
export const groupIdSchema = z
  .string()
  .regex(/^tgr_[a-f0-9]{32}$/, "Expected tgr_<32 hex> Test Group ID")
  .describe("Test Group ID (tgr_<32 hex>).");
export const testIdSchema = z
  .string()
  .regex(/^tst_[a-f0-9]{32}$/, "Expected tst_<32 hex> Test ID")
  .describe("Authorized Test ID (tst_<32 hex>).");
export const runIdSchema = z
  .string()
  .regex(/^run_[a-f0-9]{32}$/, "Expected run_<32 hex> Run ID")
  .describe("Authorized Run ID (run_<32 hex>).");
export const verificationIdSchema = z
  .string()
  .regex(/^prv_[a-f0-9]{32}$/, "Expected prv_<32 hex> PR verification ID")
  .describe("Authorized PR verification ID (prv_<32 hex>).");
export const personaIdSchema = z
  .string()
  .regex(/^per_[a-f0-9]{32}$/, "Expected per_<32 hex> Persona ID")
  .describe("Project Persona ID (per_<32 hex>).");
export const accountIdSchema = z
  .string()
  .regex(/^tac_[a-f0-9]{32}$/, "Expected tac_<32 hex> Test Account ID")
  .describe("Test Account ID (tac_<32 hex>).");

export const requestKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_.:-]{8,128}$/)
  .describe("Stable caller idempotency key (8-128 chars). Reuse only when retrying the exact same request after an uncertain response.");

export const executionPlatformSchema = z
  .enum(["web", "ios", "android", "desktop", "mac"])
  .describe("Execution platform accepted on every plan: web, ios, android, desktop, or mac. web runs today. ios, android, desktop, and mac return HTTP 503 dependency_unavailable (platform runner not yet available) and are not queued. That error is passed through.");

export const screenGraphIdSchema = z
  .string()
  .regex(/^sgr_[a-f0-9]{32}$/, "Expected sgr_<32 hex> screen graph id")
  .describe("Screen graph ID (sgr_<32 hex>).");
export const screenIdSchema = z
  .string()
  .regex(/^scr_[a-f0-9]{32}$/, "Expected scr_<32 hex> screen id")
  .describe("Screen ID (scr_<32 hex>).");
const edgeIdSchema = z.string().regex(/^edg_[a-f0-9]{32}$/);
const journeyIdSchema = z.string().regex(/^jny_[a-f0-9]{32}$/);

export const screenGraphIdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{1,128}$/)
  .describe("Idempotency-Key. Repeating the same key returns 200 with duplicate:true and does not start another crawl.");

export const screenGraphCrawlInputSchema = z.strictObject({
  app_id: projectIdSchema.describe("Project id. The screen graph calls this app_id."),
  idempotency_key: screenGraphIdempotencyKeySchema,
  start_url: z.url().max(2048).regex(/^https:\/\//).optional().describe("Public https URL on the Project target host. Omit to use the Project target URL."),
  platform: z.enum(["web", "ios", "android", "desktop", "mac"]).optional().describe("Default web. screen-graph.v0 crawls web only. Any other platform is rejected by the API."),
  max_depth: z.number().int().min(0).max(4).optional().describe("Crawl depth from 0 to 4. Default 2. Depth 0 opens only the start URL."),
  page_budget: z.number().int().min(1).max(12).optional().describe("Pages opened, from 1 to 12. Default 8."),
  persona_id: personaIdSchema.optional().describe("Existing Project persona handle. This does not identify ICP or Personas."),
  test_account_id: accountIdSchema.optional().describe("Existing ready Test Account id. The secret is not read."),
});

export const screenGraphJourneySchema = z.strictObject({
  id: journeyIdSchema,
  name: z.string().min(1).max(160),
  edge_ids: z.array(edgeIdSchema).min(1).max(8),
  to_screen_id: screenIdSchema,
});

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
  position: z.number().int().nonnegative().describe("Zero-based; step 1 in QA.army is position 0."),
  type: z.string(),
  instruction: z.string(),
  status: z
    .string()
    .describe("PASSED, FAILED, ERROR, CANCELLED, SKIPPED, RUNNING, PENDING, or UNKNOWN when no outcome was recorded."),
  duration_ms: z.number().int().nonnegative().nullable().optional(),
  summary: z.string().nullable().optional().describe("For a FAILED or ERROR step, the recorded reason."),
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

export const confirmedBugSummarySchema = z.object({
  bug_id: z.string().regex(/^bug_[a-f0-9]{32}$/),
  project_key: z.string().regex(/^[A-Z0-9]{2,8}-[1-9][0-9]*$/),
  severity: z.enum(["P0", "P1", "P2", "P3"]),
  state_group: z.string(),
  title: z.string(),
  step_sequence: z.number().int().positive(),
  priority_score: z.number().int().min(0).max(100),
  reassigned_from: z.enum(["P0", "P1", "P2", "P3"]).nullable(),
  rationale: z.string(),
  run_review_url: z.url(),
});

export const bugRefSchema = z
  .string()
  .regex(/^(?:bug_[a-f0-9]{32}|[A-Z0-9]{2,8}-[1-9][0-9]*)$/, "Expected bug_<32 hex> or Project Bug key (e.g. QA-1)")
  .describe("Project Bug ID (bug_<32 hex>) or Project Bug key (for example, 'QA-1').");

export const memoryIdSchema = z
  .string()
  .regex(/^mem_[a-f0-9]{32}$/, "Expected mem_<32 hex> Memory ID")
  .describe("Project Memory record ID (mem_<32 hex>).");

export const unblockerIdSchema = z
  .string()
  .regex(/^ubl_[a-f0-9]{32}$/, "Expected ubl_<32 hex> Run unblocker ID")
  .describe("Run unblocker ID (ubl_<32 hex>).");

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
  confirmed_bug: confirmedBugSummarySchema.nullable().optional(),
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
  plan_name: z.string().nullable(),
  usage_status: z.string(),
  saved_tests_limit: z.number().int().positive().nullable(),
  saved_tests_used: z.number().int().nonnegative().nullable(),
  included_runs_limit: z.number().int().nonnegative().nullable(),
  runs_consumed: z.number().int().nonnegative().nullable(),
  runs_reserved: z.number().int().nonnegative().nullable(),
  runs_remaining: z.number().int().nonnegative().nullable(),
  max_concurrent_runs: z.number().int().positive().nullable(),
  max_fix_draft_prs: z.number().int().nonnegative().nullable(),
  resets_at: z.string().nullable(),
});

export const prRunSummarySchema = z.object({
  run_id: runIdSchema.nullable(),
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
  runs: z.array(prRunSummarySchema).max(50),
  total_runs: z.number().int().nonnegative(),
  truncated: z.boolean(),
  app_url: z.url(),
  human_review_note: z.string(),
});

export const workspaceCreateInputSchema = z.strictObject({
  display_name: z
    .string()
    .min(1)
    .max(80)
    .describe("Your display name shown inside the Workspace (1-80 characters)."),
  name: z
    .string()
    .min(1)
    .max(80)
    .describe("Workspace name (1-80 characters, for example 'Acme QA')."),
  slug: z
    .string()
    .min(3)
    .max(48)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Expected 3-48 lowercase letters, numbers, or single hyphens")
    .describe("Unique lowercase URL slug for the Workspace (3-48 chars, lowercase letters, numbers, and single hyphens)."),
  avatar_url: z
    .url()
    .regex(/^https:\/\//)
    .nullable()
    .optional()
    .describe("Optional HTTPS Workspace avatar URL."),
  request_key: requestKeySchema.optional(),
});

const projectNameSchema = z
  .string()
  .min(1)
  .max(100)
  .describe("Project display name (1-100 characters, for example 'Acme Web App' or 'Acme Shop Mobile').");
const projectDescriptionSchema = z
  .string()
  .max(1000)
  .nullable()
  .optional()
  .describe("Optional summary of the product surface under test (up to 1000 characters).");

export const projectCreateInputSchema = z.discriminatedUnion("type", [
  z.strictObject({
    workspace_id: workspaceIdSchema,
    name: projectNameSchema,
    description: projectDescriptionSchema,
    type: z.literal("web").describe("Project type for a web application surface."),
    target: z
      .strictObject({
        url: z
          .url()
          .describe("Base URL of the web application under test (for example, 'https://app.example.com')."),
      })
      .describe("Web Project target configuration."),
    request_key: requestKeySchema.optional(),
  }),
  z.strictObject({
    workspace_id: workspaceIdSchema,
    name: projectNameSchema,
    description: projectDescriptionSchema,
    type: z.literal("mobile").describe("Project type for an Android or iOS mobile application surface."),
    target: z
      .strictObject({
        app_name: z
          .string()
          .min(1)
          .max(100)
          .describe("Human-readable display name of the mobile app (for example, 'Acme Shop Android' or 'Acme Shop iOS')."),
        binary_filename: z
          .string()
          .max(255)
          .nullable()
          .optional()
          .describe("Optional filename label of the build archive associated with app_name (for example, 'acme-shop-release.apk' or 'AcmeShop.app.zip'). Stored as descriptive Project metadata; upload or register the actual build artifact separately before running a Mobile Test."),
      })
      .describe("Mobile Project target metadata."),
    request_key: requestKeySchema.optional(),
  }),
]);

export const testGenerationIdSchema = z
  .string()
  .regex(/^tgn_[a-f0-9]{32}$/, "Expected tgn_<32 hex> Test Generation ID")
  .describe("Test Generation ID (tgn_<32 hex>).");
export const exploreRunIdSchema = z
  .string()
  .regex(/^exp_[a-f0-9]{32}$/, "Expected exp_<32 hex> Exploration Run ID")
  .describe("Exploration Run ID (exp_<32 hex>).");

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
    .describe("Test Account ID (tac_<32 hex>) required when the credentialed step is enabled."),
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
  sender: z.email().max(150).describe("Expected sender email address on the verification email."),
  subject: labelSchema.describe("Expected subject line of the verification email."),
  success_text: labelSchema.describe("Visible confirmation text displayed after email verification succeeds."),
};

export const testStepSchema = z
  .discriminatedUnion("type", [
    z.strictObject({
      ...stepFields,
      type: z.literal("act").describe("Interactive browser or device action executed against the target URL (may submit forms or mutate target state)."),
      account_id: z.null().optional().describe("Must be omitted or null for non-credentialed steps."),
      verification: verificationSchema.optional().describe("Optional post-action verification expectation and deterministic checks."),
    }),
    z.strictObject({
      ...stepFields,
      type: z.enum(["assert", "files", "screenshot"]).describe("Non-navigation check ('assert'), file upload ('files'), or screenshot capture ('screenshot')."),
      account_id: z.null().optional().describe("Must be omitted or null for non-credentialed steps."),
    }),
    z.strictObject({
      ...protectedStepFields,
      type: z.literal("login").describe("Sign-in step using the assigned Test Account (tac_<32 hex>) on the target app."),
    }),
    z.strictObject({
      ...protectedStepFields,
      type: z.literal("signup").describe("Account signup test step targeting the configured signup URL using the assigned Test Account (tac_<32 hex>)."),
      onboarding: z
        .strictObject({
          url: httpsUrl.describe("HTTPS signup URL on the target application."),
          email_label: labelSchema.describe("Accessible label of the email input field."),
          password_label: labelSchema.describe("Accessible label of the password input field."),
          submit_label: labelSchema.describe("Accessible label of the signup submit button."),
        })
        .describe("Signup page URL and accessible form control labels for a signup step."),
    }),
    z.strictObject({
      ...protectedStepFields,
      type: z.literal("verify_otp").describe("Email one-time passcode verification step using the assigned Test Account (tac_<32 hex>)."),
      onboarding: z
        .strictObject({
          ...mailFields,
          url: httpsUrl.describe("HTTPS verification URL on the target application where the OTP code is submitted."),
          code_label: labelSchema.describe("Accessible label of the verification code input field."),
          submit_label: labelSchema.describe("Accessible label of the verification submit button."),
          mail_profile: z
            .enum(["VERIFICATION_MARKER_V1", "QA_ARMY_COGNITO_CODE_V1"])
            .describe("Verification email matching profile ('VERIFICATION_MARKER_V1' or 'QA_ARMY_COGNITO_CODE_V1')."),
        })
        .describe("OTP verification URL, form control labels, and expected email metadata."),
    }),
    z.strictObject({
      ...protectedStepFields,
      type: z.literal("verify_link").describe("Email verification link step using the assigned Test Account (tac_<32 hex>)."),
      onboarding: z
        .strictObject({
          ...mailFields,
          origin: httpsUrl.describe("HTTPS origin of the target application hosting the verification route."),
          path: z
            .string()
            .max(1000)
            .regex(/^\/[A-Za-z0-9/_-]*$/)
            .describe("Expected URL path prefix for the verification link (for example, '/verify')."),
          mail_profile: z
            .literal("VERIFICATION_MARKER_V1")
            .describe("Verification email matching profile ('VERIFICATION_MARKER_V1')."),
        })
        .describe("Verification link origin, path, and expected email metadata."),
    }),
  ])
  .refine(
    (s) => !s.enabled || !["login", "signup", "verify_otp", "verify_link"].includes(s.type) || !!s.account_id,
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
      width: z.number().int().min(320).max(3840).describe("Viewport width in pixels (320-3840)."),
      height: z.number().int().min(320).max(2160).describe("Viewport height in pixels (320-2160)."),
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
  platform: executionPlatformSchema.optional().describe(
    "Optional. Omit to keep the platform implied by native_target (web when absent). ios, android, desktop, and mac require the matching native_target. Saving does not start a Run.",
  ),
  native_target: z
    .strictObject({
      build_id: z
        .string()
        .regex(/^nbd_[a-f0-9]{32}$/)
        .describe("Registered native build ID (nbd_<32 hex>)."),
      profile_id: z
        .enum(["android-pixel9pro-15", "ios-iphone16pro-18.2", "desktop-linux-1440x900", "desktop-macos-arm64"])
        .describe("Target native device or desktop runner profile ID."),
    })
    .nullable()
    .optional()
    .describe("Optional native mobile or macOS/Linux desktop build target binding."),
  execution_runtime: z
    .enum(["e2e", "midscene"])
    .nullable()
    .optional()
    .describe("Optional runner runtime override ('e2e' or 'midscene'). Omit or pass null to use automatic server routing."),
  steps: z
    .array(testStepSchema)
    .min(1)
    .max(50)
    .refine((steps) => steps.filter((s) => s.type === "login" && s.enabled).length <= 1, "Only one enabled login step is allowed")
    .describe("Ordered list of 1-50 runnable Test steps."),
  request_key: requestKeySchema.optional(),
});

export const testsDeleteInputSchema = z.strictObject({
  test_id: testIdSchema,
});

export const testUrlInputSchema = z.strictObject({
  url: z
    .url()
    .max(2048)
    .regex(/^https?:\/\//i, "Expected an http:// or https:// URL")
    .describe("Target web application URL to test (for example, 'https://app.example.com')."),
  prompt: z
    .string()
    .min(1)
    .max(4000)
    .optional()
    .describe("Optional scenario or goal to test on the target URL (for example, 'Verify pricing page renders and annual toggle works')."),
  workspace_id: workspaceIdSchema
    .optional()
    .describe("Optional Workspace ID (wsp_<32 hex>). Omit to select your existing Workspace or create one automatically."),
  project_id: projectIdSchema
    .optional()
    .describe("Optional Web Project ID (prj_<32 hex>). Omit to reuse the Project matching url or create one automatically."),
  wait_ms: z
    .number()
    .int()
    .min(0)
    .max(45_000)
    .optional()
    .describe("Optional bounded wait budget in milliseconds (0-45000, default 25000) to poll onboarding generation or Run progress before returning."),
  request_key: requestKeySchema.optional(),
});

export const testUrlOutputSchema = z.looseObject({
  mode: z.enum(["existing_test_run", "generated_test_run", "onboarding_generation", "starter_test_run"]),
  status: z.string(),
  workspace_id: workspaceIdSchema,
  project_id: projectIdSchema,
  test_id: testIdSchema.optional(),
  run_id: runIdSchema.optional(),
  run_url: z.url().optional(),
  run: runReceiptSchema.optional(),
  generation_id: testGenerationIdSchema.optional(),
  explore_run_id: exploreRunIdSchema.nullable().optional(),
  live_watch_url: z.url().optional(),
  next_step: z.string(),
});

export const genericRecordOutputSchema = z.looseObject({});
