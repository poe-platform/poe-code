import { expect, it, onTestFinished } from "vitest";
import { decodePcm } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import reference from "./vol-precision-reference.json" with { type: "json" };

it.each(reference.cases)("matches recorded vol emission: $name", async fixture => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(fixture.input, "hex");
  await writeFuseFile(fs, "/in.wav", input);
  for (const flag of ["-D", "--no-dither"]) {
    const stderr: Uint8Array[] = [];
    const result = await createSoxCommand({ limits: {
      maxSamples: 12, maxWorkSamples: 256, maxInputBytes: 128, maxOutputBytes: 256
    } }).execute({
      command: "sox", args: [flag, ...fixture.args],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { write: async () => {} },
      stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
    } satisfies CommandContext);
    expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
    expect(Buffer.concat(stderr).toString()).toBe(fixture.stderr);
    const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
    expect(pcm.sampleRate).toBe(8000);
    expect(pcm.channels).toHaveLength(1);
    expect(Array.from(pcm.channels[0]!, sample => sample * 2 ** (fixture.bits - 1)))
      .toEqual(fixture.samples);
    expect(Buffer.from(await readFuseFile(fs, "/in.wav"))).toEqual(input);
  }
});
