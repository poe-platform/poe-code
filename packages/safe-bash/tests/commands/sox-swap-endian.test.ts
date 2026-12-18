import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { encodeWav } from "../../src/audio-ast.js";

test("published SoX writes opposite-native PCM16 with -x", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({
      sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)]
    }, { bitsPerSample: 16 }));
    const result = await shell.exec("sox in.wav -x out.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    const nativeLittleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;
    assert.equal(new TextDecoder().decode(output.subarray(0, 4)), nativeLittleEndian ? "RIFX" : "RIFF");
    const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
    assert.deepEqual([44, 46, 48, 50].map(offset => view.getInt16(offset, !nativeLittleEndian) / 32768), [.25, .5, -.25, -.5]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
