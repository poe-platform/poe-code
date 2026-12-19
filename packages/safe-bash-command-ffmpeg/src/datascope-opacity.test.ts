import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(opacity: string) {
  const input = Uint8Array.from({ length: 8 * 6 * 4 }, (_, i) =>
    (29 * i + 17 * Math.floor(i / 5)) % 256);
  const volume = Volume.fromJSON({ "/in": Buffer.from(input), "/out": "keep" });
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba",
      "-video_size", "8x6", "-framerate", "4", "-i", "/in", "-vf",
      `datascope=size=192x128${opacity}`, "-frames:v", "1", "-pix_fmt", "rgba",
      "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { errors.push(bytes); } }
  }, volume);
  return { result, output: volume.readFileSync("/out") as Buffer,
    stderr: Buffer.concat(errors).toString() };
}

// FFmpeg 5.1.4 WASM recorded alpha 191 by default and 63 at opacity=0.25.
// n7.0.2 vf_datascope.c retains the same default and float-to-byte conversion.
it("datascope preserves recorded background opacity without changing RGB readouts", async () => {
  let readouts: Uint8Array | undefined;
  for (const [option, alpha] of [
    ["", 191], [":opacity=0.25", 63], [":opacity=0.75", 191],
    [":opacity=0", 0], [":opacity=0.5", 127], [":opacity=1", 255]
  ] as const) {
    const { result, output, stderr } = await render(option);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, 192 * 128 * 4);
    assert.deepEqual(new Set(output.filter((_, i) => i % 4 === 3)), new Set([alpha]), option);
    const rgb = output.filter((_, i) => i % 4 !== 3);
    if (readouts) assert.deepEqual(rgb, readouts, option);
    else readouts = rgb;
    assert.ok(rgb.includes(255), "hexadecimal glyphs remain visible");
    assert.deepEqual(output.subarray(0, 4), Buffer.from([0, 0, 0, alpha]));
  }
});

for (const opacity of ["-0.1", "1.1", "NaN", "Infinity", "invalid", ""]) {
  it(`datascope rejects invalid opacity ${JSON.stringify(opacity)} without overwriting output`, async () => {
    const { result, output, stderr } = await render(`:opacity=${opacity}`);
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("datascope: invalid opacity"), stderr);
    assert.equal(output.toString(), "keep");
  });
}
