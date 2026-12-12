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
  "1:1024": "287033a4cb8481080aa178e9fea6152be3604643e081913ab85b398523cbd2bd",
  "1:32": "ab43508408f697368d70ad00ccbf9557082b4af3393af65d46d2547b27bbd870",
  "1:64": "5f4d9f12a58683f9e64c55134a25ed16d11bcb8934cea7062f5cab68bb8ed69e",
  "1:8192": "152a87827f88e4d8842c6d6408948e55f58443cfd16afb83aba2cda18cdb6b01",
  "2:1024": "c99bc47e02d8efc508f6147bc175f536a638b6e4d5ece3b7b6f684c9e5cd47fa",
  "2:32": "2ec1f6d057f230330ac3df2daf90a98ba28c0451a6f9962d3b687018bd977992",
  "2:64": "645d4580e51f1593023fcbff2195a7b800bd88ccff302847dc0e3357e592da14",
  "2:8192": "fe4c96f865eda0a3c2bf6c3a2d24a133c5df45fa031bab53814cf902fcaa808d"
};

for (const sync of [false, true]) for (const channels of [1, 2]) {
  for (const size of [undefined, 32, 64, 8192, 16, 33, 16384]) {
    it(`${sync ? "sync" : "async"} IMA WAV block_size=${size} with ${channels} channels`, async () => {
      const input = encodeWav({ sampleRate: 8000, channels: Array.from({ length: channels }, (_, ch) =>
        Float64Array.from({ length: 160 }, (_, i) => ((i * channels + ch) * 331 % 60001 - 30000) / 32768)) });
      const volume = Volume.fromJSON({ "/in.wav": Buffer.from(input) });
      const options = ["-c:a", "adpcm_ima_wav", ...(size === undefined ? [] : ["-block_size", String(size)])];
      const args = ["-v", "error", "-i", "/in.wav", ...options, "/out.wav"];
      const invalid = size !== undefined && (size < 32 || size > 8192 || (size & (size - 1)) !== 0);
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
        if (invalid) { assert.notEqual(result.exitCode, 0); assert.match(stderr, /block_size/); return; }
        assert.equal(result.exitCode, 0, stderr);
      }
      const output = volume.readFileSync("/out.wav") as Buffer;
      const align = size ?? 1024;
      const frames = 1 + (align - 4 * channels) * 2 / channels;
      const fmt = output.indexOf("fmt ") + 8;
      const data = output.subarray(output.indexOf("data") + 8);
      assert.equal(output.readUInt16LE(fmt + 12), align);
      assert.equal(output.readUInt16LE(fmt + 18), frames);
      assert.equal(output.readUInt32LE(output.indexOf("fact") + 8), 160);
      assert.equal(data.length, Math.ceil(160 / frames) * align);
      assert.equal(createHash("sha256").update(output).digest("hex"), outputHashes[`${channels}:${size ?? 1024}`]);
    });
  }
}
