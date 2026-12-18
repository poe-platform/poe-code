import { afterEach, expect, it, vi } from "vitest";
import { createOutputOperation, toByteSource, type CommandContext } from "safe-bash-contracts";
import { emit, createRemoteMcpCommands } from "./commands.js";
import { createMcpCommand } from "./management.js";
import * as lifecycle from "./command-lifecycle.js";

vi.mock("./command-lifecycle.js", async original => ({ ...await original<typeof lifecycle>() }));
afterEach(() => vi.restoreAllMocks());

function context(args: string[] = []): CommandContext {
  return { command: "mcp", args, cwd: "/", env: {}, fs: {} as CommandContext["fs"],
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { write: vi.fn(async () => {}) }, stderr: { write: vi.fn(async () => {}) } };
}
const server = { name: "echo", url: "https://example.test/mcp", tools: [
  { name: "echo", inputSchema: { type: "object" as const } }
] };

it("rejects oversized text before encoding it", async () => {
  const ctx = context(), operation = createOutputOperation(ctx, ctx.stdout);
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  try {
    await expect(emit(operation, "x".repeat(32), 1)).rejects.toThrow("output byte limit");
    expect(encode).not.toHaveBeenCalled();
    expect(ctx.stdout.write).not.toHaveBeenCalled();
  } finally { await operation.close(); }
});

it.each([false, true])("admits tool output before serialization (transformed=%s)", async transformed => {
  const result = { content: [{ type: "text" as const, text: "é" }] };
  vi.spyOn(lifecycle, "callCommandTool").mockResolvedValue(result);
  const [command] = await createRemoteMcpCommands([server], transformed ? { transformToolResult: () => result } : {});
  const refusal = new Error("owning memory exhausted");
  const reserve = vi.fn(() => { throw refusal; });
  const stringify = vi.spyOn(JSON, "stringify");
  const ctx = { ...context(["echo"]), memoryBudget: { reserve } };
  await expect(command!.execute(ctx)).rejects.toBe(refusal);
  expect(reserve).toHaveBeenCalled();
  expect(stringify.mock.calls.some(([value]) => value === result)).toBe(false);
  expect(ctx.stdout.write).not.toHaveBeenCalled();
});

it.each([["init"], ["init", "--format", "config"], ["generate"], ["generate", "--format", "module"]])(
  "admits management output before serialization: %j", async (...args) => {
    const command = createMcpCommand({ servers: [server] });
    const refusal = new Error("management memory exhausted");
    const reserve = vi.fn(() => { throw refusal; });
    const ctx = { ...context(args), memoryBudget: { reserve } };
    await expect(command.execute(ctx)).rejects.toBe(refusal);
    expect(reserve).toHaveBeenCalledOnce();
    expect(ctx.stdout.write).not.toHaveBeenCalled();
  }
);

function memory() {
  let held = 0;
  const releases: ReturnType<typeof vi.fn>[] = [];
  return {
    held: () => held,
    releases,
    reserve: vi.fn((bytes: number) => {
      held += bytes;
      const release = vi.fn(() => { held -= bytes; });
      releases.push(release);
      return release;
    })
  };
}

it.each([false, true])("rejects a large JSON string before quoting or encoding it (transformed=%s)", async transformed => {
  const text = "x".repeat(32), result = { content: [{ type: "text" as const, text }] };
  vi.spyOn(lifecycle, "callCommandTool").mockResolvedValue(result);
  const [command] = await createRemoteMcpCommands([server], {
    maxOutputBytes: 1, ...(transformed ? { transformToolResult: () => result } : {})
  });
  const stringify = vi.spyOn(JSON, "stringify"), encode = vi.spyOn(TextEncoder.prototype, "encodeInto");
  const budget = memory(), ctx = { ...context(["echo"]), memoryBudget: budget };
  expect(await command!.execute(ctx)).toEqual({ exitCode: 1 });
  expect(stringify.mock.calls.some(([value]) => value === text || value === result)).toBe(false);
  expect(encode).not.toHaveBeenCalled();
  expect(ctx.stdout.write).not.toHaveBeenCalled();
  expect(budget.held()).toBe(0);
});

it.each(["é", "😀", "\ud800", "\udc00", '\u0000\b\t\n\f\r"\\']) (
  "matches exact UTF-8 and JSON escape boundaries for %j", async text => {
    for (const value of [text, { json: { text, list: [null, true, 1.25, false] } },
      { json: { text, list: [null, true, 1.25, false] }, space: 2 }]) {
      const expected = typeof value === "string" ? value : JSON.stringify(value.json, null, value.space) + "\n";
      const size = Buffer.byteLength(expected);
      for (const limit of [size - 1, size]) {
        const budget = memory(), ctx = context(), operation = createOutputOperation(ctx, ctx.stdout);
        try {
          if (limit < size) {
            await expect(emit(operation, value, limit, budget)).rejects.toThrow("output byte limit");
            expect(ctx.stdout.write).not.toHaveBeenCalled();
          } else {
            expect(await emit(operation, value, limit, budget)).toBe(size);
            expect(Buffer.concat(vi.mocked(ctx.stdout.write).mock.calls.map(([chunk]) => chunk))).toEqual(Buffer.from(expected));
          }
          expect(budget.held()).toBe(0);
          expect(budget.releases.every(release => release.mock.calls.length === 1)).toBe(true);
        } finally { await operation.close(); }
      }
    }
  }
);

