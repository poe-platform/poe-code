import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-latm.json" with { type: "json" };

for (const [rate, channels, layout] of [[48000, 2, "stereo"], [44100, 1, "mono"]] as const) {
  test(`bundled FFmpeg encodes PCM as ${rate} Hz ${layout} AAC in LOAS/LATM`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const pcm = Buffer.alloc(257 * channels * 2);
    for (let i = 0; i < 257; i++) {
      for (let ch = 0; ch < channels; ch++) {
        pcm.writeInt16LE(Math.round(6000 * Math.sin(i * 0.13 + ch * 0.7)), 2 * (i * channels + ch));
      }
    }
    await writeFuseFile(fs, "/pcm", pcm);
    const encoded = await shell.exec(`ffmpeg -v error -y -f s16le -ar ${rate} -ac ${channels} -i /pcm -c:a aac -f latm /encoded`);
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const output = await readFuseFile(fs, "/encoded");
    assert.equal(output[0], 0x56);
    assert.equal(output[1]! & 0xe0, 0xe0);
    // Short LOAS streams need an explicit demuxer for reliable probing.
    const probe = await shell.exec("ffprobe -v error -f loas -show_streams -show_frames -of json /encoded");
    assert.equal(probe.exitCode, 0, probe.stderr);
    const { streams, frames } = JSON.parse(probe.stdout);
    assert.equal(streams.length, 1);
    assert.equal(streams[0].codec_name, "aac_latm");
    assert.equal(streams[0].profile, "LC");
    assert.equal(streams[0].sample_rate, String(rate));
    assert.equal(streams[0].channels, channels);
    assert.equal(streams[0].channel_layout, layout);
    assert.deepEqual(frames.map((frame: { nb_samples: number }) => frame.nb_samples), [1024, 1024]);
    const decoded = await shell.exec("ffmpeg -v error -f loas -i /encoded -c:a pcm_s16le -f s16le /decoded");
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    const samples = Buffer.from(await readFuseFile(fs, "/decoded"));
    assert.equal(samples.length, fixture.decodedFrames * channels * 2);
    assert.ok(samples.some(byte => byte !== 0));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/pcm")), pcm);
  });
}

test("bundled FFmpeg decodes and copies independent LOAS/LATM without changing PCM", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const independent = Buffer.from(fixture.loasHex, "hex");
  await writeFuseFile(fs, "/independent", independent);
  const copied = await shell.exec("ffmpeg -v error -f loas -i /independent -c:a copy -f latm /copied");
  assert.equal(copied.exitCode, 0, copied.stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/copied")), independent);
  for (const input of ["independent", "copied"]) {
    const decoded = await shell.exec(`ffmpeg -v error -f loas -i /${input} -c:a pcm_s16le -f s16le /${input}.pcm`);
    assert.equal(decoded.exitCode, 0, decoded.stderr);
  }
  const pcm = await readFuseFile(fs, "/independent.pcm");
  assert.equal(pcm.length, fixture.decodedFrames * 2 * 2);
  assert.deepEqual(await readFuseFile(fs, "/copied.pcm"), pcm);
});

test("bundled PCM-to-LATM encoding enforces the stdout byte limit", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits: { maxOutputBytes: 16 } }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/pcm", Buffer.alloc(257 * 2 * 2));
  const result = await shell.exec("ffmpeg -v error -f s16le -ar 48000 -ac 2 -i /pcm -c:a aac -f latm pipe:1");
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /limit/i);
  assert.ok(Buffer.byteLength(result.stdout) <= 16);
});
