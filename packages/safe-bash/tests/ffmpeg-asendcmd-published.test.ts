import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg behavior: a declined action leaves PCM unchanged and does not
// prevent later actions. The explicit frame size makes the command boundary exact.
for (const [schedule, outcome] of [
  ["0 anull noop", "unchanged"],
  ["0 missing noop", "unchanged"],
  ["0 anull noop dummy", "unchanged"],
  ["0 anull noop;0.02 volume volume 0", "mute tail"],
  ["0 missing noop;0.02 volume volume 0", "mute tail"],
  ["0.02 volume volume 0", "mute tail"],
  ["0 [enter]", "invalid"],
  ["0 anull", "invalid"]
] as const) {
  test(`bundled ffmpeg asendcmd ${schedule}: ${outcome}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.alloc(4099 * 4);
    for (let frame = 0; frame < 4099; frame++) {
      input.writeInt16LE(frame + 1, frame * 4);
      input.writeInt16LE(-frame - 1, frame * 4 + 2);
    }
    await writeFuseFile(fs, "/in.raw", input);
    await writeFuseFile(fs, "/out.raw", Buffer.from("keep"));
    const filter = outcome === "mute tail"
      ? `asetnsamples=n=4096:p=0,asendcmd=c='${schedule}',volume=1`
      : `asendcmd=c='${schedule}',anull`;
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "48000", "-ac", "2", "-i", "/in.raw",
        "-af", filter, "-f", "s16le", "/out.raw"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
    if (outcome === "invalid") {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes("asendcmd"), stderr);
      assert.equal(output.toString(), "keep");
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const expected = Buffer.from(input);
      if (outcome === "mute tail") expected.fill(0, 4096 * 4);
      assert.deepEqual(output, expected);
    }
  });
}
