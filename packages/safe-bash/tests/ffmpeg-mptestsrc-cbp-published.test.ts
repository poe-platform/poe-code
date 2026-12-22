import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 YUV420P frames cover all 64 coded block masks,
// four luma/two chroma blocks, their coordinates, and changing amplitude.
const hashes = [
  "219b3fcf09793c971cb2d00ba23ae2a1b92426b48cd12a4cd0c3e861f050a743",
  "6adcbbfec67142ae75585769f2e2aad0f15e15bbfef222125e68043eabf3f65c"
];

for (const { option, frames } of [
  { option: "test", frames: 2 },
  { option: "test", frames: 1 },
  { option: "t", frames: 1 }
]) {
  test(`bundled mptestsrc ${option}=cbp preserves ${frames} native frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        `mptestsrc=r=4:d=0.5:${option}=cbp`, "-frames:v", String(frames),
        "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const bytes = await readFuseFile(fs, "/out");
    const frameSize = 512 * 512 * 3 / 2;
    assert.equal(bytes.length, frameSize * frames);
    for (let frame = 0; frame < frames; frame++) {
      assert.equal(createHash("sha256").update(bytes.subarray(frame * frameSize, (frame + 1) * frameSize)).digest("hex"),
        hashes[frame], `frame ${frame}`);
    }
  });
}

for (const target of ["/out", "pipe:1"]) {
  test(`bundled mptestsrc cbp checks byte limits before writing ${target}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const frameSize = 512 * 512 * 3 / 2;
    const limit = frameSize * 2 - 1;
    let written = 0, stderr = "";
    const result = await createFfmpegCommand({ limits: target === "/out"
      ? { maxFileBytes: limit } : { maxOutputBytes: limit } }).execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        "mptestsrc=r=4:d=0.5:test=cbp", "-frames:v", "2",
        "-pix_fmt", "yuv420p", "-f", "rawvideo", target],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { written += bytes.length; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("limit exceeded"), stderr);
    if (target === "/out") written = (await readFuseFile(fs, target)).length;
    assert.ok(written >= frameSize, "admits the first frame");
    assert.ok(written <= limit, "rejects bytes before exceeding the cumulative limit");
  });
}
