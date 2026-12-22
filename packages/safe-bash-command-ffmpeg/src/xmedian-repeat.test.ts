import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: four main frames, two secondary frames, repeating secondary frames after EOF.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/xmedian-repeat.json.gz", import.meta.url))).toString()) as {
  size: string; inputs: string[]; outputs: Record<string, string>;
}[];
for (const fixture of cases) for (const [graph, expected] of Object.entries(fixture.outputs)) {
  it(`matches recorded ${fixture.size} ${graph}`, async () => {
    const files = Object.fromEntries(fixture.inputs.map((hex, i) => [`/${i}`, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", ...fixture.inputs.flatMap((_, i) => ["-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", fixture.size, "-framerate", "4", "-i", `/${i}`]),
      "-filter_complex", graph, "-map", "[v]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expected);
    for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  });
}

it("enforces the output limit before writing a repeated stream", async () => {
  const fixture = cases[0]!;
  const volume = Volume.fromJSON(Object.fromEntries(fixture.inputs.map((hex, i) => [`/${i}`, Buffer.from(hex, "hex")])));
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: 12287 } }), {
    args: ["-v", "error", ...fixture.inputs.flatMap((_, i) => ["-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", fixture.size, "-framerate", "4", "-i", `/${i}`]),
    "-filter_complex", "[0:v][1:v][2:v]xmedian=eof_action=repeat[v]", "-map", "[v]", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /maxOutputBytes/);
  assert.equal(volume.existsSync("/out"), false);
});
