# QA.army MCP

[![QA.army MCP server](https://glama.ai/mcp/servers/QA-army/mcp/badge)](https://glama.ai/mcp/servers/QA-army/mcp)

<a href="https://launchmcp.co?utm_source=badge&utm_medium=referral" target="_blank" rel="nofollow noopener noreferrer">
  <img src="https://launchmcp.co/featured-badge.png?v=1"
    alt="Featured on Launch MCP"
    width="200" height="52" />
</a>

Official Model Context Protocol (MCP) interfaces built by [Perirun](https://perirun.com) for [QA.army](https://www.qa.army/), connecting ChatGPT, Claude, Perplexity, Grok, Muse, Cursor, VS Code, Claude Code, Codex, and other MCP hosts directly to QA.army Workspaces, Projects, Test Groups, Tests, PR verifications, Runs, and QA signals. MIT licensed.

## Hosted OAuth MCP (`https://mcp.qa.army/mcp`)

Connect directly over Streamable HTTP with interactive QA.army OAuth 2.1 sign-in (account-scoped across all Workspaces you belong to):

- **Endpoint URL:** `https://mcp.qa.army/mcp`
- **Claude Code:**
  ```sh
  claude mcp add --transport http qa-army https://mcp.qa.army/mcp
  ```
- **Codex:**
  ```sh
  codex mcp add qa-army --url https://mcp.qa.army/mcp
  ```
- **Cursor:** add to `.cursor/mcp.json` (`CLIENT_ID` is a public identifier, not a secret):
  ```json
  {
    "mcpServers": {
      "qa-army": {
        "url": "https://mcp.qa.army/mcp",
        "auth": {
          "CLIENT_ID": "client_01MAJFM837ZC3J7RMCTTZRRZCT"
        }
      }
    }
  }
  ```
- **VS Code / ChatGPT / Claude / Perplexity / Grok / Muse custom connectors:** Point your client or custom OAuth MCP connector at `https://mcp.qa.army/mcp` and sign in with your QA.army account.

See [`cloud/README.md`](cloud/README.md) for hosted server architecture and interactive MCP App views.

## Local `stdio` adapter (`npm ci && npm run validate`)

Node.js 22+:

```sh
npm ci
npm run validate
node dist/src/index.js
```

Example MCP client configuration (`stdio`), reusing the native credential registered once via [`QA-army/cli`](https://github.com/QA-army/cli) (`qa-army auth agent-register`) and paired with [`QA-army/skills`](https://github.com/QA-army/skills) (`gh skill install QA-army/skills`):

```json
{
  "mcpServers": {
    "qa-army": {
      "command": "npx",
      "args": ["--yes", "@qa-army/mcp"]
    }
  }
}
```

The API defaults to `https://api.qa.army`. Set `QA_ARMY_API_URL` to an HTTPS
origin or its `/v1` path. The older `VENKAT_API_URL` spelling is a fallback.
Credential precedence matches CLI: `QA_ARMY_API_KEY`, then
`QA_ARMY_ACCESS_TOKEN` / `VENKAT_ACCESS_TOKEN`, then an existing native profile
key, then the native claimed WorkOS identity. Register once with
`qa-army auth agent-register`; MCP reuses the same `qa.army.cli` native store,
keeps access tokens in memory, and uses the CLI's assertion exchange and rotating
refresh implementation. Native credentials are sent only to the canonical API
origin. No token export or second login is required.
The compatibility binary is `venkat-mcp`. Reserve stdout for MCP. Never print or persist tokens. For browser-based OAuth setup without installing a local package, connect to the hosted endpoint `https://mcp.qa.army/mcp`.

Read [SOUL.md](SOUL.md) and [AGENTS.md](AGENTS.md). Keep tool schemas aligned with supported platform/CLI behavior and pass Linux, macOS, and Windows CI.

## Where `mcp` fits in the QA.army & Perirun stack

| Target | Surface | Role of `QA-army/mcp` | Status |
| --- | --- | --- | --- |
| **Rung 1–3 — QA.army Cloud** | `https://api.qa.army` ([www.qa.army](https://www.qa.army/pricing)) | Default target today (`$0` Free: **10 saved Tests + 100 Cloud Runs/mo (renews monthly)**, `2` managed concurrent, `30d` retention; web, mobile, desktop, and Mac testing on every plan; Hobby `$39/mo`: `150` Runs/mo, `2` managed concurrent, `90d`; Startup `$249/mo` (`$2,490/yr` list; `$149/mo` launch offer locked for 12 mo for the first 20 teams, monthly billing): `750` Runs/mo, `5` managed concurrent, `180d`; Boost `$499/mo`: `3,000` Runs/mo, `15` managed concurrent, `365d`; **BYOK concurrency uncapped across all plans**). | **Available** |
| **Rung 0 — Self-Hosted (`AGPL-3.0-only`)** | [`QA-army/qa.army`](https://github.com/QA-army/qa.army) (`localhost`) | Planned local OpenAPI target so coding agents can create Tests and inspect local `Temporal` + `e2e`/`Midscene` Runs against `AGPL-3.0-only` `QA-army/qa.army` (`MIT` subpackages per `NOTICE`) without forwarding cloud WorkOS tokens. | **Planned (`v0.1` bootstrap)** |
| **Standalone `$0` Device Routing** | [`QA-army/open-device-router`](https://github.com/QA-army/open-device-router) (`odr`) | `odr` (`MIT`) owns raw browser/simulator/emulator session routing; `QA-army/mcp` (`MIT`) owns Test, Group, PR, Bug, and Run API tools. | **Separate (`odr` repo)** |
| **Rung 4 — Sovereign Edge** | [Perirun (`perirun.com`)](https://perirun.com) | Air-gapped enterprise verification perimeter exposing the canonical HTTPS API inside the customer's network. | **Talk to us** |

Community & support: [QA.army Discord](https://discord.gg/8RVerm2eF).

Codex: open this repo folder as the project and select Worktree from `main`. `.codex/environments/environment.toml` provides setup, cleanup, and actions; dependency installation is explicit.

## Run evidence history

Use `runs.list({ test_id: "tst_...", trigger: "manual" })` for manual Run evidence and `trigger: "deploy"` for deployment/PR evidence. Omit `trigger` for all Runs. Pass the returned `next_before` as `before` and preserve `trigger` when paging; `limit` accepts 1–50 (default 20). The server applies the filter before pagination and retains Workspace authorization. A filtered response with a missing or different Run trigger is rejected, including during a backend rollout. Use the returned server-owned `run_url` to open an individual Run. Read lifecycle events with `runs.watch` and pass its `next_after` as the next `after_sequence`.

## PR review links with QA.army evidence (release validation pending)

For “Show me my PR approval links with QA.army evidence,” use
`prs.approval_links({ project_id: "prj_..." })`. The tool makes one authenticated
`GET /v1/projects/{projectId}/pr-approval-links` request. QA.army's proprietary
cloud service owns authorization, GitHub observations and evidence aggregation;
this public adapter does not read repository credentials or calculate readiness.

Use an authorized Cognito user session or a governed claimed WorkOS agent.
Profile API keys and setup-only credentials are denied. Preserve `403` as an
error; never switch identities or substitute credentials to bypass it.

The response covers at most 10 QA-observed PRs for the Project, not every PR
assigned to the user. Show the returned review links and server `qa_state`,
freshness and evidence reasons; preserve any truncation warning. Selected Run
attempts, evidence finalization and cleanup affect evidence readiness. Observed
checks are not the repository's required branch rules. Missing, stale, failed
or blocked evidence must not become a pass.
A review link is navigation for a human; this tool does not approve, merge,
start a Run or establish merge readiness. API errors remain errors, including
when the endpoint is unavailable or the credential lacks permission.

This source addition requires the matching server endpoint and a released client. The `qa-army-mcp` / `venkat-mcp` local binary remains `stdio`; use `https://mcp.qa.army/mcp` for hosted Streamable HTTP access.

## Product memory

Memory management is undergoing release validation. Use a user session or profile API key; claimed WorkOS credentials do not authorize Memory management. Review evidence before approving proposals and keep credentials in Test Accounts. Published memory assists Test creation and individual Run actions; saved assertions still verify current behavior.

### Native build registrations & Firebase / TestFlight / macOS

`builds.list`, `builds.reserve`, `builds.complete`, `builds.sources`, `builds.releases`, and `builds.import` use server-authorized Mobile/Desktop Project scope. Reserve or import the original filename, platform (`ios`, `android`, or `desktop`), exact byte count, SHA-256 and a stable `request_key`. Supported files are Android `.apk`, iOS `.ipa` / `.app.zip` / `.app.tar.gz` / `.app.tgz`, and Desktop (`desktop-macos-arm64` macOS Apple Silicon & `desktop-linux-1440x900`) `.dmg` / `.app.zip` / `.pkg` / `.html` / `.zip`, up to 512 MiB. `builds.sources`, `builds.releases`, and `builds.import` expose Firebase App Distribution (`firebase_app_distribution`) and Apple TestFlight (`apple_testflight`) redacted metadata without returning credentials or signed download URLs; credential connection uses the QA.army dashboard or `qa-army builds sources-connect --secret-env`. PUT direct uploads to the returned short-lived URL with only its supplied headers, never the Product bearer token. Direct reserve/complete require a user session or profile API key; claimed WorkOS credentials can read sources/releases and run `builds.import`. Build registration does not establish native Run support.

## Dynamic PR Tests

Use `prs.list`, `prs.get`, `prs.settings`, `prs.configure`, `prs.usage`, `prs.cancel`, `prs.rerun`, and `prs.promote` to work with Dynamic PR Tests on qualifying Vercel previews. The QA.army API qualifies the preview, checks the current PR revision, and enforces idempotency and Run limits. A claimed WorkOS agent can use `prs.list`, `prs.get`, and explicit `prs.rerun` within the claiming user's authorized Workspace. Use a supported user session or profile credential for settings, configuration, usage, cancellation, and promotion. Deployment-watch permissions are separate. See the [GitHub Pull Request Testing guide](https://docs.qa.army/github-pull-request-testing) for setup.

Use `prs.usage` before discussing consumption. Enabling dynamic Tests automatically executes at most three generated Tests per matching preview. Planning is included, and each completed generated Test consumes one shared Workspace Run. Show that explicit reruns may consume up to three new Runs before requesting one. Mutation tools require `request_key`; retain it after an uncertain response. Promotion creates an editable regression copy without changing the original verification.

## ACT outcomes

Saved ACT steps accept an optional `verification` object: `expectation` (text), `timeout_ms` (1000–120000, default 30000), and `checks` (up to eight `{ "query": "Visible value to read", "equals": "Exact value" }` entries). `equals` can be text, a number, or a boolean. The server freezes inferred expectations when omitted; ambiguous outcomes error before mutation. A dispatched action alone cannot pass. Explicit Assert and Screenshot steps keep their independent roles and order; screenshot-only Tests remain valid. Run receipts support context versions 1 through 5, including historical Runs.


## Generated journey metadata

Focused generation in the QA.army app can compose one ordinary Test from versioned steps in existing Tests when journey discovery is enabled. Generation itself is not execution evidence. CLI and MCP continue to save supplied steps directly.

Preserve the optional `journey` object when editing a generated Test. It records source Test/step IDs and versions, inferred transitions, unresolved prerequisites, and observed identity bindings. References such as `{{binding.game}}` use a value captured from a fresh earlier ACT or Verify observation; the final independent Verify compares the actual identity again. Never replace these with a guessed ID or an instruction to “remember” a game/account. RunContext v5 freezes the composition for that Run. Explicit Verify and Screenshot remain ordinary steps.

A source changing during generation requires generating again. A missing or ambiguous identity produces `ERROR`; an observed identity mismatch produces `FAILED`. Graph retrieval and past receipts cannot make a new Run pass. Disabling journey generation leaves existing manual Tests and ACT verification available.

## Daily product clarifications (release validation pending)

Read the stable Project/UTC-day set with `qa-army memories questions --project prj_...` or MCP `memories.questions`. A set has three context-grounded questions with three choices each, or an exhausted empty state. Answer with `qa-army memories answer --project prj_... --input JSON` or `memories.answer`. The body contains `day`, `question_id`, expected `revision` (initially 0), zero-based `choice` (0–2), `skipped`, and optional `elaboration`. For a skip use `choice: null` and `skipped: true`.

Answers are customer-declared intent and require owner review before publication, even when an owner answers. Corrections append history; stale concurrent answers return a conflict. Never infer customer intent or submit a suggested choice automatically. Published answers may be supplied to future generation; supply does not prove influence or improved results.

To revisit a saved set, select its date in Memory, use CLI `memories questions --project prj_... --day YYYY-MM-DD`, or pass `day` to MCP `memories.questions`. The historical API is `GET /v1/projects/{projectId}/memory/clarifications/{day}`. Only existing sets are returned; prior answers remain correctable with revision checks.

## Test management and credentials

Group and Test management use the same claimed WorkOS agent identity as setup.
Run `qa-army auth agent-register` once; the server binds that identity to the
claiming user's current Workspace membership. It can create/read/update Tests,
manage Test Groups, and create/start/cancel Runs and inspect evidence. This does
not grant Test deletion, Test Account secrets, billing, member administration or
other owner-only operations. Never copy browser session credentials or put
secrets in Test instructions.

MCP calls the canonical API directly. It does not choose a Workspace on the
caller's behalf or override server permissions. Concurrent native credential
refreshes share a private process lock with CLI; an abandoned lock fails closed
with recovery instructions.

| Operation | Tool |
| --- | --- |
| List/create/read/update Groups | `groups.list`, `groups.create`, `groups.get`, `groups.update` |
| Create/read/update Tests | `tests.create`, `tests.get`, `tests.update` (`platform`: `web`, `ios`, `android`, `desktop`, or `mac`) |
| Crawl/read a screen graph | `screen_graph.crawl`, `screen_graph.get`, `screen_graph.get_screen`, `screen_graph.journeys` |
| 1-hop verified step handoffs | `tests.handoff_preview`, `tests.handoff_mappings` |
| Run a saved Test | `runs.create`, then `runs.start` |
| Inspect result/events | `runs.get`, `runs.watch` |
| Inspect finalized evidence | `runs.evidence` |
| Project Bugs & Verified Fix PRs (`0.1.7+`) | `bugs.list`, `bugs.get`, `bugs.triage`, `bugs.fix`, `bugs.settings` |
| Native build sources & imports (`0.1.8+`) | `builds.sources`, `builds.releases`, `builds.import` |

Group updates take the current `version`. Test updates take the current
`version` and complete editable definition. Change `group_id` to move a Test
or `enabled` to enable/disable it, preserving steps, settings and journey
metadata. Stale versions are rejected. A Test belongs to one Group; `null`
selects its Project's Default group. There is no separate membership collection. `groups.run` uses the ordinary
create/start lifecycle with the explicit selection contract below.

`tests.create` and `tests.update` accept the canonical `SaveTestRequest`, including optional `platform` (`web`, `ios`, `android`, `desktop`, `mac`). Every plan accepts every platform. Omit `platform` to keep the value implied by `native_target` (`web` when that binding is absent). `ios`, `android`, `desktop`, and `mac` require the matching `native_target`. Saving does not start a Run.

`runs.create` accepts the same `platform` values. The value must match the saved Test. `web` starts the existing runner. `ios`, `android`, `desktop`, and `mac` are not queued: the API returns HTTP 503, code `dependency_unavailable`, message `platform runner not yet available`. MCP passes that error through.

Use an assigned Test Account for enabled protected steps and the typed
`onboarding` object for `signup`, `verify_otp` and `verify_link`. Omit
optional nullable Test settings when appropriate, and preserve configured
native targets and cleanup settings when editing. The optional `source_test`
precondition applies to Test creation.

`runs.evidence` returns finalized IDs, hashes and sizes, not signed URLs.
For artifact bytes use the CLI `evidence download` command. MCP does not return
raw signed URLs or write arbitrary files. Keep any REST artifact-open capability
out of durable logs and receipts. A missing screenshot cannot be
substituted with a metadata-only pass.

## Screen graph and journeys

`screen_graph.crawl` calls `POST /v1/screen-graphs` with `Idempotency-Key`. The first call returns 201. The same key returns 200 with `duplicate: true` and does not start another crawl. `max_depth` is 0–4 (default 2) and `page_budget` is 1–12 (default 8). v0 crawls a public web target only. The crawl `run_id` is not a metered Test Run. Screenshot fields are evidence ids and hashes, never image bytes or signed URLs.

`screen_graph.get` is `GET /v1/screen-graphs/{id}`. `screen_graph.get_screen` is `GET /v1/screen-graphs/{id}/screens/{screenId}`. Ids are `sgr_`, `scr_`, `edg_`, and `jny_` plus 32 hex characters.

`screen_graph.journeys` returns the paths stored on that graph. Each journey is `{id, name, edge_ids, to_screen_id}`. There is no platform API that identifies ICP or Personas. The product catalog of critical journeys 1, 2, 3, 5, 10, 15, and 25 is documentation, not this response. A `persona_id` on a crawl is an existing Project persona handle.

The screen-graph route is the unreleased `screen-graph.v0` contract. Until that platform change is released, the API can return 404 or 503, and MCP returns that error.

The hosted server at `https://mcp.qa.army/mcp` is the `cloud/` package in this repo. It exposes the same contracts as `screen_graph_crawl`, `screen_graph_get`, `screen_graph_get_screen`, and `screen_graph_journeys`. Deploying it waits for approval.

### Explicit Group Run selection

Read Group and Test metadata first, then freeze 1–20 unique enabled Tests as
`selection: [{"test_id":"tst_...","version":3}]`. CLI accepts this object through
`groups run --project prj_... --group tgr_... --request-key unique-batch-001 --input JSON`;
MCP takes `groups.run({project_id, group_id, request_key, selection})`. Each Test
is a separate canonical Run and may consume the normal Run allowance.

All selected Tests are checked for the same Project/Group, enabled state and
current version before any Run is created. Every created Run must expose the
matching immutable `test_version` from RunContext (schema 2–5) and context hash
before any child is started. Omitted/null versions never authorize dispatch.
Older servers without that proof are blocked. A response is `DISPATCHED` or
`INCOMPLETE`, never an aggregate Test pass. Use returned Run IDs to watch results
and inspect evidence. A replayed child already beyond READY is reported without
starting it again. The operation is not atomic: an interruption can leave READY
or started children, identified in the partial receipt. Reconcile those IDs
before retrying; keep the same selection and request key. Preparation failures
attempt to cancel known READY children before any start; inspect cancellation
receipts and explicitly cancel any remaining unused READY Runs. Never replace the selection with a fresh list on retry.

## Shared agent authentication source

The five modules under `src/cli-auth` are byte-identical to the CLI 0.2.12
release revision in `src/cli-auth/provenance.json`. The offline build checks their recorded
SHA-256 hashes. Refresh/exchange concurrency and keyring behavior are maintained
in CLI first, then copied with a new exact revision; MCP has no separate auth
protocol or credential store.

## Deployment watch Test Groups

Use `qa-army prs watch --integration int_...` or MCP
`prs.watch({integration_id})` to read an existing connected GitHub deployment
watch. Update its full selection with `qa-army prs watch-update --integration
int_... --input JSON` or `prs.watch_update({integration_id, ...body})`:

```json
{"repository_id":"123456789","test_group_ids":["tgr_00000000000000000000000000000001"],"enabled":true}
```

Use the repository ID and actual Group IDs returned by the API. Read first and
include every Group you intend to keep; this replaces the selection, with no
hidden merge. At most 50 unique same-Project Groups are allowed; an enabled
watch needs at least one. The same claimed WorkOS identity can manage the watch
when its claiming user is a current Workspace OWNER. It cannot create a watch,
change its repository, reconnect GitHub, or grant provider consent. Profile API
keys and provisional setup credentials do not authorize these watch operations.

The receipt contains `deployment_watch`, including its new `version`. PUT has
no `If-Match` or idempotency-key contract: after an uncertain response, read back
and reconcile rather than retrying blindly. Changes affect subsequent matching
deployments; they do not start a manual Run or establish a passing PR check.
Keep unrelated selected Groups and integration settings intact. Inspect the
canonical exact-head Runs and screenshots after the next qualified deployment.
