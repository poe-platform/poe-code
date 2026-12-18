import { afterEach, expect, it, vi } from "vitest";
import type { Tool } from "tiny-mcp-client";
import * as argumentsCompiler from "./arguments.js";
import { createRemoteMcpCommands } from "./commands.js";
import { preflightRemoteMcpServers, type RemoteMcpServer } from "./schema.js";

const tool: Tool = { name: "echo", inputSchema: { type: "object", properties: {} } };
const server = { name: "catalog", url: "https://example.invalid/mcp" };

afterEach(() => vi.restoreAllMocks());

it.each([
  { label: "tool count", later: { ...server, name: "later", tools: [tool, { ...tool, name: "other" }] }, error: "tool limit" },
  { label: "duplicate server", later: { ...server, tools: [tool] }, error: "Duplicate server" },
  { label: "duplicate tool", later: { ...server, name: "later", tools: [tool, tool] }, error: "Duplicate tool" },
  { label: "invalid command name", later: { ...server, name: "bad/name", tools: [tool] }, error: "command name" },
  { label: "invalid URL", later: { ...server, name: "later", url: "file:///mcp", tools: [tool] }, error: "Only remote" },
  { label: "invalid schema", later: { ...server, name: "later", tools: [{ ...tool, inputSchema: [] }] } as unknown as RemoteMcpServer, error: "Invalid MCP tool schema" }
])("rejects a later $label before any schema snapshot, connection or compilation", async ({ label, later, error }) => {
  const clone = vi.spyOn(globalThis, "structuredClone");
  const compile = vi.spyOn(argumentsCompiler, "compileToolArguments");
  const fetch = vi.fn();
  await expect(createRemoteMcpCommands([
    { ...server, tools: [tool] }, { ...server, name: "discover" }, later
  ], { maxTools: label === "duplicate tool" ? Infinity : 1, fetch, schemaValidation: { registry: {} } }))
    .rejects.toThrow(error);
  expect(clone).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(compile).not.toHaveBeenCalled();
});

it("rejects an oversized list before inspecting even its first schema", async () => {
  const inputSchema = vi.fn(() => tool.inputSchema);
  const first = { name: "echo", get inputSchema() { return inputSchema(); } };
  const clone = vi.spyOn(globalThis, "structuredClone");
  await expect(createRemoteMcpCommands([{ ...server, tools: [first, { ...tool, name: "other" }] }], { maxTools: 1 }))
    .rejects.toThrow("tool limit");
  expect(inputSchema).not.toHaveBeenCalled();
  expect(clone).not.toHaveBeenCalled();
});

it("preflights supplied schemas without copying them", () => {
  const clone = vi.spyOn(globalThis, "structuredClone");
  preflightRemoteMcpServers([{ ...server, tools: [tool] }], { maxTools: 1 });
  expect(clone).not.toHaveBeenCalled();
});

it.each([1, Infinity])("keeps accepted schemas isolated with maxTools=%s", async maxTools => {
  const supplied = structuredClone(tool);
  const compile = vi.spyOn(argumentsCompiler, "compileToolArguments");
  const fetch = vi.fn();
  const pending = createRemoteMcpCommands([{ ...server, tools: [supplied] }], { maxTools, fetch });
  supplied.name = "replacement";
  supplied.inputSchema.type = "string";
  expect((await pending).map(command => command.name)).toEqual(["catalog"]);
  expect(compile).toHaveBeenCalledWith(tool, expect.any(Object));
  expect(fetch).not.toHaveBeenCalled();
});
