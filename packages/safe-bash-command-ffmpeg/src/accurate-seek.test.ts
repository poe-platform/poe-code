import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import rawSeekCases from "./raw-accurate-seek-cases.json" with { type: "json" };

const samples = [100, 200, 300, 400, 500, 600];
// Native FFmpeg 7.0.2: late seeks trim only the first repeated pass.
for (const { format, channels, inputHex, expected: recorded } of [
  { format: "wav", channels: 1, inputHex: "", expected: null },
  { format: "s16le", channels: 1, inputHex: "6400c8002c019001f4015802", expected: null },
  ...rawSeekCases
]) {
  for (const sync of [false, true]) {
    for (const [flags, expected] of (recorded
      ? [[["-stream_loop", "1", "-ss", "0.004", "-accurate_seek"], recorded]] as const
      : [
        [["-stream_loop", "1", "-ss", "0.004", "-noaccurate_seek"], [500, 600, ...samples]],
        [["-stream_loop", "1", "-ss", "0.004", "-accurate_seek"], [500, 600, 300, 400, 500, 600]],
        [["-stream_loop", "1", "-ss", "0.004", "-noaccurate_seek", "-accurate_seek"], [500, 600, 300, 400, 500, 600]],
        [["-stream_loop", "1", "-ss", "0.004", "-accurate_seek", "-noaccurate_seek"], [500, 600, ...samples]],
        [["-stream_loop", "1", "-ss", "0.004"], [500, 600, 300, 400, 500, 600]],
        [["-stream_loop", "2", "-ss", "0.004", "-accurate_seek"], [500, 600, 300, 400, 500, 600, ...samples]],
        [["-stream_loop", "1", "-ss", "0.005", "-accurate_seek"], [600, 500, 600]],
        [["-stream_loop", "1", "-ss", "0.002", "-accurate_seek"], [300, 400, 500, 600, ...samples]],
        [["-ss", "0.004", "-noaccurate_seek"], [500, 600]],
        [["-ss", "0.004", "-accurate_seek"], [500, 600]],
        [["-stream_loop", "0", "-noaccurate_seek"], samples],
        [["-stream_loop", "0", "-accurate_seek"], samples],
        [["-stream_loop", "0"], samples]
      ] as const)) {
      it(`${sync ? "sync" : "async"} ${format}/${channels} input ${flags.join(" ")}`, async () => {
        const volume = Volume.fromJSON({});
        volume.writeFileSync("/in", format === "wav" ? encodeWav({ sampleRate: 1000,
          channels: [Float64Array.from(samples, sample => sample / 32768)] })
          : Buffer.from(inputHex, "hex"));
        const args = ["-v", "error",
          ...(format === "wav" ? [] : ["-f", format, "-ar", "1000", "-ac", String(channels)]),
          ...flags, "-i", "/in", "-f", "s16le", sync ? "/out.raw" : "pipe:1"];
        let bytes: Buffer;
        if (sync) {
          const result = evalSyncFfmpeg(args, undefined,
            path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
            (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
          assert.equal(result, "");
          bytes = volume.readFileSync("/out.raw") as Buffer;
        } else {
          const chunks: Uint8Array[] = [];
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand(), {
            args, cwd: "/", env: {}, signal: new AbortController().signal,

            stdin: (async function* () {})(),
            stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          } as never, volume);
          assert.equal(result.exitCode, 0, stderr);
          bytes = Buffer.concat(chunks);
        }
        assert.deepEqual(Array.from({ length: bytes.length / 2 }, (_, i) => bytes.readInt16LE(i * 2)), expected);
      });
    }
  }
}

for (const flag of ["-accurate_seek", "-noaccurate_seek"]) {
  for (const outputOption of [false, true]) {
    it(`${flag} ${outputOption ? "rejects output placement" : "resets before the next input"}`, async () => {
      const volume = Volume.fromJSON({});
      volume.writeFileSync("/in.wav", encodeWav({ sampleRate: 1000,
        channels: [Float64Array.from(samples, sample => sample / 32768)] }));
      const args = ["-v", "error", ...(outputOption
        ? ["-i", "/in.wav", flag]
        : [flag, "-i", "/in.wav", "-stream_loop", "1", "-ss", "0.004", "-i", "/in.wav", "-map", "1:a"]),
        "-f", "s16le", "pipe:1"];
      const chunks: Uint8Array[] = [];
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,

        stdin: (async function* () {})(),
        stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, outputOption ? 234 : 0, stderr);
      const bytes = Buffer.concat(chunks);
      assert.deepEqual(Array.from({ length: bytes.length / 2 }, (_, i) => bytes.readInt16LE(i * 2)),
        outputOption ? [] : [500, 600, 300, 400, 500, 600]);
    });
  }
}

for (const sync of [false, true]) {
  for (const [path, codec] of [["/in", "copy"], ["pipe:0", "pcm_s16le"]] as const) {
    it(`${sync ? "sync" : "async"} retains loop preroll for ${path} with ${codec}`, async () => {
      const input = Buffer.from("6400c8002c019001f4015802", "hex");
      const volume = Volume.fromJSON({ "/in": input });
      const args = ["-v", "error", "-f", "s16le", "-ar", "1000", "-ac", "1",
        "-stream_loop", "1", "-ss", "0.004", "-accurate_seek", "-i", path,
        "-c:a", codec, "-f", "s16le", "/out"];
      if (sync) {
        const result = evalSyncFfmpeg(input, args,
          file => volume.existsSync(file) ? volume.readFileSync(file) as Buffer : undefined,
          (file, bytes) => { volume.writeFileSync(file, bytes); return true; });
        if (codec === "copy") {
          assert.equal(result, undefined);
          assert.equal(volume.existsSync("/out"), false);
          return;
        }
        assert.equal(result, "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () { yield input; })(),
          stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
      }
      const bytes = volume.readFileSync("/out") as Buffer;
      assert.deepEqual(Array.from({ length: bytes.length / 2 }, (_, i) => bytes.readInt16LE(i * 2)),
        [500, 600, ...samples]);
    });
  }
}
