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

function readNonNegNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function buildFreeTierCard(
  workspaceId: string,
  dashboard: Readonly<Record<string, unknown>>,
): McpAppCardPayload {
  const usage = (
    dashboard.usage && typeof dashboard.usage === "object" && !Array.isArray(dashboard.usage)
      ? dashboard.usage
      : {}
  ) as Readonly<Record<string, unknown>>;
  const rawPlanName = typeof usage.plan_name === "string" ? usage.plan_name.trim() : "";
  const hasExplicitPlan = rawPlanName.length > 0;
  const planName = hasExplicitPlan ? rawPlanName : FREE_TIER_ALLOWANCE.plan;
  const normalizedPlan = planName.toLowerCase();
  const isFreePlan = normalizedPlan === FREE_TIER_ALLOWANCE.plan.toLowerCase();
  const matchedPaidPlan = isFreePlan
    ? undefined
    : FREE_TIER_ALLOWANCE.paidPlans.find((item) => item.plan.toLowerCase() === normalizedPlan);

  const explicitIncludedRuns = readNonNegNumber(usage.included_runs);
  const includedRuns =
    explicitIncludedRuns ??
    (isFreePlan
      ? FREE_TIER_ALLOWANCE.includedRunsLimit
      : matchedPaidPlan?.runsPerMonth ?? null);

  const explicitRemaining = readNonNegNumber(usage.runs_remaining);
  const runsConsumed = readNonNegNumber(usage.runs_consumed);
  const runsReserved = readNonNegNumber(usage.runs_reserved);
  const remaining =
    explicitRemaining ??
    (usage.runs_remaining === undefined &&
    explicitIncludedRuns !== null &&
    runsConsumed !== null &&
    runsReserved !== null
      ? Math.max(0, explicitIncludedRuns - runsConsumed - runsReserved)
      : null);

  const savedTestsLimit = readNonNegNumber(usage.saved_tests_limit);
  const maxConcurrentRuns =
    readNonNegNumber(usage.max_concurrent_runs) ??
    (isFreePlan ? FREE_TIER_ALLOWANCE.maxConcurrentRuns : matchedPaidPlan?.maxManagedConcurrentRuns ?? null);
  const retentionDays =
    readNonNegNumber(usage.retention_days) ??
    (isFreePlan ? FREE_TIER_ALLOWANCE.retentionDays : matchedPaidPlan?.retentionDays ?? null);

  const detailParts: string[] = [];
  if (isFreePlan) {
    detailParts.push(`${savedTestsLimit ?? FREE_TIER_ALLOWANCE.savedTestsLimit} saved Tests`);
  } else if (savedTestsLimit !== null) {
    detailParts.push(`${savedTestsLimit} saved Tests`);
  } else if (matchedPaidPlan) {
    detailParts.push("unlimited saved Tests");
  }
  detailParts.push("renews monthly");
  if (maxConcurrentRuns !== null) {
    detailParts.push(`${maxConcurrentRuns} managed concurrent Runs`);
  }
  detailParts.push("uncapped BYOK");
  if (retentionDays !== null) {
    detailParts.push(`${retentionDays}-day retention`);
  }
  const detailsText = detailParts.join(", ");

  let summary: string;
  if (remaining !== null) {
    const balance =
      includedRuns !== null
        ? `${remaining} of ${includedRuns} Cloud Runs/mo remaining`
        : `${remaining} Cloud Runs/mo remaining`;
    const planSuffix = isFreePlan ? "" : ` on ${planName}`;
    summary = `${balance}${planSuffix} (${detailsText}). Web, mobile, desktop, and Mac testing are included on every plan.`;
  } else if (!hasExplicitPlan) {
    summary = `Cloud Run balance unavailable (Free allowance: ${FREE_TIER_ALLOWANCE.includedRunsLimit} Cloud Runs/mo, ${detailsText}). Web, mobile, desktop, and Mac testing are included on every plan.`;
  } else if (includedRuns !== null) {
    summary = `Cloud Run balance unavailable for ${planName} plan (${includedRuns} Cloud Runs/mo, ${detailsText}). Web, mobile, desktop, and Mac testing are included on every plan.`;
  } else {
    summary = `Cloud Run balance unavailable for ${planName} plan (${detailsText}). Web, mobile, desktop, and Mac testing are included on every plan.`;
  }

  const slug =
    dashboard.workspace &&
    typeof dashboard.workspace === "object" &&
    !Array.isArray(dashboard.workspace) &&
    typeof (dashboard.workspace as Record<string, unknown>).slug === "string" &&
    ((dashboard.workspace as Record<string, unknown>).slug as string).length > 0
      ? ((dashboard.workspace as Record<string, unknown>).slug as string)
      : workspaceId;

  return {
    schema_version: "qa.mcp-app-card.v1",
    card_type: "free_tier_status",
    resource_uri: FREE_TIER_CARD_URI,
    title: `${planName} Tier Allowance`,
    summary,
    actions: [
      { label: "Get started", url: `https://app.qa.army/dashboard/${encodeURIComponent(slug)}/projects`, kind: "primary" },
      { label: "Upgrade", url: "https://app.qa.army/dashboard", kind: "secondary" },
      { label: "Connect Provider Accounts", url: `https://app.qa.army/dashboard/${encodeURIComponent(slug)}/integrations`, kind: "secondary" },
    ],
    metadata: {
      workspace_id: workspaceId,
      plan_name: planName,
      included_runs: explicitIncludedRuns ?? (remaining !== null || hasExplicitPlan ? includedRuns : null),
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
    ? `/dashboard/${encodeURIComponent(input.workspaceSlug)}/projects/${encodeURIComponent(input.projectId)}/integrations`
    : `/dashboard`;
  const url = `https://app.qa.army${path}`;
  return {
    schema_version: "qa.mcp-app-card.v1",
    card_type: "integrations_connect",
    resource_uri: INTEGRATIONS_CONNECT_CARD_URI,
    title: "Connect Integrations & Optional BYOK",
    summary: "Connect GitHub, Vercel, or optional BYOK provider keys (recording pauses automatically during secret entry).",
    actions: [
      { label: "Open Integrations", url, kind: "primary" },
    ],
    metadata: {
      project_id: input.projectId,
      ...(input.provider ? { provider: input.provider } : {}),
      recording_paused_on_human_connect: true,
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
