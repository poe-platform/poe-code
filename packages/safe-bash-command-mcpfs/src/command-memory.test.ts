import { afterEach, expect, it, vi } from "vitest";
import { type CommandContext, toByteSource } from "safe-bash-contracts";
import { createMcpFileSystem, createMcpfsCommand } from "./index.js";
import { fixture } from "./fixture.js";
import { decoder, encoder } from "./paths.js";

afterEach(() => vi.restoreAllMocks());
const encode = (text: string) => new TextEncoder().encode(text);
const path = "/a/tools/echo";

function ledger() {
  let live = 0, peak = 0;
  const releases: ReturnType<typeof vi.fn>[] = [];
  const admissions: { bytes: number; live: number }[] = [];
  const reserve = vi.fn((bytes: number) => {
    expect(Number.isSafeInteger(bytes)).toBe(true);
    expect(bytes).toBeGreaterThanOrEqual(0);
    live += bytes; peak = Math.max(peak, live); admissions.push({ bytes, live });
    const release = vi.fn(() => { live -= bytes; });
    releases.push(release);
    return release;
  });
  return { reserve, releases, admissions, get live() { return live; }, get peak() { return peak; } };
}

function setup(input = '{"value":"x"}') {
  const remote = fixture(), memory = ledger();
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp", tools: [{ name: "echo", inputSchema: {
    type: "object", properties: { value: { type: "string" } }, required: ["value"]
  } }] }], fetch: remote.fetch });
  const context: CommandContext = { command: "mcpfs", args: [path], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, memoryBudget: memory, stdin: toByteSource(input),
    stdout: { write: vi.fn() }, stderr: { write: vi.fn() } };
  return { context, memory, remote, async run(limits = {}) {
    try { return await createMcpfsCommand({ limits }).execute(this.context); }
    finally { await fs.destroy(); }
  } };
}

function balanced(memory: ReturnType<typeof ledger>) {
  expect(memory.live).toBe(0);
  expect(memory.releases.length).toBeGreaterThan(0);
  for (const release of memory.releases) expect(release).toHaveBeenCalledOnce();
}

it("preserves memory denial and prevents the dependent tool call", async () => {
  const f = setup(), reason = new Error("owner refused memory");
  const reserve = vi.fn(() => { throw reason; });
  await expect(createMcpfsCommand().execute({ ...f.context, memoryBudget: { reserve } })).rejects.toBe(reason);
  expect(reserve).toHaveBeenCalled();
  expect(f.remote.calls).toEqual([]);
  expect(f.context.stderr.write).not.toHaveBeenCalled();
  await f.context.fs.destroy();
});

it("admits overlapping input buffers, ignores empty chunks and copies mutable chunks", async () => {
  const f = setup(), chunk = encode('{"value":');
  let baseline = 0, growth = 0;
  f.context = { ...f.context, stdin: { async *[Symbol.asyncIterator]() {
    baseline = f.memory.live;
    yield new Uint8Array();
    const before = f.memory.reserve.mock.calls.length;
    yield new Uint8Array();
    expect(f.memory.reserve.mock.calls.length).toBe(before);
    yield chunk;
    chunk.fill(32);
    const start = f.memory.reserve.mock.calls.length;
    yield encode('"é"}');
    growth = f.memory.reserve.mock.calls.slice(start).reduce((sum, [bytes]) => sum + bytes, 0);
    expect(f.memory.admissions.slice(start)).toContainEqual({ bytes: 18, live: baseline + 9 + 5 + 18 });
  } } };
  const decode = vi.spyOn(decoder, "decode");
  expect(await f.run()).toEqual({ exitCode: 0 });
  expect(growth).toBeGreaterThanOrEqual(5 + 18);
  expect(f.memory.peak).toBeGreaterThanOrEqual(baseline + 9 + 5 + 18);
  expect(decode.mock.calls.filter(([bytes]) => bytes instanceof Uint8Array && bytes.length === 14 && bytes.buffer.byteLength === 18)).toHaveLength(1);
  expect(f.remote.calls.find(call => call.method === "tools/call")?.params.arguments).toEqual({ value: "é" });
  balanced(f.memory);
});

