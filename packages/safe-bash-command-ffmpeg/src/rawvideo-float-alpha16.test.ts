import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { parseRawVideo, serializeRawVideo } from "./rawvideo.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/float-alpha16.json" with { type: "json" };

async function run(fixture: typeof fixtures[number], format = "rgba64le", maxOutputBytes?: number) {
  const input = inflateSync(Buffer.from(fixture.input, "base64"));
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gbrapf32le",
      "-video_size", fixture.size, "-framerate", "4", "-i", "/in", "-vf", "null",
      "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 alpha components: two frames of low, high, and ramp
// coverage at 8x8 and 16x16. RGB conversion differences are independent.
for (const fixture of fixtures) {
  it(`quantizes retained float alpha directly: ${fixture.name}`, async () => {
    const expected = inflateSync(Buffer.from(fixture.alpha, "base64"));
    const result = await run(fixture, "rgba64le", expected.length * 4);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.length, expected.length * 4);
    for (let offset = 0; offset < expected.length; offset += 2) {
      assert.equal(result.output.readUInt16LE(offset * 4 + 6), expected.readUInt16LE(offset), `alpha sample ${offset / 2}`);
    }
  });
}

it("quantizes retained float alpha for big-endian RGBA64 output", async () => {
  const fixture = fixtures[2]!;
  const expected = inflateSync(Buffer.from(fixture.alpha, "base64"));
  const result = await run(fixture, "rgba64be");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.length, expected.length * 4);
  for (let offset = 0; offset < expected.length; offset += 2) {
    assert.equal(result.output.readUInt16BE(offset * 4 + 6), expected.readUInt16LE(offset));
  }
});

it("rejects cumulative float-alpha output before replacing the destination", async () => {
  const result = await run(fixtures[0]!, "rgba64le", 1023);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.output.toString(), "KEEP");
});

it("clips float alpha and rounds halfway values to the nearest even word", async () => {
  const samples = [-0.25, 0, 0.5 / 65535, 1.5 / 65535, 2.5 / 65535, 0.5, 1, 1.25];
  const input = Buffer.alloc(samples.length * 16);
  samples.forEach((value, index) => input.writeFloatLE(value, (samples.length * 3 + index) * 4));
  const budget = new MediaBudgetTracker();
  const track = parseRawVideo(input, "8x1", "gbrapf32le", 4, budget).tracks[0]!;
  const output = Buffer.from(await serializeRawVideo(track, undefined, "rgba64le", budget));
  assert.deepEqual(samples.map((_, index) => output.readUInt16LE(index * 8 + 6)),
    [0, 0, 0, 2, 2, 32768, 65535, 65535]);
});

it("checks CPU while quantizing retained float alpha", async () => {
  const budget = new MediaBudgetTracker();
  const track = parseRawVideo(new Uint8Array(65 * 65 * 16), "65x65", "gbrapf32le", 4, budget).tracks[0]!;
  let checks = 0;
  budget.checkCpu = () => {
    if (++checks === 3) throw new Error("CPU limit");
  };
  await assert.rejects(serializeRawVideo(track, undefined, "rgba64le", budget), /CPU limit/);
});
