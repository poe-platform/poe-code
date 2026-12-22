import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: eight 16x16 YUV420P frames at 5 fps, MPEG-4 in AVI.
// This input is also used by the forced-keyframe and video-quality recordings.
const input = readFileSync(new URL("./fixtures/ffmpeg-force-key-frames.yuv", import.meta.url));

test("bundled ffmpeg applies custom intra matrices to MPEG-4 packets", async t => {
  const ffmpeg = createFfmpegCommand();
  for (const [matrix, bytes, sha256, packetSizes] of [
    [8, 7244, "fec5d541cf3155c2601a9fe0a502c30da8873df1226c865580f4140ba445197f",
      [156, 194, 142, 173, 168, 207, 128, 230]],
    [32, 7182, "70d2cd18c1b87698a345435feb44a1e0278d07096d3c054b898f42ea6c5dcf0c",
      [115, 168, 143, 172, 172, 206, 127, 231]],
    [undefined, 7152, "dc0ac01dd906635ce7b17a6576cac7ccc00b3805aa7b91fabd1356d3f8cb013f",
      [133, 127, 141, 174, 167, 206, 126, 230]]
  ] as const) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stdout = "", stderr = "", checks = 0, reserved = 0, peak = 0;
    const context = { fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes: number) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } } };
    const result = await ffmpeg.execute({ ...context, command: "ffmpeg",
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
        "-framerate", "5", "-i", "/in", "-c:v", "mpeg4",
        ...(matrix === undefined ? [] : ["-intra_matrix", Array(64).fill(matrix).join(",")]),
        "-pix_fmt", "yuv420p", "-bitexact", "-f", "avi", "/out"] });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
    assert.ok(peak > input.length && peak <= 514 * 1024 * 1024, "bounded runtime and transfer buffers");
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, bytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), sha256);

    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-select_streams", "v:0", "-show_packets", "-show_streams", "-show_entries",
        "stream=codec_name,width,height:packet=size", "-of", "json", "/out"] });
    assert.equal(probe.exitCode, 0, stderr);
    const metadata = JSON.parse(stdout) as {
      streams: { codec_name: string; width: number; height: number }[];
      packets: { size: string }[];
    };
    assert.equal(metadata.streams.length, 1);
    assert.equal(metadata.streams[0]!.codec_name, "mpeg4");
    assert.equal(metadata.streams[0]!.width, 16);
    assert.equal(metadata.streams[0]!.height, 16);
    assert.deepEqual(metadata.packets.map(packet => Number(packet.size)), packetSizes);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0);
  }
});
