import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(text: string, startNumber = "") {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(2 * 128 * 32 * 3, 128) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "128x32",
      "-i", "/in", "-vf", `drawtext=fontsize=12:text=${text}${startNumber}`,
      "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}

for (const start of [undefined, 7]) {
  it(`expands drawtext frame numbers with ${start === undefined ? "default start" : "start_number=7"}`, async () => {
    const literals: Buffer[] = [];
    for (const number of [start ?? 0, (start ?? 0) + 1]) {
      const { result, stderr, volume } = await render(String(number));
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      assert.equal(output.length, 2 * 128 * 32 * 3);
      literals.push(output.subarray(0, 128 * 32 * 3));
    }
    assert.ok(!literals[0]!.equals(literals[1]!), "successive digits must render differently");
    for (const alias of ["n", "frame_num"]) {
      const { result, stderr, volume } = await render(`%{${alias}}`, start === undefined ? "" : `:start_number=${start}`);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      assert.equal(output.length, 2 * 128 * 32 * 3);
      for (let frame = 0; frame < 2; frame++) {
        assert.ok(output.subarray(frame * 128 * 32 * 3, (frame + 1) * 128 * 32 * 3).equals(literals[frame]!),
          `${alias} frame ${frame} must match literal ${(start ?? 0) + frame}`);
      }
    }
  });
}

for (const value of ["-1", "2147483648", "NaN"]) {
  it(`rejects drawtext start_number=${value}`, async () => {
    const { result, stderr, volume } = await render("%{n}", `:start_number=${value}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("start_number"), stderr);
    assert.ok(!volume.existsSync("/out"));
  });
}
