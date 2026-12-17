import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxiCommands } from "../../src/commands/soxi/index.js";

test("published soxi inspects compressed WAV and VOC through shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxiCommands());
  const wav = Uint8Array.from(Buffer.from("UklGRjgAAABXQVZFZm10IBQAAAARAAEAQB8AAHgbAAAIAAQAAgAJAGRhdGEQAAAAAAAAAAAAAAAAAAAAAAAAAA==", "base64"));
  const voc = new Uint8Array([...new TextEncoder().encode("Creative Voice File\x1a"), 26, 0, 20, 1, 31, 17, 1, 4, 0, 0, 131, 0, 128, 128, 0]);
  try {
    await writeFuseFile(fs, "/a.wav", wav);
    await writeFuseFile(fs, "/a.voc", voc);
    const result = await shell.exec("soxi -e a.wav a.voc > info.txt");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/info.txt")), "IMA ADPCM\nUnsigned Integer PCM\n");
    assert.deepEqual(await readFuseFile(fs, "/a.wav"), wav);
    assert.deepEqual(await readFuseFile(fs, "/a.voc"), voc);
    await writeFuseFile(fs, "/bad.voc", voc.subarray(0, voc.length - 2));
    const invalid = await shell.exec("soxi bad.voc");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /Truncated/);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
