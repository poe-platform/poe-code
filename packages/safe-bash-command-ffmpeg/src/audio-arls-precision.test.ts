import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaTrack } from "@poe-code/mp4-ast";
import fixture from "./fixtures/arls-precision.json" with { type: "json" };
import { recursiveLeastSquaresAudio } from "./audio-arls.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2: 256 stereo PCM16 frames at 8 kHz, packed as f32le.
// Native float and double differ in 131 samples by at most 1.4901161e-8.
// Allow scalar/SIMD reduction differences; inspect unpacked precision below.
for (const { precision, expectedHex } of fixture.cases) {
  it(`arls ${precision} matches the complete native stereo float32 response`, async () => {
    const volume = Volume.fromJSON({
      "/in": Buffer.from(fixture.inputHex, "hex"),
      "/in1": Buffer.from(fixture.desiredHex, "hex")
    });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in1",
        "-filter_complex", `[0:a][1:a]arls=order=4${precision === "auto" ? "" : ":precision=double"}[out]`,
        "-map", "[out]", "-f", "f32le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = volume.readFileSync("/out") as Buffer;
    const expected = Buffer.from(expectedHex, "hex");
    assert.equal(output.length, expected.length);
    for (let offset = 0; offset < expected.length; offset += 4) {
      assert.ok(Math.abs(output.readFloatLE(offset) - expected.readFloatLE(offset)) <= 2e-7,
        `${precision} sample ${offset / 4}: ${output.readFloatLE(offset)} != ${expected.readFloatLE(offset)}`);
    }
  });
}

it("selects double channel storage and accumulation independently of float32 packing", async () => {
  const track = (hex: string): MediaTrack => {
    const pcm = Buffer.from(hex, "hex");
    return { id: 1, type: "audio", handlerType: "soun", language: "und", enabled: true,
      codecDescriptions: [], timescale: 8000, duration: 256, samples: [],
      decodedAudio: { sampleRate: 8000, channels: 2,
        channelData: [0, 1].map(channel => Float32Array.from({ length: 256 },
          (_, frame) => pcm.readInt16LE(frame * 4 + channel * 2) / 32768)) }
    };
  };
  const first = track(fixture.inputHex), desired = track(fixture.desiredHex);
  const single = await recursiveLeastSquaresAudio(first, desired, "arls=order=4", new MediaBudgetTracker());
  const double = await recursiveLeastSquaresAudio(first, desired, "arls=order=4:precision=double", new MediaBudgetTracker());
  for (let channel = 0; channel < 2; channel++) {
    const floats = single.decodedAudio!.channelData[channel]!;
    const doubles = double.decodedAudio!.channelData[channel]!;
    assert.ok(floats instanceof Float32Array);
    assert.ok(doubles instanceof Float64Array);
    assert.ok(doubles.some(value => value !== Math.fround(value)), "double arithmetic survives before PCM packing");
    assert.ok(doubles.some((value, index) => Math.fround(value) !== floats[index]), "precision changes accumulation");
  }
});
