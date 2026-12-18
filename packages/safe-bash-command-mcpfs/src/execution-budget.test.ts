import { expect, it, vi } from "vitest";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createMcpFileSystem, createMcpfsCommand } from "./index.js";
import { fixture } from "./fixture.js";

function invocation(args = ["/a/tools/echo", '{"value":"x"}']) {
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], fetch: f.fetch });
  const carrier = createCommandArguments(args);
  const stdout = vi.fn(async (_bytes: Uint8Array) => {}), stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const release = vi.spyOn(fs, "release"), forget = vi.spyOn(fs, "forget");
  const context: CommandContext = { command: "mcpfs", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { write: stdout }, stderr: { write: stderr } };
  return { ...f, fs, context, stdout, stderr, release, forget };
}

it.each([new Error("CPU exhausted"), { exhausted: true }, undefined])("preserves an exhausted budget reason before any dependent work: %j", async reason => {
  const f = invocation();
  try {
    await expect(createMcpfsCommand().execute({ ...f.context, checkBudget() { throw reason; } })).rejects.toBe(reason);
    expect(f.calls).toEqual([]);
    expect(f.stdout).not.toHaveBeenCalled();
    expect(f.stderr).not.toHaveBeenCalled();
  } finally { await f.fs.destroy(); }
});

it("checks between arguments before resolving or invoking a tool", async () => {
  const f = invocation(["/a/tools/echo", "--pretty", "--value", "x"]);
  const reason = new Error("argument budget");
  let admitted = 0;
  try {
    await expect(createMcpfsCommand().execute({ ...f.context,
      inputBudget: { maxBytes: Infinity, check() { admitted++; } },
      checkBudget() { if (admitted === 2) throw reason; }
    })).rejects.toBe(reason);
    expect(admitted).toBe(2);
    expect(f.calls).toEqual([]);
    expect(f.stderr).not.toHaveBeenCalled();
  } finally { await f.fs.destroy(); }
});

it("stops chunked input and releases handles and references after exhaustion", async () => {
  const f = invocation(["/a/tools/echo"]);
  const reason = new Error("stdin budget");
  let chunks = 0, retired = false;
  const stdin = { async *[Symbol.asyncIterator]() {
    try {
      for (const text of ['{"value":', '"x"', '}']) { chunks++; yield new TextEncoder().encode(text); }
    } finally { retired = true; }
  } };
  try {
    await expect(createMcpfsCommand().execute({ ...f.context, stdin,
      checkBudget() { if (chunks === 2) throw reason; }
    })).rejects.toBe(reason);
    expect(chunks).toBe(2);
    expect(retired).toBe(true);
    expect(f.calls.some(call => call.method === "tools/call")).toBe(false);
    expect(f.release).toHaveBeenCalledTimes(1);
    expect(f.forget).toHaveBeenCalled();
    expect(f.stderr).not.toHaveBeenCalled();
  } finally { await f.fs.destroy(); }
});

it("checks the budget after a tool returns and before writing output", async () => {
  const f = invocation();
  const reason = new Error("output budget");
  try {
    await expect(createMcpfsCommand().execute({ ...f.context,
      checkBudget() { if (f.calls.some(call => call.method === "tools/call")) throw reason; }
    })).rejects.toBe(reason);
    expect(f.stdout).not.toHaveBeenCalled();
    expect(f.stderr).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledTimes(1);
    expect(f.forget).toHaveBeenCalled();
  } finally { await f.fs.destroy(); }
});

it.each([false, true])("completes finite-budget requests with checkpoints (stdin: %s)", async fromStdin => {
  const f = invocation(fromStdin ? ["/a/tools/echo", "--pretty", "-"] : ["/a/tools/echo", "--pretty", "--value", "x"]);
  let checks = 0;
  const stdin = { async *[Symbol.asyncIterator]() {
    for (const text of ['{"value":', '"x"', '}']) {
      const before = checks;
      yield new TextEncoder().encode(text);
      expect(checks).toBeGreaterThan(before);
    }
  } };
  try {
    expect(await createMcpfsCommand().execute({ ...f.context, stdin,
      checkBudget() { if (++checks > 1000) throw new Error("finite budget exceeded"); }
    })).toEqual({ exitCode: 0 });
    expect(checks).toBeGreaterThan(0);
    expect(f.stdout).toHaveBeenCalledWith(new TextEncoder().encode("x"));
    expect(f.stderr).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledTimes(1);
  } finally { await f.fs.destroy(); }
});

it("preserves caller cancellation and retires the open handle", async () => {
  const f = invocation(["/a/tools/echo"]), controller = new AbortController();
  const reason = new Error("caller canceled");
  const stdin = { async *[Symbol.asyncIterator]() { controller.abort(reason); yield new Uint8Array(); } };
  try {
    await expect(createMcpfsCommand().execute({ ...f.context, stdin, signal: controller.signal, checkBudget() {} })).rejects.toBe(reason);
    expect(f.calls.some(call => call.method === "tools/call")).toBe(false);
    expect(f.release).toHaveBeenCalledTimes(1);
  } finally { await f.fs.destroy(); }
});
