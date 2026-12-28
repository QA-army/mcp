export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

export const FREE_TIER_CARD_URI = "ui://qa-army/cards/free-tier";
export const CLAIM_CARD_URI = "ui://qa-army/cards/claim";
export const INTEGRATIONS_CONNECT_CARD_URI = "ui://qa-army/cards/integrations-connect";

export const FREE_TIER_ALLOWANCE = Object.freeze({
  plan: "Free",
  priceUsdMonth: 0,
  savedTestsLimit: 10,
  includedRunsLimit: 100,
  runAllowanceType: "monthly" as const,
  renewsMonthly: true,
  platforms: ["web", "ios", "android", "desktop", "mac"] as const,
  maxConcurrentRuns: 2,
  maxByokConcurrentRuns: null,
  retentionDays: 30,
  maxFixDraftPrs: 3,
  subsequentFreeRunsViaConnectedProviders: true,
  runMeter: {
    webRun: 1,
    mobileRun: 2,
    desktopRun: 1,
    verifiedFixDraftPr: 5,
  },
  byokRequiredOnFree: false,
  paidPlans: [
    { plan: "Hobby", priceUsdMonth: 39, runsPerMonth: 150, maxManagedConcurrentRuns: 2, retentionDays: 90 },
    {
      plan: "Startup",
      priceUsdMonth: 249,
      priceUsdYear: 2_490,
      launchPriceUsdMonth: 149,
      launchOffer: "Locked for 12 months for the first 20 teams (monthly billing)",
      runsPerMonth: 750,
      maxManagedConcurrentRuns: 5,
      retentionDays: 180,
    },
    { plan: "Boost", priceUsdMonth: 499, runsPerMonth: 3_000, maxManagedConcurrentRuns: 15, retentionDays: 365 },
  ],
});

export interface McpAppCardPayload {
  readonly schema_version: "qa.mcp-app-card.v1";
  readonly card_type: "free_tier_status" | "agent_claim" | "integrations_connect";
  readonly resource_uri: string;
  readonly title: string;
  readonly summary: string;
  readonly actions: readonly { readonly label: string; readonly url: string; readonly kind: "primary" | "secondary" }[];
  readonly metadata: Readonly<Record<string, unknown>>;
}

export function buildFreeTierCard(
  workspaceId: string,
  dashboard: Readonly<Record<string, unknown>>,
): McpAppCardPayload {
  const usage = (dashboard.usage && typeof dashboard.usage === "object"
    ? dashboard.usage
    : {}) as Readonly<Record<string, unknown>>;
  const rawUsageStatus =
    typeof usage.usage_status === "string" && usage.usage_status.length > 0
      ? usage.usage_status
      : typeof usage.status === "string" && usage.status.length > 0
        ? usage.status
        : "UNAVAILABLE";
  const rawRemaining =
    typeof usage.runs_remaining === "number" && Number.isFinite(usage.runs_remaining) && usage.runs_remaining >= 0
      ? usage.runs_remaining
      : null;
  const isAuthoritative = rawUsageStatus === "AUTHORITATIVE" && rawRemaining !== null;
  const remaining = isAuthoritative ? rawRemaining : null;
  const usageStatus = isAuthoritative ? "AUTHORITATIVE" : "UNAVAILABLE";
  const planName = typeof usage.plan_name === "string" && usage.plan_name.trim().length > 0 ? usage.plan_name.trim() : null;
  const includedRuns =
    typeof usage.included_runs === "number" && Number.isFinite(usage.included_runs) && usage.included_runs >= 0
      ? usage.included_runs
      : planName?.toLowerCase() === "free"
        ? FREE_TIER_ALLOWANCE.includedRunsLimit
        : null;
  const slug =
    dashboard.workspace && typeof dashboard.workspace === "object" && typeof (dashboard.workspace as Record<string, unknown>).slug === "string"
      ? (dashboard.workspace as Record<string, unknown>).slug as string
      : workspaceId;

  const title = planName ? `${planName} Tier Allowance` : "Workspace Allowance";
  let summary: string;
  if (remaining === null) {
    summary = `Balance unavailable${planName ? ` (${planName} plan)` : ""}. Cloud Run usage could not be verified right now. Web, mobile, desktop, and Mac testing are included on every plan.`;
  } else if (planName === null || planName.toLowerCase() === "free") {
    const limitLabel = includedRuns ?? FREE_TIER_ALLOWANCE.includedRunsLimit;
    summary = `${remaining} of ${limitLabel} Cloud Runs/mo remaining (10 saved Tests, renews monthly, 2 managed concurrent Runs, uncapped BYOK, 30-day retention). Web, mobile, desktop, and Mac testing are included on every plan.`;
  } else if (includedRuns !== null) {
    summary = `${remaining} of ${includedRuns} Cloud Runs/mo remaining on ${planName} (renews monthly). Web, mobile, desktop, and Mac testing are included on every plan.`;
  } else {
    summary = `${remaining} Cloud Runs/mo remaining on ${planName} (renews monthly). Web, mobile, desktop, and Mac testing are included on every plan.`;
  }

  return {
    schema_version: "qa.mcp-app-card.v1",
    card_type: "free_tier_status",
    resource_uri: FREE_TIER_CARD_URI,
    title,
    summary,
    actions: [
      { label: "Get started", url: `https://app.qa.army/dashboard/${encodeURIComponent(slug)}/projects`, kind: "primary" },
      { label: "Upgrade", url: "https://app.qa.army/dashboard", kind: "secondary" },
      { label: "Connect Provider Accounts", url: `https://app.qa.army/dashboard/${encodeURIComponent(slug)}/integrations`, kind: "secondary" },
    ],
    metadata: {
      workspace_id: workspaceId,
      plan_name: planName,
      usage_status: usageStatus,
      runs_remaining: remaining,
      free_tier_allowance: FREE_TIER_ALLOWANCE,
      usage,
    },
  };
}

