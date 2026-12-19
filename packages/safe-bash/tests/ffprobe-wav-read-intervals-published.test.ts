import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg 7.0.2 PCM WAV reference: seeking starts a new packet grid at the
// requested sample, retaining the demuxer's packet size and a short final packet.
for (const [rate, defaultSamples] of [[8000, 512], [16000, 1024], [32000, 2048],
  [44100, 4096], [48000, 4096], [96000, 8192]] as const) {
  test(`bundled ffprobe seeks PCM WAV to the requested sample at ${rate} Hz`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const channels of [1, 2]) for (const maxSize of [undefined, 600, 4096]) {
        const block = channels * 2;
        const packetSamples = maxSize === undefined ? defaultSamples : maxSize / block;
        const length = 2 * packetSamples + rate / 100 + 19;
        const bytes = encodeWav({ sampleRate: rate,
          channels: Array.from({ length: channels }, () => new Float64Array(length)) });
        assert.equal(bytes.length, 44 + length * block);
        await writeFuseFile(fs, "/input.wav", bytes);
        for (const start of [undefined, 0, 0.01]) for (const section of ["packet", "frame"]) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand().execute({
            command: "ffprobe", args: ["-v", "error",
              ...(maxSize === undefined ? [] : ["-max_size", String(maxSize)]),
              ...(start === undefined ? [] : ["-read_intervals", `${start}%+#3`]),
              "-show_entries", section === "packet" ? "packet=pts,pos,size,duration"
                : "frame=pts,pkt_pos,pkt_size,duration,nb_samples", "-of", "json", "/input.wav"],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {} },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          const label = `${rate} Hz, ${channels} channels, max_size=${maxSize ?? "default"}, start=${start ?? "none"}, ${section}`;
          assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
          assert.equal(stderr, "", label);
          const expected = [];
          for (let pts = (start ?? 0) * rate; pts < length && (start === undefined || expected.length < 3); pts += packetSamples) {
            const duration = Math.min(packetSamples, length - pts);
            const pos = String(44 + pts * block), size = String(duration * block);
            expected.push(section === "packet" ? { pts, pos, size, duration }
              : { pts, pkt_pos: pos, pkt_size: size, duration, nb_samples: duration });
          }
          assert.deepEqual(JSON.parse(stdout)[`${section}s`], expected, label);
        }
      }
    } finally {
      await fs.destroy();
    }
  });
}
