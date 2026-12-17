import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { createSoxiCommand } from "./index.js";

it("consumes complete reports from its published SoX dependency", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = encodeWav({ sampleRate: 44100, channels: [new Float64Array(588)] });
  await writeFuseFile(fs, "/recording", bytes);
  let stdout = "", stderr = "";
  const context = {
    args: ["recording", "recording"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (data: Uint8Array) => { stdout += new TextDecoder().decode(data); } },
    stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } }
  } as unknown as CommandContext;
  expect(await createSoxiCommand().execute(context)).toEqual({ exitCode: 0 });
  const report = "\nInput File     : 'recording' (wav)\nChannels       : 1\nSample Rate    : 44100\nPrecision      : 16-bit\nDuration       : 00:00:00.01 = 588 samples = 1 CDDA sectors\nFile Size      : 1.22k\nBit Rate       : 732k\nSample Encoding: 16-bit Signed Integer PCM\n\n";
  expect(stdout).toBe(report + report + "Total Duration of 2 files: 00:00:00.03\n");
  expect(stderr).toBe("");
  expect(await readFuseFile(fs, "/recording")).toEqual(bytes);
});
