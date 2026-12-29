export const CANONICAL_SETUP_QA_ARMY_PROMPT = `Set up QA.army (https://qa.army), a QA agent that runs plain-language tests against web apps, for this project. Do everything yourself; I only approve one link.

1. Discover this repository's application URL; ask me only if you cannot determine it. Reuse valid existing QA.army credentials. Otherwise follow https://qa.army/auth.md: register an agent identity, send me the claim link, then exchange the assertion for an access token. Use it as an Authorization: Bearer header everywhere; re-exchange on 401 and follow the message on 403.
2. API: https://api.qa.army/v1 (OpenAPI spec: https://api.qa.army/v1/openapi.json).
3. Create or reuse a Project with this repository's application URL, then follow https://qa.army/skill.md to write one plain-language Test covering the most important user flow.
4. Run that Test once. Share its live Run URL immediately, wait for the terminal result, and report the outcome with evidence. Do not automatically retry an ambiguous or mutating action.

If anything is missing, ask me before continuing.`;

export function renderSetupQaArmyPrompt(appUrl?: string): string {
  const trimmed = appUrl?.trim();
  if (!trimmed) return CANONICAL_SETUP_QA_ARMY_PROMPT;
  return `${CANONICAL_SETUP_QA_ARMY_PROMPT}\n\nDiscovered application URL: ${trimmed}`;
}
