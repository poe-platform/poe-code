import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/amplify-yuv.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: each plane repeats its recorded byte pattern.
function expand(record: { planes: string[]; sha256: string }, width: number) {
  const bytes = Buffer.concat(record.planes.map(hex => Buffer.alloc(width * width).fill(Buffer.from(hex, "hex"))));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), record.sha256);
  return bytes;
}

const controls = Object.entries(fixtures.inputs).map(([width, record]) => ({
  ...record, width: Number(width), filter: "[0:v]null[v]"
}));
for (const record of [...fixtures.cases, ...controls]) {
  it(`matches recorded ${record.width}x${record.width} YUV ${record.filter}`, async () => {
    const input = expand(fixtures.inputs[String(record.width) as keyof typeof fixtures.inputs], record.width);
    const volume = Volume.fromJSON({ "/0": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", `${record.width}x${record.width}`, "-framerate", "4", "-i", "/0",
        "-filter_complex", record.filter, "-map", "[v]", "-fps_mode", "passthrough",
        "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), expand(record, record.width));
    assert.deepEqual(volume.readFileSync("/0"), input);
  });
}
