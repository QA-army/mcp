# AGENTS.md — `QA-army/mcp`

## End-to-end engineering ownership

- Own the change from acceptance criteria and QA.army E2E coverage through implementation, review, merge, release, and live verification. Coordinate with the designated reviewers and release owner, and follow through until the outcome is verified. Fix and rerun failed checks within scope. Report any blocker and keep the work open.
- The QA.army check is the final, mandatory gate for every engineering PR. Require a genuine passing result for the exact PR head and its matching candidate artifact, alongside all other required CI. A missing, skipped, pending, stale, or failed result blocks merge and release. Never bypass the QA.army check or substitute another check for it.
- Call engineering work finished only after the PR is merged, the intended changes are live in production or the intended release channel, and the affected journey is verified against the live revision. Record the merged PR, the deployment or publication, and the QA.army evidence.

Operating contract for coding agents and maintainers working in `QA-army/mcp` (built by [Perirun](https://perirun.com) for [QA.army](https://www.qa.army/)). Read [SOUL.md](SOUL.md) first.

## Scope and role in the stack

`QA-army/mcp` is the standalone Model Context Protocol (`stdio`) adapter over the canonical QA.army REST/OpenAPI contract:

1. **Thin typed adapter:** Exposes Workspaces, Projects, Test Groups, Tests, Memory clarifications, native Build reservations, PR verifications, and Run receipts to MCP hosts (Claude Code, Codex, Cursor, Windsurf). It owns zero test execution, repository credentials, or tenant authorization logic.
2. **Byte-identical CLI auth provenance:** The modules under `src/cli-auth/` must match the exact [`QA-army/cli`](https://github.com/QA-army/cli) commit and SHA-256 digests recorded in `src/cli-auth/provenance.json` (`scripts/verify-cli-auth.mjs`). Update auth logic in `QA-army/cli` first, then sync with provenance verification.
3. **Dual-surface direction:** Targets `https://api.qa.army` today across Cloud Free (`10` saved Tests + `100` one-time Runs) and paid Cloud tiers, with planned local OpenAPI mode for Rung 0 MIT self-hosted [`QA-army/qa.army`](https://github.com/QA-army/qa.army) and Rung 4 [Perirun](https://perirun.com) perimeters.

## Non-negotiable engineering rules

1. **Reserve `stdout` strictly for MCP JSON-RPC frames.** Never write debug output, warnings, or banners to `stdout`, and never log or persist access tokens, refresh assertions, API keys, or signed storage URLs anywhere.
2. **Origin-bound credentials.** Native keyring and claimed WorkOS credentials may be transmitted only to the verified canonical HTTPS API origin. Never forward cloud credentials to arbitrary URLs or unauthenticated local Rung 0 servers.
3. **No raw signed URLs or arbitrary file writes.** `runs.evidence` returns immutable metadata, SHA-256 hashes, and byte sizes only; binary artifact downloads belong to `qa-army evidence download` in `QA-army/cli`.
4. **Preserve `403`, version checks, and human review gates.** Never switch credentials to bypass `403`, never omit `version` or `request_key` on mutations, never turn missing/stale/screenshot-free Runs into passing verdicts, and never claim merge readiness — human reviewers approve and merge pull requests.
5. **Truthful rollout status.** Keep `DOGFOOD-PENDING`, `release validation pending`, and `planned` labels accurate in `README.md` and tool descriptions. Never commit local workstation paths, customer names, or private cloud details.

## Validation before completion

```sh
npm ci
npm run validate
npm pack --dry-run
```

Ensure `scripts/verify-cli-auth.mjs`, TypeScript compilation, Vitest (`tests/server.test.ts`), and all three OS matrix checks (`ubuntu-24.04`, `macos-14`, `windows-2022`) pass before merging to `main`.
