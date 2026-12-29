import type { MCPServer } from "mcp-use";
import type { WorkOSOAuthUser } from "mcp-use/oauth/workos";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { QaArmyApiClient } from "../src/api.js";
import {
  projectCreateInputSchema,
  testsCreateInputSchema,
  testsDeleteInputSchema,
  testUrlInputSchema,
} from "../src/schemas.js";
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

  it("syncs tests_create step types (act, assert, files, screenshot, login, signup, verify_otp, verify_link) and midscene runtime", () => {
    const accountId = `tac_${"a".repeat(32)}`;
    const valid = testsCreateInputSchema.safeParse({
      project_id: `prj_${"b".repeat(32)}`,
      name: "Signup and verify",
      enabled: true,
      execution_runtime: "midscene",
      steps: [
        { type: "act", instruction: "Open /pricing", enabled: true },
        { type: "assert", instruction: "Verify plan prices", enabled: true },
        { type: "files", instruction: "Upload sample.csv", enabled: true },
        { type: "screenshot", instruction: "Capture pricing page", enabled: true },
        {
          type: "signup",
          instruction: "Sign up",
          enabled: true,
          account_id: accountId,
          onboarding: {
            url: "https://app.example.test/signup",
            email_label: "Email",
            password_label: "Password",
            submit_label: "Sign up",
          },
        },
        {
          type: "verify_otp",
          instruction: "Enter verification code",
          enabled: true,
          account_id: accountId,
          onboarding: {
            url: "https://app.example.test/verify",
            code_label: "Code",
            submit_label: "Verify",
            sender: "no-reply@example.test",
            subject: "Confirm your account",
            success_text: "Verified",
            mail_profile: "VERIFICATION_MARKER_V1",
          },
        },
        {
          type: "verify_link",
          instruction: "Open verification link",
          enabled: true,
          account_id: accountId,
          onboarding: {
            origin: "https://app.example.test",
            path: "/verify",
            sender: "no-reply@example.test",
            subject: "Confirm your email",
            success_text: "Email confirmed",
            mail_profile: "VERIFICATION_MARKER_V1",
          },
        },
      ],
    });
    expect(valid.success).toBe(true);

    const unsupported = testsCreateInputSchema.safeParse({
      project_id: `prj_${"b".repeat(32)}`,
      name: "Mic test",
      enabled: true,
      steps: [{ type: "microphone", instruction: "Speak", enabled: true }],
    });
    expect(unsupported.success).toBe(false);

    expect(testsDeleteInputSchema.safeParse({ test_id: `tst_${"c".repeat(32)}` }).success).toBe(true);
    expect(
      testUrlInputSchema.safeParse({ url: "https://app.example.test", wait_ms: 25_000 }).success,
    ).toBe(true);
    expect(
      testUrlInputSchema.safeParse({ url: "https://app.example.test", wait_ms: 60_000 }).success,
    ).toBe(false);
  });
});
