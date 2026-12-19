import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand, createFfprobeCommand } from "../../src/commands/ffmpeg/index.js";
import type { CommandDefinition } from "../../src/contracts/index.js";
import { fixture } from "./helpers.js";

for (const codec of ["libx264", "h264"]) {
  test(`bundled ffmpeg ${codec} scopes H.264 levels and preserves output on invalid levels`, async t => {
    const input = Buffer.concat(Array.from({ length: 8 }, (_, i) =>
      Buffer.concat([Buffer.alloc(1024, 16 + 12 * i), Buffer.alloc(512, 128)])));
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const ffmpeg = createFfmpegCommand(), ffprobe = createFfprobeCommand();
    const args = ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p",
      "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-c:v", codec, "-level:v"];
    const encoded = await execute(ffmpeg, [...args, "3.0", "/out.mp4",
      "-c:v", codec, "-level:v", "4.1", "/high.mp4", "-c:v", codec, "/default.mp4"], fs);
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const output = await readFuseFile(fs, "/out.mp4");
    for (const [path, level] of [["/out.mp4", 30], ["/high.mp4", 41], ["/default.mp4", 10]] as const) {
      const bytes = Buffer.from(await readFuseFile(fs, path));
      const avcC = bytes.indexOf("avcC");
      assert.ok(avcC > 0);
      assert.equal(bytes[avcC + 7], level);
      assert.equal(bytes[avcC + 12]! & 31, 7);
      assert.equal(bytes[avcC + 15], level);
      const probe = await execute(ffprobe, ["-count_frames", "-show_entries", "stream=level,nb_read_frames", "-of", "json", path], fs);
      assert.equal(probe.exitCode, 0, probe.stderr);
      assert.deepEqual(JSON.parse(probe.stdout).streams, [{ level, nb_read_frames: "8" }]);
    }
    const invalid = await execute(ffmpeg, [...args, "bogus", "/out.mp4"], fs);
    assert.notEqual(invalid.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/out.mp4"), output);
  });
}

async function execute(command: CommandDefinition, args: string[], fs: Awaited<ReturnType<typeof fixture>>) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({ command: command.name, args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}
