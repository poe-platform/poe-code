import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX renders the exact bounded echo and preserves trim", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({ limits: { maxSamples: 2 } }));
  try {
    const input = encodeWav({ sampleRate: 1000, channels: [Float64Array.of(.25)] }, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 1s echo 1 1 1 .5");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    const output = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(output), { sampleRate: 1000, channels: [Float64Array.of(.25, .125)] });
    const rejected = await shell.exec("sox in.wav -b 32 out.wav echo 1 1 2 .5");
    assert.equal(rejected.exitCode, 1);
    assert.ok(rejected.stderr.includes("sample limit"));
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), output);
    const control = await shell.exec("sox in.wav -b 32 control.wav trim 0 1s");
    assert.equal(control.exitCode, 0, control.stderr);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/control.wav")), {
      sampleRate: 1000, channels: [Float64Array.of(.25)]
    });
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    const help = await shell.exec("sox --help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes(" echo "));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
