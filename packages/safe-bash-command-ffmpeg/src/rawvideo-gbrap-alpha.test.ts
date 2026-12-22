import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/gbrap8-alpha.json" with { type: "json" };

async function run(fixture: typeof fixtures[number], format = "rgba64le", maxOutputBytes?: number) {
  const input = inflateSync(Buffer.from(fixture.input, "base64"));
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gbrap",
      "-video_size", fixture.size, "-framerate", "4", "-i", "/in", "-vf", "null",
      "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 alpha components: two frames, opaque and ramp inputs,
// at 8x8 and 16x16. RGB differences are independent of alpha widening.
for (const fixture of fixtures) {
  it(`matches recorded GBRAP8 alpha: ${fixture.name}`, async () => {
    const expected = inflateSync(Buffer.from(fixture.alpha, "base64"));
    const result = await run(fixture);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.length, expected.length * 4);
    for (let offset = 0; offset < expected.length; offset += 2) {
      assert.equal(result.output.readUInt16LE(offset * 4 + 6), expected.readUInt16LE(offset), `alpha sample ${offset / 2}`);
    }
  });
}

it("widens GBRAP8 alpha with big-endian RGBA64 output", async () => {
  const fixture = fixtures[1]!;
  const expected = inflateSync(Buffer.from(fixture.alpha, "base64"));
  const result = await run(fixture, "rgba64be");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.length, expected.length * 4);
  for (let offset = 0; offset < expected.length; offset += 2) {
    assert.equal(result.output.readUInt16BE(offset * 4 + 6), expected.readUInt16LE(offset));
  }
});

it("rejects oversized GBRAP8 conversion before replacing output", async () => {
  const result = await run(fixtures[0]!, "rgba64le", 1023);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.output.toString(), "KEEP");
});
