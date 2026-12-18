import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { McpClient } from "tiny-mcp-client";
import { createRemoteMcpCommands } from "./commands.js";
import { createMcpCommand } from "./management.js";

const server = { name: "tools", url: "https://example.test/mcp", tools: [
  { name: "echo", inputSchema: { type: "object" as const, properties: { text: { type: "string" } } } }
] };
const reason = { code: "ERR_BUDGET_EXCEEDED", detail: "owning execution stopped" };
let context: CommandContext;
beforeEach(() => {
  context = { command: "tools", args: ["echo", "--text", "x"], cwd: "/", env: {},
    fs: {} as CommandContext["fs"], signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { write: vi.fn() }, stderr: { write: vi.fn() } };
  vi.spyOn(McpClient.prototype, "connect").mockResolvedValue({} as Awaited<ReturnType<McpClient["connect"]>>);
  vi.spyOn(McpClient.prototype, "callTool").mockResolvedValue({ content: [{ type: "text", text: "x" }] });
  vi.spyOn(McpClient.prototype, "close").mockResolvedValue();
});
afterEach(() => vi.restoreAllMocks());

it.each(["generated", "management"])("rejects an exhausted %s invocation before input or connection", async kind => {
  const command = kind === "generated" ? (await createRemoteMcpCommands([server]))[0]!
    : createMcpCommand({ servers: [server] });
  const decode = vi.spyOn(TextDecoder.prototype, "decode");
  const checkBudget = vi.fn(() => { throw reason; });
  await expect(command.execute({ ...context, checkBudget })).rejects.toBe(reason);
  expect(decode).not.toHaveBeenCalled();
  expect(McpClient.prototype.connect).not.toHaveBeenCalled();
  expect(McpClient.prototype.callTool).not.toHaveBeenCalled();
  expect(context.stdout.write).not.toHaveBeenCalled();
  expect(context.stderr.write).not.toHaveBeenCalled();
});

it("preserves output when the owning budget permits execution", async () => {
  const [command] = await createRemoteMcpCommands([server]);
  const checkBudget = vi.fn();
  expect(await command!.execute({ ...context, checkBudget })).toEqual({ exitCode: 0 });
  expect(checkBudget).toHaveBeenCalled();
  const writes = vi.mocked(context.stdout.write).mock.calls.map(([chunk]) => chunk);
  expect(Buffer.concat(writes).toString()).toBe('{"content":[{"type":"text","text":"x"}]}\n');
});

it("checks again after connection before dispatching the tool", async () => {
  let connected = false;
  vi.mocked(McpClient.prototype.connect).mockImplementationOnce(async () => {
    connected = true;
    return {} as Awaited<ReturnType<McpClient["connect"]>>;
  });
  const [command] = await createRemoteMcpCommands([server]);
  await expect(command!.execute({ ...context, checkBudget() { if (connected) throw reason; } })).rejects.toBe(reason);
  expect(McpClient.prototype.callTool).not.toHaveBeenCalled();
  expect(McpClient.prototype.close).toHaveBeenCalledOnce();
  expect(context.stderr.write).not.toHaveBeenCalled();
});

it("checks again after a lifecycle observer before dispatching the tool", async () => {
  let observed = false;
  const [command] = await createRemoteMcpCommands([server], { onToolStart() { observed = true; } });
  await expect(command!.execute({ ...context, checkBudget() { if (observed) throw reason; } })).rejects.toBe(reason);
  expect(McpClient.prototype.callTool).not.toHaveBeenCalled();
  expect(McpClient.prototype.close).toHaveBeenCalledOnce();
});

it.each(["generated", "management"])("checks repeatedly while decoding %s arguments", async kind => {
  const command = kind === "generated" ? (await createRemoteMcpCommands([server]))[0]!
    : createMcpCommand({ servers: [server] });
  const decode = vi.spyOn(TextDecoder.prototype, "decode");
  await expect(command.execute({ ...context, args: Array(32).fill("--yes"),
    checkBudget() { if (decode.mock.calls.length >= 4) throw reason; }
  })).rejects.toBe(reason);
  expect(decode.mock.calls.length).toBeLessThan(32);
  expect(McpClient.prototype.connect).not.toHaveBeenCalled();
  expect(context.stderr.write).not.toHaveBeenCalled();
});

it.each(["generated", "management"])("checks each %s stdin chunk and releases input and memory", async kind => {
  const command = kind === "generated" ? (await createRemoteMcpCommands([server]))[0]!
    : createMcpCommand({ servers: [server] });
  let pulls = 0, retained = 0;
  const close = vi.fn();
  const stdin = (async function* () {
    try { for (const text of ['{"text":', '"x"', '}']) { pulls++; yield new TextEncoder().encode(text); } }
    finally { close(); }
  })();
  await expect(command.execute({ ...context, stdin,
    args: kind === "generated" ? ["echo", "--raw", "-"] : ["import", "tools"],
    memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
    checkBudget() { if (pulls === 2) throw reason; }
  })).rejects.toBe(reason);
  expect(pulls).toBe(2);
  expect(close).toHaveBeenCalledOnce();
  expect(retained).toBe(0);
  expect(McpClient.prototype.connect).not.toHaveBeenCalled();
  expect(context.stderr.write).not.toHaveBeenCalled();
});

it("checks the budget before validating or serializing a remote result", async () => {
  let called = false;
  vi.mocked(McpClient.prototype.callTool).mockImplementationOnce(async () => {
    called = true;
    return { content: [] };
  });
  const [command] = await createRemoteMcpCommands([server]);
  await expect(command!.execute({ ...context, checkBudget() { if (called) throw reason; } })).rejects.toBe(reason);
  expect(context.stdout.write).not.toHaveBeenCalled();
  expect(context.stderr.write).not.toHaveBeenCalled();
  expect(McpClient.prototype.close).toHaveBeenCalledOnce();
});

it.each([undefined, null, 0, new Error("host limit"), { stopped: true }])("preserves even a one-shot arbitrary budget reason: %j", async failure => {
  const [command] = await createRemoteMcpCommands([server]);
  const decode = vi.spyOn(TextDecoder.prototype, "decode");
  let thrown = false;
  await expect(command!.execute({ ...context, checkBudget() {
    if (decode.mock.calls.length >= 2 && !thrown) { thrown = true; throw failure; }
  } })).rejects.toBe(failure);
  expect(McpClient.prototype.connect).not.toHaveBeenCalled();
  expect(context.stderr.write).not.toHaveBeenCalled();
});

it("checks during result traversal and releases buffered output without publishing it", async () => {
  let visited = 0, retained = 0;
  const content = Array.from({ length: 8 }, () => ({ type: "text" as const, get text() { visited++; return "x"; } }));
  vi.mocked(McpClient.prototype.callTool).mockResolvedValueOnce({ content });
  const [command] = await createRemoteMcpCommands([server]);
  await expect(command!.execute({ ...context,
    memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
    checkBudget() { if (visited === 3) throw reason; }
  })).rejects.toBe(reason);
  expect(visited).toBe(3);
  expect(retained).toBe(0);
  expect(context.stdout.write).not.toHaveBeenCalled();
  expect(context.stderr.write).not.toHaveBeenCalled();
});
