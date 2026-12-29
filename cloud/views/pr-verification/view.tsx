import { useCallTool, useOpenExternal, useToolContext, useViewTheme, type ViewConfig } from "mcp-use/react";
import { paletteFor, SquareBadge, SquareButton, SquareCard, SquareShell } from "../shared/ui.js";

export const viewConfig = {
  displayModes: ["inline", "fullscreen"],
  preferredDisplayMode: "inline",
} satisfies ViewConfig;

export default function PrVerificationView() {
  const theme = useViewTheme();
  const palette = paletteFor(theme);
  const openExternal = useOpenExternal();
  const view = useToolContext<"prs_get">();
  const refreshCall = useCallTool("prs_get");

  if (view.status === "pending") {
    return (
      <SquareShell theme={theme}>
        <SquareCard palette={palette}>
          <div style={{ fontWeight: 600, fontSize: "14px" }}>Loading PR verification…</div>
          <div style={{ color: palette.muted, marginTop: "6px" }}>
            {view.toolInput?.verification_id
              ? `Inspecting ${view.toolInput.verification_id}`
              : "Fetching Regression and Dynamic suite Runs."}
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
          <div style={{ fontWeight: 600, marginTop: "8px" }}>PR verification unavailable</div>
          <div style={{ color: palette.muted, marginTop: "4px" }}>{view.error.message}</div>
        </SquareCard>
      </SquareShell>
    );
  }

  const pr = refreshCall.data?.structuredContent ?? view.toolOutput;
  const overallStatus = pr.verdict ?? pr.status;

  return (
    <SquareShell theme={theme}>
      <SquareCard palette={palette}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
          <div>
            <div style={{ fontSize: "11px", color: palette.muted, textTransform: "uppercase", letterSpacing: "0.05em" }}>
              PR Verification {pr.pr_number ? `#${pr.pr_number}` : ""}
            </div>
            <div style={{ fontSize: "15px", fontWeight: 700, marginTop: "2px" }}>
              {pr.repository ?? pr.id}
            </div>
            {pr.head_sha ? (
              <div style={{ fontSize: "11px", color: palette.muted, fontFamily: "ui-monospace, monospace" }}>
                head {pr.head_sha.slice(0, 12)}
              </div>
            ) : null}
          </div>
          <SquareBadge label={overallStatus} status={overallStatus} theme={theme} />
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            gap: "8px",
            marginTop: "12px",
          }}
        >
          <div style={{ borderRadius: 0, backgroundColor: palette.subtleBg, border: `1px solid ${palette.border}`, padding: "10px" }}>
            <div style={{ fontSize: "11px", color: palette.muted }}>Regression Suite</div>
            <div style={{ marginTop: "4px" }}>
              <SquareBadge label={pr.regression_status ?? "PENDING"} status={pr.regression_status ?? "PENDING"} theme={theme} />
            </div>
          </div>
          <div style={{ borderRadius: 0, backgroundColor: palette.subtleBg, border: `1px solid ${palette.border}`, padding: "10px" }}>
            <div style={{ fontSize: "11px", color: palette.muted }}>Dynamic Suite</div>
            <div style={{ marginTop: "4px" }}>
              <SquareBadge label={pr.dynamic_status ?? "PENDING"} status={pr.dynamic_status ?? "PENDING"} theme={theme} />
            </div>
          </div>
        </div>

        <div style={{ marginTop: "12px", borderTop: `1px solid ${palette.border}`, paddingTop: "10px" }}>
          <div style={{ fontSize: "12px", fontWeight: 600, marginBottom: "6px" }}>
            Verification Runs ({pr.truncated ? `${pr.runs.length} of ${pr.total_runs}` : pr.runs.length})
          </div>
          {pr.truncated ? (
            <div style={{ fontSize: "11px", color: palette.muted, marginBottom: "6px" }}>
              Showing the first {pr.runs.length} of {pr.total_runs} Runs. Open app.qa.army for the full suite.
            </div>
          ) : null}
          {pr.runs.length === 0 ? (
            <div style={{ color: palette.muted }}>No Runs recorded for this PR verification yet.</div>
          ) : (
            <div style={{ display: "grid", gap: "6px" }}>
              {pr.runs.map((run, idx) => (
                <div
                  key={`${run.suite ?? "suite"}-${run.run_id ?? run.test_id ?? "unstarted"}-${idx}`}
                  style={{
                    borderRadius: 0,
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "8px",
                    padding: "8px 10px",
                    border: `1px solid ${palette.border}`,
                    backgroundColor: palette.subtleBg,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>
                      {run.test_name ?? run.run_id ?? run.test_id ?? "Unstarted test"}
                      {run.suite ? ` (${run.suite})` : ""}
                    </div>
                    {run.outcome_summary ? (
                      <div style={{ color: palette.muted, fontSize: "12px" }}>{run.outcome_summary}</div>
                    ) : null}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
                    <SquareBadge label={run.status} status={run.status} theme={theme} />
                    {run.run_url ? (
                      <SquareButton
                        palette={palette}
                        variant="secondary"
                        label="Replay"
                        onClick={() => {
                          void openExternal({ url: run.run_url! });
                        }}
                      />
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div
          style={{
            borderRadius: 0,
            marginTop: "12px",
            padding: "8px 10px",
            border: `1px solid ${palette.border}`,
            backgroundColor: palette.subtleBg,
            color: palette.muted,
            fontSize: "12px",
          }}
        >
          {pr.human_review_note}
        </div>

        {refreshCall.error ? (
          <div style={{ color: "#ef4444", marginTop: "8px", fontSize: "12px" }}>{refreshCall.error.message}</div>
        ) : null}

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "14px" }}>
          <SquareButton
            palette={palette}
            label="Open on app.qa.army"
            onClick={() => {
              void openExternal({ url: pr.app_url });
            }}
          />
          <SquareButton
            palette={palette}
            variant="secondary"
            label={refreshCall.isPending ? "Refreshing…" : "Refresh Verification"}
            disabled={refreshCall.isPending}
            onClick={() => {
              void refreshCall.callTool({ verification_id: pr.id }).catch(() => undefined);
            }}
          />
        </div>
      </SquareCard>
    </SquareShell>
  );
}
