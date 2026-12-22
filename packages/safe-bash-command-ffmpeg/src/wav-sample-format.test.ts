import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const pcm = Buffer.alloc(4096 * 2 * 2);
for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(i - 4096, i * 2);

// Recorded FFmpeg 7.0.2 behavior: pcm_s16le accepts s16 and rejects s32
// with exit 234 and no output bytes, including when muxed into WAV.
for (const input of ["file", "stream", "sync"]) {
  for (const [codec, format, channels, success] of [
    ["pcm_s16le", "s16", 2, true],
    ["pcm_s16le", "s32", 2, false],
    ["pcm_s16le", "s16p", 1, true],
    ["pcm_s16le", "s16p", 2, false],
    [undefined, "s32", 2, false],
    ["pcm_s32le", "s32", 2, true],
    ["pcm_s32le", "s16", 2, false],
    ["copy", "s32", 2, true]
  ] as const) {
    it(`${input} WAV ${codec ?? "default encoder"} ${success ? "accepts" : "rejects"} ${format} (${channels} channels)`, async () => {
      const volume = Volume.fromJSON({ "/in": pcm });
      const stdout: Uint8Array[] = [];
      let stderr = "";
      const args = ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
        "-i", input === "stream" ? "pipe:0" : "/in", ...(codec ? ["-c:a", codec] : []),
        "-sample_fmt", format, "-f", "wav", input === "stream" ? "pipe:1" : "/out"];
      if (input === "sync") {
        assert.equal(evalSyncFfmpeg(args, undefined,
          path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), success ? "" : undefined);
      } else {
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: { FFMPEG_DATADIR: "/" }, signal: new AbortController().signal,
          stdin: (async function* () { yield pcm; })(),
          stdout: { async write(bytes) { stdout.push(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, success ? 0 : 234, stderr);
      }
      const output = input === "stream" ? Buffer.concat(stdout)
        : volume.existsSync("/out") ? volume.readFileSync("/out") as Buffer : Buffer.alloc(0);
      if (success) {
        assert.equal(stderr, "");
        assert.equal(output.toString("ascii", 0, 4), "RIFF");
        const data = output.indexOf("data");
        assert.ok(data > 0);
        const expected = codec === "pcm_s32le" ? Buffer.alloc(pcm.length * 2) : pcm;
        if (codec === "pcm_s32le") {
          for (let i = 0; i < pcm.length / 2; i++) expected.writeInt32LE(pcm.readInt16LE(i * 2) * 65536, i * 4);
        }
        assert.deepEqual(output.subarray(data + 8), expected);
      } else {
        assert.equal(output.length, 0);
        if (input !== "sync") assert.ok(stderr.includes(`Specified sample format ${format} is not supported by the ${codec ?? "pcm_s16le"} encoder`), stderr);
      }
    });
  }
}
