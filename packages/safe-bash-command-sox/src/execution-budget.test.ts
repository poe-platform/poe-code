import { expect, it, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxCommandsOptions } from "./index.js";

async function fixture(output = "out.wav", frames = 128) {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("original");
  await writeFuseFile(fs, "/in.wav", encodeWav({
    sampleRate: 8000, channels: [Float64Array.from({ length: frames }, (_, i) => i % 2 ? -.25 : .25)]
  }));
  await writeFuseFile(fs, "/out.wav", original);
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const context: CommandContext = {
    command: "sox", args: ["in.wav", "-t", "wav", output, "gain", "-6", "reverse"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: stdout }, stderr: { write: stderr }
  };
  return { context, original, stdout, stderr };
}

it.each(["out.wav", "-"])("preserves %s and the exact owner error at every checkpoint", async output => {
  const allowed = await fixture(output);
  let checkpoints = 0;
  try {
    const result = await createSoxCommand().execute({ ...allowed.context, checkBudget() { checkpoints++; } });
    expect(result.exitCode).toBe(0);
    expect(checkpoints).toBeGreaterThan(3);
    expect(allowed.stderr).not.toHaveBeenCalled();
    const bytes = output === "-" ? allowed.stdout.mock.calls[0]![0] : await readFuseFile(allowed.context.fs, "/out.wav");
    const pcm = decodePcm(bytes);
    expect(pcm.channels[0]).toHaveLength(128);
    expect(pcm.channels[0]![0]).toBeCloseTo(-.25 * 10 ** (-6 / 20), 4);
  } finally { allowed.context.fs.destroy(); }

  for (let stop = 1; stop <= checkpoints; stop++) {
    const { context, original, stdout, stderr } = await fixture(output);
    const reason = new Error(`owner refused checkpoint ${stop}`);
    let checks = 0, retained = 0;
    try {
      await expect(createSoxCommand().execute({
        ...context,
        checkBudget() { if (++checks === stop) throw reason; },
        memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } }
      })).rejects.toBe(reason);
      expect(checks).toBe(stop);
      expect(retained).toBe(0);
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).not.toHaveBeenCalled();
      expect(await readFuseFile(context.fs, "/out.wav")).toEqual(original);
    } finally { context.fs.destroy(); }
  }
});

it.each([undefined, { owner: "refused" }])("propagates a non-Error owner reason unchanged", async reason => {
  const { context, original, stdout, stderr } = await fixture();
  let checks = 0;
  try {
    await expect(createSoxCommand().execute({
      ...context, checkBudget() { if (++checks === 2) throw reason; }
    })).rejects.toBe(reason);
    expect(checks).toBe(2);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    expect(await readFuseFile(context.fs, "/out.wav")).toEqual(original);
  } finally { context.fs.destroy(); }
});

it("checks the owner during a substantial effect, before it finishes", async () => {
  const { context, original, stdout, stderr } = await fixture("out.wav", 16384);
  const reason = new Error("owner refused during tremolo");
  const sine = vi.spyOn(Math, "sin");
  try {
    await expect(createSoxCommand().execute({
      ...context, args: ["in.wav", "out.wav", "tremolo", "2"],
      checkBudget() { if (sine.mock.calls.length >= 4096) throw reason; }
    })).rejects.toBe(reason);
    expect(sine.mock.calls.length).toBeGreaterThanOrEqual(4096);
    expect(sine.mock.calls.length).toBeLessThan(16384);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    expect(await readFuseFile(context.fs, "/out.wav")).toEqual(original);
  } finally { sine.mockRestore(); context.fs.destroy(); }
});

it.each([
  { limits: { maxWorkSamples: 1 } },
  { limits: { maxSamples: 1 } }
] satisfies SoxCommandsOptions[])("keeps local processing limits with an accepting owner: %j", async options => {
  const { context, original, stdout, stderr } = await fixture();
  const checkBudget = vi.fn();
  try {
    expect((await createSoxCommand(options).execute({ ...context, checkBudget })).exitCode).toBe(1);
    expect(checkBudget).toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(stderr.mock.calls[0]![0])).toContain("limit exceeded");
    expect(await readFuseFile(context.fs, "/out.wav")).toEqual(original);
  } finally { context.fs.destroy(); }
});

it.each([
  ["fir", "0.5", "0.5"], ["lowpass", "1000"], ["rate", "16000"],
  ["synth", "sine", "440"], ["compand", "0,0", "-60,-60,0,0"], ["reverb"],
  ["gain", "-6"], ["gain", "-l", "6"], ["stat"], ["stats"]
])("rechecks the owner as %j work grows", async (...effects) => {
  const checks: number[] = [];
  for (const frames of [16, 8192]) {
    const { context } = await fixture("out.wav", frames);
    let count = 0;
    try {
      const result = await createSoxCommand().execute({
        ...context, args: ["in.wav", "out.wav", ...effects], checkBudget() { count++; }
      });
      expect(result.exitCode).toBe(0);
      checks.push(count);
    } finally { context.fs.destroy(); }
  }
  expect(checks[1]).toBeGreaterThan(checks[0]!);
});
