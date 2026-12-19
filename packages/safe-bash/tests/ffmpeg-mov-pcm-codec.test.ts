import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 behavior: pcm_s64be has no MOV codec tag;
// pcm_s16le succeeds with a sowt entry and unchanged PCM samples.
test("bundled FFmpeg rejects unsupported MOV PCM without replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = Buffer.alloc(1025 * 2);
  for (let i = 0; i < 1025; i++) input.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
  const original = Buffer.from("KEEP");
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out.mov", original);
    const command = "ffmpeg -v error -y -f s16le -ar 48000 -ac 1 -i /in";
    const rejected = await shell.exec(command + " -c:a pcm_s64be -f mov /out.mov");
    assert.notEqual(rejected.exitCode, 0);
    assert.ok(rejected.stderr.includes("Could not find tag for codec pcm_s64be"), rejected.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.mov")), original);
    const accepted = await shell.exec(command + " -c:a pcm_s16le -f mov /out.mov");
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out.mov"));
    const entry = output.indexOf("stsd") + 16;
    assert.equal(output.toString("ascii", entry, entry + 4), "sowt");
    const mdat = output.indexOf("mdat");
    assert.ok(mdat > 0);
    assert.deepEqual(output.subarray(mdat + 4, mdat - 4 + output.readUInt32BE(mdat - 4)), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
