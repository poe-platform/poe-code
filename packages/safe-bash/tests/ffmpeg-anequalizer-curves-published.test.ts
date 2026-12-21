import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled anequalizer exposes equalized audio and colored response video together", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.alloc(128 * 16);
  for (let i = 0; i < 128; i++) {
    input.writeDoubleLE(Math.sin(2 * Math.PI * 1000 * i / 8000) / 16, i * 16);
    input.writeDoubleLE((i % 7 - 3) / 32, i * 16 + 8);
  }
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  let reserved = 0;
  let peak = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-filter_complex", "[0:a]anequalizer=params='c0 f=1000 w=200 g=6 t=0':curves=1:size=64x32:mgain=12:fscale=lin:colors=blue|yellow[a][v]",
      "-map", "[v]", "-fps_mode", "passthrough", "-c:v", "rawvideo", "-pix_fmt", "rgba", "-f", "rawvideo", "/video",
      "-map", "[a]", "-c:a", "pcm_s16le", "-f", "s16le", "/audio"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) {
      reserved += bytes;
      peak = Math.max(peak, reserved);
      return () => { reserved -= bytes; };
    } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const video = await readFuseFile(fs, "/video");
  assert.equal(video.length, 64 * 32 * 4);
  // RGBA recorded with WASM FFmpeg 5.1.4; native 7.0.2 aborts this video graph.
  assert.equal(createHash("sha256").update(video).digest("hex"), "98a476abccf0d4890c1b8e6144e949ac83f003a15e83627db9db48d4f94c1059");
  const audio = await readFuseFile(fs, "/audio");
  assert.equal(audio.length, 128 * 4);
  // The audio-only reference agrees in native 7.0.2 and WASM 5.1.4.
  assert.equal(createHash("sha256").update(audio).digest("hex"), "52d3bb2a11ca96d98f203e11ce66dfd0e1381650850fdcdbab6d1335a5c6c676");
  assert.deepEqual(await readFuseFile(fs, "/in"), new Uint8Array(input));
  assert.ok(peak >= 512 * 1024 * 1024);
  assert.equal(reserved, 0);
});
