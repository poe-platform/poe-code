import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: 513 PCM16 samples at 8 kHz, with nine samples
// of first_pts silence included in the input packet before resampling.
for (const [rate, packets] of [
  [4000, [[-5, 244, 0xaf3f02a4], [240, 1, 0x01e00167], [241, 16, 0x895717a3]]],
  [11025, [[-12, 696, 0x8f57c857], [684, 2, 0x088f0349], [686, 22, 0xd59f214f]]],
  [16000, [[-18, 1010, 0x0029f7bb], [992, 2, 0x083f0325], [994, 32, 0x5304309d]]]
] as const) {
  for (const channels of [1, 2]) {
    test(`bundled aresample includes first_pts padding at ${rate} Hz (${channels} channels)`, async () => {
      const input = Buffer.alloc(513 * channels * 2);
      for (let i = 0; i < 513; i++) {
        const sample = (i * 127) % 10007 - 5003;
        const difference = channels === 2 ? (i * 293) % 4011 : 0;
        input.writeInt16LE(sample + difference, i * channels * 2);
        if (channels === 2) input.writeInt16LE(sample - difference, i * 4 + 2);
      }
      const expected = packets.map(([pts, duration, crc]) => [0, pts, pts, duration, duration * 2, crc]);
      async function convert(format: string, firstFrame = false, firstPts = -9) {
        const fs = createMemoryFuseFileSystem();
        let stderr = "", reserved = 0, checks = 0;
        try {
          await writeFuseFile(fs, "/in", input);
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000",
              "-ac", String(channels), "-i", "/in", "-af",
              `aresample=${rate}:first_pts=${firstPts}${channels === 2 ? ":ochl=mono" : ""}`,
              ...(firstFrame ? ["-frames:a", "1"] : []), "-f", format, "/out"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            checkBudget() { checks++; },
            memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.ok(checks > 0);
          assert.equal(reserved, 0);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
          return Buffer.from(await readFuseFile(fs, "/out"));
        } finally { await fs.destroy(); }
      }
      const framecrc = (await convert("framecrc")).toString().trim().split("\n");
      assert.ok(framecrc.includes(`#tb 0: 1/${rate}`));
      const actual = framecrc.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number));
      if (channels === 2 && rate === 16000) {
        // The recorded stereo SIMD path rounds sample 727 to -10; scalar
        // remixing matches the mono recording's -9. Both retain identical timing.
        assert.ok([0x0029f7bb, 0xfde4f7ba].includes(actual[0]![5]!));
        expected[0]![5] = actual[0]![5]!;
      }
      assert.deepEqual(actual, expected);

      const pcm = await convert("s16le");
      assert.equal(pcm.length, packets.reduce((length, [, duration]) => length + duration * 2, 0));
      let offset = 0;
      for (const packet of expected) {
        const end = offset + packet[4]!;
        // framecrc uses zero-initialized Adler-32, also checking all unbounded PCM.
        let a = 0, b = 0;
        for (const byte of pcm.subarray(offset, end)) {
          a = (a + byte) % 65521; b = (b + a) % 65521;
        }
        assert.equal(b * 65536 + a, packet[5]);
        offset = end;
      }
      assert.deepEqual(await convert("s16le", true), pcm.subarray(0, packets[0][1] * 2));

      if (rate === 16000) {
        for (const [firstPts, hash] of [
          [0, "5b11dcbcfb6000e19b73465715dbfd27820b317497792cad6ea5b136dc8c8c9a"],
          [9, "6eb6cae95954a012040c3043486ca5c945b381ef1723b0593207482de43f0ba5"]
        ] as const) {
          const control = await convert("s16le", false, firstPts);
          assert.equal(control.length, (1026 - firstPts * 2) * 2);
          if (channels === 1) assert.equal(createHash("sha256").update(control).digest("hex"), hash);
          const first = await convert("s16le", true, firstPts);
          assert.equal(first.length, (992 - firstPts * 2) * 2);
          assert.deepEqual(first, control.subarray(0, first.length));
        }
      }
    });
  }
}
