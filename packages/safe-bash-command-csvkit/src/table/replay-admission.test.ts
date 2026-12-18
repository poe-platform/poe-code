import { expect, test, vi } from "vitest";
import { RowStorage, externalSort } from "./external.js";
import type { ReplayFile } from "./storage.js";
import { Runtime } from "../runtime.js";
import { defaultLimits, execute, type InvocationContext } from "../engine.js";
import { OwnedArguments } from "../argv.js";
import { utf8Codec } from "../codecs/utf8.js";

function fixture(limit = Infinity) {
  let retained = 0, work = 0;
  const files: { chunks: Uint8Array[]; closed: boolean }[] = [];
  const create = async (): Promise<ReplayFile> => {
    const state = { chunks: [] as Uint8Array[], closed: false };
    files.push(state);
    return {
      async write(bytes) { state.chunks.push(bytes); },
      async seal() {},
      async *read() { yield* state.chunks; },
      async close() { state.closed = true; }
    };
  };
  const retain = (bytes: number) => { retained += bytes; if (retained > limit) throw new Error("retention refused"); };
  const step = (units = 1) => { work += units; };
  return { files, create, retain, step, get retained() { return retained; }, get work() { return work; } };
}

test("csvsort refuses replay serialization when input exhausts the 206-byte budget", async () => {
  const f = fixture();
  const input = new TextEncoder().encode("x\naaaaaaaaaaaaaaaa\nbbbbbbbbbbbbbbbb\n");
  const context: InvocationContext = {
    cwd: "/", fs: { createReplayFile: f.create, async readFile() { throw new Error("unexpected read"); }, async writeFile() {} },
    stdin: (async function* () { yield input; })(), stdinIsDefault: false,
    stdout: { async write() {} }, stderr: { async write() {} },
    terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
    env: {}, codecs: [utf8Codec], compression: [], databases: [],
    locale: { profile: "C", timezone: "UTC", formatNumber: String }, clock: { now: () => 0 },
    limits: { ...defaultLimits, maxRetainedBytes: 206 }, signal: new AbortController().signal,
    registerCleanup() {}
  };
  let retained = 0;
  const original = Runtime.prototype.retain;
  const retention = vi.spyOn(Runtime.prototype, "retain").mockImplementation(function (this: Runtime, bytes) { retained += bytes; original.call(this, bytes); });
  const stringify = vi.spyOn(JSON, "stringify");
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  try {
    expect(await execute("csvsort", { ...context, argv: new OwnedArguments(["-y0", "-I"].map(value => new TextEncoder().encode(value)), defaultLimits) })).toBe(78);
    expect(retained).toBeGreaterThan(206);
    expect(stringify.mock.calls.some(([value]) => Array.isArray(value) && value.includes("aaaaaaaaaaaaaaaa"))).toBe(false);
    expect(encode.mock.calls.some(([text]) => text?.includes("aaaaaaaaaaaaaaaa"))).toBe(false);
    expect(f.files.length).toBeGreaterThan(0);
    expect(f.files.every(file => file.closed)).toBe(true);
  } finally { retention.mockRestore(); stringify.mockRestore(); encode.mockRestore(); }
});

test("replay refuses a row before JSON serialization or UTF-8 allocation", async () => {
  const f = fixture(0), storage = new RowStorage(f.create, f.retain);
  const row = ["denied"];
  const stringify = vi.spyOn(JSON, "stringify"), encode = vi.spyOn(TextEncoder.prototype, "encode");
  try {
    const file = await storage.file();
    await expect(file.write(row)).rejects.toThrow("retention refused");
    expect(stringify).not.toHaveBeenCalled();
    expect(encode).not.toHaveBeenCalled();
  } finally { stringify.mockRestore(); encode.mockRestore(); await storage.close(); }
  expect(f.files.every(file => file.closed)).toBe(true);
});

test("sort size estimation does not serialize unadmitted rows", async () => {
  const f = fixture(0), storage = new RowStorage(f.create, f.retain);
  const row = { key: "denied" };
  const stringify = vi.spyOn(JSON, "stringify");
  try {
    await expect(externalSort(storage, (async function* () { yield row; })(), () => 0, f.step)).rejects.toThrow("retention refused");
    expect(stringify.mock.calls.some(([value]) => value === row)).toBe(false);
  } finally { stringify.mockRestore(); await storage.close(); }
});

test("external-sort work grows with key content", async () => {
  const work = [];
  for (const size of [8, 32, 128]) {
    const f = fixture(), storage = new RowStorage(f.create, f.retain);
    try {
      await externalSort(storage, (async function* () { yield "a".repeat(size); yield "b".repeat(size); })(), () => 0, f.step);
      work.push(f.work);
    } finally { await storage.close(); }
  }
  expect(work[1]).toBeGreaterThan(work[0]!);
  expect(work[2]).toBeGreaterThan(work[1]!);
});

for (const value of [["ok"], ["\"\\\n\b\u0000é界😀\ud800x\udc00"]]) test(`replay admits one exact-fit string row: ${JSON.stringify(value)}`, async () => {
  const text = JSON.stringify(value) + "\n";
  // Two UTF-16 copies, up to three UTF-8 bytes per unit, and record overhead.
  const exact = 64 + text.length * 7;
  for (const limit of [exact - 1, exact]) {
    const f = fixture(limit), storage = new RowStorage(f.create, f.retain, f.step);
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      const file = await storage.file();
      if (limit < exact) {
        await expect(file.write(value)).rejects.toThrow("retention refused");
        expect(stringify).not.toHaveBeenCalled();
        expect(f.files[0]!.chunks).toEqual([]);
      } else {
        await file.write(value);
        expect(f.retained).toBe(exact);
        expect(new TextDecoder().decode(f.files[0]!.chunks[0])).toBe(text);
      }
    } finally { stringify.mockRestore(); await storage.close(); }
  }
});

