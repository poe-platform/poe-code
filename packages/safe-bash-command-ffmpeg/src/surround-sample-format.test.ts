import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.alloc(1536 * 2 * 2);
for (let i = 0; i < 1536; i++) {
  input.writeInt16LE((i % 128 < 64 ? 1 : -1) * 900, i * 4);
  input.writeInt16LE(((i + 13) % 128 < 64 ? 1 : -1) * 600 + (i % 16 < 8 ? 1 : -1) * 200, i * 4 + 2);
}

// Native Linux FFmpeg 7.0.2 direct surround output, interleaved PCM16LE.
for (const [layout, channels, hash] of [
  ["stereo", 2, "de7de99152cc5027430a55bc33a197cb01e3686f994ac3a5f3ba593e5a1c010a"],
  ["quad", 4, "9b2ef890132ea59790450b83f3ecff2c067fbbc499a38990a8907dcb18678a81"],
  ["5.1", 6, "5d4836edd80e965b40d0533891615b540241d1442bf4e4a471e6adaa2ed058da"],
  ["5.1(side)", 6, "54bb44e2689a7d31709a648f6ecab333ce70d1009cf4a2c6be57797b70f2644c"],
  ["7.1", 8, "a5bf27c80041781d532e8935ca407a383d61ed932f12deb50b0cc24748445075"]
] as const) {
  const reverse = `channelmap=map=${Array.from({ length: channels }, (_, i) => channels - i - 1).join("|")}:channel_layout=${layout}`;
  for (const suffix of ["", ",aformat=sample_fmts=s16", ",aformat=sample_fmts=s16p",
    ",aformat=sample_fmts=flt", ",aformat=sample_fmts=fltp",
    `,aformat=sample_fmts=s16,${reverse},${reverse}`]) {
    it(`surround ${layout}${suffix} preserves native PCM16 samples`, async () => {
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
          "-af", `surround=win_size=1024${layout === "5.1" ? "" : `:chl_out=${layout}`}${suffix}`,
          "-f", "s16le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      assert.equal(output.length, 1536 * channels * 2);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    });
  }
}
