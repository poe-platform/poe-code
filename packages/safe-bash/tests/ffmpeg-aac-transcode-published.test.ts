import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeAacTrack, parseMp4, parseWav } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg preserves stereo AAC content and the requested MP4 interval", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = readFileSync(new URL("./fixtures/aac-transcode/stereo.mp4", import.meta.url));
  const source = parseMp4(input);
  const reference = decodeAacTrack(source, source.tracks.find(track => track.type === "audio")!);
  try {
    await writeFuseFile(fs, "/clip.mp4", input);
    for (const args of [
      ["-ss", "0.5", "-i", "/clip.mp4", "-t", "1", "-r", "20", "-c:v", "libx264", "-c:a", "aac", "/video.mp4"],
      ["-i", "/clip.mp4", "-vn", "-c:a", "pcm_s16le", "/decoded.wav"],
      ["-ss", "0.5", "-i", "/clip.mp4", "-t", "1", "-vn", "-c:a", "copy", "/copy.m4a"],
    ]) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({ command: "ffmpeg", args: ["-v", "error", ...args],
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
    }
    const output = parseMp4(await readFuseFile(fs, "/video.mp4"));
    assert.equal(output.durationSeconds, 1);
    assert.equal(output.tracks.find(track => track.type === "video")!.samples.length, 20);
    const track = output.tracks.find(track => track.type === "audio")!;
    assert.equal(track.codecDescriptions[0]!.codecName, "aac");
    const audio = decodeAacTrack(output, track);
    assert.equal(audio.sampleRate, 48000);
    assert.equal(audio.channels, 2);
    // Independent PyAV decoding: 440/660 Hz, RMS 0.2995/0.1940, waveform errors <0.003.
    for (let channel = 0; channel < 2; channel++) {
      const expected = reference.channelData[channel]!.subarray(24000, 72000);
      const actual = audio.channelData[channel]!;
      assert.equal(actual.length, 48000);
      let error = 0, energy = 0;
      for (let i = 0; i < actual.length; i++) {
        error += (actual[i]! - expected[i]!) ** 2;
        energy += expected[i]! ** 2;
      }
      assert.ok(energy > 1000, `channel ${channel} input must be audible`);
      assert.ok(error / energy < 0.01, `channel ${channel} waveform error: ${error / energy}`);
    }
    const decoded = parseWav(await readFuseFile(fs, "/decoded.wav")).tracks[0]!.decodedAudio!;
    const copied = parseMp4(await readFuseFile(fs, "/copy.m4a"));
    const copyAudio = decodeAacTrack(copied, copied.tracks[0]!);
    for (const control of [decoded, copyAudio]) {
      for (const samples of control.channelData) assert.ok(samples.some(value => Math.abs(value) > 0.2));
    }
  } finally { await fs.destroy(); }
});
