import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxiCommands } from "../../src/commands/soxi/index.js";
import { encodeWav } from "../../src/audio-ast.js";

test("published soxi scales bit rates and prints zero when duration is unavailable", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxiCommands());
  const files = [
    ["empty.wav", encodeWav({ sampleRate: 8000, channels: [new Float64Array(0)] })],
    ["mono.wav", encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] })],
    ["stereo.wav", encodeWav({ sampleRate: 48000, channels: [new Float64Array(4800), new Float64Array(4800)] })]
  ] as const;
  try {
    for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
    const result = await shell.exec("soxi -B empty.wav mono.wav stereo.wav > rates.txt");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    // SoX 14.4.2 src/sox.c: unavailable duration gives 0; otherwise
    // lsx_sigfigs3 formats file bytes * 8 / duration with three significant figures.
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/rates.txt")), "0\n132k\n1.54M\n");
    for (const [name, bytes] of files) assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
