import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: eight 16x16 YUV420P frames at 5 fps, MPEG-2 +ildct.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-top.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { args: string[]; fieldOrder: string; frames: { interlaced: number; topFieldFirst: number }[] }[];
};

for (const recorded of fixture.cases) {
  test(`-top selects native MPEG-2 ${recorded.fieldOrder} field dominance on every frame`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    let output = "", diagnostic = "", reserved = 0, peak = 0;
    const context = {
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes: number) {
        reserved += bytes; peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    };
    const encoded = await createFfmpegCommand().execute({ ...context, args: recorded.args });
    assert.equal(encoded.exitCode, 0, diagnostic);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
    output = diagnostic = "";
    const probed = await createFfprobeCommand().execute({ ...context, command: "ffprobe", args: [
      "-show_entries", "stream=codec_name,field_order:frame=interlaced_frame,top_field_first",
      "-of", "json", "/out"
    ] });
    assert.equal(probed.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.equal(reserved, 0);
    const metadata = JSON.parse(output) as {
      streams: { codec_name: string; field_order: string }[];
      frames: { interlaced_frame: number; top_field_first: number }[];
    };
    assert.equal(metadata.streams.length, 1);
    assert.equal(metadata.streams[0]!.codec_name, "mpeg2video");
    assert.equal(metadata.streams[0]!.field_order, recorded.fieldOrder);
    assert.deepEqual(metadata.frames.map(frame => ({
      interlaced: frame.interlaced_frame, topFieldFirst: frame.top_field_first
    })), recorded.frames);
  });
}
