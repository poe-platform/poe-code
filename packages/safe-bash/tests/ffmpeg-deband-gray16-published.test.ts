import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(input: Buffer, format: string, size: string, filter: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", format, "-video_size", size,
        "-framerate", "7/3", "-i", "/in", "-vf", `${filter},showinfo`,
        "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, stdin: [], signal: AbortSignal.timeout(10000),
      stdout: { async write() { assert.fail("Unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return { output, stderr };
  } finally { await fs.destroy(); }
}

const frame = Buffer.alloc(13 * 9 * 2);
for (let y = 0; y < 9; y++) {
  for (let x = 0; x < 13; x++) {
    const sample = 257 * (50 + 3 * Math.floor(x / 2) + 2 * Math.floor(y / 2) +
      ((x + 2 * y) % 11 === 0 ? 15 : 0)) + (13 * x + 17 * y) % 193;
    frame.writeUInt16LE(sample, (y * 13 + x) * 2);
  }
}
const gray = Buffer.concat([frame, frame]);

// Independently calculated from FFmpeg n8.0.1's vf_deband.c and swscale.c.
// Full-range conversion now maps to 65535: the first output is 16769, whereas
// n7.0.2's range conversion gave 16704 for the same coupled GBR sample (16705).
for (const thresholds of ["1thr=0.06:2thr=0.03:3thr=0.09", "1thr=0.06:2thr=0.09:3thr=0.03"]) {
  test(`bundled deband couples negotiated gray16 planes with ${thresholds}`, async () => {
    const { output, stderr } = await run(gray, "gray16le", "13x9",
      `deband=range=-5:direction=-1.1:blur=0:coupling=1:${thresholds}`);
    assert.equal(output.readUInt16LE(0), 16769);
    assert.equal(createHash("sha256").update(output).digest("hex"),
      "c9168edc1d1c7ecb9430ed198adb1f3cacffed322ad7229f61085e379b67296d");
    const frames = stderr.split("\n").filter(line => line.includes("Parsed_showinfo") && line.includes("pts_time:"));
    assert.equal(frames.length, 2, stderr);
    for (const line of frames) assert.ok(line.includes("fmt:gbrp16le"), line);
    assert.ok(frames[0]!.includes("pts_time:0 "), frames[0]);
    assert.ok(frames[1]!.includes("pts_time:0.428571"), frames[1]);
  });
}

test("bundled uncoupled gray16 deband retains native precision", async () => {
  const { output, stderr } = await run(gray, "gray16le", "13x9",
    "deband=range=-5:direction=-1.1:blur=0:coupling=0:1thr=0.06:2thr=0.03:3thr=0.09");
  assert.equal(output.readUInt16LE(0), 14760);
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "bf8176b4eea4997be8b8c06daa854000ac8cfcd32d4df1161ca15ef92102edd4");
  assert.ok(stderr.includes("fmt:gray16le"), stderr);
});

// Recorded native FFmpeg YUV444 control; a restrictive U threshold vetoes
// replacement in all planes only when coupling is enabled.
for (const [coupling, hash] of [
  [1, "b3fc72c504a70bb5c1697443d1cf6f33fe63bbf6e104a1e4e80326e537a34d24"],
  [0, "fc83d92b3fee6a561224061f36306766e97cfc5a2dd65ba6809b39a05e357c20"]
] as const) {
  test(`bundled YUV444 deband preserves coupling=${coupling}`, async () => {
    const input = Buffer.from(Array.from({ length: 768 }, (_, i) =>
      60 + 20 * Math.floor(i / 256) + 3 * Math.floor((i % 16) / 3) + 2 * Math.floor(Math.floor((i % 256) / 16) / 4)));
    const { output } = await run(input, "yuv444p", "16x16", `deband=r=-3:d=-1:1thr=0.1:2thr=0.001:3thr=0.1:c=${coupling}`);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  });
}
