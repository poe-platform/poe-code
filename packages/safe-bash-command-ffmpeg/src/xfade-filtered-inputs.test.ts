import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const [name, firstHeight, secondHeight, graph, levels, error] of [
  ["direct inputs", 3, 3, "[0:v][1:v]", [40, 120, 200, 200]],
  ["cropped named inputs", 4, 4, "[0:v]crop=4:3:0:0[a];[1:v]crop=4:3:0:0[b];[a][b]", [40, 120, 200, 200]],
  ["split pads from one input", 4, 0, "[0:v]crop=4:3:0:0,split[a][b];[a][b]", [40, 40, 40, 40]],
  ["reversed named inputs", 4, 4, "[0:v]crop=4:3:0:0[a];[1:v]crop=4:3:0:0[b];[b][a]", [200, 120, 40, 40]],
  ["geometry matched by filtering", 4, 5, "[0:v]crop=4:3:0:0[a];[1:v]crop=4:3:0:0[b];[a][b]", [40, 120, 200, 200]],
  ["timebase matched by filtering", 3, 3, "[0:v]settb=1/4[a];[1:v]settb=1/4[b];[a][b]", [40, 120, 200, 200]],
  ["mismatched filtered geometry", 4, 4, "[0:v]crop=4:3:0:0[a];[a][1:v]", [], "size"],
  ["mismatched filtered timebase", 3, 3, "[0:v]settb=1/4[a];[a][1:v]", [], "timebase"],
] as const) {
  it(`xfade resolves ${name} before validation`, async () => {
    const volume = Volume.fromJSON({
      "/in": Buffer.alloc(4 * firstHeight * 3 * 4, 40),
      "/in2": Buffer.alloc(4 * secondHeight * 3 * 4, 200),
      "/out": "existing output"
    });
    const options = ["-f", "rawvideo", "-pixel_format", "gbrp", "-framerate", "2"];
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-v", "error", ...options, "-video_size", `4x${firstHeight}`, "-i", "/in",
        ...(secondHeight ? [...options, "-video_size", `4x${secondHeight}`, "-i", "/in2"] : []),
        "-filter_complex", `${graph}xfade=duration=1:offset=0:transition=fade[out]`,
        "-map", "[out]", "-frames:v", "4", "-fps_mode", "passthrough", "-pix_fmt", "gbrp", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (error) {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes("xfade") && stderr.includes(error), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "existing output");
    } else {
      assert.equal(result.exitCode, 0, stderr);
      // FFmpeg 5.1.4 recorded fade levels; compare all 144 output bytes.
      assert.deepEqual(volume.readFileSync("/out"), Buffer.concat(levels.map(level => Buffer.alloc(4 * 3 * 3, level))));
    }
  });
}
