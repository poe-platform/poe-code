import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { parseRawVideo, serializeRawVideo } from "./rawvideo.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/rawvideo-planar-alpha.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 alpha bytes, identical with scalar and threaded conversion.
// RGB differences are deliberately outside these assertions.
for (const { size, pattern, input, alphaFloatLE } of references) {
  it(`widens planar GBRAP8 alpha for ${size} ${pattern} float output`, async () => {
    const bytes = inflateSync(Buffer.from(input, "base64"));
    const volume = Volume.fromJSON({ "/in": bytes });
    const stderr: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gbrap", "-video_size", size,
        "-framerate", "4", "-i", "/in", "-vf", "null", "-fps_mode", "passthrough",
        "-pix_fmt", "gbrapf32le", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr.push(data); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    const output = volume.readFileSync("/out") as Buffer;
    const pixels = Number(size.split("x")[0]) ** 2;
    assert.equal(output.length, pixels * 16 * 2);
    for (let frame = 0; frame < 2; frame++) {
      for (let pixel = 0; pixel < pixels; pixel++) {
        const alpha = bytes[frame * pixels * 4 + pixels * 3 + pixel]!;
        const offset = frame * pixels * 16 + pixels * 12 + pixel * 4;
        assert.equal(output.subarray(offset, offset + 4).toString("hex"),
          (alphaFloatLE as Record<string, string>)[alpha], `frame ${frame}, alpha ${alpha}, pixel ${pixel}`);
      }
    }
  });
}

it("keeps packed RGBA8 alpha expansion separate", async () => {
  const input = Uint8Array.from([0, 1, 2, 15, 63, 127, 128, 192, 254, 255].flatMap(alpha => [0, 0, 0, alpha]));
  const budget = new MediaBudgetTracker();
  const track = parseRawVideo(input, "10x1", "rgba", 4, budget).tracks[0]!;
  const output = await serializeRawVideo(track, undefined, "gbrapf32le", budget);
  assert.equal(Buffer.from(output.subarray(120)).toString("hex"),
    "000000008000803b8000003cf1c0703dfdf07c3efff8fe3e8080003fc1c0403ffffc7e3f00fd7f3f");
});

it("checks the float output limit before allocating or emitting a frame", async () => {
  const budget = new MediaBudgetTracker({ maxOutputBytes: 63 });
  const track = parseRawVideo(new Uint8Array(16), "2x2", "gbrap", 4, budget).tracks[0]!;
  await assert.rejects(serializeRawVideo(track, undefined, "gbrapf32le", budget), /maxOutputBytes/);
});