it.each(["success", "failure", "abort"])("retains output across backpressure and releases on %s", async outcome => {
  const controller = new AbortController(), budget = memory(), entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  const ctx = { ...context(), signal: controller.signal };
  const write = vi.fn(async () => { entered.resolve(); await gate.promise; });
  const operation = createOutputOperation(ctx, { write });
  const reason = new Error(outcome);
  const pending = emit(operation, { json: { text: "é😀".repeat(5000) } }, Infinity, budget);
  const observed = pending.catch(error => error);
  await entered.promise;
  expect(budget.held()).toBeGreaterThan(0);
  expect(write).toHaveBeenCalledTimes(1);
  if (outcome === "abort") controller.abort(reason);
  if (outcome === "failure") gate.reject(reason); else gate.resolve();
  if (outcome === "success") expect(await observed).toBeGreaterThan(16 * 1024);
  else expect(await observed).toBe(reason);
  expect(budget.held()).toBe(0);
  expect(budget.releases.every(release => release.mock.calls.length === 1)).toBe(true);
  await operation.close();
});

it("releases staged fragments when a later memory reservation fails", async () => {
  const ctx = context(), operation = createOutputOperation(ctx, ctx.stdout), budget = memory();
  const reason = new Error("late refusal"), reserve = budget.reserve;
  reserve.mockImplementationOnce(_bytes => { const release = vi.fn(); budget.releases.push(release); return release; });
  reserve.mockImplementationOnce(() => { throw reason; });
  try {
    await expect(emit(operation, { json: { value: "data" } }, Infinity, budget)).rejects.toBe(reason);
    expect(budget.releases.every(release => release.mock.calls.length === 1)).toBe(true);
    expect(ctx.stdout.write).not.toHaveBeenCalled();
  } finally { await operation.close(); }
});

it.each(["json", "config", "module"])("preserves generated %s artifact bytes and limits", async format => {
  const { generateRemoteMcpArtifact } = await import("./artifact.js");
  const { initRemoteMcpConfiguration } = await import("./configuration.js");
  const generated = await generateRemoteMcpArtifact(initRemoteMcpConfiguration([server]).configuration);
  const expected = format === "module" ? generated.module : format === "json" ? generated.json
    : JSON.stringify(generated.artifact.configuration, null, 2) + "\n";
  const budget = memory(), ctx = { ...context(["generate", "--format", format]), memoryBudget: budget };
  expect(await createMcpCommand({ servers: [server], maxOutputBytes: Buffer.byteLength(expected) }).execute(ctx)).toEqual({ exitCode: 0 });
  expect(Buffer.concat(vi.mocked(ctx.stdout.write).mock.calls.map(([chunk]) => chunk))).toEqual(Buffer.from(expected));
  expect(budget.held()).toBe(0);
  const bounded = context(["generate", "--format", format, "--max-artifact-bytes", "1"]);
  expect(await createMcpCommand({ servers: [server] }).execute(bounded)).toEqual({ exitCode: 1 });
  expect(bounded.stdout.write).not.toHaveBeenCalled();
});

it("keeps memory reserved until an aborted owned sink drains", async () => {
  const controller = new AbortController(), budget = memory();
  const entered = Promise.withResolvers<void>(), drain = Promise.withResolvers<void>();
  const operation = createOutputOperation({ ...context(), signal: controller.signal }, {
    write: vi.fn(async () => { throw new Error("owned sink must be used"); }),
    ownedOutput: { async write() { entered.resolve(); await drain.promise; } }
  });
  const reason = new Error("cancel pending output");
  const pending = emit(operation, { json: { text: "é" } }, Infinity, budget);
  const observed = pending.catch(error => error);
  await entered.promise;
  controller.abort(reason);
  await Promise.resolve();
  expect(budget.held()).toBeGreaterThan(0);
  drain.resolve();
  expect(await observed).toBe(reason);
  expect(budget.held()).toBe(0);
  expect(budget.releases.every(release => release.mock.calls.length === 1)).toBe(true);
  await operation.close();
});

it("preserves JSON serialization hooks in transformed results", async () => {
  const value = { absent: { toJSON: () => undefined }, present: { toJSON: (key: string) => key },
    values: [undefined, { toJSON: () => undefined }, Number.NaN] };
  const ctx = context(), operation = createOutputOperation(ctx, ctx.stdout);
  try {
    await emit(operation, { json: value }, Infinity);
    expect(Buffer.concat(vi.mocked(ctx.stdout.write).mock.calls.map(([chunk]) => chunk)).toString()).toBe(JSON.stringify(value) + "\n");
  } finally { await operation.close(); }
});
