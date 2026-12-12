import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// Recorded with FFmpeg n9.0.2-39-g7adfbe40dc-20261031.
// Each container was identified as adpcm_ima_wav and decoded sample-for-sample.
const recordings: Record<string, readonly [string, string]> = {
  "1:9:false": ["4b108def61cc403b862db64d825c85011111fe2ec83ea4d4b3833e335d7734a0", "383ba5eb8798cd090edb3bfa9968d26dd38f76f343fab0de202ef7325108dc7e"],
  "1:9:true": ["c4d881ce057825d19a31ff199d03dc722a34c8eb38ec0a3abf0340b505788422", "3ca239f0f467823b30aed860d8942479245be9c7b9c3a46e81738fd9cbca1dc4"],
  "1:4097:false": ["8c5c03bfda797cba278afab4dd8fdf44091e656f45685feb787093fededa3a79", "a1d346b84f7c969a5280a0b90f726f2ec1357d48a3471c0d706194f478b2c652"],
  "1:4097:true": ["47b3f050b3c1d82a9afa319d9e934790f2f4b25551a090e9e3f138ea8388c2f5", "3e0ab4b8ba415f9f3b3dde2694633cd3584e8073fb0862049515625991216bd4"],
  "2:9:false": ["a664d9e1b28bab9814d341b00d9fedfe68d70a59e287f5ad0c937b336d65cdd6", "9de981cb59cce61c9c3efcb22128ee069f35d6291d06d14a8ce05fdf9cb7d09a"],
  "2:9:true": ["42691617e4387011042ee37847632e02027ab3de9d91da628aad8633191c022f", "97c3d48773d97348890884e964db518cc3f29a073713a9108905035c19b89118"],
  "2:4097:false": ["a55c0c1c0586d996f3f882cc5640936a1f1badbcc46d02c5d74e68a7083e3cd2", "0ac86db44300c38a6cc5eee8edb489756c998922a77ea1d1132346a8ac55487f"],
  "2:4097:true": ["b08bca6acad16729f739e33d8880cd8e582bc8264da59aedab34d6992b2c4fab", "a2543f6681dcef50513de258d211cb40f082cec0af86cc904a8e101cb9bb0497"],
};

for (const sync of [false, true]) {
  for (const channels of [1, 2]) {
    for (const count of [9, 4097]) for (const smallChanges of [false, true]) {
      it(`${sync ? "sync" : "async"} encodes ${count} samples of ${channels}-channel IMA WAV (${smallChanges ? "small" : "large"} changes)`, async () => {
        const samples = smallChanges ? Array.from({ length: 13 }, (_, i) => i - 6)
          : [-32768, -16385, -257, -1, 0, 1, 257, 16385, 32767];
        const input = encodeWav({ sampleRate: 8000, channels: Array.from({ length: channels }, (_, ch) =>
          Float64Array.from({ length: count }, (_, i) => samples[(i + ch) % samples.length]! / 32768)) });
        const volume = Volume.fromJSON({});
        volume.writeFileSync("/in.wav", input);
        const args = ["-bitexact", "-v", "error", "-i", "/in.wav", "-c:a", "adpcm_ima_wav", "/out.wav"];
        if (sync) {
          assert.equal(evalSyncFfmpeg(args, undefined,
            path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
            (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
        } else {
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand(), {
            args, cwd: "/", env: {}, signal: new AbortController().signal,

            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          } as never, volume);
          assert.equal(result.exitCode, 0, stderr);
        }
        const output = volume.readFileSync("/out.wav") as Buffer;
        assert.equal(output.readUInt32LE(16), 20);
        assert.equal(output.readUInt16LE(20), 17);
        assert.equal(output.readUInt16LE(32), 1024);
        assert.equal(output.readUInt16LE(34), 4);
        assert.equal(output.readUInt16LE(36), 2);
        const frames = 1 + (1024 - 4 * channels) * 2 / channels;
        assert.equal(output.readUInt16LE(38), frames);
        assert.equal(output.toString("ascii", 40, 44), "fact");
        assert.equal(output.readUInt32LE(48), count);
        assert.equal(output.toString("ascii", 52, 56), "data");
        assert.equal(output.readUInt32LE(56), Math.ceil(count / frames) * 1024);
        if (smallChanges && channels === 1 && count === 9) {
          // Full native FFmpeg payload, including the padded tail.
          assert.equal(createHash("sha256").update(output.subarray(60)).digest("hex"),
            "dbb373355a474f4324bab2f15bb4b7d46a9cba6fecc5db7f5481c0d894e7f360");
        }
        const [outputHash, pcmHash] = recordings[`${channels}:${count}:${smallChanges}`]!;
        assert.equal(createHash("sha256").update(output).digest("hex"), outputHash);
        const audio = parseWav(output).tracks[0]!.decodedAudio!;
        assert.equal(audio.channelData[0]!.length, Math.ceil(count / frames) * frames);
        const decoded = Buffer.alloc(audio.channelData[0]!.length * channels * 2);
        for (let i = 0; i < audio.channelData[0]!.length; i++) {
          for (let ch = 0; ch < channels; ch++) {
            const sample = audio.channelData[ch]![i]! * 32768;
            assert.ok(Number.isInteger(sample));
            decoded.writeInt16LE(sample, (i * channels + ch) * 2);
          }
        }
        assert.equal(createHash("sha256").update(decoded).digest("hex"), pcmHash);
        if (channels === 1) assert.deepEqual(Array.from(audio.channelData[0]!.slice(0, 3), n => n * 32768),
          smallChanges ? [-6, -6, -5] : [-32768, -32757, -32727]);
      });
    }
  }
}
