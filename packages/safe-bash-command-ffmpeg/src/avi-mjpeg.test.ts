import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { parseAvi } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import fixture from "./fixtures/avi-mjpeg.json" with { type: "json" };

const input = inflateSync(Buffer.from(fixture.input, "base64"));
const expected = inflateSync(Buffer.from(fixture.rgb, "base64"));

async function run(bytes: Uint8Array, args: string[]) {
  const files = new Map<string, Uint8Array>([["/in", bytes]]);
  const errors: Uint8Array[] = [];
  const result = await executeWithFiles(createFfmpegCommand(), {
    args, command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  }, files);
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  assert.deepEqual(Buffer.from(files.get("/in")!), Buffer.from(bytes));
  return Buffer.from(files.get("/out")!);
}

it("decodes both MJPEG AVI frames to the exact recorded RGB24 pixels", async () => {
  assert.equal(expected.length, 2 * 16 * 16 * 3);
  assert.deepEqual(await run(input, fixture.args), expected);
});

it("retains standalone JPEG decoding for the same AVI packets", async () => {
  const track = parseAvi(input).tracks[0]!;
  assert.equal(track.samples.length, 2);
  for (const [index, sample] of track.samples.entries()) {
    const output = await run(sample.data, ["-v", "error", "-i", "/in", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"]);
    assert.deepEqual(output, expected.subarray(index * 768, (index + 1) * 768));
  }
});

it("preserves MJPEG packet timestamps and durations through decoded output", async () => {
  const output = await run(input, [...fixture.args.slice(0, -3), "-vf", "null", "-f", "framecrc", "/out"]);
  const lines = output.toString().trim().split("\n");
  assert.ok(lines.includes("#tb 0: 1/25"));
  assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
    line.split(",").slice(0, 5).map(Number)), [[0, 0, 0, 1, 768], [0, 1, 1, 1, 768]]);
});

it("can stop after the first decoded MJPEG frame", async () => {
  const output = await run(input, [...fixture.args.slice(0, -1), "-frames:v", "1", "/out"]);
  assert.deepEqual(output, expected.subarray(0, 768));
});
