import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/dedot-rainbows.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 planes: first row, alternating interior rows, last row.
function expand(planes: number[][], size: string): Buffer {
  const height = Number(size.split("x")[1]);
  return Buffer.from(planes.map(([first, odd, even, last]) =>
    reference.rows[first!] + Array.from({ length: height - 2 }, (_, i) =>
      reference.rows[(i % 2 ? even : odd)!]).join("") + reference.rows[last!]).join(""), "hex");
}

async function run(size: string, filter: string) {
  const input = expand(reference.inputs[size as keyof typeof reference.inputs], size);
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { input, output: volume.readFileSync("/out") as Buffer };
}

for (const { size, filter, planes, changed } of reference.cases) {
  it(`matches recorded ${filter} at ${size}`, async () => {
    const { input, output } = await run(size, filter);
    assert.deepEqual(output, expand(planes, size));
    assert.equal(output.filter((value, index) => value !== input[index]).length, changed);
    if (filter.startsWith("dedot=m=rainbows")) {
      const area = Number(size.split("x")[0]) ** 2;
      for (let offset = 0; offset < input.length; offset += area * 3) {
        assert.deepEqual(output.subarray(offset, offset + area), input.subarray(offset, offset + area));
      }
    }
  });
}

for (const size of Object.keys(reference.inputs)) {
  for (const filter of ["null", "dedot=m=0"]) {
    it(`preserves every plane with ${filter} at ${size}`, async () => {
      const { input, output } = await run(size, filter);
      assert.deepEqual(output, input);
    });
  }
}

for (const filter of ["dedot", "dedot=3:0.079:0.079:0.058:0.019"]) {
  it(`accepts default and positional options with ${filter}`, async () => {
    const { output } = await run("32x32", filter);
    const expected = reference.cases.find(entry => entry.size === "32x32" && entry.filter === "dedot=m=dotcrawl+rainbows")!;
    assert.deepEqual(output, expand(expected.planes, expected.size));
  });
}
