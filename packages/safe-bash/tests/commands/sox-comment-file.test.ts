import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav, parseAudio } from "../../src/audio-ast.js";

test("bundled SoX reads virtual comment files for WAV output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)] };
    await writeFuseFile(fs, "/in.wav", encodeWav(pcm, { bitsPerSample: 16, tags: { comment: "old" } }));
    await writeFuseFile(fs, "/comment.txt", new TextEncoder().encode("hello\n"));
    const result = await shell.exec("sox in.wav --comment-file comment.txt out.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(output), pcm);
    assert.equal(parseAudio(output).streams[0]!.bitsPerSample, 16);
    assert.equal(parseAudio(output).tags.comment, undefined);
    const missing = await shell.exec("sox in.wav --comment-file missing.txt absent.wav");
    assert.equal(missing.exitCode, 1);
    assert.ok(missing.stderr.includes("Cannot open comment file"));
    await assert.rejects(readFuseFile(fs, "/absent.wav"), { code: "ENOENT" });
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
