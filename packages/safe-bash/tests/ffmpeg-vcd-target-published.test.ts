import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-vcd-target.json" with { type: "json" };

const input = inflateSync(Buffer.from(fixture.input, "base64"));

for (const { target, video } of fixture.cases) {
  test(`bundled ffmpeg expands ${target} into the recorded VCD video settings`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", stdout = "", checks = 0, reserved = 0;
    const context = {
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
    };
    const { ffmpeg, ffprobe } = createFfmpegCommands();
    const result = await ffmpeg.execute({
      ...context, command: "ffmpeg",
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
        "-framerate", "5", "-i", "/in", "-target", target, "-pix_fmt", "yuv420p", "-bitexact", "-f", "vcd", "/out"]
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok((await readFuseFile(fs, "/out")).length > 0);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);

    const probe = await ffprobe.execute({
      ...context, command: "ffprobe",
      args: ["-show_entries", "stream=codec_name,width,height,avg_frame_rate", "-of", "json", "/out"]
    });
    assert.equal(probe.exitCode, 0, stderr);
    const { streams } = JSON.parse(stdout);
    assert.equal(streams.length, 1);
    const { codec_name, width, height, avg_frame_rate } = streams[0];
    assert.deepEqual({ codec_name, width, height, avg_frame_rate }, video);
    assert.equal(reserved, 0);
  });
}
