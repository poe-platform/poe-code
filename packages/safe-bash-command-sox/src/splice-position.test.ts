import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./splice-reference.json" with { type: "json" };
import { AudioMemory } from "./memory.js";
import { spliceAudio } from "./splice.js";

async function run(fixture = reference.cases[0]!, limits: Partial<SoxLimits> = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(fixture.input, "hex");
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.wav", input);
  await writeFuseFile(fs, "/output.wav", previous);
  const stderr: Uint8Array[] = [];
  const result = await Promise.resolve(createSoxCommand({ limits }).execute({
    args: ["-D", "input.wav", "-b", "16", "output.wav", "splice", ".2"],
    cwd: "/", env: {}, fs, signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext)).catch(error => {
    if (!signal.aborted) throw error;
    expect(error).toBe(signal.reason);
    return { exitCode: 1 };
  });
  const bytes = await readFuseFile(fs, "/output.wav");
  expect(await readFuseFile(fs, "/input.wav")).toEqual(new Uint8Array(input));
  if (result.exitCode) expect(bytes).toEqual(previous);
  return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
}

it.each(reference.cases)("matches recorded native default crossfade: $name", async fixture => {
  const result = await run(fixture);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const pcm = decodePcm(result.bytes);
  expect(pcm.sampleRate).toBe(8000);
  expect(pcm.channels).toHaveLength(fixture.channels);
  expect(pcm.channels[0]).toHaveLength(fixture.frames);
  expect(pcm).toEqual(decodePcm(Buffer.from(fixture.output, "hex")));
});

it.each([
  { limits: { maxSamples: 3999 }, error: "sample limit" },
  { limits: { maxWorkSamples: 10000 }, error: "work limit" },
  { limits: { maxInputBytes: 8000 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 7800 }, error: "byte limit" }
])("preserves input and destination on $error rejection", async ({ limits, error }) => {
  const result = await run(reference.cases[0], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});

it("preserves input and destination on cancellation", async () => {
  const result = await run(reference.cases[0], {}, AbortSignal.abort(new Error("cancel splice")));
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toBe("");
});

it("observes cancellation during the alignment search without allocating output", () => {
  const input = decodePcm(Buffer.from(reference.cases[0]!.input, "hex"));
  const controller = new AbortController();
  const reason = new Error("cancel splice search");
  const allocate = vi.spyOn(AudioMemory.prototype, "allocate");
  let checkpoints = 0;
  expect(() => spliceAudio(input, [".2"], () => {}, work => {
    if (work === 0 && ++checkpoints === 2) controller.abort(reason);
    controller.signal.throwIfAborted();
  }, () => {}, new AudioMemory())).toThrow(reason);
  expect(allocate).not.toHaveBeenCalled();
  allocate.mockRestore();
});

it("admits alignment work before searching or allocating output", () => {
  const input = decodePcm(Buffer.from(reference.cases[0]!.input, "hex"));
  const allocate = vi.spyOn(AudioMemory.prototype, "allocate");
  const charge = vi.fn((work: number) => {
    if (work > 10000) throw new Error("Audio work limit exceeded");
  });
  expect(() => spliceAudio(input, [".2"], () => {}, charge, () => {}, new AudioMemory()))
    .toThrow("Audio work limit exceeded");
  expect(charge).toHaveBeenCalledOnce();
  expect(allocate).not.toHaveBeenCalled();
  allocate.mockRestore();
});
