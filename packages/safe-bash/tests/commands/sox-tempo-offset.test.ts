import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

// Recorded from the SoX 14.4.2 tempo.c no-search model. At block 3,
// 0.7 * (3 * 65) selects frame 137; (0.7 * 3) * 65 incorrectly selects 136.
const overlap = [20096, 20072, 20048, 3384, 4544, 5720, 6912, 8120,
  9344, 10584, 11840, 13112, 14400, 15704, 17024, 18360, 19712];

for (const { quick, sampleRate, channels } of [
  { quick: true, sampleRate: 8000, channels: 1 },
  { quick: false, sampleRate: 4000, channels: 2 }
]) {
  test(`published SoX rounds cumulative tempo hops (quick=${quick}, channels=${channels})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
    try {
      const input = encodeWav({ sampleRate,
        channels: Array.from({ length: channels }, (_, channel) =>
          Float64Array.from({ length: 159 }, (_, i) =>
            128 * (i + 1) * (channel === 0 ? 1 : -1) / 2 ** 31))
      }, { bitsPerSample: 32 });
      await writeFuseFile(fs, "/in.wav", input);
      const result = await shell.exec(
        `sox in.wav -b 32 out.wav tempo ${quick ? "-q " : ""}0.7 ${81000 / sampleRate} 0 ${16000 / sampleRate}`
      );
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const output = decodePcm(await readFuseFile(fs, "/out.wav"));
      assert.equal(output.sampleRate, sampleRate);
      assert.equal(output.channels.length, channels);
      output.channels.forEach((samples, channel) => {
        assert.equal(samples.length, 227);
        assert.deepEqual(Array.from(samples.slice(195, 212), sample => sample * 2 ** 31),
          overlap.map(sample => sample * (channel === 0 ? 1 : -1)));
        assert.deepEqual(Array.from(samples.slice(-10)), Array(10).fill(0));
      });
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
