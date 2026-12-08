import { useCallTool, useOpenExternal, useToolContext, useViewTheme, type ViewConfig } from "mcp-use/react";
import { formatBytes, formatDuration, paletteFor, SquareBadge, SquareButton, SquareCard, SquareShell } from "../shared/ui.js";

export const viewConfig = {
  displayModes: ["inline", "fullscreen"],
  preferredDisplayMode: "inline",
} satisfies ViewConfig;

export default function RunVerdictView() {
  const theme = useViewTheme();
  const palette = paletteFor(theme);
  const openExternal = useOpenExternal();
  const view = useToolContext<"runs_get">();
  const refreshCall = useCallTool("runs_get");
  const evidenceCall = useCallTool("runs_evidence");

  if (view.status === "pending") {
    return (
      <SquareShell theme={theme}>
        <SquareCard palette={palette}>
          <div style={{ fontWeight: 600, fontSize: "14px" }}>Loading Run verdict…</div>
          <div style={{ color: palette.muted, marginTop: "6px" }}>
            {view.toolInput?.run_id ? `Fetching ${view.toolInput.run_id}` : "Waiting for QA.army Run receipt."}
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
          <div style={{ fontWeight: 600, marginTop: "8px" }}>Run status unavailable</div>
          <div style={{ color: palette.muted, marginTop: "4px" }}>{view.error.message}</div>
        </SquareCard>
      </SquareShell>
    );
  }

  const run = refreshCall.data?.structuredContent ?? view.toolOutput;
  const evidence = evidenceCall.data?.structuredContent.evidence;
  const steps = run.steps ?? [];

  return (
    <SquareShell theme={theme}>
      <SquareCard palette={palette}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
          <div>
            <div style={{ fontSize: "11px", color: palette.muted, textTransform: "uppercase", letterSpacing: "0.05em" }}>
              QA.army Run Verdict
            </div>
            <div style={{ fontSize: "14px", fontWeight: 700, fontFamily: "ui-monospace, monospace", marginTop: "2px" }}>
              {run.id}
            </div>
          </div>
          <SquareBadge label={run.status} status={run.status} theme={theme} />
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: "8px",
            marginTop: "12px",
          }}
        >
          <div style={{ borderRadius: 0, backgroundColor: palette.subtleBg, border: `1px solid ${palette.border}`, padding: "8px 10px" }}>
            <div style={{ fontSize: "11px", color: palette.muted }}>Duration</div>
            <div style={{ fontWeight: 600, marginTop: "2px" }}>{formatDuration(run.duration_ms)}</div>
          </div>
          <div style={{ borderRadius: 0, backgroundColor: palette.subtleBg, border: `1px solid ${palette.border}`, padding: "8px 10px" }}>
            <div style={{ fontSize: "11px", color: palette.muted }}>Context Schema</div>
            <div style={{ fontWeight: 600, marginTop: "2px" }}>v{run.context_schema_version}</div>
          </div>
          <div style={{ borderRadius: 0, backgroundColor: palette.subtleBg, border: `1px solid ${palette.border}`, padding: "8px 10px" }}>
            <div style={{ fontSize: "11px", color: palette.muted }}>Context Hash</div>
            <div style={{ fontWeight: 600, fontFamily: "ui-monospace, monospace", fontSize: "11px", marginTop: "2px" }}>
              {run.context_hash.slice(0, 18)}…
            </div>
          </div>
        </div>

        {run.outcome_summary ? (
          <div
            style={{
              borderRadius: 0,
              marginTop: "12px",
              padding: "10px",
              border: `1px solid ${palette.border}`,
              backgroundColor: palette.subtleBg,
            }}
          >
            <div style={{ fontSize: "11px", color: palette.muted, marginBottom: "4px" }}>Outcome Summary</div>
            <div>{run.outcome_summary}</div>
          </div>
        ) : null}

        {steps.length > 0 ? (
          <div style={{ marginTop: "12px", borderTop: `1px solid ${palette.border}`, paddingTop: "10px" }}>
            <div style={{ fontSize: "12px", fontWeight: 600, marginBottom: "6px" }}>Step Outcomes ({steps.length})</div>
            <div style={{ display: "grid", gap: "6px" }}>
              {steps.map((step) => (
                <div
                  key={`${step.position}-${step.type}`}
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
                      {step.position + 1}. [{step.type.toUpperCase()}] {step.instruction}
                    </div>
                    {step.summary ? <div style={{ color: palette.muted, fontSize: "12px" }}>{step.summary}</div> : null}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
                    {step.duration_ms !== undefined && step.duration_ms !== null ? (
                      <span style={{ color: palette.muted, fontSize: "11px" }}>{formatDuration(step.duration_ms)}</span>
                    ) : null}
                    <SquareBadge label={step.status} status={step.status} theme={theme} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {evidence ? (
          <div style={{ marginTop: "12px", borderTop: `1px solid ${palette.border}`, paddingTop: "10px" }}>
            <div style={{ fontSize: "12px", fontWeight: 600, marginBottom: "6px" }}>
              Immutable Evidence Metadata ({evidence.length})
            </div>
            {evidence.length === 0 ? (
              <div style={{ color: palette.muted }}>No finalized evidence items recorded yet.</div>
            ) : (
              <div style={{ display: "grid", gap: "6px" }}>
                {evidence.map((item) => (
                  <div
                    key={item.evidence_id}
                    style={{
                      borderRadius: 0,
                      display: "flex",
                      justifyContent: "space-between",
                      padding: "6px 10px",
                      border: `1px solid ${palette.border}`,
                      backgroundColor: palette.subtleBg,
                      fontSize: "12px",
                    }}
                  >
                    <span>
                      <strong>{item.type}</strong> · {item.media_type} · {formatBytes(item.byte_size)}
                    </span>
                    <span style={{ fontFamily: "ui-monospace, monospace", color: palette.muted }}>
                      sha256:{item.sha256.slice(0, 12)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {refreshCall.error || evidenceCall.error ? (
          <div style={{ color: "#ef4444", marginTop: "10px", fontSize: "12px" }}>
            {refreshCall.error?.message ?? evidenceCall.error?.message}
          </div>
        ) : null}

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "14px" }}>
          <SquareButton
            palette={palette}
            label="Open Replay on app.qa.army"
            onClick={() => {
              void openExternal({ url: run.run_url });
            }}
          />
          <SquareButton
            palette={palette}
            variant="secondary"
            label={refreshCall.isPending ? "Refreshing…" : "Refresh Status"}
            disabled={refreshCall.isPending}
            onClick={() => {
              void refreshCall.callTool({ run_id: run.id }).catch(() => undefined);
            }}
          />
          <SquareButton
            palette={palette}
            variant="secondary"
            label={evidenceCall.isPending ? "Loading Evidence…" : "Inspect Evidence Metadata"}
            disabled={evidenceCall.isPending}
            onClick={() => {
              void evidenceCall.callTool({ run_id: run.id }).catch(() => undefined);
            }}
          />
        </div>
      </SquareCard>
    </SquareShell>
  );
}
