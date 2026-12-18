import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const input = Buffer.from("d00730f8a00f60f0", "hex"); // Four mono s16le samples.

async function run(args: string[], filterGraph?: boolean, video = false) {
  const fs = Volume.fromJSON({ "/in.raw": input, "/out.raw": "KEEP" });
  const operations: string[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ features: { filterGraph } }), {
    args: ["-y", "-v", "error", ...(video
      ? ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x4"]
      : ["-f", "s16le", "-ar", "8000", "-ac", "1"]),
      "-i", "/in.raw", ...args, "-f", video ? "rawvideo" : "s16le", "/out.raw"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, fs, memory => observeFiles(memory, {
    read(path, bytes) { operations.push(`read ${path}`); return bytes; },
    create(path) { operations.push(`create ${path}`); },
    write(path) { operations.push(`write ${path}`); },
    rename(from, to) { operations.push(`rename ${from} ${to}`); }
  }));
  assert.deepEqual(fs.readFileSync("/in.raw"), input);
  return { ...result, stderr, operations, output: fs.readFileSync("/out.raw") };
}

for (const option of ["-af", "-filter:a", "-af:0", "-filter:a:0"]) {
  it(`rejects disabled ${option} before reading PCM or writing output`, async t => {
    const allocate = t.mock.method(MediaBudgetTracker.prototype, "allocateMemory");
    const result = await run([option, "volume=0.5"], false);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stderr, "ffmpeg: Filtergraph processing is disabled by consumer feature configuration\n");
    assert.equal(result.output.toString(), "KEEP");
    assert.deepEqual(result.operations, []);
    assert.equal(allocate.mock.callCount(), 0);
  });
}

it("rejects a disabled simple audio expression before evaluating it", async () => {
  const result = await run(["-af", "volume=(1"], false);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stderr, "ffmpeg: Filtergraph processing is disabled by consumer feature configuration\n");
  assert.equal(result.output.toString(), "KEEP");
  assert.deepEqual(result.operations, []);
});

for (const filterGraph of [true, undefined]) {
  it(`applies simple audio filters with filterGraph=${filterGraph}`, async () => {
    const result = await run(["-af", "volume=0.5"], filterGraph);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from("e80318fcd00730f8", "hex"));
  });
}

it("allows audio conversion without a user graph when filterGraph is false", async () => {
  const result = await run(["-ac", "2"], false);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.from("860586057afa7afa0c0b0c0bf4f4f4f4", "hex"));
});

for (const video of [false, true]) {
  it(`retains disabled ${video ? "video" : "complex audio"} graph rejection`, async () => {
    const result = await run(video ? ["-vf", "null"] : ["-filter_complex", "[0:a]volume=0.5"], false, video);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("disabled by consumer feature configuration"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
    assert.ok(result.operations.every(operation => operation.startsWith("read ")), result.operations.join(", "));
  });
}
