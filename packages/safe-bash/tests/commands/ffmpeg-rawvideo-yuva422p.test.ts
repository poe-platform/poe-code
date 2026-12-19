import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { chunks, fixture, run } from "./helpers.js";

// FFmpeg n7.0.2: four 8x6 frames, each containing Y=48, U=24, V=24, A=48 bytes.
// The recorded null round trip preserves all 576 bytes, including alpha.
const input = Buffer.from(Array.from({ length: 576 }, (_, i) => (71 * i + Math.floor(i / 3) + 17) % 256));
const raw = ["-f", "rawvideo", "-pixel_format", "yuva422p", "-video_size", "8x6", "-framerate", "4"];

for (const pipe of [false, true]) {
  test(`bundled ffmpeg retains four YUVA422P frames from ${pipe ? "13-byte stdin chunks" : "a file"}`, async t => {
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", ...raw, "-i", pipe ? "pipe:0" : "/in",
      "-vf", "null", "-vsync", "0", "-pix_fmt", "yuva422p", "-f", "rawvideo", "/out"], {
      fs, commands: [createFfmpegCommand()], stdin: chunks(pipe ? input : "", 13)
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

test("bundled ffmpeg decodes full-height YUVA422P chroma and alpha independently of YUVA output", async t => {
  const fs = await fixture({ "/in": input });
  t.after(() => fs.destroy());
  const planes = [["y", 0, 48], ["u", 48, 24], ["v", 72, 24], ["a", 96, 48]] as const;
  const result = await run("ffmpeg", ["-v", "error", ...raw, "-i", "/in",
    "-filter_complex", "extractplanes=y+u+v+a[y][u][v][a]",
    ...planes.flatMap(([plane]) => ["-map", `[${plane}]`, "-vsync", "0", "-pix_fmt", "gray", "-f", "rawvideo", `/${plane}`])
  ], { fs, commands: [createFfmpegCommand()] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  for (const [plane, offset, length] of planes) {
    const output = Buffer.from(await readFuseFile(fs, `/${plane}`));
    assert.equal(output.length, 4 * length, `${plane}: four complete planes`);
    for (let frame = 0; frame < 4; frame++) {
      assert.deepEqual(output.subarray(frame * length, (frame + 1) * length),
        input.subarray(frame * 144 + offset, frame * 144 + offset + length), `${plane}: frame ${frame}`);
    }
  }
});

for (const pipe of [false, true]) {
  test(`bundled ffmpeg enforces YUVA422P ${pipe ? "stdin" : "output file"} byte limits`, async t => {
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", ...raw, "-i", pipe ? "pipe:0" : "/in",
      "-vf", "null", "-vsync", "0", "-pix_fmt", "yuva422p", "-f", "rawvideo", "/out"], {
      fs, stdin: chunks(pipe ? input : "", 13),
      commands: [createFfmpegCommand({ limits: pipe ? { maxInputBytes: 575 } : { maxFileBytes: 575 } })]
    });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(pipe ? "input limit exceeded" : "file write limit exceeded"), result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
