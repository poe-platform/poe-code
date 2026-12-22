import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded with FFmpeg 7.0.2. At 8 kHz, offsets of up to eight samples
// change timestamps without compensating PCM; larger offsets pad or trim.
for (const [firstPts, firstCount, lastPts, checksum] of [
  [undefined, 512, 512, "0xd30d1554"],
  [-9, 521, 512, "0xd30d1554"],
  [-8, 512, 504, "0xd30d1554"],
  [-7, 512, 505, "0xd30d1554"],
  [0, 512, 512, "0xd30d1554"],
  [7, 512, 519, "0xd30d1554"],
  [8, 512, 520, "0xd30d1554"],
  [9, 503, 512, "0xf67e06ff"]
] as const) {
  for (const channels of [1, 2]) {
    for (const output of ["framecrc", "pcm", "first-frame"]) {
      it(`keeps same-rate first_pts=${firstPts} packets (${channels} input channels, ${output})`, async () => {
        const input = Buffer.alloc(513 * channels * 2);
        const mono = Buffer.alloc(513 * 2);
        for (let i = 0; i < 513; i++) {
          const sample = (i * 127) % 10007 - 5003;
          const difference = channels === 2 ? (i * 293) % 4011 : 0;
          mono.writeInt16LE(sample, i * 2);
          input.writeInt16LE(sample + difference, i * channels * 2);
          if (channels === 2) input.writeInt16LE(sample - difference, (i * channels + 1) * 2);
        }
        const volume = Volume.fromJSON({});
        volume.writeFileSync("/in", input);
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg",
          args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels), "-i", "/in",
            "-af", `aresample=8000${firstPts === undefined ? "" : `:first_pts=${firstPts}`}${channels === 2 ? ":ochl=mono" : ""}`,
            ...(output === "first-frame" ? ["-frames:a", "1"] : []),
            "-f", output === "framecrc" ? "framecrc" : "s16le", "/out"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        const actual = volume.readFileSync("/out") as Buffer;
        if (output === "framecrc") {
          const rows = actual.toString().split("\n").filter(line => line.startsWith("0,"))
            .map(line => line.split(",").map(value => value.trim()));
          assert.deepEqual(rows, [
            ["0", String(firstPts ?? 0), String(firstPts ?? 0), String(firstCount), String(firstCount * 2), checksum],
            ["0", String(lastPts), String(lastPts), "1", "2", "0x02d501ea"]
          ]);
        } else {
          const expected = firstPts === -9 ? Buffer.concat([Buffer.alloc(18), mono])
            : firstPts === 9 ? mono.subarray(18) : mono;
          assert.deepEqual(actual, output === "first-frame" ? expected.subarray(0, firstCount * 2) : expected);
        }
      });
    }
  }
}
