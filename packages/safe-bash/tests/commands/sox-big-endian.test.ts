import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("bundled SoX writes big-endian RIFX and reads it back", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)] };
    await writeFuseFile(fs, "/in.wav", encodeWav(pcm, { bitsPerSample: 16 }));
    const result = await shell.exec("sox in.wav -B out.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    assert.equal(new TextDecoder().decode(output.subarray(0, 4)), "RIFX");
    const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
    assert.equal(view.getUint32(4), output.length - 8);
    assert.equal(view.getUint32(24), 8);
    assert.equal(view.getUint16(34), 16);
    assert.deepEqual([...output.subarray(44)], [32, 0, 64, 0, 224, 0, 192, 0]);
    const roundtrip = await shell.exec("sox out.wav copy.wav");
    assert.equal(roundtrip.exitCode, 0, roundtrip.stderr);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/copy.wav")), pcm);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
