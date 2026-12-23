import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./mcompand-crossover-reference.json" with { type: "json" };
import { mcompandAudio } from "./mcompand.js";
import { AudioMemory } from "./memory.js";

async function run(fixture: typeof reference[number], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(fixture.files["/input.raw"], "hex");
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.raw", input);
  await writeFuseFile(fs, "/output.wav", previous);
  const stderr: Uint8Array[] = [];
  const stdout: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: fixture.args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const output = await readFuseFile(fs, "/output.wav");
  expect(Buffer.from(await readFuseFile(fs, "/input.raw"))).toEqual(input);
  expect(stdout).toEqual([]);
  if (result.exitCode) expect(output).toEqual(previous);
  return { ...result, output, stderr: Buffer.concat(stderr).toString() };
}

// Recorded SoX 14.4.2 PCM32LE, 8000 Hz: three impulses then thirteen zeros.
it.each(reference)("matches the recorded mcompand $name output", async fixture => {
  const result = await run(fixture);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(Buffer.from(result.output).toString("hex")).toBe(fixture.expected);
});

it.each([
  { limits: { maxSamples: 64 }, error: "sample limit" },
  { limits: { maxWorkSamples: 256 }, error: "work limit" },
  { limits: { maxOutputBytes: 63 }, error: "Output byte limit" }
])("rejects crossover $limits without publishing audio", async ({ limits, error }) => {
  const result = await run(reference[0]!, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
});

it("admits the exact two-band output boundary", async () => {
  const fixture = reference[0]!;
  const result = await run(fixture, { maxOutputBytes: 64 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(Buffer.from(result.output).toString("hex")).toBe(fixture.expected);
});

it("keeps stereo crossover histories independent", async () => {
  const fixture = reference[0]!;
  const input = Buffer.from(fixture.files["/input.raw"], "hex");
  const stereo = Buffer.alloc(input.length * 2);
  const expected = Buffer.alloc(input.length * 2);
  const monoOutput = Buffer.from(fixture.expected, "hex");
  for (let frame = 0; frame < input.length / 4; frame++) {
    stereo.writeInt32LE(input.readInt32LE(frame * 4), frame * 8);
    expected.writeInt32LE(monoOutput.readInt32LE(frame * 4), frame * 8);
  }
  const args = fixture.args.map((arg, index) => fixture.args[index - 1] === "-c" ? "2" : arg);
  const result = await run({ ...fixture, args, files: { "/input.raw": stereo.toString("hex") } });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(Buffer.from(result.output)).toEqual(expected);
});

it.each(["0", "-1", "4000", "5000", "NaN"])("rejects invalid crossover %s", async hz => {
  const fixture = reference[0]!;
  const args = fixture.args.map(arg => arg === "1000" ? hz : arg);
  const result = await run({ ...fixture, args });
  expect(result.exitCode).toBe(1);
});

it("accepts a kHz crossover and a following effect", async () => {
  const fixture = reference[0]!;
  const args = [...fixture.args.map(arg => arg === "1000" ? "1k" : arg), "trim", "0", "4s"];
  const result = await run({ ...fixture, args });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(Buffer.from(result.output).toString("hex")).toBe(fixture.expected.slice(0, 32));
});

it("checks cancellation inside the crossover before companding", () => {
  onTestFinished(() => { vi.restoreAllMocks(); });
  const controller = new AbortController();
  const reason = new Error("cancel crossover");
  const pcm = { sampleRate: 8000, channels: [new Float64Array(4096)] };
  let checks = 0;
  const charge = vi.fn();
  vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (++checks === 2) throw reason;
  });
  expect(() => mcompandAudio(pcm, ["0,0 -60,-60,0,0", "1000", "0,0 -60,-60,0,0"],
    () => {}, charge, controller.signal)).toThrow(reason);
  expect(charge).not.toHaveBeenCalledWith("0,0".length + "-60,-60,0,0".length);
});

it("bounds scratch across bands and charges additional crossover/envelope work", () => {
  const pcm = { sampleRate: 8000, channels: [new Float64Array(16)] };
  const band = "0,0 -60,-60,0,0";
  const results = [[band, "1000", band], [band, "1000", band, "2000", band]].map(args => {
    let live = 0, peak = 0, work = 0;
    const memory = new AudioMemory({ reserve(bytes) {
      live += bytes;
      peak = Math.max(peak, live);
      return () => { live -= bytes; };
    } });
    mcompandAudio(pcm, args, () => {}, amount => { work += amount; }, undefined, memory);
    expect(live).toBe(pcm.channels[0]!.byteLength);
    memory.release();
    expect(live).toBe(0);
    return { work, peak };
  });
  expect(results[1]!.work).toBeGreaterThan(results[0]!.work + pcm.channels[0]!.length);
  expect(results[1]!.peak).toBeLessThanOrEqual(results[0]!.peak + pcm.channels[0]!.byteLength);
});
