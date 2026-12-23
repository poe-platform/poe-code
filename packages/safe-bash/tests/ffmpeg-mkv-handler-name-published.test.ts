import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-mkv-handler-name.json" with { type: "json" };

// Native FFmpeg/FFprobe 7.0.2 recordings: two 16x24 H.264 frames without
// B-frames and mono 16 kHz AAC. MKV track tags are HANDLER_NAME=Camera/Voice.
// Compare PTS/DTS and stream duration: FFprobe versions differ in their
// reporting of the last packet's duration when the track has a start offset.
for (const mode of ["all", "reverse", "video", "override", "clear"] as const) {
  test(`bundled ffmpeg preserves Matroska handler names in MP4: ${mode}`, async t => {
    const fixture = mode === "video" ? fixtures.video : fixtures.both;
    const input = Buffer.from(fixture.inputHex, "hex");
    const reversed = ["reverse", "override", "clear"].includes(mode);
    const expected = structuredClone(fixture.expected);
    if (reversed) {
      expected.streams.reverse().forEach((stream, index) => { stream.index = index; });
      for (const packet of expected.packets) packet.stream_index = 1 - packet.stream_index;
    }
    if (mode === "override") expected.streams[0]!.tags.handler_name = "Commentary";
    if (mode === "clear") expected.streams[0]!.tags.handler_name = "SoundHandler";

    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.mkv", input);
    let stdout = "", stderr = "", reserved = 0, peak = 0, checks = 0;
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
    const copied = await createFfmpegCommand({ limits: {
      maxInputBytes: input.length, maxOutputBytes: 16384, timeoutMs: 5000
    } }).execute({ ...context, command: "ffmpeg",
      args: ["-v", "error", "-y", "-i", "/in.mkv",
        ...(reversed ? ["-map", "0:a", "-map", "0:v"] : ["-map", "0"]),
        "-c", "copy", "-video_track_timescale", "12000",
        ...(mode === "override" ? ["-metadata:s:0", "handler_name=Commentary"] : []),
        ...(mode === "clear" ? ["-metadata:s:0", "handler_name="] : []), "/out.mp4"] });
    assert.equal(copied.exitCode, 0, stderr);
    assert.equal(reserved, 0, "releases copy memory");
    const probed = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-v", "error", "-show_data_hash", "sha256", "-show_entries",
        "stream=index,codec_name,codec_type,width,height,sample_rate,channels,time_base,start_time,duration:" +
        "stream_tags=language,title,handler_name:stream_disposition=default:" +
        "packet=stream_index,pts_time,dts_time,size,flags,data_hash:format_tags=handler_name",
        "-of", "json", "/out.mp4"] });
    assert.equal(probed.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const actual = JSON.parse(stdout);
    assert.deepEqual(actual.streams, expected.streams);
    for (const stream of expected.streams) {
      assert.deepEqual(actual.packets.filter((packet: { stream_index: number }) => packet.stream_index === stream.index),
        expected.packets.filter(packet => packet.stream_index === stream.index));
    }
    assert.equal(actual.packets.length, expected.packets.length);
    assert.deepEqual(actual.format.tags ?? {}, {}, "handler names remain stream metadata");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mkv")), input);
    assert.ok(peak > 0, "reserves runtime memory");
    assert.ok(checks > 0, "checks the execution budget");
    assert.equal(reserved, 0, "releases probe memory");
  });
}
