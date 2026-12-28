import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import dejavuSans from "@poe-code/document-fonts/latin/DejaVuSans";
import { decodeFont } from "@poe-code/document-fonts/decode";

async function render(fs: ReturnType<typeof createMemoryFuseFileSystem>, basetime = "") {
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", "128x96", "-framerate", "1", "-i", "/in",
      "-vf", `drawtext=fontfile=/DejaVuSans.ttf:text=I:fontsize=20:fontcolor=white:x=8:y=8${basetime}`,
      "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stderr };
}

// Recorded @ffmpeg/core 0.12.10 rejects basetime=invalid before rendering.
// These controls cover numeric admission, not epoch/strftime expansion.
test("bundled drawtext rejects invalid basetime and preserves existing output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = new Uint8Array(128 * 96 * 3);
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/DejaVuSans.ttf", decodeFont(dejavuSans));

  const baseline = await render(fs);
  assert.equal(baseline.exitCode, 0, baseline.stderr);
  const visible = await readFuseFile(fs, "/out");
  assert.equal(visible.length, input.length);
  assert.ok(visible.some(value => value > 0), "the control must render visible text");
  for (const value of ["0", "1000000"]) {
    const result = await render(fs, `:basetime=${value}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), visible,
      "basetime must not change literal text with normal expansion");
  }

  const previous = new TextEncoder().encode("keep existing output");
  await writeFuseFile(fs, "/out", previous);
  for (const value of ["invalid", "NaN", "1e30"]) {
    const result = await render(fs, `:basetime=${value}`);
    assert.notEqual(result.exitCode, 0, result.stderr);
    assert.ok(result.stderr.includes("basetime"), result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), previous);
  }
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
});
