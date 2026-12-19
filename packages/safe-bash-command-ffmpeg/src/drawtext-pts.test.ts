import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("expands drawtext pts with six fractional digits at zero and nonzero timestamps", async () => {
  async function render(text: string) {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(3 * 128 * 32 * 3, 128) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "128x32",
        "-framerate", "3", "-i", "/in", "-vf", `drawtext=fontsize=12:text=${text}`,
        "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 3 * 128 * 32 * 3);
    return output;
  }

  const expanded = await render("%{pts}");
  for (const [frame, [expected, previous]] of ([
    ["0.000000", "0.00"], ["0.333333", "0.33"], ["0.666667", "0.67"]
  ] as const).entries()) {
    const literal = (await render(expected)).subarray(0, 128 * 32 * 3);
    const shortened = (await render(previous)).subarray(0, 128 * 32 * 3);
    const actual = expanded.subarray(frame * 128 * 32 * 3, (frame + 1) * 128 * 32 * 3);
    assert.ok(literal.some(value => value < 128), "glyphs darken the gray frame");
    assert.ok(actual.equals(literal), `frame ${frame} must match literal ${expected}`);
    assert.ok(!actual.equals(shortened), `frame ${frame} must differ from literal ${previous}`);
  }
});
