import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: trim two frames, split by frame count or timestamps,
// and select each pad with its original clock or its own PTS-STARTPTS origin.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-segment-rebase.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { name: string; args: string[]; expected: string }[];
};

for (const entry of fixture.cases) {
  test(`bundled ffmpeg preserves segment branch clocks: ${entry.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0, peak = 0, checks = 0;
    try {
      await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: entry.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), entry.expected);
      assert.ok(peak > 0);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
