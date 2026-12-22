import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const recordings: {
  case: { name: string; args: string[]; inputHex: string; files: Record<string, string> };
  reference: { exitCode: number; expectedHex: string };
}[] = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-firequalizer-fixed-frame.json.gz", import.meta.url))).toString());

// FFmpeg 7.0.2, stereo s16le at 8 kHz, -3 dB, -frames:a 1:
// fixed=1 emits 96 sample frames (384 bytes); the default emits 512 (2048 bytes).
for (const { case: input, reference } of recordings) {
  test(`bundled ${input.name} preserves the first output packet`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const pcm = Buffer.from(input.inputHex, "hex");
    await writeFuseFile(fs, "/in", pcm);
    for (const [path, hex] of Object.entries(input.files)) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    let stderr = "";
    let reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, reference.exitCode, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(reference.expectedHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), pcm);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
