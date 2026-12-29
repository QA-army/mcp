# QA.army Cloud MCP App (`mcp.qa.army/mcp`)

Standalone MIT-licensed Streamable HTTP MCP App server built with [`mcp-use`](https://github.com/mcp-use/mcp-use) (`v2.13.1`), WorkOS AuthKit OAuth 2.1, and interactive React MCP App Views.

This package lives under `cloud/` and is completely isolated from the root `@qa-army/mcp` stdio npm package.

## Endpoints & Authentication

- **MCP Streamable HTTP endpoint:** `/mcp` (`https://mcp.qa.army/mcp`, including MCP Prompt `setup_qa_army`)
- **Public canonical setup prompt:** `GET /setup-prompt` (`https://mcp.qa.army/setup-prompt`, supports `?app_url=` and `Accept: text/markdown` or `application/json`)
- **Health probe:** `GET /health`
- **OAuth 2.1 Protected Resource Metadata (RFC 9728):** `/.well-known/oauth-protected-resource/mcp`
- **Authorization Server:** WorkOS AuthKit (`oauthWorkOSProvider` via `mcp-use/oauth/workos`, default subdomain `heavenly-experience-04.authkit.app`)
- **Upstream REST API:** `QA_ARMY_API_BASE_URL` (defaults to `https://api.qa.army`; rejects non-HTTPS non-localhost origins)

Every MCP request forwards only the verified per-request `ctx.auth.accessToken` to `https://api.qa.army/v1`, preserves `403` remediation and `idempotency-key` / `if-match` headers, never logs tokens, and strips raw signed storage URLs from evidence responses.

## Tools & Interactive Views

33 registered tools:

- `workspaces_list`, `workspaces_create`
- `projects_list`, `projects_create`
- `tests_list`, `tests_get`, `tests_create`, `tests_delete`, `tests_quarantine`, `tests_run`, `test_url`
- `screen_graph_crawl`, `screen_graph_get`, `screen_graph_get_screen`, `screen_graph_journeys`
- `runs_get` (bound to `views/run-verdict/view.tsx`, includes `confirmed_bug` with Priority Intelligence and `run_review_url` on `FAILED` Runs)
- `runs_evidence`
- `next_actions_get`, `next_actions_act`, `action_catalog_get`
- `unblockers_list`, `unblockers_resolve`
- `memories_brief`, `memories_decide` (`APPROVED`, `BUG`, `REJECTED`, `ARCHIVED`)
- `bugs_list`, `bugs_get`, `bugs_triage`, `bugs_reprioritize`
- `prs_list`, `prs_get` (bound to `views/pr-verification/view.tsx`)
- `signals_send`, `signals_list`
- `account_free_tier_status` (bound to `views/free-tier-status/view.tsx`)

Interactive Views use `mcp-use/react` (`useToolContext`, `useCallTool`, `useOpenExternal`, `useViewTheme`), follow strict square-corner geometry (`border-radius: 0`), and surface:

- **Free Plan:** `$0` with `10` saved Tests + `100` Cloud Runs/mo (renews monthly, `2` managed concurrent Runs, uncapped BYOK, `30d` retention). Web, mobile, desktop, and Mac testing are on every plan. Paid actions say Upgrade or Get started.
- **Paid Plans:** Hobby (`$39/mo · 150 Runs/mo · 2 managed concurrent · 90d`), Startup (`$249/mo list, $2,490/yr; $149/mo launch offer locked 12 mo, first 20 teams, monthly billing · 750 Runs/mo · 5 managed concurrent · 180d`), Boost (`$499/mo · 3,000 Runs/mo · 15 managed concurrent · 365d`; BYOK concurrency uncapped across all plans)
- **PR Verifications:** Regression + Dynamic suite Run verdicts with `app.qa.army` links (human reviewers approve and merge pull requests)

## Local Development & Verification

```sh
npm ci
npm run validate
npm run dev
```

## Portable Container Build

```sh
docker build -t qa-army-mcp-cloud .
docker run --rm -p 3000:3000 \
  -e MCP_USE_OAUTH_WORKOS_SUBDOMAIN=heavenly-experience-04.authkit.app \
  -e MCP_URL=http://localhost:3000 \
  -e QA_ARMY_API_BASE_URL=https://api.qa.army \
  qa-army-mcp-cloud
```
