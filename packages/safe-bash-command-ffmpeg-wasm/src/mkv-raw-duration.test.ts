import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand, preloadFfmpegWasm } from "./index.js";
import fixtures from "./fixtures/mkv-raw-duration/expected.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg/FFprobe 7.0.2 recordings: BGR24 bytes (31 * i + 17) % 256 at 4 fps,
// -vf null or setpts=N*N -fps_mode passthrough -c:v rawvideo -allow_raw_vfw 1 -f matroska.
// Variable timestamps do not declare packet durations; constant tracks declare 250 ms.
for (const fixture of fixtures) {
  test(`FFprobe preserves declared and unknown Matroska packet durations: ${fixture.file}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mkv-raw-duration/${fixture.file}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.mkv", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: bytes.length, maxOutputBytes: 8192, timeoutMs: 5000
      } }).execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries",
          "packet=pts,pts_time,dts,duration,duration_time,size:format=duration", "-of", "json", "/in.mkv"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      assert.deepEqual(JSON.parse(output), fixture.expected);
    } finally { await fs.destroy(); }
  });
}
