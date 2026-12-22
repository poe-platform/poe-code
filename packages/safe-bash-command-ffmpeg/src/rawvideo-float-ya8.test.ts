import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/rawvideo-float-ya8.json" with { type: "json" };

async function run(reference: typeof references[number], filter = "null", maxOutputBytes?: number) {
  const input = inflateSync(Buffer.from(reference.input, "base64"));
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", reference.format,
      "-video_size", reference.size, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "ya8", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 luma, identical with scalar, single-thread and 16-thread conversion.
// Compare every luma byte in both frames; float alpha conversion is independent.
for (const reference of references) {
  it(`preserves source precision for ${reference.name}`, async () => {
    const expected = inflateSync(Buffer.from(reference.output, "base64"));
    const result = await run(reference);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.length, expected.length);
    for (let offset = 0; offset < expected.length; offset += 2) {
      assert.equal(result.output[offset], expected[offset], `luma byte ${offset}`);
    }
  });
}

it("keeps float luma after repeated YA8 format conversion", async () => {
  const reference = references[0]!;
  const expected = inflateSync(Buffer.from(reference.output, "base64"));
  const result = await run(reference, "format=ya8,format=ya8");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, expected);
});

it("checks complete float-to-YA8 output before replacing the destination", async () => {
  const result = await run(references[0]!, "null", 255);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.output.toString(), "KEEP");
});
