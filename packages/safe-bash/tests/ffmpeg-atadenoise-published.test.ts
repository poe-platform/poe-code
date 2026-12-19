import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const planeSize = 32 * 24;
const pulse = Buffer.concat(Array.from({ length: 11 }, (_, frame) =>
  Buffer.concat([80, 120, 140].map(value => Buffer.alloc(planeSize, value + (frame === 5 ? 3 : 0))))));

async function render(input: Buffer, filter: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let diagnostic = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "32x24", "-framerate", "25", "-i", "/in", "-vf", filter,
        "-vsync", "0", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, `${filter}: ${diagnostic}`);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}

test("bundled atadenoise filters selected YUV444P planes without changing other samples", async () => {
  // Recorded FFmpeg output: the three-level pulse at frame 5 disappears on selected planes.
  for (const mask of [0, 1, 2, 4, 7]) {
    const expected = Buffer.from(pulse);
    for (const [plane, value] of [80, 120, 140].entries()) {
      if (mask & (1 << plane)) expected.fill(value, (5 * 3 + plane) * planeSize, (5 * 3 + plane + 1) * planeSize);
    }
    assert.deepEqual(await render(pulse, mask === 7 ? "atadenoise" : `atadenoise=p=${mask}`), expected);
  }
});

test("bundled atadenoise applies each plane's A and B thresholds with both temporal algorithms", async () => {
  for (const plane of [0, 1, 2]) {
    for (const [algorithm, size] of [["p", 5], ["s", 7]] as const) {
      const filter = `atadenoise=p=${1 << plane}:a=${algorithm}:s=${size}`;
      const filtered = await render(pulse, filter);
      assert.equal(filtered.length, pulse.length);
      assert.notDeepEqual(filtered, pulse);
      for (let frame = 0; frame < 11; frame++) {
        for (let other = 0; other < 3; other++) {
          if (other === plane) continue;
          const start = (frame * 3 + other) * planeSize;
          assert.deepEqual(filtered.subarray(start, start + planeSize), pulse.subarray(start, start + planeSize));
        }
      }
      for (const threshold of ["a", "b"]) {
        // A threshold below one sample prevents the pulse from entering the average.
        assert.deepEqual(await render(pulse, `${filter}:${plane}${threshold}=0.005`), pulse);
      }
    }
  }
});

test("bundled atadenoise retains all six patterned YUV444P frames", async () => {
  // Compact reproduction of the recorded 32x24 rawvideo fixture, unchanged by the reference filter.
  const input = Buffer.from(Array.from({ length: 6 * 3 * planeSize }, (_, index) => {
    const sample = index % planeSize;
    return (Math.floor(index / (3 * planeSize)) * 67 + Math.floor(index / planeSize) % 3 * 71
      + sample % 32 * 13 + Math.floor(sample / 32) * 169) % 256;
  }));
  assert.deepEqual(await render(input, "atadenoise"), input);
});

test("bundled ffmpeg drains a retained YUV444 frame with atadenoise p=0", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array([80, 80, 80, 80, 128, 128, 128, 128, 128, 128, 128, 128]);
  try {
    await writeFuseFile(fs, "/in.raw", input);
    let diagnostic = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "2x2", "-framerate", "4", "-i", "/in.raw", "-vf", "atadenoise=s=5:p=0,showinfo",
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out.raw"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/out.raw"), input);
    assert.deepEqual(await readFuseFile(fs, "/in.raw"), input);
    const frames = diagnostic.split("\n").filter(line => line.includes("pts_time:"));
    assert.equal(frames.length, 1);
    assert.equal(Number(frames[0]!.split("pts:")[1]!.trim().split(" ")[0]), 0);
  } finally {
    await fs.destroy();
  }
});
