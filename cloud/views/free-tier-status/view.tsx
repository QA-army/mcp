import { useOpenExternal, useToolContext, useViewTheme, type ViewConfig } from "mcp-use/react";
import { paletteFor, SquareBadge, SquareButton, SquareCard, SquareShell } from "../shared/ui.js";

export const viewConfig = {
  displayModes: ["inline", "fullscreen"],
  preferredDisplayMode: "inline",
} satisfies ViewConfig;

export default function FreeTierStatusView() {
  const theme = useViewTheme();
  const palette = paletteFor(theme);
  const openExternal = useOpenExternal();
  const view = useToolContext<"account_free_tier_status">();

  if (view.status === "pending") {
    return (
      <SquareShell theme={theme}>
        <SquareCard palette={palette}>
          <div style={{ fontWeight: 600, fontSize: "14px" }}>Loading QA.army Workspace plan…</div>
          <div style={{ color: palette.muted, marginTop: "6px" }}>
            Checking Cloud Run balance and plan limits.
          </div>
        </SquareCard>
      </SquareShell>
    );
  }

  if (view.status === "error") {
    return (
      <SquareShell theme={theme}>
        <SquareCard palette={palette}>
          <SquareBadge label="Error" status="ERROR" theme={theme} />
          <div style={{ fontWeight: 600, marginTop: "8px" }}>Could not load plan status</div>
          <div style={{ color: palette.muted, marginTop: "4px" }}>{view.error.message}</div>
        </SquareCard>
      </SquareShell>
    );
  }

  const data = view.toolOutput;

  return (
    <SquareShell theme={theme}>
      <SquareCard palette={palette}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
          <div>
            <div style={{ fontSize: "11px", color: palette.muted, textTransform: "uppercase", letterSpacing: "0.05em" }}>
              QA.army Workspace
            </div>
            <div style={{ fontSize: "16px", fontWeight: 700, marginTop: "2px" }}>
              {data.workspace_name}
            </div>
          </div>
          <SquareBadge label={data.plan_name} status="PASSED" theme={theme} />
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: "8px",
            marginTop: "14px",
          }}
        >
          <div style={{ borderRadius: 0, backgroundColor: palette.subtleBg, border: `1px solid ${palette.border}`, padding: "10px" }}>
            <div style={{ fontSize: "11px", color: palette.muted }}>Cloud Runs Remaining</div>
            <div style={{ fontSize: "18px", fontWeight: 700, marginTop: "2px" }}>
              {data.runs_remaining === null || data.included_runs_limit === null
                ? "Unavailable"
                : `${data.runs_remaining} / ${data.included_runs_limit}`}
            </div>
          </div>
          <div style={{ borderRadius: 0, backgroundColor: palette.subtleBg, border: `1px solid ${palette.border}`, padding: "10px" }}>
            <div style={{ fontSize: "11px", color: palette.muted }}>Saved Tests Limit</div>
            <div style={{ fontSize: "18px", fontWeight: 700, marginTop: "2px" }}>
              {data.saved_tests_used !== null ? `${data.saved_tests_used} / ${data.saved_tests_limit}` : `${data.saved_tests_limit} max`}
            </div>
          </div>
          <div style={{ borderRadius: 0, backgroundColor: palette.subtleBg, border: `1px solid ${palette.border}`, padding: "10px" }}>
            <div style={{ fontSize: "11px", color: palette.muted }}>Concurrency</div>
            <div style={{ fontSize: "18px", fontWeight: 700, marginTop: "2px" }}>
              {data.max_concurrent_runs} parallel
            </div>
          </div>
        </div>

        <div style={{ marginTop: "14px", borderTop: `1px solid ${palette.border}`, paddingTop: "12px" }}>
          <div style={{ fontSize: "12px", fontWeight: 600, marginBottom: "8px" }}>
            QA.army Plans (Free: 10 saved Tests + 100 one-time Cloud Runs)
          </div>
          <div style={{ display: "grid", gap: "6px" }}>
            {data.paid_plans.map((plan) => (
              <div
                key={plan.plan}
                style={{
                  borderRadius: 0,
                  display: "flex",
                  justifyContent: "space-between",
                  padding: "8px 10px",
                  border: `1px solid ${palette.border}`,
                  backgroundColor: palette.subtleBg,
                }}
              >
                <span style={{ fontWeight: 600 }}>{plan.plan}</span>
                <span style={{ color: palette.muted }}>
                  ${plan.price_usd_month}/mo · {plan.runs_per_month.toLocaleString("en-US")} Runs/mo
                </span>
              </div>
            ))}
          </div>
        </div>

        <div style={{ display: "flex", gap: "8px", marginTop: "14px" }}>
          <SquareButton
            palette={palette}
            label="Open Workspace on app.qa.army"
            onClick={() => {
              void openExternal({ url: data.workspace_url });
            }}
          />
        </div>
      </SquareCard>
    </SquareShell>
  );
}
