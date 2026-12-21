import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";

// Recorded FFmpeg 7.0.2: 900 stereo taps at 8 kHz, delivered in 32-sample frames.
const recordings: { name: string; inputHex: string; files: Record<string, string>;
  args: string[]; expectedHex: string; exitCode: number }[] = JSON.parse(
  gunzipSync(readFileSync(new URL("./fixtures/afir-maxir.json.gz", import.meta.url))).toString());

for (const recording of recordings) test(recording.name, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(recording.inputHex, "hex"));
  for (const [path, hex] of Object.entries(recording.files)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
  let stderr = "", stdout = 0, reserved = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, recording.exitCode, stderr);
  if (recording.exitCode) {
    assert.ok(stderr.includes("Too big number of coefficients: 832 > 800."), stderr);
    await assert.rejects(readFuseFile(fs, "/out"));
  } else {
    assert.equal(stderr, "");
    const actual = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(actual.length, 1028);
    assert.equal(actual.toString("hex"), recording.expectedHex);
  }
  assert.equal(stdout, 0);
  assert.equal(reserved, 0);
});

for (const stage of ["admission", "convolution"] as const) {
  for (const stop of ["cancel", "budget"] as const) test(`releases afir state on ${stop} during ${stage}`, async t => {
    const recording = recordings[1]!;
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(recording.inputHex, "hex"));
    await writeFuseFile(fs, "/in1", Buffer.from(recording.files["/in1"]!, "hex"));
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    const controller = new AbortController();
    const reason = new Error(`stop afir ${stage}`);
    const argument = "irnorm=-1:minp=8:maxp=8:precision=double:maxir=0.2";
    let admission = false, processing = false, reserved = 0;
    const allocate = MediaBudgetTracker.prototype.allocateMemory;
    t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
      allocate.call(this, bytes);
      if (bytes === argument.length * 32 + 256) admission = true;
      if (admission && (stage === "admission" || bytes === 257 * 2 * 8)) {
        processing = true;
        if (stop === "cancel") setImmediate(() => controller.abort(reason));
      }
    });
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      checkBudget() { if (processing && stop === "budget") throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.ok(processing);
    assert.equal(reserved, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
  });
}
