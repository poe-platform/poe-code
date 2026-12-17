import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxiCommands } from "../../src/commands/soxi/index.js";
import { encodeWav } from "../../src/audio-ast.js";

test("published soxi retains successful redirected reports and expands playlists", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxiCommands());
  try {
    const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] });
    await writeFuseFile(fs, "/a.wav", bytes);
    await writeFuseFile(fs, "/list.m3u", new TextEncoder().encode("a.wav\na.wav\n"));
    const failed = await shell.exec("soxi -r a.wav missing.wav a.wav > report.txt");
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.stdout, "");
    assert.match(failed.stderr, /missing.wav/);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/report.txt")), "8000\n8000\n");
    const playlist = await shell.exec("soxi -TD list.m3u");
    assert.equal(playlist.exitCode, 0, playlist.stderr);
    assert.equal(playlist.stdout, "0.200000\n");
    assert.equal(playlist.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/a.wav"), bytes);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
