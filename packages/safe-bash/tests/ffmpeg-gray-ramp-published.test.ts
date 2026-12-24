import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: full-range gray 0..255 converted to limited-range YUV444P.
// The recorded luma at input 39 is 49; rounding 16 + gray * 219 / 255 gives 50.
const luma = Buffer.from([
  "1011121313141516171819191a1b1c1d1e",
  "1f1f20212223242525262728292a2b2b2c",
  "2d2e2f3031313233343536373838393a3b",
  "3c3d3e3e3f40414243444445464748494a",
  "4a4b4c4d4e4f5050515253545556565758",
  "595a5b5c5c5d5e5f606162626364656667",
  "6868696a6b6c6d6e6e6f70717273747475",
  "767778797a7a7b7c7d7e7f808181828384",
  "8586878788898a8b8c8d8d8e8f90919293",
  "93949596979899999a9b9c9d9e9f9fa0a1",
  "a2a3a4a5a5a6a7a8a9aaababacadaeafb0",
  "b1b1b2b3b4b5b6b7b7b8b9babbbcbdbdbe",
  "bfc0c1c2c3c3c4c5c6c7c8c9cacacbcccd",
  "cecfd0d0d1d2d3d4d5d6d6d7d8d9dadb",
  "dcdcdddedfe0e1e2e2e3e4e5e6e7e8e8e9",
  "eaeb"
].join(""), "hex");

for (const [inputFormat, filter, outputFormat] of [
  ["gray", "null", "yuv444p"],
  ["yuv444p", "extractplanes=y", "yuv444p"],
  ["yuv444p", "extractplanes=u", "yuv444p"],
  ["yuv444p", "extractplanes=y", "gray"],
  ["yuv444p", "extractplanes=u", "gray"]
] as const) {
  test(`bundled ${inputFormat} ${filter} preserves ramp conversion to ${outputFormat}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    // Distinct frames catch reordering; unrelated YUV planes catch wrong extraction.
    const ramps: Uint8Array[] = [Buffer.from(Array.from({ length: 256 }, (_, i) => i))];
    ramps.push(Buffer.from(ramps[0]!).reverse(), ramps[0]!.map(value => (value + 73) % 256));
    const input = Buffer.concat(ramps.map(ramp => inputFormat === "gray" ? ramp
      : filter === "extractplanes=y" ? Buffer.concat([ramp, Buffer.alloc(256, 91), Buffer.alloc(256, 173)])
        : Buffer.concat([Buffer.alloc(256, 67), ramp, Buffer.alloc(256, 211)])));
    const expected = Buffer.concat(ramps.map(ramp => outputFormat === "gray" ? ramp
      : Buffer.concat([ramp.map(value => luma[value]!), Buffer.alloc(512, 128)])));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", inputFormat,
        "-video_size", "16x16", "-i", "/in", "-vf", filter, "-pix_fmt", outputFormat, "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
