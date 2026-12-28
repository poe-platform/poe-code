import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import dejavuSans from "@poe-code/document-fonts/latin/DejaVuSans";
import { decodeFont } from "@poe-code/document-fonts/decode";

const width = 128;
const height = 96;
const input = new Uint8Array(width * height * 3);
const font = decodeFont(dejavuSans);

async function render(options = "") {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  let reserved = 0;
  let peak = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/DejaVuSans.ttf", font);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", `${width}x${height}`,
        "-framerate", "1", "-i", "/in", "-vf",
        `drawtext=fontfile=/DejaVuSans.ttf:text=I:fontsize=20:fontcolor=white:x=8:y=8${options}`,
        "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, stdin: toByteSource(""),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      signal: AbortSignal.timeout(10000),
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), "");
    assert.ok(peak > 0, "rendering must reserve caller memory");
    assert.equal(reserved, 0, "rendering must release caller memory");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    return output;
  } finally { await fs.destroy(); }
}

test("bundled drawtext paints the requested shadow color behind the glyph", async () => {
  const plain = await render();
  const zero = await render(":shadowx=0:shadowy=0:shadowcolor=red");
  const red = await render(":shadowx=3:shadowy=3:shadowcolor=red:shadowx=3");
  const blue = await render(":shadowx=3:shadowy=3:shadowcolor=blue");
  assert.deepEqual(zero, plain);
  let shadowPixels = 0;
  let glyphPixels = 0;
  for (let offset = 0; offset < plain.length; offset += 3) {
    assert.equal(plain[offset], plain[offset + 1]);
    assert.equal(plain[offset], plain[offset + 2]);
    assert.equal(red[offset], blue[offset + 2]);
    assert.equal(red[offset + 1], blue[offset + 1]);
    assert.equal(red[offset + 2], blue[offset]);
    if (plain[offset] === 255) {
      glyphPixels++;
      assert.deepEqual(red.subarray(offset, offset + 3), plain.subarray(offset, offset + 3));
    }
    if (red[offset]! > red[offset + 1]!) shadowPixels++;
  }
  assert.ok(glyphPixels > 0, "opaque foreground glyph must remain white");
  assert.ok(shadowPixels > 0, "red shadow must extend beyond the glyph");
  assert.deepEqual(red.subarray(-3), Buffer.alloc(3), "distant pixels must remain black");
});

test("bundled drawtext applies each signed shadow offset to the glyph mask", async () => {
  for (const [x, y] of [[3, 0], [0, 3], [-3, -3], [-10, -10]]) {
    const shadow = await render(`:fontcolor=white@0:shadowcolor=red:shadowx=${x}:shadowy=${y}`);
    const shifted = await render(`:fontcolor=red:x=${8 + x!}:y=${8 + y!}`);
    assert.ok(shadow.some(value => value > 0));
    assert.deepEqual(shadow, shifted, `shadow offset ${x},${y} must match shifted text, including clipping`);
  }
});

test("bundled drawtext multiplies shadow color opacity by alpha", async () => {
  const options = ":fontcolor=white@0:shadowx=3:shadowy=3";
  const opaque = await render(`${options}:shadowcolor=red`);
  const half = await render(`${options}:shadowcolor=red@0.5`);
  const faded = await render(`${options}:shadowcolor=red:alpha=0.5`);
  // FFmpeg scales filter alpha by 256 and color alpha by 255 before truncation.
  assert.ok(faded.every((value, index) => Math.abs(value - half[index]!) <= 1));
  assert.deepEqual(await render(`${options}:shadowcolor=red:alpha=0`), Buffer.from(input));
  assert.deepEqual(await render(`${options}:shadowcolor=red@0`), Buffer.from(input));
  assert.ok(half.some(value => value > 0));
  assert.ok(half.every((value, index) => value <= opaque[index]!));
  assert.notDeepEqual(half, opaque);
});