test("BigInt and escaped Unicode survive fragmented replay, including split UTF-8", async () => {
  const f = fixture(), storage = new RowStorage(f.create, f.retain, f.step);
  const value = { values: [0n, -1n, 10n ** 400n, -(10n ** 400n)], text: "é界😀\ud800\"\\\n\u0000" };
  try {
    const file = await storage.file<typeof value>();
    await file.write(value);
    await file.file.seal();
    const bytes = f.files[0]!.chunks[0]!;
    f.files[0]!.chunks = Array.from(bytes, byte => Uint8Array.of(byte));
    const rows = [];
    for await (const row of file.read()) rows.push(row);
    expect(rows).toEqual([value]);
  } finally { await storage.close(); }
});

test("replay admits decoder scratch and parsed rows before native allocations", async () => {
  const bytes = new TextEncoder().encode('["accepted"]\n');
  // The first budget refuses decoder construction; the second accepts decoding
  // and the fragment slot but refuses the joined line and parsed row.
  for (const limit of [0, 64 + 64 + bytes.length * 6 + 32]) {
    const f = fixture(limit), storage = new RowStorage(f.create, f.retain, f.step);
    const file = await storage.file();
    f.files[0]!.chunks.push(bytes);
    const decode = vi.spyOn(TextDecoder.prototype, "decode"), parse = vi.spyOn(JSON, "parse");
    try {
      await expect(file.read().next()).rejects.toThrow("retention refused");
      if (!limit) expect(decode).not.toHaveBeenCalled();
      else expect(decode).toHaveBeenCalledTimes(1);
      expect(parse).not.toHaveBeenCalled();
    } finally { decode.mockRestore(); parse.mockRestore(); await storage.close(); }
    expect(f.files.every(file => file.closed)).toBe(true);
  }
});

test("serialization and replay parsing charge work in proportion to content", async () => {
  const writes: number[] = [], reads: number[] = [];
  for (const size of [8, 32, 128]) {
    const f = fixture(), storage = new RowStorage(f.create, f.retain, f.step);
    try {
      const file = await storage.file();
      await file.write(["x".repeat(size)]);
      const written = f.work;
      await file.file.seal();
      for await (const ignored of file.read()) { /* consume replay */ }
      writes.push(written); reads.push(f.work - written);
    } finally { await storage.close(); }
  }
  expect(writes[1]).toBeGreaterThan(writes[0]!);
  expect(writes[2]).toBeGreaterThan(writes[1]!);
  expect(reads[1]).toBeGreaterThan(reads[0]!);
  expect(reads[2]).toBeGreaterThan(reads[1]!);
});

test("work refusal prevents serialization and closes spill files", async () => {
  const f = fixture();
  const storage = new RowStorage(f.create, f.retain, units => { f.step(units); if (f.work > 32) throw new Error("work refused"); });
  const stringify = vi.spyOn(JSON, "stringify");
  try {
    const file = await storage.file();
    await expect(file.write(["x".repeat(128)])).rejects.toThrow("work refused");
    expect(stringify).not.toHaveBeenCalled();
  } finally { stringify.mockRestore(); await storage.close(); }
  expect(f.files.every(file => file.closed)).toBe(true);
});

test("replay slices oversized source chunks and cancels at an operation checkpoint", async () => {
  const f = fixture(), controller = new AbortController(), reason = new Error("cancel replay");
  let checkpoints = 0;
  const storage = new RowStorage(f.create, f.retain, units => { controller.signal.throwIfAborted(); f.step(units); }, async () => {
    if (++checkpoints === 2) controller.abort(reason);
    controller.signal.throwIfAborted();
  });
  const file = await storage.file();
  f.files[0]!.chunks.push(new TextEncoder().encode(JSON.stringify(["😀".repeat(8192)]) + "\n"));
  const decode = vi.spyOn(TextDecoder.prototype, "decode"), parse = vi.spyOn(JSON, "parse");
  try {
    await expect(file.read().next()).rejects.toBe(reason);
    expect(decode.mock.calls.map(([input]) => (input as Uint8Array).byteLength)).toEqual([4096]);
    expect(parse).not.toHaveBeenCalled();
    expect(checkpoints).toBe(2);
  } finally { decode.mockRestore(); parse.mockRestore(); await storage.close(); }
  expect(f.files.every(file => file.closed)).toBe(true);
});

test("cancellation while admitting a complete row prevents JSON.parse", async () => {
  const f = fixture(), reason = new Error("cancel parse");
  let checkpoints = 0;
  const storage = new RowStorage(f.create, f.retain, f.step, async () => { if (++checkpoints === 3) throw reason; });
  const file = await storage.file();
  f.files[0]!.chunks.push(new TextEncoder().encode(JSON.stringify(["x".repeat(3000)]) + "\n"));
  const parse = vi.spyOn(JSON, "parse");
  try {
    await expect(file.read().next()).rejects.toBe(reason);
    expect(parse).not.toHaveBeenCalled();
  } finally { parse.mockRestore(); await storage.close(); }
});
