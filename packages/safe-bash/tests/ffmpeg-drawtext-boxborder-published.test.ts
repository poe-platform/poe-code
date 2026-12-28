import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import dejavuSans from "@poe-code/document-fonts/latin/DejaVuSans";
import { decodeFont } from "@poe-code/document-fonts/decode";

async function render(fs: ReturnType<typeof createMemoryFuseFileSystem>, padding: string) {
  let stderr = "";
  let reserved = 0;
  let peak = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", "128x96", "-framerate", "1", "-i", "/in",
      "-vf", `drawtext=fontfile=/DejaVuSans.ttf:text=I:fontsize=20:fontcolor=white:x=8:y=8:box=1:boxcolor=red${padding}`,
      "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) {
      reserved += bytes;
      peak = Math.max(peak, reserved);
      return () => { reserved -= bytes; };
    } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.ok(peak > 0, "rendering must reserve caller memory");
  assert.equal(reserved, 0, "rendering must release caller memory");
  const output = await readFuseFile(fs, "/out");
  assert.equal(output.length, 128 * 96 * 3);
  return output;
}

// Recorded @ffmpeg/core 0.12.10 control: padding 5 grows the nonblack
// area from 90 to 400 pixels. Compare within the current renderer so different
// font rasterizers need not produce byte-identical glyphs.
test("bundled drawtext boxborderw expands the box while preserving the glyph", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = new Uint8Array(128 * 96 * 3);
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/DejaVuSans.ttf", decodeFont(dejavuSans));
  const plain = await render(fs, "");
  assert.deepEqual(await render(fs, ":boxborderw=0"), plain);
  const padded = await render(fs, ":boxborderw=5");
  let added = 0;
  let glyph = 0;
  for (let offset = 0; offset < plain.length; offset += 3) {
    if (plain[offset + 1]! > 0) {
      glyph++;
      assert.deepEqual(padded.subarray(offset, offset + 3), plain.subarray(offset, offset + 3));
    } else if (plain[offset] === 0 && padded[offset]! > 0) {
      added++;
      assert.deepEqual([...padded.subarray(offset, offset + 3)], [255, 0, 0]);
    }
  }
  assert.ok(glyph > 0, "the control must render visible text");
  assert.ok(added > 0, "padding must enlarge the red box");
  assert.deepEqual(padded.subarray(-3), new Uint8Array(3), "distant pixels stay black");
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
});
