import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 emits two white RGB24 frames when the selected metadata is absent.
test("bundled adrawgraph converts stereo PCM to RGB24", async t => {
  const cycle = Buffer.from("0000001000200000000000f000e00000", "hex");
  const input = Uint8Array.from({ length: 4096 * 4 }, (_, i) => cycle[i % cycle.length]!);
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-filter_complex", "[0:a]adrawgraph=size=192x128:m1=lavfi.signalstats.YAVG[v]",
      "-map", "[v]", "-frames:v", "2", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = await readFuseFile(fs, "/out");
  assert.equal(output.length, 192 * 128 * 3 * 2);
  assert.equal(output.findIndex(value => value !== 255), -1, "first differing native RGB24 byte");
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
});
