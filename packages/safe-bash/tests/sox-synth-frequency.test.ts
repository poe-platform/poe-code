import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { createSoxiCommand } from "../src/commands/soxi/index.js";
import { decodePcm } from "../src/audio-ast.js";

// SoX samples oscillator phases even when a frequency exceeds half the sample rate.
for (const frequency of ["400", "600", "400:600", "600:400"]) {
  test(`bundled SoX synthesizes ${frequency} Hz at a 1000 Hz sample rate`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const context = {
      cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } }
    };
    try {
      const result = await createSoxCommand().execute({
        ...context, command: "sox",
        args: ["-r", "1000", "-c", "1", "-n", "/tone.wav", "synth", "0.1", "sine", frequency]
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(Buffer.concat(stdout).toString(), "");
      const pcm = decodePcm(await readFuseFile(fs, "/tone.wav"));
      assert.equal(pcm.sampleRate, 1000);
      assert.equal(pcm.channels.length, 1);
      assert.equal(pcm.channels[0]!.length, 100);
      assert.equal(pcm.channels[0]!.length / pcm.sampleRate, 0.1);
      assert.ok(pcm.channels[0]!.every(Number.isFinite));
      assert.ok(pcm.channels[0]!.some(sample => sample !== 0));
      const info = await createSoxiCommand().execute({
        ...context, command: "soxi", args: ["-s", "/tone.wav"]
      });
      assert.equal(info.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stdout).toString(), "100\n");
    } finally {
      await fs.destroy();
    }
  });
}
