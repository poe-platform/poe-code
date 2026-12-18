import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type CommandContext } from "safe-bash-contracts";
import { createRemoteMcpCommands } from "./commands.js";
import { callCommandTool } from "./command-lifecycle.js";

vi.mock("./command-lifecycle.js", () => ({ callCommandTool: vi.fn() }));
beforeEach(() => { vi.mocked(callCommandTool).mockReset().mockResolvedValue({ content: [] }); });
afterEach(() => vi.restoreAllMocks());

const server = { name: "tools", url: "https://example.test/mcp", tools: [
  { name: "echo", inputSchema: { type: "object" as const } }
] };
const encode = (value: string) => new TextEncoder().encode(value);

function budget(limit = Infinity) {
  let live = 0, peak = 0;
  const reason = new Error("owning memory exhausted");
  const releases: ReturnType<typeof vi.fn>[] = [];
  const reserve = vi.fn((bytes: number) => {
    expect(Number.isSafeInteger(bytes)).toBe(true);
    if (bytes > limit - live) throw reason;
    live += bytes;
    peak = Math.max(peak, live);
    const release = vi.fn(() => { live -= bytes; });
    releases.push(release);
    return release;
  });
  return { reserve, reason, releases, get live() { return live; }, get peak() { return peak; } };
}

async function fixture(chunks = [encode('{"text":"x"}')], memory = budget(), args = ["echo", "--raw", "-"]) {
  const [command] = await createRemoteMcpCommands([server]);
  let index = 0;
  const next = vi.fn(async () => index < chunks.length
    ? { done: false as const, value: chunks[index++]! }
    : { done: true as const, value: undefined });
  const close = vi.fn(async () => ({ done: true as const, value: undefined }));
  const context: CommandContext = { command: "tools", args, cwd: "/", env: {}, fs: {} as CommandContext["fs"],
    stdin: { [Symbol.asyncIterator]: () => ({ next, return: close }) },
    signal: new AbortController().signal, memoryBudget: memory,
    stdout: { write: vi.fn() }, stderr: { write: vi.fn() } };
  return { run: (overrides: Partial<CommandContext> = {}) => command!.execute({ ...context, ...overrides }), context, next, close, memory };
}

it("rejects before copying, decoding or parsing stdin and preserves the exact memory error", async () => {
  const f = await fixture(undefined, budget(0));
  const decode = vi.spyOn(TextDecoder.prototype, "decode");
  const parse = vi.spyOn(JSON, "parse");
  await expect(f.run()).rejects.toBe(f.memory.reason);
  expect(decode.mock.calls.some(([input]) => input instanceof Uint8Array && input[0] === 123)).toBe(false);
  expect(parse).not.toHaveBeenCalled();
  expect(f.next).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledOnce();
  expect(callCommandTool).not.toHaveBeenCalled();
  expect(f.context.stderr.write).not.toHaveBeenCalled();
  expect(f.memory.live).toBe(0);
});

it.each([["echo", "--raw", "-"], ["echo", "--yes", "--raw=-"]])("retains parsed arguments during the call and releases every reservation: %j", async (...args) => {
  const f = await fixture([encode('{"text":'), encode('"é"}')], budget(4096), args);
  vi.mocked(callCommandTool).mockImplementationOnce(async (_server, request) => {
    expect(request.arguments).toEqual({ text: "é" });
    expect(f.memory.live).toBeGreaterThan(12);
    return { content: [] };
  });
  expect(await f.run()).toEqual({ exitCode: 0 });
  expect(f.memory.peak).toBeLessThanOrEqual(4096);
  expect(f.memory.live).toBe(0);
  expect(f.memory.releases.length).toBeGreaterThan(0);
  for (const release of f.memory.releases) expect(release).toHaveBeenCalledOnce();
});

it("admits a chunk's entire backing buffer before copying its small view", async () => {
  const backing = new Uint8Array(8192);
  backing.set(encode('{}'));
  const f = await fixture([backing.subarray(0, 2)], budget(4096));
  await expect(f.run()).rejects.toBe(f.memory.reason);
  expect(f.close).toHaveBeenCalledOnce();
  expect(callCommandTool).not.toHaveBeenCalled();
  expect(f.memory.live).toBe(0);
});

