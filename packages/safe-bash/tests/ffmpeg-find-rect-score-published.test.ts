import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

import recordings from "./fixtures/ffmpeg-find-rect-score.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: exact, partial, absent and inverted matches.
for (const recording of recordings) {
  test(recording.name, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = gunzipSync(Buffer.from(recording.files.in, "base64"));
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/obj.pgm", gunzipSync(Buffer.from(recording.files["obj.pgm"], "base64")));
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        args: recording.args, command: "ffmpeg", fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/stats")), recording.stats);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
