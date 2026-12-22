vi.mock("#agent-platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("#agent-platform")>()),
  openRealFuseFileSystem: async () =>
    (await import("@poe-platform/safe-fs/fs/memory")).createMemoryFuseFileSystem()
}));
import type { SpawnMode } from "@poe-code/agent-spawn";
import { describe, expect, it, vi } from "vitest";
import {
  createPreToolUseHookContext,
  createSessionStartHookContext,
  dispatchHook,
  type HookDispatchResult
} from "../runtime/hooks.js";
import type { AgentPlugin } from "../runtime/plugin-types.js";
import { runPluginSetup } from "../runtime/plugin-setup.js";
import { createRunContext, type RunContext } from "../runtime/run-context.js";
import filesPlugin from "./poe-agent-plugin-files.js";
import mcpPlugin from "./poe-agent-plugin-mcp.js";
import shellPlugin from "./poe-agent-plugin-shell.js";
import policyPlugin, { spec as policyPluginSpec } from "./poe-agent-plugin-policy.js";
import spawnPlugin from "./poe-agent-plugin-spawn.js";

const mcpClientConnectMock = vi.hoisted(() => vi.fn(async () => undefined));
const mcpClientListToolsMock = vi.hoisted(() => vi.fn(async () => ({ tools: [] })));
const mcpClientCloseMock = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("tiny-mcp-client", () => ({
  StdioTransport: class {},
  McpClient: class {
    async connect(transport: unknown): Promise<void> {
      await mcpClientConnectMock(transport);
    }

    async listTools(params?: { cursor?: string }): Promise<{ tools: Array<Record<string, unknown>> }> {
      return mcpClientListToolsMock(params);
    }

    async close(): Promise<void> {
      await mcpClientCloseMock();
    }
  }
}));

async function setupRunContext(plugins: AgentPlugin[]): Promise<{
  runContext: RunContext;
  signal: AbortSignal;
}> {
  const runContext = (await createRunContext());
  const signal = new AbortController().signal;
  await runPluginSetup(plugins, runContext);
  await dispatchHook({
    registry: runContext.hooks,
    event: "sessionStart",
    ctx: createSessionStartHookContext({
      session: runContext.session,
      messages: runContext.messages,
      signal
    })
  });

  return {
    runContext,
    signal
  };
}

async function runPreToolUse(
  runContext: RunContext,
  signal: AbortSignal,
  tool: string,
  args: unknown,
  messages: RunContext["messages"] = runContext.messages
): Promise<HookDispatchResult> {
  return dispatchHook({
    registry: runContext.hooks,
    event: "preToolUse",
    ctx: createPreToolUseHookContext({
      tool,
      args,
      intentId: "intent-1",
      session: runContext.session,
      messages,
      signal
    })
  });
}

function expectToolError(result: HookDispatchResult, expectedText: string): void {
  expect(result.type).toBe("tool_error");
  if (result.type !== "tool_error") {
    return;
  }

  expect(result.error).toContain(expectedText);
}

