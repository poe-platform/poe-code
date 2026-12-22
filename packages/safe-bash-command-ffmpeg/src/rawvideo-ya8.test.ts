import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import planarAlpha from "./fixtures/rawvideo-ya8-planar-alpha.json" with { type: "json" };
import floatAlpha from "./fixtures/rawvideo-ya8-float-alpha.json" with { type: "json" };

// Native FFmpeg 7.0.2 reference bytes for two 2x2 frames.
const ya8 = Buffer.from("113a638cb5de07305982abd4fd264f78", "hex");
const rgb24 = Buffer.from("113a638cb5de07305982abd4fd264f78a1caf31c456e97c0", "hex");
const grayAlpha = Buffer.from("32ffadff28ffa3ff6bff99ff61ff8fff", "hex");

async function run(bytes: Uint8Array, format: string, outputArgs: string[], options: Parameters<typeof createFfmpegCommand>[0] = {}, size = "2x2") {
  const volume = Volume.fromJSON({ "/in.raw": Buffer.from(bytes), "/out.raw": "keep" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", format, "-s", size, "-r", "1",
      "-i", "/in.raw", ...outputArgs, "-f", "rawvideo", "/out.raw"],
    cwd: "/", env: {}, signal: new AbortController().signal,

    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out.raw") };
}

it("copies both YA8 rawvideo packets byte for byte", async () => {
  const result = await run(ya8, "ya8", ["-c:v", "copy"], { features: { videoTranscode: false }, limits: { maxFrames: 0 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, ya8);
});

it("uses two bytes per pixel when limiting YA8 stream copy to one packet", async () => {
  const result = await run(ya8, "ya8", ["-c:v", "copy", "-frames:v", "1"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, ya8.subarray(0, 8));
});

for (const copy of [false, true]) {
  it(`preserves YA8 luminance and alpha with a partial final packet (copy=${copy})`, async () => {
    const bytes = Buffer.concat([ya8, Buffer.from([90, 0])]);
    const result = await run(bytes, "ya8", ["-c:v", copy ? "copy" : "rawvideo"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, copy ? bytes : ya8);
  });
}

for (const filters of [[], ["-vf", "null"], ["-vf", "format=ya8"]]) {
  it(`serializes RGB24 as YA8 with native luminance and opaque alpha (${filters.join(" ") || "no filter"})`, async () => {
    const result = await run(rgb24, "rgb24", [...filters, "-pix_fmt", "ya8"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, grayAlpha);
  });
}

it("infers YA8 raw output from the format filter", async () => {
  const result = await run(rgb24, "rgb24", ["-vf", "format=ya8"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, grayAlpha);
});

it("keeps transparent luminance and partial alpha when explicitly encoding YA8", async () => {
  const bytes = Buffer.from([90, 0, 255, 128, 0, 255, 1, 1]);
  const result = await run(bytes, "ya8", ["-vf", "null", "-pix_fmt", "ya8"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, bytes);
});

// Recorded FFmpeg 7.0.2 output, identical in scalar and threaded modes.
// Both frames include alpha values on either side of the packed rounding boundary.
for (const fixture of planarAlpha) {
  for (const filter of ["null", "format=ya8,format=ya8"]) {
    it(`preserves planar GBRAP8 alpha in YA8 (${fixture.size}, ${filter})`, async () => {
      const input = inflateSync(Buffer.from(fixture.input, "base64"));
      const expected = inflateSync(Buffer.from(fixture.output, "base64"));
      const result = await run(input, "gbrap", ["-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "ya8", "-bitexact"], {}, fixture.size);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, expected);
    });
  }
}

// Recorded FFmpeg 7.0.2 alpha, identical with scalar, single and 16 threads.
for (const fixture of floatAlpha) {
  it(`rounds planar float alpha once in YA8 (${fixture.size})`, async () => {
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = Buffer.from(fixture.alpha, "hex");
    const result = await run(input, "gbrapf32le", ["-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", "ya8", "-bitexact"], {}, fixture.size);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.length, expected.length * 2);
    for (let pixel = 0; pixel < expected.length; pixel++) {
      assert.equal(result.output[pixel * 2 + 1], expected[pixel], `alpha byte ${pixel * 2 + 1}`);
    }
  });
}

it("retains packed RGBA8 alpha rounding when converting to YA8", async () => {
  const input = Uint8Array.from([0, 1, 127, 128, 192, 254, 255, 63].flatMap(alpha => [0, 0, 0, alpha]));
  const result = await run(input, "rgba", ["-vf", "null", "-pix_fmt", "ya8"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.from([0, 0, 0, 1, 0, 127, 0, 129, 0, 193, 0, 255, 0, 255, 0, 63]));
});

it("checks the complete YA8 output size before replacing the destination", async () => {
  const result = await run(rgb24, "rgb24", ["-pix_fmt", "ya8"], { limits: { maxOutputBytes: 15 } });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.output.toString(), "keep");
});