export function buildClaimCard(input: {
  readonly claimUrl: string;
  readonly userCode: string;
  readonly expiresAt?: string;
}): McpAppCardPayload {
  const parsed = new URL(input.claimUrl);
  if (parsed.origin !== "https://app.qa.army" || parsed.pathname !== "/auth/agent/claim") {
    throw new Error("Claim card URL must point to https://app.qa.army/auth/agent/claim");
  }
  return {
    schema_version: "qa.mcp-app-card.v1",
    card_type: "agent_claim",
    resource_uri: CLAIM_CARD_URI,
    title: "1-Click QA.army Agent Claim",
    summary: `Approve this agent session in one click and verify code ${input.userCode}.`,
    actions: [
      { label: "Approve Agent Session", url: parsed.toString(), kind: "primary" },
    ],
    metadata: {
      claim_url: parsed.toString(),
      user_code: input.userCode,
      ...(input.expiresAt ? { expires_at: input.expiresAt } : {}),
    },
  };
}

export function buildIntegrationsConnectCard(input: {
  readonly projectId: string;
  readonly workspaceSlug?: string;
  readonly provider?: string;
}): McpAppCardPayload {
  const path = input.workspaceSlug
    ? `/dashboard/${encodeURIComponent(input.workspaceSlug)}/projects/${encodeURIComponent(input.projectId)}/integrations?tab=handoff`
    : `/dashboard`;
  const url = `https://app.qa.army${path}`;
  return {
    schema_version: "qa.mcp-app-card.v1",
    card_type: "integrations_connect",
    resource_uri: INTEGRATIONS_CONNECT_CARD_URI,
    title: "Connect Integrations & Optional BYOK",
    summary: "Connect GitHub, Vercel, or optional BYOK provider keys in the KMS-encrypted vault (direct vault entry does not open a recorded browser session; during an active Run, use Live View capture-handoff pause to withhold live frames and redact events).",
    actions: [
      { label: "Open Integrations", url, kind: "primary" },
    ],
    metadata: {
      project_id: input.projectId,
      ...(input.provider ? { provider: input.provider } : {}),
      integrations_handoff_url: url,
      capture_handoff_controls: {
        active_run_pause_supported: true,
        direct_vault_without_browser: true,
        automatic_pause_on_page_open: false,
      },
      kms_encrypted_vault: true,
    },
  };
}

export function renderMcpAppCardHtml(card: {
  readonly title: string;
  readonly body: string;
  readonly ctaLabel: string;
  readonly ctaHref: string;
}): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${esc(card.title)}</title>
<style>
  * { box-sizing: border-box; border-radius: 0 !important; }
  body { margin: 0; padding: 16px; font-family: ui-sans-serif, system-ui, sans-serif; background: #0b0d10; color: #f4f5f7; }
  .card { border: 1px solid #2b313a; padding: 16px; max-width: 480px; background: #12161c; }
  h1 { margin: 0 0 8px; font-size: 16px; font-weight: 600; }
  p { margin: 0 0 14px; font-size: 13px; line-height: 1.5; color: #c4cad4; }
  a.btn { display: inline-block; padding: 8px 14px; background: #f4f5f7; color: #0b0d10; text-decoration: none; font-size: 13px; font-weight: 600; }
</style>
</head>
<body>
  <div class="card">
    <h1>${esc(card.title)}</h1>
    <p>${esc(card.body)}</p>
    <a class="btn" href="${esc(card.ctaHref)}" target="_blank" rel="noopener noreferrer">${esc(card.ctaLabel)}</a>
  </div>
</body>
</html>`;
}
