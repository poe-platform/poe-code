import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const input = Buffer.concat([Buffer.from("P6\n1 1\n255\n"), Buffer.from([255, 0, 0])]);

async function run(videoTranscode: boolean | undefined, args: string[] = [], output = "/out.bmp") {
  const volume = Volume.fromJSON({ "/in.ppm": input, [output]: "KEEP" });
  const operations: string[] = [];
  let stderr = "";
  const stdout: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand({ features: { videoTranscode } }), {
    args: ["-y", "-v", "error", "-i", "/in.ppm", ...args, output],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, memory => observeFiles(memory, {
    read(path, bytes) { operations.push(`read ${path}`); return bytes; },
    create(path) { operations.push(`create ${path}`); },
    write(path) { operations.push(`write ${path}`); }
  }));
  assert.deepEqual(volume.readFileSync("/in.ppm"), input);
  return { ...result, stderr, stdout, operations, output: volume.readFileSync(output) as Buffer };
}

for (const [args, output] of [
  [[], "/out.bmp"],
  [[], "/out%02d.bmp"],
  [["-c:v", "bmp", "-f", "image2pipe"], "pipe:1"]
] as const) {
  it(`rejects disabled image encoding to ${output} before reading or allocating`, async t => {
    const allocate = t.mock.method(MediaBudgetTracker.prototype, "allocateMemory");
    const result = await run(false, [...args], output);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stderr, "ffmpeg: Video transcoding is disabled by consumer feature configuration\n");
    assert.equal(result.output.toString(), "KEEP");
    assert.deepEqual(result.stdout, []);
    assert.deepEqual(result.operations, []);
    assert.equal(allocate.mock.callCount(), 0);
  });
}

for (const videoTranscode of [true, undefined]) {
  it(`encodes a one-pixel PPM to BMP with videoTranscode=${videoTranscode}`, async () => {
    const result = await run(videoTranscode);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("ascii", 0, 2), "BM");
    assert.equal(result.output.readInt32LE(18), 1);
    assert.equal(Math.abs(result.output.readInt32LE(22)), 1);
    const pixels = result.output.readUInt32LE(10);
    assert.deepEqual(result.output.subarray(pixels, pixels + 3), Buffer.from([0, 0, 255]));
  });
}

it("preserves image stream copy with video transcoding disabled", async () => {
  const result = await run(false, ["-c:v", "copy"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, input);
});
