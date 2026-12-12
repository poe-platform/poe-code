import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { allMediaAsts, serializeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";

// FFmpeg n9.0.2-39-g7adfbe40dc-20261031: representative resampled stereo frames.
const resampledFrames = [
  [0, -32716, -32638],
  [1, -32466, -32388],
  [2, -32140, -32062],
  [3, -31837, -31759],
  [4, -31519, -31441],
  [8, -30275, -30197],
  [16, -27784, -27706],
  [31, -23111, -23033],
  [63, -13143, -13065],
  [127, 6794, 6872],
  [255, -18868, -18790],
  [511, -4656, -4578],
  [1023, 23768, 23846],
  [2047, 15080, 15158],
  [3071, 6392, 6470],
  [4095, -2293, -2215],
  [4096, -1988, -1910],
  [4097, -1667, -1589],
  [4098, -1370, -1292],
  [4099, -1031, -953],
] as const;

for (const flags of [[], ["-ar", "4000"], ["-ac", "1"]]) {
  it(`narrows decoded ALAC like native FFmpeg with ${flags.join(" ") || "no processing"}`, async () => {
    const pcm = Buffer.alloc(8200 * 2 * 3);
    for (let i = 0; i < 8200 * 2; i++) pcm.writeIntLE((i * 19937) % 16777216 - 8388608, i * 3, 3);
    const raw = allMediaAsts().find(plugin => plugin.id === "s24le")!;
    const input = serializeMp4(raw.parse(pcm, { sampleRate: 8000, channels: 2 }), { audioCodec: "alac" });
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/input.m4a", input);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-i", "/input.m4a", ...flags, "-f", "s16le", "/output"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/output") as Buffer;
    if (flags.includes("-ar")) {
      assert.equal(output.length, 4100 * 2 * 2);
      // Native resampling kernels may round by one PCM16 level across CPUs.
      for (const [frame, left, right] of resampledFrames) {
        for (const [channel, reference] of [left, right].entries()) {
          const actual = output.readInt16LE(frame * 4 + channel * 2);
          assert.ok(Math.abs(actual - reference) <= 1, `frame ${frame}, channel ${channel}: ${actual} vs ${reference}`);
        }
      }
    } else {
      assert.equal(output.length, flags.includes("-ac") ? 16400 : 32800);
      assert.equal(createHash("sha256").update(output).digest("hex"), flags.includes("-ac")
        ? "c4ae08b1a848f4725c2a5358cd5f312aa053a900ada184e4489f428b0987a4f1"
        : "c8d042fdcee5d06535994350fdf7e6f5118ccac6b82b5622842fc4c59a83e93c");
    }
  });
}
