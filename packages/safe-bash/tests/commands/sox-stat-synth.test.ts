import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { createAudioCommand } from "../../src/commands/audio/index.js";
import { decodePcm } from "../../src/audio-ast.js";

test("published SoX synthesizes separate channels and reports their levels", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const result = await shell.exec(
      "sox -r 8000 -n -b 32 tone.wav synth 0.01 sine 1000 sine 500 stats"
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("Overall     Left      Right"));
    assert.ok(result.stderr.includes("RMS Pk dB"));
    assert.ok(result.stderr.includes("Bit-depth"));
    const output = await readFuseFile(fs, "/tone.wav");
    const pcm = decodePcm(output);
    assert.equal(pcm.channels.length, 2);
    assert.equal(pcm.channels[0]!.length, 80);
    assert.ok(Math.abs(pcm.channels[0]![2]! - 1) < 1e-7);
    assert.ok(Math.abs(pcm.channels[1]![2]! - Math.SQRT1_2) < 1e-7);
    const analysis = await shell.exec("sox tone.wav -n stat");
    assert.equal(analysis.exitCode, 0, analysis.stderr);
    assert.equal(analysis.stdout, "");
    assert.ok(analysis.stderr.includes("Minimum amplitude:"));
    assert.ok(analysis.stderr.includes("Rough   frequency:"));
    const rejected = await shell.exec("sox -r 8000 -n tone.wav synth 0.01 sine 0/1000");
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.ok(rejected.stderr.includes("invalid frequency for exponential sweep"));
    assert.deepEqual(await readFuseFile(fs, "/tone.wav"), output);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("published audio command factory uses the same SoX synthesis and statistics", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" });
  shell.commands.register(createAudioCommand());
  try {
    const result = await shell.exec("sox -r 8000 -n -n synth 0.01 pinknoise stats");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("RMS Pk dB"));
    assert.ok(result.stderr.includes("Bit-depth"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
