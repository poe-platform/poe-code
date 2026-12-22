import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: independent gains on a 65-tap stereo impulse response.
const recordings: { name: string; args: string[]; inputHex: string;
  files: Record<string, string>; expectedHex: string; peak: number }[] = JSON.parse(
  gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-afir-gain.json.gz", import.meta.url))).toString());

for (const recording of recordings) test(`bundled ${recording.name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(recording.inputHex, "hex"));
  for (const [path, hex] of Object.entries(recording.files)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
  let stderr = "", stdout = 0, reserved = 0, peak = 0, checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += bytes.length; } },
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
  const actual = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(actual.length, 2052);
  assert.equal(actual.toString("hex"), recording.expectedHex);
  let samplePeak = 0;
  for (let offset = 0; offset < actual.length; offset += 2) {
    samplePeak = Math.max(samplePeak, Math.abs(actual.readInt16LE(offset)));
  }
  assert.equal(samplePeak, recording.peak);
  assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), recording.inputHex);
  for (const [path, hex] of Object.entries(recording.files)) {
    assert.equal(Buffer.from(await readFuseFile(fs, path)).toString("hex"), hex);
  }
  assert.equal(stdout, 0);
  assert.ok(peak > 0, "reserve runtime memory");
  assert.ok(checks > 1, "meter processing");
  assert.equal(reserved, 0);
});
