import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg applies a virtual audio preset without resampling", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.alloc(128 * 4);
  for (let i = 0; i < 256; i++) input.writeInt16LE(i - 128, i * 2);
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/tiny.ffpreset", new TextEncoder().encode("acodec=pcm_s16le\nar=16000\n"));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-apre", "tiny", "-f", "wav", "/out"],
    fs, cwd: "/", env: { FFMPEG_DATADIR: "/" }, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const wav = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(wav.readUInt32LE(wav.indexOf("fmt ") + 12), 16000);
  assert.equal(wav.readUInt32LE(wav.indexOf("data") + 4), input.length);
  assert.deepEqual(wav.subarray(wav.indexOf("data") + 8), input);
});
