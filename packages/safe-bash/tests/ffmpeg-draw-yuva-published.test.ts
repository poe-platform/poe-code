import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Deterministic 16x12 planes used by the independent @ffmpeg/core 0.12.10 recordings.
const frameSizes = { gray: 192, yuv420p: 288, yuv444p: 576, yuva420p: 480, yuva444p: 768 };
function inputFrame(format: keyof typeof frameSizes) {
  return Buffer.from(Array.from({ length: frameSizes[format] }, (_, i) =>
    (37 * i + Math.floor(i / 9) + 47 * Math.floor(i / 192)) % 256));
}

async function render(format: keyof typeof frameSizes, filter: string, frames = 1) {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.concat(Array.from({ length: frames }, () => inputFrame(format)));
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", "16x12",
        "-framerate", "4", "-i", "/in", "-vf", filter, "-vsync", "0", "-pix_fmt", format,
        "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    return output;
  } finally { await fs.destroy(); }
}

// SHA-256 of complete recorded YUVA444P output, including untouched alpha.
const recordings = [
  ["drawbox", "red@0.5", "5af90d50174d2b612b8db23f85f76ff58e7d6b5946219df751a88af37512e33b"],
  ["drawbox", "invert", "795994e174eb16fa5ceb102d08cf4e4f91cf50d4017ee6484a7fd98ac79a1aa8"],
  ["drawbox", "red@0.5:replace=1", "1b6d7e4c22ba614d08e2fbe5fae3b7e01e45462ed1cf6bad7771573ec10ad697"],
  ["drawgrid", "red@0.5", "3ee1c97e629b000fd262041bcaf096820dd5287c58a23dbb07af47d3418f1545"],
  ["drawgrid", "invert", "87305eaab28892466c64f64f4c515f853201cbcdec3436fda0bf703db3a085dd"],
  ["drawgrid", "red@0.5:replace=1", "ed3336f669ea3314a9aa40eb1fa4cefe04b26ffe880ccae854c9f4bdc552760c"]
] as const;

for (const filter of ["drawbox", "drawgrid"]) {
  for (const format of ["gray", "yuv420p", "yuv444p", "yuva420p", "yuva444p"] as const) {
    test(`bundled ${filter} preserves every ${format} byte for a transparent stroke`, async () => {
      const output = await render(format, `${filter}=x=1:y=2:w=7:h=6:t=1:c=red@0`);
      assert.deepEqual(output, inputFrame(format));
    });
  }

  test(`bundled ${filter} replaces transparent YUVA pixels only inside its stroke`, async () => {
    const input = inputFrame("yuva444p");
    const output = await render("yuva444p", `${filter}=x=1:y=2:w=7:h=6:t=1:c=red@0:replace=1`);
    for (let y = 0; y < 12; y++) for (let x = 0; x < 16; x++) {
      const covered = filter === "drawbox"
        ? ((y === 2 || y === 7) && x >= 1 && x <= 7) || ((x === 1 || x === 7) && y >= 2 && y <= 7)
        : x % 7 === 1 || y % 6 === 2;
      const pixel = y * 16 + x;
      for (const [plane, color] of [81, 90, 240, 0].entries()) {
        const offset = plane * 192 + pixel;
        assert.equal(output[offset], covered ? color : input[offset], `plane ${plane} at ${x},${y}`);
      }
    }
  });
}

for (const [filter, color, digest] of recordings) {
  test(`bundled ${filter} retains YUVA planes and timing for ${color}`, async () => {
    // Only the middle frame at 1/4 second is enabled; adjacent frames stay intact.
    const output = await render("yuva444p",
      `${filter}=x=1:y=2:w=7:h=6:t=1:c=${color}:enable=eq(t\\,0.25)`, 3);
    assert.deepEqual(output.subarray(0, 768), inputFrame("yuva444p"));
    assert.equal(createHash("sha256").update(output.subarray(768, 1536)).digest("hex"), digest);
    assert.deepEqual(output.subarray(1536), inputFrame("yuva444p"));
  });
}
