import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/nistsphere-pcm.json" with { type: "json" };

for (const recording of fixture.cases) {
  test(`bundled NIST ${recording.codec} probes, decodes and copies independent PCM bytes`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const input = Buffer.from(recording.inputBase64, "base64");
    await writeFuseFile(fs, "/in", input);
    const probe = await shell.exec("ffprobe -v error -f nistsphere -show_streams -show_packets -of json /in");
    assert.equal(probe.exitCode, 0, probe.stderr);
    const { streams, packets } = JSON.parse(probe.stdout);
    assert.equal(streams.length, 1);
    assert.equal(streams[0].codec_name, recording.codec);
    assert.equal(streams[0].sample_rate, String(recording.rate));
    assert.equal(streams[0].channels, recording.channels);
    assert.equal(streams[0].duration_ts, recording.frames);
    assert.deepEqual(packets.map((packet: { pts: number; duration: number; size: string; pos: string }) =>
      [packet.pts, packet.duration, packet.size, packet.pos]),
    [[0, recording.frames, String(input.length - 1024), "1024"]]);

    const decoded = await shell.exec("ffmpeg -v error -y -f nistsphere -i /in -c:a pcm_s16le -f s16le /out");
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(recording.pcm16Base64, "base64"));
    const copied = await shell.exec("ffmpeg -v error -y -f nistsphere -i /in -c:a copy -f hash -hash sha256 /hash");
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/hash")).toString(), recording.packetHash);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

test("bundled NIST PCM decoding enforces the output byte limit", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits: { maxOutputBytes: 16 } }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const recording = fixture.cases.find(item => item.codec === "pcm_s24be")!;
  await writeFuseFile(fs, "/in", Buffer.from(recording.inputBase64, "base64"));
  const result = await shell.exec("ffmpeg -v error -f nistsphere -i /in -c:a pcm_s16le -f s16le pipe:1");
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /limit/i);
  assert.ok(Buffer.byteLength(result.stdout) <= 16);
});
