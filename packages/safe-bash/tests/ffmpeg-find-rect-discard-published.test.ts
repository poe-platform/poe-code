import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: exact/noisy/inverted matches and one unrelated frame.
const recordings = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-find-rect-discard.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string> }; expectedHex: string; stats: string;
}[];

for (const recording of recordings) {
  test(`bundled FFmpeg preserves pixels, PTS and metadata for ${recording.case.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, hex] of Object.entries(recording.case.files)) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recording.case.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(recording.expectedHex, "hex"));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/stats")), recording.stats);
    for (const [path, hex] of Object.entries(recording.case.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from(hex, "hex"));
    }
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
