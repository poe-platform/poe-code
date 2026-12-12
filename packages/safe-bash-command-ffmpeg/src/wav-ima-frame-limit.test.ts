import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

// Recorded with FFmpeg n9.0.2-39-g7adfbe40dc-20261031.
const dataHashes: Record<string, string> = {
  "8000:1:0": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "8000:1:1": "8cf77a8b49441a8c3fe206d3cfcb74c6b39d9bb15a52aba84998f5efdfb7867a",
  "8000:1:2": "8d634ff5a400a6555f3ae85deed260649ba8ebbb9ad233e94d4d436535250c64",
  "8000:2:0": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "8000:2:1": "63dae47e493a4010cb843b1478057a8f1a261c2b3a1787f6f4a00bd6239cb72e",
  "8000:2:2": "6eeb0da0c73212adf8d6dda704b168806bca8e05388935a086f568456226f76b",
  "44100:1:0": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "44100:1:1": "8d634ff5a400a6555f3ae85deed260649ba8ebbb9ad233e94d4d436535250c64",
  "44100:1:2": "8d634ff5a400a6555f3ae85deed260649ba8ebbb9ad233e94d4d436535250c64",
  "44100:2:0": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "44100:2:1": "1f845650e4ae992a6d1fa6d10ed5ea12e421f9d5a4b0774b2dcdad625bd4259d",
  "44100:2:2": "1f845650e4ae992a6d1fa6d10ed5ea12e421f9d5a4b0774b2dcdad625bd4259d"
};

for (const rate of [8000, 44100]) for (const channels of [1, 2]) {
  const blockFrames = channels === 1 ? 2041 : 1017;
  for (const limit of [0, 1, 2]) {
    const count = 4096;
    it(`limits IMA WAV encoding to ${limit} audio frames at ${rate} Hz in ${channels} channels`, async () => {
      const input = Buffer.alloc(count * channels * 2);
      for (let i = 0; i < count * channels; i++) input.writeInt16LE((i * 331) % 60001 - 30000, i * 2);
      const volume = Volume.fromJSON({ "/in.pcm": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-y", "-v", "error", "-f", "s16le", "-ar", String(rate), "-ac", String(channels),
          "-i", "/in.pcm", "-c:a", "adpcm_ima_wav", "-frames:a", String(limit), "/out.wav"],
        cwd: "/", env: {}, signal: new AbortController().signal,

        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out.wav") as Buffer;
      const chunks = new Map<string, Buffer>();
      for (let offset = 12; offset + 8 <= output.length;) {
        const size = output.readUInt32LE(offset + 4);
        chunks.set(output.toString("ascii", offset, offset + 4), output.subarray(offset + 8, offset + 8 + size));
        offset += 8 + size + (size % 2);
      }
      assert.equal(createHash("sha256").update(chunks.get("data")!).digest("hex"), dataHashes[`${rate}:${channels}:${limit}`]);
      assert.equal(chunks.get("fmt ")!.readUInt16LE(18), blockFrames);
      assert.equal(chunks.get("fact")!.readUInt32LE(), Math.max(1, Math.min(count, rate === 44100 && limit > 0 ? 4096 : limit * (channels === 1 ? 2048 : 1024))));
    });
  }
}
