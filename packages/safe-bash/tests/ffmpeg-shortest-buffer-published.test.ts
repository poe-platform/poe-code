import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// First 256 PCM samples and their recorded FFmpeg 7.0.2 volume=0.5 output.
// Single-stream admission only; this does not assert sparse-stream buffering.
const recorded = JSON.parse(readFileSync(new URL("./fixtures/ffmpeg-shortest-buffer.json", import.meta.url), "utf8")) as {
  inputHex: string;
  outputHex: string;
};
const input = Buffer.from(recorded.inputHex, "hex");
const args = ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in", "-shortest"];

for (const duration of ["1", "0.1"]) {
  test(`bundled ffmpeg accepts -shortest_buf_duration ${duration} without changing single-audio output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: [...args, "-shortest_buf_duration", duration,
        "-af", "volume=0.5", "-t", "1.7", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), recorded.outputHex);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

test("bundled ffmpeg shortest buffering preserves admission limits and cancellation", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
  let stderr = "";
  const context = {
    command: "ffmpeg", args: [...args, "-shortest_buf_duration", "0.1", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  };
  const result = await createFfmpegCommand({ limits: { maxInputBytes: input.length - 1 } }).execute(context);
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("input limit exceeded"), stderr);
  const reason = new Error("cancel shortest buffering");
  await assert.rejects(async () => createFfmpegCommand().execute({ ...context, signal: AbortSignal.abort(reason) }),
    error => error === reason);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "keep");
});
