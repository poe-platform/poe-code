import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import reference from "./fir-file-reference.json" with { type: "json" };

afterEach(() => vi.restoreAllMocks());

async function fixture(text = "0.25\n0.50\n0.25\n") {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = new Uint8Array(Buffer.from(reference.cases[0]!.files["/in.wav"], "hex"));
  const taps = new TextEncoder().encode(text);
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/taps.txt", taps);
  await writeFuseFile(fs, "/output.wav", previous);
  const stderr: Uint8Array[] = [];
  const context = {
    command: "sox", args: ["-D", "in.wav", "output.wav", "fir", "taps.txt"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext;
  return { context, input, taps, previous, stderr };
}

it.each(reference.cases)("matches recorded native FIR samples, rate and channels: $name", async (row) => {
  const { context, stderr } = await fixture();
  const result = await createSoxCommand().execute({ ...context, args: row.args,
    stdin: (async function* () { yield Uint8Array.from(Buffer.from(row.stdin, "hex")); })()
  });
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  expect(decodePcm(await readFuseFile(context.fs, "/output.wav"))).toEqual({
    sampleRate: 8000, channels: [Float64Array.from(row.expected, sample => sample / 32768)]
  });
  expect(stderr).toEqual([]);
});

it("resolves coefficients relative to cwd and shares the aggregate input budget", async () => {
  const { context, input, taps } = await fixture();
  const check = vi.fn();
  await mkdirFusePath(context.fs, "/filters");
  await writeFuseFile(context.fs, "/filters/taps.txt", taps);
  const result = await createSoxCommand({ limits: { maxInputBytes: input.length + taps.length } }).execute({
    ...context, cwd: "/filters", args: ["-D", "/in.wav", "/output.wav", "fir", "taps.txt"],
    inputBudget: { maxBytes: input.length + taps.length, check }
  });
  expect(result.exitCode).toBe(0);
  expect(check).toHaveBeenLastCalledWith(input.length + taps.length);
});

it.each([
  { limits: { maxInputBytes: 72 }, error: "EFBIG" },
  { limits: { maxFiles: 1 }, error: "file limit" },
  { limits: { maxWorkSamples: 40 }, error: "work limit" },
  { limits: { maxWorkSamples: 500 }, text: "0\n".repeat(100), error: "work limit" },
  { limits: { maxSamples: 8 }, text: "0\n".repeat(9), error: "sample limit" },
  { limits: { maxOutputBytes: 59 }, error: "Output byte limit" }
])("preserves existing output on $error", async ({ limits, text, error }) => {
  const f = await fixture(text);
  expect((await createSoxCommand({ limits }).execute(f.context)).exitCode).toBe(1);
  expect(Buffer.concat(f.stderr).toString()).toContain(error);
  expect(await readFuseFile(f.context.fs, "/output.wav")).toEqual(f.previous);
  expect(await readFuseFile(f.context.fs, "/in.wav")).toEqual(f.input);
  expect(await readFuseFile(f.context.fs, "/taps.txt")).toEqual(f.taps);
});

it("accepts a single tap file and mixed ASCII whitespace", async () => {
  const f = await fixture(" \t\r\n.5\v\f");
  expect((await createSoxCommand().execute(f.context)).exitCode).toBe(0);
  expect(decodePcm(await readFuseFile(f.context.fs, "/output.wav")).channels).toEqual([
    Float64Array.from([0, 0, 4000, 0, 0, 0, 0, 0], sample => sample / 32768)
  ]);
});

it.each([".5", "missing.txt"])("treats a lone %s operand as a filename", async name => {
  const f = await fixture();
  expect((await createSoxCommand().execute({ ...f.context,
    args: ["-D", "in.wav", "output.wav", "fir", name]
  })).exitCode).toBe(1);
  expect(Buffer.concat(f.stderr).toString()).toContain("ENOENT");
  expect(await readFuseFile(f.context.fs, "/output.wav")).toEqual(f.previous);
});

it("reuses a coefficient file across effect chains within the file budget", async () => {
  const f = await fixture("1");
  const result = await createSoxCommand({ limits: { maxFiles: 2 } }).execute({ ...f.context,
    args: ["-D", "in.wav", "output.wav", "trim", "0", "4s", "fir", "taps.txt", ":", "fir", "taps.txt"]
  });
  expect(result.exitCode, Buffer.concat(f.stderr).toString()).toBe(0);
  expect(decodePcm(await readFuseFile(f.context.fs, "/output.wav"))).toEqual(decodePcm(f.input));
});

it.each([false, true])("accounts for parsed tap memory and releases reservations (reject=%s)", async reject => {
  const f = await fixture();
  const releases: ReturnType<typeof vi.fn>[] = [];
  const reserve = vi.fn((bytes: number) => {
    if (reject && bytes === 3 * 8) throw new Error("tap memory exhausted");
    const release = vi.fn();
    releases.push(release);
    return release;
  });
  const result = await createSoxCommand().execute({ ...f.context, memoryBudget: { reserve } });
  expect(result.exitCode).toBe(reject ? 1 : 0);
  expect(reserve).toHaveBeenCalledWith(3 * 8);
  for (const release of releases) expect(release).toHaveBeenCalledOnce();
  if (reject) {
    expect(Buffer.concat(f.stderr).toString()).toContain("tap memory exhausted");
    expect(await readFuseFile(f.context.fs, "/output.wav")).toEqual(f.previous);
  }
});

it.each(["", " \n\t", "0 NaN", "0 Infinity", "0 invalid"])("rejects invalid coefficient files: %j", async text => {
  const f = await fixture(text);
  expect((await createSoxCommand().execute(f.context)).exitCode).toBe(1);
  expect(Buffer.concat(f.stderr).toString()).toContain("fir");
  expect(await readFuseFile(f.context.fs, "/output.wav")).toEqual(f.previous);
});

it("honors cancellation during coefficient reads and releases memory", async () => {
  const f = await fixture();
  const controller = new AbortController();
  const reason = new Error("cancel coefficients");
  const read = f.context.fs.read.bind(f.context.fs);
  let bytesRead = 0, retained = 0;
  const spy = vi.spyOn(f.context.fs, "read").mockImplementation(async (...args) => {
    const bytes = await read(...args);
    bytesRead += bytes.length;
    if (bytesRead > f.input.length) controller.abort(reason);
    return bytes;
  });
  await expect(createSoxCommand().execute({ ...f.context, signal: controller.signal,
    memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } }
  })).rejects.toBe(reason);
  spy.mockRestore();
  expect(retained).toBe(0);
  expect(await readFuseFile(f.context.fs, "/output.wav")).toEqual(f.previous);
});