it("balances every admission failure through input, JSON and encoded output", async () => {
  const baseline = setup();
  expect(await baseline.run()).toEqual({ exitCode: 0 });
  balanced(baseline.memory);
  expect(baseline.memory.reserve.mock.calls.length).toBeGreaterThan(5);
  for (let denied = 1; denied <= baseline.memory.reserve.mock.calls.length; denied++) {
    const f = setup(), reason = new Error(`denied ${denied}`);
    const admit = f.memory.reserve.getMockImplementation()!;
    let attempts = 0, called = false;
    f.memory.reserve.mockImplementation(bytes => {
      if (++attempts === denied) {
        called = f.remote.calls.some(call => call.method === "tools/call");
        throw reason;
      }
      return admit(bytes);
    });
    await expect(f.run()).rejects.toBe(reason);
    expect(f.memory.live).toBe(0);
    for (const release of f.memory.releases) expect(release).toHaveBeenCalledOnce();
    if (!called) expect(f.remote.calls.some(call => call.method === "tools/call")).toBe(false);
    expect(f.context.stdout.write).not.toHaveBeenCalled();
    expect(f.context.stderr.write).not.toHaveBeenCalled();
  }
});

it.each(["{", "[]", '{"value":1}'])("releases memory on invalid input %s", async input => {
  const f = setup(input);
  expect(await f.run()).toEqual({ exitCode: 1 });
  expect(f.remote.calls.some(call => call.method === "tools/call")).toBe(false);
  balanced(f.memory);
});

it.each(["stdin", "stdout"])("releases memory after cancellation during %s", async phase => {
  const f = setup(), controller = new AbortController(), reason = new Error("cancelled");
  f.context = { ...f.context, signal: controller.signal };
  if (phase === "stdin") f.context = { ...f.context, stdin: { async *[Symbol.asyncIterator]() {
    yield encode('{"value":'); controller.abort(reason); yield encode('"x"}');
  } } };
  else f.context = { ...f.context, stdout: { write() { controller.abort(reason); throw reason; } } };
  await expect(f.run()).rejects.toBe(reason);
  balanced(f.memory);
});

it("retains output admission during sink writes and releases on rejection", async () => {
  const f = setup(), reason = new Error("sink rejected");
  f.context = { ...f.context, stdout: { write() { expect(f.memory.live).toBeGreaterThan(1); throw reason; } } };
  await expect(f.run()).rejects.toBe(reason);
  balanced(f.memory);
});

it("preserves independent input and output byte limits", async () => {
  const input = setup();
  expect(await input.run({ maxInputBytes: path.length + 12 })).toEqual({ exitCode: 1 });
  expect(input.remote.calls.some(call => call.method === "tools/call")).toBe(false);
  balanced(input.memory);
  const output = setup();
  const encodeSpy = vi.spyOn(encoder, "encode");
  expect(await output.run({ maxOutputBytes: 0 })).toEqual({ exitCode: 1 });
  expect(encodeSpy.mock.calls.some(([text]) => text === "x")).toBe(false);
  expect(output.context.stdout.write).not.toHaveBeenCalled();
  balanced(output.memory);
});

it.each([["--help"], ["inspect", path], [path, "--help"], ["/a/search", "echo"]])("accounts for non-call output %j", async (...args) => {
  const f = setup();
  f.context = { ...f.context, args };
  expect(await f.run()).toEqual({ exitCode: 0 });
  expect(f.remote.calls.some(call => call.method === "tools/call")).toBe(false);
  balanced(f.memory);
});

it.each([false, true])("admits structured output before formatting (pretty=%s)", async pretty => {
  const f = setup(), structuredContent = { 'é😀': [null, {}, [], { nested: '\ud800\n"\\' }] };
  const ioctl = f.context.fs.ioctl!.bind(f.context.fs);
  vi.spyOn(f.context.fs, "ioctl").mockImplementation(async (...args) => {
    const result = await ioctl(...args);
    return args[2] === "mcpfs/call" ? encode(JSON.stringify({ content: [], structuredContent })) : result;
  });
  f.context = { ...f.context, args: [path, ...(pretty ? ["--pretty"] : [])] };
  const expected = JSON.stringify(structuredContent, null, pretty ? 2 : undefined) + "\n";
  // Both the parsed graph and its formatted string remain admitted at the sink.
  f.context = { ...f.context, stdout: { async write(bytes) {
    expect(new TextDecoder().decode(bytes)).toBe(expected);
    expect(f.memory.live).toBeGreaterThan(encode(expected).length * 4);
    expect(f.memory.admissions.some(({ bytes }) => bytes === (encode(expected).length - 1) * 4 + 128)).toBe(true);
  } } };
  expect(await f.run()).toEqual({ exitCode: 0 });
  balanced(f.memory);
});
