import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = readFileSync(new URL("./fixtures/ffmpeg-data-frames.mov", import.meta.url));

test("bundled ffmpeg limits MOV timecode extraction to whole data packets", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  // Recorded native FFmpeg 7.0.2 results on this MOV input.
  for (const count of [undefined, 0, 1]) {
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-i", "/in", "-map", "0:d:0", "-c", "copy",
        ...(count === undefined ? [] : ["-dframes", String(count)]), "-f", "data", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), count === 0 ? "" : "00016b97");
  }
});
