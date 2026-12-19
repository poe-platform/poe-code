import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const frameBytes = 32 * 32 * 3;
const input = Uint8Array.from({ length: frameBytes * 6 }, (_, i) =>
  (i * 73 + Math.floor(i / 32) * 41 + Math.floor(i / frameBytes) * 19) % 256);

async function render(filter: string, rate = "4", format = "rawvideo") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let diagnostic = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "32x32", "-framerate", rate, "-i", "/in", "-vf", filter,
        "-vsync", "0", "-pix_fmt", "yuv444p", "-f", format, "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, `${filter}: ${diagnostic}`);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    return await readFuseFile(fs, "/out");
  } finally {
    await fs.destroy();
  }
}

// SHA-256 receipts recorded with independent FFmpeg 5.1.4 WASM (@ffmpeg/core 0.12.10).
// The pattern exercises field boundaries, all three planes, and complex-filter clipping.
const unfiltered = "8709ec481e454449573f8d2db800c749b5663cf9fef49f37d2eefe5204ab4390";
const linear = "c54a80e551ae44a368dae95f6e16a72ec9c5c49e4caadce053d7c555f3db58d7";
const complex = "9f5aa45c959d4df52b9cb13aec8d3807b6e11154a93d73841e87cdaf5c88ee71";

test("bundled tinterlace accepts flags and applies the selected vertical filter", async () => {
  for (const [suffix, hash] of [
    ["", unfiltered], [":flags=0", unfiltered], [":flags=exact_tb", unfiltered],
    [":flags=bypass_il", unfiltered], [":flags=vlpf", linear], [":flags=cvlpf", complex],
    [":flags=low_pass_filter", linear], [":flags=complex_filter", complex],
    [":flags=vlpf+cvlpf", complex], [":flags=cvlpf+vlpf-cvlpf", linear], [":5", linear]
  ] as const) {
    const output = await render(`tinterlace=interleave_top${suffix}`);
    assert.equal(output.length, 3 * frameBytes, suffix);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash, suffix);
  }
});

test("bundled tinterlace bypass preserves interlaced frames and their field order", async () => {
  for (const field of ["tff", "bff"]) {
    const output = await render(`setfield=${field},tinterlace=interleave_top:flags=bypass_il+vlpf`);
    // The filter buffers a next frame and does not flush the last one at EOF.
    assert.deepEqual(output, input.subarray(0, 5 * frameBytes));
    const selected = await render(`setfield=${field},tinterlace=interleave_top:flags=bypass_il,select=eq(interlace_type\\,${field === "tff" ? "TOPFIRST" : "BOTTOMFIRST"})`);
    assert.deepEqual(selected, output);
    const woven = await render(`setfield=${field},tinterlace=interleave_top`);
    assert.equal(createHash("sha256").update(woven).digest("hex"), unfiltered);
  }
});

test("bundled tinterlace exact_tb retains timestamps between standard frame ticks", async () => {
  const prefix = "settb=1/50,setpts=PTS+1,tinterlace=interleave_top";
  const select = ",select=eq(t\\,0.02)";
  assert.equal((await render(`${prefix}:flags=0${select}`, "50")).length, 0);
  assert.equal((await render(`${prefix}:flags=exact_tb${select}`, "50")).length, frameBytes);

  for (const [flags, expectedPts] of [
    ["bypass_il", [0, 0, 1, 1, 2]], ["bypass_il+exact_tb", [0, 0, 1, 1, 1]]
  ] as const) {
    const output = await render(`setfield=tff,tinterlace=4:flags=${flags}`, "50", "framehash");
    const frames = new TextDecoder().decode(output).split("\n").filter(line => line && !line.startsWith("#"));
    assert.deepEqual(frames.map(line => Number(line.split(",")[2])), expectedPts);
    assert.deepEqual(frames.map(line => line.split(",").at(-1)!.trim()),
      Array.from({ length: 5 }, (_, i) => createHash("sha256")
        .update(input.subarray(i * frameBytes, (i + 1) * frameBytes)).digest("hex")));
  }
});
