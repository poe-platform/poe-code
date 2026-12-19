import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-matroska-copy.json" with { type: "json" };
import h264 from "./fixtures/ffmpeg-asf-h264.json" with { type: "json" };

for (const { codec, format, input, pixelFormat, expectedHex, codecId } of [
  { codec: "mpeg2video", format: "mxf", input: Buffer.from(fixture.mpeg2MxfHex, "hex"),
    pixelFormat: "rgb24", codecId: "V_MPEG2" },
  { codec: "rawvideo", format: "nut", input: Buffer.from(fixture.rawNutHex, "hex"),
    pixelFormat: "yuv420p", expectedHex: fixture.rawYuv420pHex, codecId: "V_UNCOMPRESSED" },
  { codec: "h264", format: "asf", input: Buffer.from(h264.asfHex, "hex"),
    pixelFormat: "rgb24", expectedHex: h264.rgb24Hex, codecId: "V_MPEG4/ISO/AVC" },
  { codec: "vp8", format: "matroska", input: readFileSync(new URL(
    "../../mp4-ast/src/fixtures/vp8-field-normal.mkv", import.meta.url)),
    pixelFormat: "rgb24", codecId: "V_VP8" }
]) {
  test(`bundled FFmpeg preserves ${codec} identity, packets and pixels when copying to Matroska`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in", input);
    const copied = await shell.exec(`ffmpeg -v error -f ${format} -i /in -c:v copy -f matroska /out`);
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.equal(copied.stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.ok(output.includes(Buffer.from(codecId)), codecId);
    if (codec !== "h264") assert.ok(!output.includes(Buffer.from("V_MPEG4/ISO/AVC")));

    if (codec === "h264") assert.ok(output.includes(Buffer.from(h264.avcCHex, "hex")));
    const privateHashes: string[] = [];
    const packetHashes: string[][] = [];
    const pixels: Buffer[] = [];
    for (const path of ["/in", "/out"]) {
      const probe = await shell.exec(`ffprobe -v error -show_streams -show_packets -show_data_hash sha256 -of json ${path}`);
      assert.equal(probe.exitCode, 0, probe.stderr);
      const { streams, packets } = JSON.parse(probe.stdout);
      assert.equal(streams.length, 1);
      assert.equal(streams[0].codec_name, codec);
      if (codec === "rawvideo") assert.equal(streams[0].codec_tag_string, "I420");
      if (codec === "mpeg2video") {
        assert.equal(streams[0].extradata_size, 22);
        assert.ok(streams[0].extradata_hash.startsWith("SHA256:"));
        privateHashes.push(streams[0].extradata_hash);
      }
      assert.ok(packets.length > 0);
      packetHashes.push(packets.map((packet: { data_hash: string }) => {
        assert.ok(packet.data_hash.startsWith("SHA256:"));
        return packet.data_hash;
      }));
      const decoded = await shell.exec(`ffmpeg -v error -y -i ${path} -pix_fmt ${pixelFormat} -fps_mode passthrough -f rawvideo /pixels`);
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      assert.equal(decoded.stderr, "");
      const bytes = Buffer.from(await readFuseFile(fs, "/pixels"));
      assert.ok(bytes.length > 0);
      if (expectedHex) assert.equal(bytes.toString("hex"), expectedHex);
      pixels.push(bytes);
    }
    if (codec === "mpeg2video") assert.equal(privateHashes[1], privateHashes[0]);
    assert.deepEqual(packetHashes[1], packetHashes[0]);
    assert.deepEqual(pixels[1], pixels[0]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
