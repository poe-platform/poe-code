import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-ogg-copy.json" with { type: "json" };

for (const { codec, sampleRate, channels, oggHex, pcm16Hex } of fixture.cases) {
  test(`bundled FFmpeg copies Ogg ${codec} without changing compressed audio or decoded PCM`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const input = Buffer.from(oggHex, "hex");
    await writeFuseFile(fs, "/independent", input);
    const copied = await shell.exec("ffmpeg -v error -y -f ogg -i /independent -c:a copy -f ogg /copied");
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.equal(copied.stderr, "");
    const packetHashes: string[][] = [], decoded: Buffer[] = [];
    for (const path of ["/independent", "/copied"]) {
      const probe = await shell.exec(`ffprobe -v error -show_streams -show_packets -show_data_hash sha256 -of json ${path}`);
      assert.equal(probe.exitCode, 0, probe.stderr);
      const { streams, packets } = JSON.parse(probe.stdout);
      assert.equal(streams.length, 1);
      assert.equal(streams[0].codec_name, codec);
      assert.equal(streams[0].sample_rate, String(sampleRate));
      assert.equal(streams[0].channels, channels);
      assert.ok(packets.length > 0);
      packetHashes.push(packets.map((packet: { data_hash: string }) => {
        assert.ok(packet.data_hash.startsWith("SHA256:"));
        return packet.data_hash;
      }));
      const result = await shell.exec(`ffmpeg -v error -y -f ogg -i ${path} -c:a pcm_s16le -f s16le /pcm`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const pcm = Buffer.from(await readFuseFile(fs, "/pcm"));
      assert.ok(pcm.length > 0);
      if (pcm16Hex) assert.equal(pcm.toString("hex"), pcm16Hex);
      decoded.push(pcm);
    }
    assert.deepEqual(packetHashes[1], packetHashes[0]);
    assert.deepEqual(decoded[1], decoded[0]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/independent")), input);
  });
}

for (const limit of ["maxInputBytes", "maxOutputBytes"] as const) {
  test(`bundled Ogg FLAC stream copy retains ${limit}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits: { [limit]: 64 } }));
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/independent", Buffer.from(fixture.cases[0]!.oggHex, "hex"));
    const result = await shell.exec("ffmpeg -v error -y -f ogg -i /independent -c:a copy -f ogg pipe:1");
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, limit === "maxInputBytes" ? /input limit/ : /output limit/);
    assert.ok(Buffer.byteLength(result.stdout) <= 64);
  });
}