describe("poe-agent-plugin-policy", () => {
  it("validates config options with its plugin spec", () => {
    expect(policyPluginSpec.parseOptions({ mode: "read" })).toEqual({ mode: "read" });
    expect(() => policyPluginSpec.parseOptions({ mode: "read-only" })).toThrow();
  });

  it("blocks mutating file tools in read mode while allowing read-only file tools", async () => {
    const { runContext, signal } = await setupRunContext([
      filesPlugin({ cwd: "/workspace/project" }),
      policyPlugin({ mode: "read" })
    ]);

    try {
      await expect(
        runPreToolUse(runContext, signal, "read_file", { path: "README.md" })
      ).resolves.toEqual({
        type: "continue"
      });

      const editResult = await runPreToolUse(runContext, signal, "edit_file", {
        command: "create",
        path: "README.md",
        file_text: "hello"
      });

      expectToolError(editResult, 'Tool "edit_file" is not allowed in read mode.');
    } finally {
      await runContext.dispose();
    }
  });

  it("allows read-only shell commands in read mode and rejects mutating ones", async () => {
    const { runContext, signal } = await setupRunContext([
      shellPlugin(),
      policyPlugin({ mode: "read" })
    ]);

    try {
      await expect(
        runPreToolUse(runContext, signal, "run_command", { command: "git status --short" })
      ).resolves.toEqual({ type: "continue" });
      await expect(
        runPreToolUse(runContext, signal, "run_command", {
          command: "bash -lc 'git status --short'"
        })
      ).resolves.toEqual({ type: "continue" });

      const mkdirResult = await runPreToolUse(runContext, signal, "run_command", {
        command: "mkdir tmp"
      });

      expectToolError(mkdirResult, "read mode");
    } finally {
      await runContext.dispose();
    }
  });

  it("blocks shell wrappers with trailing rejected commands in read mode", async () => {
    const { runContext, signal } = await setupRunContext([
      shellPlugin(),
      policyPlugin({ mode: "read" })
    ]);

    try {
      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", {
          command: "bash -lc 'git status --short; echo $POE_API_KEY'"
        }),
        'Command "bash" is not allowed in read mode.'
      );
      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", {
          command: "bash -lc 'git status --short && mkdir tmp'"
        }),
        'Command "bash" is not allowed in read mode.'
      );
      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", {
          command: "bash -lc 'pwd; printenv POE_API_KEY'"
        }),
        'Command "bash" is not allowed in read mode.'
      );
    } finally {
      await runContext.dispose();
    }
  });

  it("blocks environment dumps and env command wrappers in read mode", async () => {
    const { runContext, signal } = await setupRunContext([
      shellPlugin(),
      policyPlugin({ mode: "read" })
    ]);

    try {
      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", { command: "printenv" }),
        'Command "printenv" is not allowed in read mode.'
      );
      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", {
          command: "env sh -c 'mkdir tmp'"
        }),
        'Command "env" is not allowed in read mode.'
      );
      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", {
          command: "env node -e 'require(\"fs\").writeFileSync(\"x\", \"y\")'"
        }),
        'Command "env" is not allowed in read mode.'
      );
    } finally {
      await runContext.dispose();
    }
  });

  it("blocks echo and printf expansion surfaces in read mode", async () => {
    const { runContext, signal } = await setupRunContext([
      shellPlugin(),
      policyPlugin({ mode: "read" })
    ]);

    try {
      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", {
          command: "echo $POE_API_KEY"
        }),
        'Command "echo" is not allowed in read mode.'
      );
      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", {
          command: 'printf %s "$POE_API_KEY"'
        }),
        'Command "printf" is not allowed in read mode.'
      );
      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", {
          command: "echo `printenv POE_API_KEY`"
        }),
        'Command "echo" is not allowed in read mode.'
      );
      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", {
          command: "echo `mkdir tmp`"
        }),
        'Command "echo" is not allowed in read mode.'
      );
    } finally {
      await runContext.dispose();
    }
  });

  it("allows safe shell in edit mode while blocking destructive commands and network writes", async () => {
    const { runContext, signal } = await setupRunContext([
      shellPlugin(),
      policyPlugin({ mode: "edit" })
    ]);

    try {
      await expect(
        runPreToolUse(runContext, signal, "run_command", { command: "npm test" })
      ).resolves.toEqual({ type: "continue" });

      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", { command: "rm -rf /tmp/demo" }),
        "rm -rf"
      );
      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", {
          command: "git push origin main"
        }),
        "git push"
      );
      expectToolError(
        await runPreToolUse(runContext, signal, "run_command", {
          command: "curl -X POST https://example.com"
        }),
        "network write"
      );
    } finally {
      await runContext.dispose();
    }
  });

  it.each([
    {
      description: "literal undefined",
      mode: undefined
    },
    {
      description: "function returning undefined",
      mode: () => undefined
    }
  ])("skips policy enforcement when mode resolves to $description", async ({ mode }) => {
    const { runContext, signal } = await setupRunContext([
      filesPlugin({ cwd: "/workspace/project" }),
      policyPlugin({ mode })
    ]);

    try {
      await expect(
        runPreToolUse(runContext, signal, "edit_file", {
          command: "create",
          path: "README.md",
          file_text: "hello"
        })
      ).resolves.toEqual({ type: "continue" });
    } finally {
      await runContext.dispose();
    }
  });

  it.each(["read", "edit"] as const)(
    "allows spawn in %s mode so child sessions can inherit the same policy mode",
    async (mode) => {
      const { runContext, signal } = await setupRunContext([
        spawnPlugin(),
        policyPlugin({ mode })
      ]);

      try {
        await expect(
          runPreToolUse(runContext, signal, "spawn", { task: "Investigate the regression" })
        ).resolves.toEqual({ type: "continue" });
      } finally {
        await runContext.dispose();
      }
    }
  );

  it("reads mode once at session start and keeps sessions isolated", async () => {
    const mode = { current: "read" as SpawnMode };
    const plugin = policyPlugin({ mode: () => mode.current });

    const first = await setupRunContext([filesPlugin({ cwd: "/workspace/project" }), plugin]);

    try {
      mode.current = "yolo";
      expectToolError(
        await runPreToolUse(first.runContext, first.signal, "edit_file", {
          command: "create",
          path: "README.md",
          file_text: "hello"
        }),
        'Tool "edit_file" is not allowed in read mode.'
      );
    } finally {
      await first.runContext.dispose();
    }

    const second = await setupRunContext([filesPlugin({ cwd: "/workspace/project" }), plugin]);

    try {
      await expect(
        runPreToolUse(second.runContext, second.signal, "edit_file", {
          command: "create",
          path: "README.md",
          file_text: "hello"
        })
      ).resolves.toEqual({ type: "continue" });
    } finally {
      await second.runContext.dispose();
    }
  });

  it("reads the resolved mode from session during preToolUse instead of message-array identity", async () => {
    const { runContext, signal } = await setupRunContext([
      filesPlugin({ cwd: "/workspace/project" }),
      policyPlugin({ mode: "read" })
    ]);

    try {
      expectToolError(
        await runPreToolUse(
          runContext,
          signal,
          "edit_file",
          {
            command: "create",
            path: "README.md",
            file_text: "hello"
          },
          [...runContext.messages]
        ),
        'Tool "edit_file" is not allowed in read mode.'
      );
    } finally {
      await runContext.dispose();
    }
  });

  it("blocks tools without policy metadata outside permissive modes even when registered after the policy plugin", async () => {
    const customPlugin: AgentPlugin = {
      name: "custom-tools",
      tools: [
        {
          name: "custom_tool",
          call: () => "ok"
        }
      ]
    };

    const readRun = await setupRunContext([policyPlugin({ mode: "read" }), customPlugin]);

    try {
      expectToolError(
        await runPreToolUse(readRun.runContext, readRun.signal, "custom_tool", {}),
        "does not declare policy metadata"
      );
    } finally {
      await readRun.runContext.dispose();
    }

    for (const mode of ["yolo", undefined] as const) {
      const permissiveRun = await setupRunContext([policyPlugin({ mode }), customPlugin]);

      try {
        await expect(
          runPreToolUse(permissiveRun.runContext, permissiveRun.signal, "custom_tool", {})
        ).resolves.toEqual({
          type: "continue"
        });
      } finally {
        await permissiveRun.runContext.dispose();
      }
    }
  });

  it("allows discovered MCP tools in edit mode even when policy is registered first", async () => {
    const repoSearchToolName = ["repo", "search"].join("_");

    mcpClientConnectMock.mockReset();
    mcpClientListToolsMock.mockReset();
    mcpClientCloseMock.mockReset();

    mcpClientConnectMock.mockResolvedValue(undefined);
    mcpClientCloseMock.mockResolvedValue(undefined);
    mcpClientListToolsMock.mockResolvedValue({
      tools: [
        {
          name: "search",
          description: "Search repository",
          inputSchema: {
            type: "object",
            properties: {
              query: { type: "string" }
            }
          }
        }
      ]
    });

    const { runContext, signal } = await setupRunContext([
      policyPlugin({ mode: "edit" }),
      mcpPlugin({
        name: "repo",
        command: "node",
        args: ["server.js"]
      })
    ]);

    try {
      await expect(runPreToolUse(runContext, signal, repoSearchToolName, {})).resolves.toEqual({
        type: "continue"
      });
    } finally {
      await runContext.dispose();
    }
  });
});
