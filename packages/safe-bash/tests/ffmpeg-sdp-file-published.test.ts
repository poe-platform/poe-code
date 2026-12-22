import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: local rawvideo has no SDP streams; exit 234, empty output, no SDP file.
const input = Uint8Array.from({ length: 192 }, (_, index) => index);

for (const beforeInput of [true, false]) {
  test(`bundled ffmpeg diagnoses sdp_file ${beforeInput ? "before" : "after"} the input`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    const sdp = ["-sdp_file", "/side"];
    let stdout = "", stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: 131072 } }).execute({
      command: "ffmpeg",
      args: ["-y", ...(beforeInput ? sdp : []), "-f", "rawvideo", "-video_size", "8x8",
        "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in", ...(beforeInput ? [] : sdp),
        "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 234, stderr);
    assert.ok(stderr.includes("No output streams in the SDP."), stderr);
    assert.ok(stderr.includes("Error writing the SDP."), stderr);
    assert.equal(stdout, "");
    assert.deepEqual(await readFuseFile(fs, "/out"), new Uint8Array());
    await assert.rejects(readFuseFile(fs, "/side"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}
