import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output: three frames, each with independent Y/U/V hashes.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/smartblur-chroma.json", import.meta.url), "utf8")) as {
  size: string; input: string;
  cases: { filter: string; planes: { sha256: string; changed: number }[] }[];
}[];

async function run(size: string, input: Buffer, filter: string) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", size,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
      "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { result, stderr, output: volume.existsSync("/out") ? volume.readFileSync("/out") as Buffer : undefined };
}

for (const fixture of fixtures) {
  const input = Buffer.from(fixture.input, "hex");
  const [width, height] = fixture.size.split("x").map(Number);
  const planeSize = width! * height!;
  for (const reference of fixture.cases) {
    it(`matches all three native planes and frames: ${fixture.size} ${reference.filter}`, async () => {
      const { result, stderr, output } = await run(fixture.size, input, reference.filter);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(output!.length, input.length);
      for (const [index, expected] of reference.planes.entries()) {
        const offset = index * planeSize;
        const plane = output!.subarray(offset, offset + planeSize);
        const original = input.subarray(offset, offset + planeSize);
        assert.equal(createHash("sha256").update(plane).digest("hex"), expected.sha256, `plane ${index}`);
        assert.equal(plane.reduce((count, byte, i) => count + Number(byte !== original[i]), 0), expected.changed);
        if (index % 3 === 0) assert.deepEqual(plane, original, "disabled luma stays byte-exact");
      }
    });
  }
  it(`preserves the YUV control and disabled filter: ${fixture.size}`, async () => {
    for (const filter of ["null", "smartblur=1:0:0:1.5:1:12:enable=0"]) {
      const { result, stderr, output } = await run(fixture.size, input, filter);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(output, input);
    }
  });
}