it.each([new Uint8Array([255]), encode('{'), encode('[]')])("releases stdin storage after decode or parse failure: %j", async input => {
  const f = await fixture([input]);
  expect(await f.run()).toEqual({ exitCode: 2 });
  expect(callCommandTool).not.toHaveBeenCalled();
  expect(f.memory.releases.length).toBeGreaterThan(0);
  expect(f.memory.live).toBe(0);
  for (const release of f.memory.releases) expect(release).toHaveBeenCalledOnce();
});

it("closes partial input and releases reservations when cancelled", async () => {
  const f = await fixture([encode('{'), encode('}')]);
  const controller = new AbortController(), reason = new Error("cancel stdin");
  f.next.mockImplementationOnce(async () => ({ done: false, value: encode('{') }));
  f.next.mockImplementationOnce(async () => { controller.abort(reason); return { done: false, value: encode('}') }; });
  await expect(f.run({ signal: controller.signal })).rejects.toBe(reason);
  expect(f.close).toHaveBeenCalledOnce();
  expect(callCommandTool).not.toHaveBeenCalled();
  expect(f.memory.releases.length).toBeGreaterThan(0);
  expect(f.memory.live).toBe(0);
});

it("cleans up every rejected admission, including replacement, decoding and the parsed graph", async () => {
  const chunks = [encode('{"text":'), encode('"x"}')];
  const baseline = await fixture(chunks);
  let inputAdmissions = 0;
  vi.mocked(callCommandTool).mockImplementationOnce(async () => {
    inputAdmissions = baseline.memory.reserve.mock.calls.length;
    return { content: [] };
  });
  expect(await baseline.run()).toEqual({ exitCode: 0 });
  expect(inputAdmissions).toBeGreaterThanOrEqual(6);
  for (let rejected = 1; rejected <= inputAdmissions; rejected++) {
    vi.mocked(callCommandTool).mockClear();
    const f = await fixture(chunks);
    let attempts = 0;
    const parse = vi.spyOn(JSON, "parse");
    const reserve = (bytes: number) => {
      if (++attempts === rejected) throw f.memory.reason;
      return f.memory.reserve(bytes);
    };
    await expect(f.run({ memoryBudget: { reserve } })).rejects.toBe(f.memory.reason);
    expect(callCommandTool).not.toHaveBeenCalled();
    expect(parse).not.toHaveBeenCalled();
    expect(f.context.stderr.write).not.toHaveBeenCalled();
    expect(f.memory.live).toBe(0);
    for (const release of f.memory.releases) expect(release).toHaveBeenCalledOnce();
    parse.mockRestore();
  }
});

it("charges replacement overlap and keeps serialized input limits independent", async () => {
  const f = await fixture([encode('{"text":'), encode('"x"}')], budget(31));
  await expect(f.run()).rejects.toBe(f.memory.reason);
  expect(f.memory.reserve.mock.calls.map(([bytes]) => bytes)).toEqual([8, 8, 4, 16, 212]);
  expect(f.memory.peak).toBe(28);
  expect(f.memory.live).toBe(0);
  expect(callCommandTool).not.toHaveBeenCalled();

  const limited = await fixture();
  const reason = new Error("input bytes exhausted");
  const check = vi.fn(() => { throw reason; });
  Object.assign(reason, { code: "ERR_BUDGET_EXCEEDED" });
  await expect(limited.run({ inputBudget: { maxBytes: 1, check } })).rejects.toBe(reason);
  expect(check).toHaveBeenCalledExactlyOnceWith(12);
  expect(limited.close).toHaveBeenCalledOnce();
  expect(limited.memory.live).toBe(0);
});

it.each(["failure", "cancellation"])("releases parsed argument storage after tool %s", async outcome => {
  const f = await fixture(), controller = new AbortController();
  const reason = new Error("tool stopped");
  vi.mocked(callCommandTool).mockImplementationOnce(async () => {
    expect(f.memory.live).toBeGreaterThan(0);
    if (outcome === "cancellation") controller.abort(reason);
    throw reason;
  });
  const pending = f.run({ signal: controller.signal });
  if (outcome === "cancellation") await expect(pending).rejects.toBe(reason);
  else expect(await pending).toEqual({ exitCode: 1 });
  expect(f.memory.live).toBe(0);
  for (const release of f.memory.releases) expect(release).toHaveBeenCalledOnce();
});
