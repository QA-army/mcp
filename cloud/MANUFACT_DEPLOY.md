# Deploying `cloud/` on Manufact Cloud (`mcp.qa.army/mcp`)

This runbook deploys the MIT `mcp-use` Streamable HTTP MCP App server (`QA-army/mcp`, subdirectory `cloud/`) to Manufact Cloud with WorkOS AuthKit OAuth 2.1, and documents portable self-hosting on AWS Graviton or Perirun VPCs.

## 1. Manufact Cloud Project Settings

- **GitHub Repository:** `QA-army/mcp`
- **Branch:** `main`
- **Root Directory:** `cloud`
- **Build Command:** `npm run build`
- **Start Command:** `npm run start`
- **Billing & Guardrail:** Pay-as-you-go with **`$20/mo` spend cap**
- **Custom Domain:** `mcp.qa.army` (CNAME / DNS verification in Manufact Cloud -> `https://mcp.qa.army/mcp`)

## 2. Environment Variables

Configure these environment variables in Manufact Cloud (no secrets are stored in this server):

| Variable | Value | Purpose |
| :--- | :--- | :--- |
| `MCP_USE_OAUTH_WORKOS_SUBDOMAIN` | `heavenly-experience-04.authkit.app` | WorkOS AuthKit issuer & JWKS origin |
| `MCP_URL` | `https://mcp.qa.army` | Public origin (appends `basePath` `/mcp` for RFC 9728 resource & Claude view domains) |
| `QA_ARMY_API_BASE_URL` | `https://api.qa.army` | Canonical QA.army REST API origin |
| `HOST` | `0.0.0.0` | Bind all interfaces inside container runtime |
| `PORT` | `3000` | HTTP port exposed by `mcp-use start` |

## 3. WorkOS Dashboard Setup (AuthKit + OAuth 2.1 DCR)

In the WorkOS Dashboard for `heavenly-experience-04.authkit.app`:

1. **Enable Dynamic Client Registration (DCR)** under **Authentication -> OAuth Applications / Connect** so ChatGPT, Claude, Cursor, and MCP Inspector can register OAuth 2.1 PKCE (`S256`) clients dynamically against `https://heavenly-experience-04.authkit.app/oauth2/register`.
   Also enable **Client ID Metadata Document (CIMD)**. Clients that publish a metadata document, such as Claude, then reuse one identity instead of registering again on every connection.
   Cursor uses a pre-registered third-party public client (`client_01MAJFM837ZC3J7RMCTTZRRZCT`) with the callbacks `https://www.cursor.com/agents/mcp/oauth/callback` and `http://localhost:8787/callback`. Self-registered clients always show an "unverified" consent screen.
2. **Register Resource Indicator (RFC 8707):**
   - Resource URI: `https://mcp.qa.army/mcp`
   - Allowed Grant Types: `authorization_code`, `refresh_token`
   - Code Challenge Method: `S256`
   - Allowed Scopes: `openid`, `profile`, `email` (plus any QA.army API scopes configured on the WorkOS resource)
3. **Verify AuthKit JWT & Token Claims:**
   - Ensure issued access tokens include `aud` / `resource` matching `https://mcp.qa.army/mcp` and standard `exp` and `sub` claims.
   - Verify `https://mcp.qa.army/.well-known/oauth-protected-resource/mcp` returns:
     - `resource`: `"https://mcp.qa.army/mcp"`
     - `authorization_servers`: `["https://heavenly-experience-04.authkit.app"]`

## 4. Manufact Cloud Inspector & Evals

After deployment to `https://mcp.qa.army`:

1. Verify health probe:
   ```sh
   curl -fsS https://mcp.qa.army/health
   ```
2. Verify OAuth protected resource metadata and unauthenticated `401` challenge:
   ```sh
   curl -fsS https://mcp.qa.army/.well-known/oauth-protected-resource/mcp
   curl -i -X POST https://mcp.qa.army/mcp -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"initialize"}'
   ```
3. Run Manufact Cloud Inspector evals against `https://mcp.qa.army/mcp`:
   - Connect via WorkOS OAuth 2.1 PKCE login.
   - Run `workspaces_list` -> `account_free_tier_status` -> verify `free-tier-status` View renders (`10` saved Tests, `100` Cloud Runs/mo, renews monthly; web, mobile, desktop, and Mac on every plan; Hobby `$39/mo`, Startup `$249/mo` list with `$149/mo` launch offer locked 12 mo for first 20 teams on monthly billing, Boost `$499/mo`, square `border-radius: 0` cards/buttons). Paid actions say Upgrade or Get started.
   - Run `runs_get` -> verify `run-verdict` View renders status/duration/steps and `runs_evidence` returns immutable hashes with zero signed S3 URLs.
   - Run `prs_get` -> verify `pr-verification` View renders Regression + Dynamic verdicts and human-review guidance.

## 5. ChatGPT & Claude Connectors Submission Pack

- **Server Name:** `QA.army`
- **Connector URL:** `https://mcp.qa.army/mcp`
- **Authentication:** OAuth 2.1 with PKCE + Dynamic Client Registration (`https://heavenly-experience-04.authkit.app`)
- **Website:** `https://www.qa.army`
- **Documentation:** `https://docs.qa.army`
- **Read-Only Tool Hints:** `workspaces_list`, `projects_list`, `tests_list`, `tests_get`, `screen_graph_get`, `screen_graph_get_screen`, `screen_graph_journeys`, `runs_get`, `runs_evidence`, `prs_list`, `prs_get`, `signals_list`, `account_free_tier_status`
- **Mutating Tool Hints:** `workspaces_create`, `projects_create`, `tests_create`, `tests_run`, `screen_graph_crawl`, `signals_send`
- **Security & Privacy Summary:** No tokens are logged or persisted; `runs_evidence` returns SHA-256 digests and sizes only (never raw signed storage URLs); PR tools report Run evidence only and never auto-approve or auto-merge pull requests.

## 6. Zero-Lock-In Portable Migration (`Dockerfile`)

To move off Manufact Cloud to AWS Graviton (`arm64` ECS/App Runner) or an air-gapped Rung 4 Perirun VPC:

```sh
docker build --platform linux/arm64 -t qa-army-mcp-cloud ./cloud
```

Deploy the resulting container behind HTTPS termination with the same environment variables (`MCP_URL`, `MCP_USE_OAUTH_WORKOS_SUBDOMAIN`, `QA_ARMY_API_BASE_URL`) and `/health` target check.
