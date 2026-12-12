import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// Recorded with FFmpeg n9.0.2-39-g7adfbe40dc-20261031.
// Each WAV decoded successfully with the expected padded frame count; its
// encoded payload was byte-identical to the native encoder.
const outputHashes: Record<string, string> = {
  "1:0": "28a39f4626f4717475ea2b94f4e30f231e8a80a4074521cff6228249fd71587c",
  "1:1": "eadf8616bc51f7aa0dae8997f694a8ed82715b9109782aa5b0bb426473c584da",
  "1:2": "2cdb4bd5df8499c24a6792149b4dd3e63ec1a8645200f336067849a1f0ab5498",
  "1:4": "fba0c9314264518cff7ed672d96a001f43ded02f167c311ed257bac629325227",
  "2:0": "c9f36d0cd1cf5fb97c531e80ec2dc0e750d8fea9b8eb43d901bf43ab277f693c",
  "2:1": "14514d1c1fbae1f3d12768fb32b4057bcd4fab689655ea255292086447725d9e",
  "2:2": "3febd1d93ae59b2b81ab9f17e99d5d7420b43c11322d283b3f27e006361d1a67",
  "2:4": "e6b472bceca0adb2c89c2d55013026b02c471318eaf23efd18c715b2af452eb1"
};

for (const sync of [false, true]) for (const channels of [1, 2]) {
  for (const trellis of [0, 1, 2, 4, -1, 17, 1.5]) {
    it(`${sync ? "sync" : "async"} IMA WAV trellis=${trellis} with ${channels} channels`, async () => {
      const input = encodeWav({ sampleRate: 8000, channels: Array.from({ length: channels }, (_, ch) =>
        Float64Array.from({ length: 2100 }, (_, i) => ((i * channels + ch) * 331 % 60001 - 30000) / 32768)) });
      const volume = Volume.fromJSON({ "/in.wav": Buffer.from(input) });
      const options = ["-c:a", "adpcm_ima_wav", "-trellis", String(trellis)];
      const args = ["-v", "error", "-i", "/in.wav", ...options, "/out.wav"];
      const invalid = !Number.isInteger(trellis) || trellis < 0 || trellis > 16;
      if (sync) {
        const run = () => evalSyncFfmpeg(args, undefined,
          path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
        if (invalid) { assert.equal(run(), undefined); assert.equal(volume.existsSync("/out.wav"), false); return; }
        assert.equal(run(), "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args, cwd: "/", env: {}, signal: new AbortController().signal,

          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        if (invalid) { assert.notEqual(result.exitCode, 0); assert.match(stderr, /trellis/); return; }
        assert.equal(result.exitCode, 0, stderr);
      }
      const output = volume.readFileSync("/out.wav") as Buffer;
      const align = 1024;
      const frames = 1 + (align - 4 * channels) * 2 / channels;
      const fmt = output.indexOf("fmt ") + 8;
      const data = output.subarray(output.indexOf("data") + 8);
      assert.equal(output.readUInt16LE(fmt + 12), align);
      assert.equal(output.readUInt16LE(fmt + 18), frames);
      assert.equal(output.readUInt32LE(output.indexOf("fact") + 8), 2100);
      assert.equal(data.length, Math.ceil(2100 / frames) * align);
      assert.equal(createHash("sha256").update(output).digest("hex"), outputHashes[`${channels}:${trellis}`]);
    });
  }
}
