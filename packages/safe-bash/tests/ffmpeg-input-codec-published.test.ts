import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg keeps bare input decoders separate from output encoders", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ffmpegCommands());
  const input = new Uint8Array(Float32Array.from([0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 0]).buffer);
  const sentinel = new TextEncoder().encode("existing output");
  try {
    await writeFuseFile(fs, "/in.raw", input);
    await writeFuseFile(fs, "/out.raw", sentinel);
    for (const [option, decoder] of [["-c", "copy"], ["-codec", "audit_unknown_decoder"]]) {
      const result = await shell.exec(`ffmpeg -y ${option} ${decoder} -f f32le -ar 8000 -ac 1 -i /in.raw -f s16le /out.raw`);
      assert.notEqual(result.exitCode, 0, result.stderr);
      assert.ok(result.stderr.includes(`Unknown decoder '${decoder}'`), result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), sentinel);
    }
    const result = await shell.exec("ffmpeg -y -codec pcm_f32le -f f32le -ar 8000 -ac 1 -i /in.raw -f s16le /out.raw");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")),
      Buffer.from("0000002000e0004000c0006000a00000", "hex"));
    assert.deepEqual(await readFuseFile(fs, "/in.raw"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
