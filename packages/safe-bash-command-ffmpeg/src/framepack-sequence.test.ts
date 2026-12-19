import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseMp4 } from "@poe-code/mp4-ast";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";

for (const format of ["yuv444p", "yuv420p"]) {
  for (const [layout, reversed] of [["format=frameseq", false], ["frameseq", true]] as const) {
    it(`framepack=${layout} preserves ${format} samples at twice the input rate`, async () => {
      const size = format === "yuv444p" ? 144 : 72;
      const views = [0, 1].map(view => Array.from({ length: 4 }, (_, frame) => {
        return Buffer.concat([0, 1, 2].map(plane => Buffer.from(
          Array.from({ length: format === "yuv444p" || plane === 0 ? 48 : 12 },
            (_, sample) => (3 + view * 103 + frame * 29 + plane * 67 + sample * 17) % 256))));
      }));
      const volume = Volume.fromJSON({
        "/left": Buffer.concat(views[0]!), "/right": Buffer.concat(views[1]!)
      });
      let diagnostic = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", ...["/left", "/right"].flatMap(path => [
          "-f", "rawvideo", "-pixel_format", format, "-video_size", "8x6", "-framerate", "4", "-i", path
        ]), "-filter_complex", `${reversed ? "[1:v][0:v]" : "[0:v][1:v]"}framepack=${layout}[v]`,
        "-map", "[v]", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "framehash", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, diagnostic);
      const output = volume.readFileSync("/out", "utf8") as string;
      assert.ok(output.includes("#tb 0: 1/8\n"), output);
      assert.ok(output.includes("#dimensions 0: 8x6\n"), output);
      // FFmpeg 7.0.2: L0,R0,L1,R1,..., each unchanged picture occupies one 1/8 s tick.
      const expected = views[0]!.flatMap((_, frame) =>
        (reversed ? [views[1]!, views[0]!] : views).map(view => view[frame]!));
      assert.deepEqual(output.split("\n").filter(line => line && !line.startsWith("#"))
        .map(line => line.split(",").map(field => field.trim())),
      expected.map((frame, index) => ["0", String(index), String(index), "1", String(size),
        createHash("sha256").update(frame).digest("hex")]));
      assert.deepEqual(volume.readFileSync("/left"), Buffer.concat(views[0]!));
      assert.deepEqual(volume.readFileSync("/right"), Buffer.concat(views[1]!));
    });
  }
}

it("framepack=frameseq retains the last pair of decoded H.264 views", async () => {
  const volume = Volume.fromJSON({
    "/left.mp4": readFileSync(new URL("./fixtures/framepack-left.mp4", import.meta.url)),
    "/right.mp4": readFileSync(new URL("./fixtures/framepack-right.mp4", import.meta.url))
  });
  let diagnostic = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-i", "/left.mp4", "-i", "/right.mp4",
      "-filter_complex", "[0:v][1:v]framepack=frameseq[v]", "-map", "[v]", "-c:v", "libx264", "/out.mp4"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, diagnostic);
  const track = parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks[0]!;
  assert.equal(track.width, 16);
  assert.equal(track.height, 16);
  assert.deepEqual(track.samples.map(sample => sample.pts / track.timescale), [0, 0.25, 0.5, 0.75, 1, 1.25]);
  assert.deepEqual(track.samples.map(sample => sample.duration / track.timescale), Array(6).fill(0.25));
});
