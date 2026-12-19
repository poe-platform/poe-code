import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg encodes PCM WAV as AAC in M4A and retains both source tones", async () => {
  const fs = createMemoryFuseFileSystem();
  const sampleRate = 48000;
  const channels = [440, 880].map(frequency => Float64Array.from({ length: 12000 },
    (_, index) => 0.4 * Math.sin(2 * Math.PI * frequency * index / sampleRate)));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
  try {
    const wav = encodeWav({ sampleRate, channels });
    await writeFuseFile(fs, "/source.wav", wav);
    const encoded = await createFfmpegCommand().execute({ ...context, command: "ffmpeg",
      args: ["-v", "error", "-i", "/source.wav", "-c:a", "aac", "/audio.m4a"] });
    assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
    assert.ok((await readFuseFile(fs, "/audio.m4a")).length < wav.length / 2);
    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-show_streams", "-of", "json", "/audio.m4a"] });
    assert.equal(probe.exitCode, 0, Buffer.concat(stderr).toString());
    const { streams } = JSON.parse(Buffer.concat(stdout).toString());
    assert.equal(streams.length, 1);
    assert.equal(streams[0].codec_name, "aac");
    assert.equal(streams[0].sample_rate, "48000");
    assert.equal(streams[0].channels, 2);
    assert.equal(Number(streams[0].duration), 0.25);
    stdout.length = 0;
    const decoded = await createFfmpegCommand().execute({ ...context, command: "ffmpeg",
      args: ["-v", "error", "-i", "/audio.m4a", "-f", "f32le", "pipe:1"] });
    assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
    const pcm = Buffer.concat(stdout);
    assert.ok(pcm.length >= 12000 * 2 * 4 && pcm.length < (12000 + 1024) * 2 * 4);
    for (const [channel, source] of channels.entries()) {
      let energy = 0, error = 0;
      for (const [index, sample] of source.entries()) {
        energy += sample ** 2;
        error += (pcm.readFloatLE((index * 2 + channel) * 4) - sample) ** 2;
      }
      // Signal-to-noise checks reject silence, swapped channels and incorrect timing.
      assert.ok(10 * Math.log10(energy / error) > 15, `channel ${channel} must retain its tone`);
    }
  } finally { await fs.destroy(); }
});
