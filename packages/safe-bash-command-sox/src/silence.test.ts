import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio } from "./process.js";
import { silenceAudio } from "./dynamics.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => vi.restoreAllMocks());

async function run(args: string[], limits: Partial<SoxLimits> = {}, frames = 8,
  signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(frames)] },
    { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", previous);
  vi.mocked(encodeWav).mockClear();
  const stderr: Uint8Array[] = [];
  try {
    const result = await createSoxCommand({ limits }).execute({
      args: ["in.wav", "-b", "32", "out.wav", ...args], cwd: "/", env: {}, fs, signal,
      stdin: (async function* () {})(), stdout: { write: async () => {} },
      stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
    } as unknown as CommandContext);
    const bytes = await readFuseFile(fs, "/out.wav");
    if (result.exitCode) expect(bytes).toEqual(previous);
    return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
  } catch (error) {
    expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
    throw error;
  } finally {
    expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  }
}

// SoX 14.4.2 silence.c:430–544: eight silent frames never leave leading trim.
// This exact vector does not establish threshold, restart, or hysteresis parity.
it.each([
  ["trim", "0", "8s", "silence", "1", ".001", "1%"],
  ["silence", "1", ".001", "1%"]
])("removes the exact eight-frame silent fixture: %j", async (...args) => {
  const result = await run(args, { maxSamples: 176, maxOutputBytes: 44 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000, channels: [new Float64Array(0)] });
});

it("preserves the neighboring trim-only identity", async () => {
  const result = await run(["trim", "0", "8s"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decodePcm(result.bytes)).toEqual({ sampleRate: 8000, channels: [new Float64Array(8)] });
});

it.each([
  { limits: { maxSamples: 7 }, error: "sample limit" },
  { limits: { maxSamples: 175 }, error: "sample limit" },
  { limits: { maxWorkSamples: 64 }, error: "work limit" },
  { limits: { maxOutputBytes: 43 }, error: "Output byte limit" }
])("rejects $limits before encoding or replacing files", async ({ limits, error }) => {
  const result = await run(["trim", "0", "8s", "silence", "1", ".001", "1%"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("charges the RMS window setup even for one input frame", async () => {
  const result = await run(["silence", "1", ".001", "1%"], { maxWorkSamples: 32 }, 1);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("work limit");
  expect(encodeWav).not.toHaveBeenCalled();
});

it("cancels inside silence processing before encoding", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(1025)] });
  vi.mocked(encodeWav).mockClear();
  const controller = new AbortController();
  const reason = new Error("cancel silence");
  const sqrt = Math.sqrt;
  const levels = vi.spyOn(Math, "sqrt").mockImplementation((value) => {
    controller.abort(reason);
    return sqrt(value);
  });
  expect(() => processAudio([input], ["silence", "1", ".001", "1%"], { bits: 32 },
    { maxSamples: 4096 }, [], { signal: controller.signal })).toThrow(reason);
  expect(levels.mock.calls.length).toBeLessThanOrEqual(1024);
  expect(encodeWav).not.toHaveBeenCalled();
});

it("preserves files on cancellation", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel silence");
  controller.abort(reason);
  await expect(run(["silence", "1", ".001", "1%"], {}, 8, controller.signal)).rejects.toBe(reason);
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each(["samples", "work"])("admits %s before allocating effect buffers", (budget) => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(0)] };
  const allocate = vi.spyOn(globalThis, "Float64Array");
  const reject = () => { throw new Error("budget rejected"); };
  expect(() => silenceAudio(pcm, ["1", ".001", "1%"],
    budget === "samples" ? reject : () => {},
    budget === "work" ? reject : () => {}
  )).toThrow("budget rejected");
  expect(allocate).not.toHaveBeenCalled();
});

it("charges repeated RMS window resets", () => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(0, .25, 0, .25)] };
  const charge = vi.fn();
  const result = silenceAudio(pcm, ["0", "-1", "1s", "100%"], () => {}, charge);
  expect(result.pcm.channels[0]).toHaveLength(2);
  expect(charge.mock.calls.filter(([samples]) => samples > 0)).toEqual([[176], [160], [160]]);
});

// SoX 14.4.2 silence.c: a supplied stop group is active even at count zero.
// Seven nonzero frames outlive the 20 ms RMS window by six mono frames or
// seven stereo frames; count two retains one additional two-frame holdoff.
for (const sampleRate of [8000, 16000]) {
  for (const count of [1, 2]) {
    for (const above of [0, 1]) {
      it.each([undefined, 0, 1, 2])(
        `distinguishes stop count %s at ${sampleRate} Hz, ${count} channels, above ${above}`,
        (below) => {
          const leading = above ? 5 : 0;
          const frames = sampleRate / 50 + 12;
          const channels = Array.from({ length: count }, () =>
            new Float64Array(leading + frames).fill(1 / 8, leading, leading + 7));
          const input = encodeWav({ sampleRate, channels }, { bitsPerSample: 32 });
          const args = ["silence", ...(above ? ["1", "2s", "0%"] : ["0"]),
            ...(below === undefined ? [] : [String(below), "2s", "0%"])];
          const result = processAudio([input], args, { bits: 32 }, { maxSamples: 4096 });
          const expectedFrames = below === undefined ? frames
            : sampleRate / 50 + 5 + count + (below === 2 ? 2 : 0);
          expect(result.stderr).toBe("");
          expect(result.outputs).toHaveLength(1);
          expect(decodePcm(result.outputs[0]!)).toEqual({
            sampleRate,
            channels: channels.map(() => new Float64Array(expectedFrames).fill(1 / 8, 0, 7))
          });
        }
      );
    }
  }
}

it.each([
  ["0", "0"],
  ["0", "0", "2s"],
  ["1", "2s", "0%", "0"],
  ["1", "2s", "0%", "0", "2s"]
])("rejects incomplete zero stop groups before replacing output: %j", async (...args) => {
  const result = await run(["silence", ...args]);
  expect(result.exitCode).toBe(1);
  expect(encodeWav).not.toHaveBeenCalled();
});
