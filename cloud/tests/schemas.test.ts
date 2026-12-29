import type { MCPServer } from "mcp-use";
import type { WorkOSOAuthUser } from "mcp-use/oauth/workos";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { QaArmyApiClient } from "../src/api.js";
import { projectCreateInputSchema } from "../src/schemas.js";
import { registerQaArmyCloudTools } from "../src/tools.js";

type RegisteredTool = {
  name: string;
  inputSchema: z.ZodType;
};

function collectRegisteredTools(): RegisteredTool[] {
  const registered: RegisteredTool[] = [];
  const mockServer = {
    tool(definition: RegisteredTool) {
      registered.push(definition);
      return definition;
    },
  } as unknown as MCPServer<WorkOSOAuthUser>;

  registerQaArmyCloudTools(mockServer, new QaArmyApiClient("https://api.qa.army"));
  return registered;
}

/** Collects dotted paths of every JSON Schema property lacking a non-empty description. */
function missingFieldDescriptions(schema: unknown, path = ""): string[] {
  if (!schema || typeof schema !== "object") {
    return [];
  }
  const node = schema as Record<string, unknown>;
  const missing: string[] = [];

  if (node.properties && typeof node.properties === "object") {
    for (const [name, field] of Object.entries(node.properties as Record<string, unknown>)) {
      const fieldPath = path ? `${path}.${name}` : name;
      const description = field && typeof field === "object" ? (field as Record<string, unknown>).description : undefined;
      if (typeof description !== "string" || description.trim().length === 0) {
        missing.push(fieldPath);
      }
      missing.push(...missingFieldDescriptions(field, fieldPath));
    }
  }

  for (const key of ["oneOf", "anyOf", "allOf"] as const) {
    const branches = node[key];
    if (Array.isArray(branches)) {
      for (const branch of branches) {
        missing.push(...missingFieldDescriptions(branch, path));
      }
    }
  }

  if (node.items) {
    missing.push(...missingFieldDescriptions(node.items, `${path}[]`));
  }

  return missing;
}

describe("cloud tool input schema descriptions", () => {
  it("documents every projects_create input field across web and mobile variants", () => {
    const jsonSchema = z.toJSONSchema(projectCreateInputSchema, { io: "input" }) as {
      oneOf?: Array<{
        properties?: Record<string, { description?: string; properties?: Record<string, { description?: string }> }>;
      }>;
    };

    expect(missingFieldDescriptions(jsonSchema)).toEqual([]);
    expect(jsonSchema.oneOf).toHaveLength(2);

    const [webVariant, mobileVariant] = jsonSchema.oneOf ?? [];
    for (const variant of [webVariant, mobileVariant]) {
      expect(variant?.properties?.workspace_id?.description).toMatch(/\S/);
      expect(variant?.properties?.name?.description).toMatch(/\S/);
      expect(variant?.properties?.description?.description).toMatch(/\S/);
      expect(variant?.properties?.type?.description).toMatch(/\S/);
      expect(variant?.properties?.target?.description).toMatch(/\S/);
      expect(variant?.properties?.request_key?.description).toMatch(/\S/);
    }
    expect(webVariant?.properties?.target?.properties?.url?.description).toMatch(/\S/);
    expect(mobileVariant?.properties?.target?.properties?.app_name?.description).toMatch(/\S/);
    expect(mobileVariant?.properties?.target?.properties?.binary_filename?.description).toMatch(/\S/);
  });

  it("documents every input schema field across all registered cloud MCP tools", () => {
    const tools = collectRegisteredTools();
    expect(tools.length).toBeGreaterThan(0);

    const missingByTool = tools
      .map((tool) => ({
        name: tool.name,
        missing: missingFieldDescriptions(z.toJSONSchema(tool.inputSchema, { io: "input" })),
      }))
      .filter((entry) => entry.missing.length > 0);

    expect(missingByTool).toEqual([]);
  });
});
