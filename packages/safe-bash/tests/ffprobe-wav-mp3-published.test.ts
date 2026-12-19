import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";
import fixture from "./fixtures/wav-compressed-packets.json" with { type: "json" };

// FFmpeg 5.1.4 WASM fixtures, encoded from stereo PCM16 into WAV.
// MP3 packet reference: -f wav -i /in -c:a copy -f framecrc /out.
for (const [codec, rate, packets] of [
  ["mp3", 44100, [
    { pts: 0, dts: 0, duration: 1152, size: "417", pos: "104" },
    { pts: 1152, dts: 1152, duration: 1152, size: "418", pos: "521" }
  ]],
  ["pcm_alaw", 8000, [{ pts: 0, dts: 0, duration: 257, size: "514", pos: "92" }]],
  ["pcm_mulaw", 8000, [{ pts: 0, dts: 0, duration: 257, size: "514", pos: "92" }]],
  ["adpcm_ms", 22050, [{ pts: 0, dts: 0, duration: 1012, size: "1024", pos: "124" }]]
] as const) {
  for (const target of ["/in", "pipe:0"]) {
    test(`bundled FFprobe reports ${codec}-in-WAV packets from ${target}`, async t => {
      const bytes = Buffer.from(fixture[codec], "hex");
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-f", "wav", "-show_packets", "-count_packets", "-show_streams",
          "-show_data_hash", "sha256", "-show_entries",
          "packet=pts,dts,duration,size,pos,data_hash:stream=time_base,nb_read_packets:stream_disposition=", "-of", "json", target],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          assert.equal(target, "pipe:0", "file input must not consume stdin");
          for (let offset = 0; offset < bytes.length; offset += 31) yield bytes.subarray(offset, offset + 31);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      const probe = JSON.parse(output);
      assert.deepEqual(probe.packets, packets.map(packet => ({ ...packet, data_hash: "SHA256:" + createHash("sha256")
        .update(bytes.subarray(Number(packet.pos), Number(packet.pos) + Number(packet.size))).digest("hex") })));
      assert.deepEqual(probe.streams, [{ time_base: `1/${rate}`, nb_read_packets: String(packets.length) }]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), bytes);
    });
  }
}

test("bundled FFmpeg preserves MP3-in-WAV compressed packets and checksums", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const bytes = Buffer.from(fixture.mp3, "hex");
  await writeFuseFile(fs, "/in", bytes);
  const probe = await shell.exec("ffprobe -v error -f wav -show_streams -show_packets -of json /in");
  assert.equal(probe.exitCode, 0, probe.stderr);
  const report = JSON.parse(probe.stdout);
  assert.deepEqual(report.packets.map((packet: { pts: number; duration: number; size: string; pos: string }) =>
    [packet.pts, packet.duration, packet.size, packet.pos]), [[0, 1152, "417", "104"], [1152, 1152, "418", "521"]]);
  assert.equal(report.streams[0].time_base, "1/44100");
  const crc = await shell.exec("ffmpeg -v error -f wav -i /in -c:a copy -f framecrc /crc");
  assert.equal(crc.exitCode, 0, crc.stderr);
  const rows = Buffer.from(await readFuseFile(fs, "/crc")).toString().split("\n")
    .filter(line => line && !line.startsWith("#")).map(line => line.split(",").map(field => field.trim()));
  assert.deepEqual(rows, [
    ["0", "0", "0", "1152", "417", "0x7292b4ee"],
    ["0", "1152", "1152", "1152", "418", "0x124ef317"]
  ]);
  const copy = await shell.exec("ffmpeg -v error -f wav -i /in -map 0:a -c:a copy -f data /copy");
  assert.equal(copy.exitCode, 0, copy.stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/copy")), bytes.subarray(104, 939));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), bytes);
});
