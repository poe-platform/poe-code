import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import reference from "./stat-synth-reference.json" with { type: "json" };

const input = encodeWav({
  sampleRate: 8000,
  channels: reference.sources.stereo.channels.map(channel => Float64Array.from(channel, sample => sample / 32768))
}, { bitsPerSample: 16 });
const sentinel = new TextEncoder().encode("keep existing output");

async function run(effects: string[], output: string, maxOutputBytes: number) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", sentinel);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits: { maxOutputBytes } }).execute({
    args: ["in.wav", "-b", "16", "-t", "wav", output, ...effects],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  return {
    ...result,
    stdout: new Uint8Array(Buffer.concat(stdout)),
    stderr: Buffer.concat(stderr).toString(),
    file: await readFuseFile(fs, "/out.wav")
  };
}

for (const effect of ["stat", "stats"]) {
  const report = reference.statistics.find(fixture =>
    fixture.source === "stereo" && fixture.args.length === 1 && fixture.args[0] === effect
  )!.stderr;
  const reportBytes = new TextEncoder().encode(report).length;

  it.each(["-n", "out.wav", "-"])(`admits ${effect} report and audio bytes before publishing to %s`, async output => {
    const totalBytes = reportBytes + (output === "-n" ? 0 : input.length);
    for (const limit of new Set([reportBytes - 1, totalBytes - 1])) {
      const result = await run([effect], output, limit);
      expect(result.exitCode, result.stderr).toBe(1);
      expect(result.stderr).toBe("sox: Output byte limit exceeded\n");
      expect(result.stdout).toHaveLength(0);
      expect(result.file).toEqual(sentinel);
    }
    for (const limit of [totalBytes, 1024]) {
      const result = await run([effect], output, limit);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe(report);
      expect(result.stdout).toEqual(output === "-" ? input : new Uint8Array());
      expect(result.file).toEqual(output === "out.wav" ? input : sentinel);
    }
  });

  it(`shares the output limit across repeated ${effect} reports`, async () => {
    const rejected = await run([effect, effect], "-n", reportBytes * 2 - 1);
    expect(rejected.exitCode, rejected.stderr).toBe(1);
    expect(rejected.stderr).toBe("sox: Output byte limit exceeded\n");
    expect(rejected.stdout).toHaveLength(0);
    expect(rejected.file).toEqual(sentinel);
    const accepted = await run([effect, effect], "-n", reportBytes * 2);
    expect(accepted.exitCode, accepted.stderr).toBe(0);
    expect(accepted.stderr).toBe(report + report);
  });
}
