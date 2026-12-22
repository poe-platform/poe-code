import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: gtype=none and gtype=rms leave the default irnorm=1
// unchanged. A half-amplitude impulse preserves all 256 PCM16 samples of 4096.
const recordings: { name: string; inputHex: string; files: Record<string, string>;
  args: string[]; expectedHex: string; expectedStatus: number }[] = JSON.parse(
  gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-afir-gtype.json.gz", import.meta.url))).toString());

for (const recording of recordings) test(`bundled afir ignores deprecated ${recording.name} for normalization`, async t => {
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
  assert.equal(result.exitCode, recording.expectedStatus, stderr);
  assert.equal(stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), recording.expectedHex);
  assert.equal(recording.expectedHex, "0010".repeat(256));
  assert.equal(stdout, 0);
  assert.equal(reserved, 0);
});
