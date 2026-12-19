import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX renders the exact chorus fixture through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 1000, channels: [Float64Array.of(.25)] };
    const input = encodeWav(pcm, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 1s chorus .5 .5 20 0 1 0 -s");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    const expected = new Float64Array(21);
    expected[0] = .0625;
    assert.deepEqual(decodePcm(output), { sampleRate: 1000, channels: [expected] });
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);

    const rejected = await shell.exec("sox in.wav -b 32 out.wav chorus .5 .5 19 0 1 0 -s");
    assert.equal(rejected.exitCode, 2);
    assert.ok(rejected.stderr.includes("delay must be more than 20.0 msec"));
    await assert.rejects(readFuseFile(fs, "/out.wav"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    const help = await shell.exec("sox --help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes("chorus"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
