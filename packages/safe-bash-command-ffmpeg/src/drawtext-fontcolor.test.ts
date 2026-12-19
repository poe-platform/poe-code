import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("defaults drawtext foreground to black", async () => {
  const outputs: Buffer[] = [];
  for (const color of ["", ":fontcolor=black", ":fontcolor=white"]) {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(128 * 32 * 3, 128) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "128x32",
        "-i", "/in", "-vf", `drawtext=fontsize=12:text=A${color}`, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 128 * 32 * 3);
    outputs.push(output);
  }
  const [defaultColor, black, white] = outputs;
  assert.ok(black!.some(value => value < 128), "black glyphs darken the gray frame");
  assert.ok(white!.some(value => value > 128), "white glyphs lighten the gray frame");
  assert.ok(defaultColor!.equals(black!), "omitted fontcolor must match explicit black");
  assert.ok(!defaultColor!.equals(white!), "omitted fontcolor must differ from explicit white");
});
