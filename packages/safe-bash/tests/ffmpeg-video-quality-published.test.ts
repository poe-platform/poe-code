import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: eight 16x16 YUV420P frames at 5 fps, MPEG-4 in AVI.
// The same input is used by the forced-keyframe recording.
// Quality 2/20 produced 7152/6066 bytes; every alias matched at each quality.
// Compare alias bytes and the size change, allowing encoder-version differences.
const input = readFileSync(new URL("./fixtures/ffmpeg-force-key-frames.yuv", import.meta.url));

test("bundled ffmpeg applies both video quality aliases to MPEG-4 encoding", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stdout = "", stderr = "", checks = 0, reserved = 0;
  const context = { fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } } };
  const outputs: Uint8Array[] = [];
  const payloadSizes: number[] = [];
  for (const quality of ["2", "20"]) {
    let control: Uint8Array | undefined;
    for (const option of ["-q:v", "-q", "-qscale", "-qscale:v", ...(quality === "2" ? [undefined] : [])]) {
      stdout = "";
      stderr = "";
      const result = await createFfmpegCommand().execute({ ...context, command: "ffmpeg",
        args: ["-y", "-v", "info", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
          "-framerate", "5", "-i", "/in", "-c:v", "mpeg4", ...(option ? [option, quality] : []),
          "-pix_fmt", "yuv420p", "-bitexact", "-f", "avi", "/out"] });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stdout, "");
      const output = await readFuseFile(fs, "/out");
      if (control) assert.deepEqual(output, control, `${option ?? "default"} ${quality}`);
      else control = output;
      assert.equal(reserved, 0);
    }
    const probed = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-select_streams", "v:0", "-show_packets", "-show_streams", "-show_entries",
        "stream=codec_name,width,height:packet=size", "-of", "json", "/out"] });
    assert.equal(probed.exitCode, 0, stderr);
    const metadata = JSON.parse(stdout) as {
      streams: { codec_name: string; width: number; height: number }[];
      packets: { size: string }[];
    };
    assert.equal(metadata.streams[0]!.codec_name, "mpeg4");
    assert.equal(metadata.streams[0]!.width, 16);
    assert.equal(metadata.streams[0]!.height, 16);
    assert.equal(metadata.packets.length, 8);
    payloadSizes.push(metadata.packets.reduce((sum, packet) => sum + Number(packet.size), 0));
    outputs.push(control!);
    assert.equal(reserved, 0);
  }
  assert.ok(outputs[0]!.length > outputs[1]!.length, "quality 2 retains more encoded data than quality 20");
  assert.ok(payloadSizes[0]! > payloadSizes[1]!, "the quality change affects video packets, not just container metadata");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.ok(checks > 0);
});
