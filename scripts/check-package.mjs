import manifest from "../package.json" with { type: "json" };
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const archive = path.resolve(process.argv[2]);
const directory = await mkdtemp(path.join(tmpdir(), "qa-army-mcp-"));
const client = new Client({ name: "package-check", version: "1" });
try {
  const transport = new StdioClientTransport({
    command: "npx",
    args: ["--yes", `file:${archive}`],
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      npm_config_cache: path.join(directory, "cache"),
      npm_config_registry: "https://registry.npmjs.org",
      VENKAT_API_URL: "https://example.invalid",
      QA_ARMY_ACCESS_TOKEN: "package-check",
    },
  });
  await client.connect(transport);
  assert.equal(client.getServerVersion()?.version, manifest.version);
  const { tools } = await client.listTools();
  assert(tools.some((tool) => tool.name === "runs.list"));
  console.log(`Clean npx install completed MCP initialization and listed ${tools.length} tools.`);
} finally {
  await client.close();
  await rm(directory, { recursive: true, force: true });
}
