import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const flags of [
  ["-stats_mux_pre", "/side", "-stats_mux_pre_fmt", "{n}@{pts}"],
  ["-stats_mux_pre_fmt", "{n}@{pts}", "-stats_mux_pre", "/side"]
]) {
  test(`bundled ffmpeg formats mux statistics with ${flags[0]} first`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Uint8Array.from({ length: 192 }, (_, index) => index % 96);
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
        "-framerate", "2", "-i", "/in", ...flags, "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), input);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/side")), "0@0\n1@1\n");
  });
}
