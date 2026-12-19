import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { soxCommands } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav, parseAudio } from "../src/audio-ast.js";

// SoX 14.4.2 sox.c:combiner_drain copies channels in input order and pads
// shorter inputs with silence. PCM32 output avoids automatic dither.
test("bundled SoX merges unequal mono/stereo inputs without changing gain", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  const mono = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(-.25, .125, .25)] });
  const stereo = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.125, -.25), Float64Array.of(.0625, -.125)] });
  try {
    await writeFuseFile(fs, "/mono.wav", mono);
    await writeFuseFile(fs, "/stereo.wav", stereo);
    for (const [command, expected] of [
      ["sox -M mono.wav stereo.wav -b 32 merged.wav", [
        [-536870912, 268435456, 536870912],
        [268435456, -536870912, 0],
        [134217728, -268435456, 0]
      ]],
      ["sox --combine merge stereo.wav mono.wav -b 32 merged.wav", [
        [268435456, -536870912, 0],
        [134217728, -268435456, 0],
        [-536870912, 268435456, 536870912]
      ]]
    ] as const) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const bytes = await readFuseFile(fs, "/merged.wav");
      assert.equal(parseAudio(bytes).streams[0]!.bitsPerSample, 32);
      const pcm = decodePcm(bytes);
      assert.equal(pcm.sampleRate, 8000);
      assert.deepEqual(pcm.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)), expected);
    }
    assert.deepEqual(await readFuseFile(fs, "/mono.wav"), mono);
    assert.deepEqual(await readFuseFile(fs, "/stereo.wav"), stereo);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
