import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX VAD drops the exact silent fixture and preserves its trim control", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 16000, channels: [new Float64Array(8)] };
    const input = encodeWav(pcm, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 8s vad");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const bytes = await readFuseFile(fs, "/out.wav");
    assert.equal(bytes.length, 44);
    assert.equal(new DataView(bytes.buffer, bytes.byteOffset).getUint16(34, true), 32);
    assert.deepEqual(decodePcm(bytes), { sampleRate: 16000, channels: [new Float64Array(0)] });
    const control = await shell.exec("sox in.wav -b 32 control.wav trim 0 8s");
    assert.equal(control.exitCode, 0, control.stderr);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/control.wav")), pcm);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
