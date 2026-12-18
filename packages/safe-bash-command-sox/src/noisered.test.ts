import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => { vi.restoreAllMocks(); });

const profile = "Channel 0: " + Array(1025).fill("0.000000").join(", ") + "\n";
async function run(args = ["trim", "0", "1280s", "noisered", "profile.txt", ".5"],
  limits: Partial<SoxLimits> = {}, samples = new Float64Array(1280), text = profile) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [samples] }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  const profileBytes = new TextEncoder().encode(text);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  await writeFuseFile(fs, "/profile.txt", profileBytes);
  vi.mocked(encodeWav).mockClear();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["in.wav", "-b", "32", "out.wav", ...args], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  expect(await readFuseFile(fs, "/profile.txt")).toEqual(profileBytes);
  expect(stdout).toEqual([]);
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

// SoX 14.4.2 noisered.c process_window/flow/drain: mono output drops
// half a 2048-sample window, including the short-input drain path.
it("reduces the exact 1280-frame silent fixture to 256 silent frames", async () => {
  const result = await run();
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000, channels: [new Float64Array(256)] });
});

it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "1280s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000, channels: [new Float64Array(1280)] });
});

it.each([1, 1024, 1025, 2048, 3073])("drains silent mono windows for %i frames", async (frames) => {
  const result = await run(["noisered", "profile.txt"], {}, new Float64Array(frames));
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000, channels: [new Float64Array(Math.max(0, frames - 1024))] });
});

it.each([
  { limits: { maxFiles: 1 }, error: "file limit" },
  { limits: { maxSamples: 1279 }, error: "sample limit" },
  { limits: { maxSamples: 1535 }, error: "sample limit" },
  { limits: { maxWorkSamples: 8000 }, error: "work limit" },
  { limits: { maxInputBytes: 2604 + profile.length - 1 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 1067 }, error: "Output byte limit" }
])("rejects $error before encoding or overwriting output", async ({ limits, error }) => {
  const result = await run(undefined, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("admits exact combined input and output sample and byte boundaries", async () => {
  const result = await run(undefined, { maxSamples: 1536, maxOutputBytes: 1068, maxInputBytes: 2604 + profile.length });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.bytes.length).toBe(1068);
});

it("charges profile parsing even for one silent frame", async () => {
  const result = await run(["noisered", "profile.txt"], { maxWorkSamples: 1000 }, new Float64Array(1));
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("work limit");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each([
  { args: ["noisered", "profile.txt", "1.1"], text: profile, samples: new Float64Array(1280), error: "amount" },
  { args: ["noisered", "profile.txt", ".5", "extra"], text: profile, samples: new Float64Array(1280), error: "arguments" },
  { args: ["noisered", "profile.txt"], text: "Channel 0: 0\n", samples: new Float64Array(1280), error: "profile" },
  { args: ["noisered", "profile.txt"], text: profile.replace("Channel 0", "Channel 1"), samples: new Float64Array(1280), error: "profile" },
  { args: ["noisered", "profile.txt"], text: profile.replace("0.000000", "NaN"), samples: new Float64Array(1280), error: "profile" },
  { args: ["noisered", "profile.txt"], text: profile + profile, samples: new Float64Array(1280), error: "profile" },
  { args: ["noisered", "profile.txt"], text: profile, samples: Float64Array.of(.25), error: "silent mono" }
])("rejects unsupported input without side effects: $error", async ({ args, text, samples, error }) => {
  const result = await run(args, {}, samples, text);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each(["samples", "work"])("rejects %s admission before profile or output allocation", async (limit) => {
  const { reduceSilentNoise } = await import("./noisered.js");
  const pcm = { sampleRate: 8000, channels: [new Float64Array(1280)] };
  const bytes = new TextEncoder().encode(profile);
  const decode = vi.spyOn(TextDecoder.prototype, "decode");
  const allocate = vi.spyOn(globalThis, "Float64Array");
  const reason = new Error(`${limit} limit`);
  const reject = () => { throw reason; };
  expect(() => reduceSilentNoise(pcm, bytes, limit === "samples" ? reject : () => {},
    limit === "work" ? reject : () => {})).toThrow(reason);
  expect(decode).not.toHaveBeenCalled();
  expect(allocate).not.toHaveBeenCalled();
});

it.each([2, 7])("checks cancellation between bounded profile/audio blocks at check %i", async (cancelAt) => {
  const { reduceSilentNoise } = await import("./noisered.js");
  const pcm = { sampleRate: 8000, channels: [new Float64Array(1280)] };
  const bytes = new TextEncoder().encode(profile);
  const controller = new AbortController();
  const reason = new Error("cancel noise reduction");
  const checkAbort = controller.signal.throwIfAborted.bind(controller.signal);
  let checks = 0;
  vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (++checks === cancelAt) controller.abort(reason);
    checkAbort();
  });
  const allocate = vi.spyOn(globalThis, "Float64Array");
  expect(() => reduceSilentNoise(pcm, bytes, () => {}, () => {}, controller.signal)).toThrow(reason);
  expect(checks).toBe(cancelAt);
  expect(allocate).not.toHaveBeenCalled();
});

it("rejects multichannel audio instead of claiming multichannel drain parity", async () => {
  const { reduceSilentNoise } = await import("./noisered.js");
  expect(() => reduceSilentNoise({ sampleRate: 8000, channels: [Float64Array.of(0), Float64Array.of(0)] },
    new TextEncoder().encode(profile), () => {}, () => {})).toThrow("silent mono");
});
