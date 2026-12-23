import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(args: string[], limits: Partial<SoxLimits> = {}, env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", encodeWav({
    sampleRate: 8,
    channels: [new Float64Array([0.25, 0.5, -0.25, -0.5])]
  }, { bitsPerSample: 16 }));
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args, cwd: "/", env, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  return {
    ...result, fs,
    stdout: Buffer.concat(stdout).toString(),
    stderr: Buffer.concat(stderr).toString()
  };
}

// SoX 14.4.2 -V1 reports errors only; successful copies have no diagnostics.
it.each([
  ["-V1", "in.wav", "out.wav"],
  ["in.wav", "-V1", "out.wav"],
  ["in.wav", "out.wav"]
])("copies PCM16 silently with %j", async (...args) => {
  const result = await run(args);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
  const bytes = await readFuseFile(result.fs, "/out.wav");
  expect(parseAudio(bytes).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  const pcm = decodePcm(bytes);
  expect(pcm.channels.map(channel => Array.from(channel))).toEqual([[0.25, 0.5, -0.25, -0.5]]);
});

it.each([[], ["-q"], ["--no-show-progress"], ["-V1"], ["-V1", "-q"], ["--no-show-progress", "-V1"]].map(flags => ({ flags })))(
  "keeps progress quieting separate from warning verbosity: $flags", async ({ flags }) => {
    const result = await run(["-D", ...flags, "in.wav", "out.wav", "gain", "30"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(flags.includes("-V1") ? "" :
      "sox WARN gain: gain clipped 4 samples; decrease volume?\n" +
      "sox WARN sox: `out.wav' output clipped 2 samples; decrease volume?\n");
    const pcm = decodePcm(await readFuseFile(result.fs, "/out.wav"));
    expect(Array.from(pcm.channels[0]!)).toEqual([32767 / 32768, 32767 / 32768, -1, -1]);
  }
);

it("suppresses restarted trim warnings and preserves every output sample", async () => {
  const result = await run(["-D", "-V1", "in.wav", "out%2n.wav", "trim", "0", "3s", ":", "newfile", ":", "restart"]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  for (const [name, samples] of [["out01.wav", [0.25, 0.5, -0.25]], ["out02.wav", [-0.5]]] as const) {
    expect(Array.from(decodePcm(await readFuseFile(result.fs, "/" + name)).channels[0]!)).toEqual(samples);
  }
});

it("honors -V1 from SOX_OPTS", async () => {
  const result = await run(["-D", "in.wav", "out.wav", "gain", "30"], {}, { SOX_OPTS: "-V1" });
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
});

it.each(["stat", "stats"])("preserves %s reports and their output limit at -V1", async effect => {
  const args = ["-D", "in.wav", "-n", "gain", "30", effect];
  const normal = await run(args);
  const quiet = await run(["-V1", ...args]);
  expect(normal.exitCode).toBe(0);
  expect(quiet.exitCode).toBe(0);
  expect(normal.stderr).toBe("sox WARN gain: gain clipped 4 samples; decrease volume?\n" + quiet.stderr);
  expect(quiet.stderr).toContain(effect === "stat" ? "Samples read:" : "Pk lev dB");
  const bounded = await run(["-V1", ...args], { maxOutputBytes: 1 });
  expect(bounded.exitCode).toBe(1);
  expect(bounded.stderr).toContain("Output byte limit exceeded");
});

it("suppresses empty stats warnings at -V1", async () => {
  const result = await run(["-V1", "-n", "-n", "stats"]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
});

it("reports one missing-input error with -V1 and creates no output", async () => {
  const result = await run(["-V1", "missing.wav", "out.wav"]);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr.startsWith("sox: ")).toBe(true);
  expect(result.stderr).toContain("ENOENT");
  expect(result.stderr).toContain("missing.wav");
  expect(result.stderr.split("\n")).toHaveLength(2);
  await expect(readFuseFile(result.fs, "/out.wav")).rejects.toThrow();
});

it("retains ordinary help", async () => {
  const result = await run(["--help"]);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("Usage: sox");
  expect(result.stderr).toBe("");
  await expect(readFuseFile(result.fs, "/out.wav")).rejects.toThrow();
});

it.each([
  { limits: { maxInputBytes: 1 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit" },
  { limits: { maxSamples: 3 }, error: "maxSamplesPerTrack" },
  { limits: { maxWorkSamples: 1 }, error: "work limit" }
])("preserves $error with -V1", async ({ limits, error }) => {
  const result = await run(["-V1", "in.wav", "out.wav"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(error);
  expect(result.stderr.split("\n")).toHaveLength(2);
  await expect(readFuseFile(result.fs, "/out.wav")).rejects.toThrow();
});
