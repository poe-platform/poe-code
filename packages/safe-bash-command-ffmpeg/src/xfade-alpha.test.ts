import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Independently authored 4x2 GBRAP frames: each plane, pixel and frame differs.
const first = Buffer.from(Array.from({ length: 8 * 32 }, (_, i) =>
  (17 + 7 * (i % 32) + 3 * Math.floor(i / 32)) % 180));
const second = Buffer.from(Array.from({ length: 8 * 32 }, (_, i) =>
  (38 + 5 * (i % 32) + 7 * Math.floor(i / 32)) % 240));

for (const pipe of [false, true]) {
  for (const [rate, duration] of [[4, 1], [3, 1], [4, 0.5], [3, 0.5]] as const) {
    for (const transition of ["fade", "wipeleft"]) {
      it(`${transition} preserves GBRAP alpha at ${rate} fps for ${duration}s via ${pipe ? "13-byte stdin chunks" : "files"}`, async () => {
        const volume = Volume.fromJSON({ "/a.raw": first, "/b.raw": second });
        const before = volume.toJSON();
        const chunks: Uint8Array[] = [];
        let stderr = "";
        const options = ["-f", "rawvideo", "-pixel_format", "gbrap", "-video_size", "4x2", "-framerate", String(rate)];
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "error", ...options, "-i", pipe ? "pipe:0" : "/a.raw", ...options, "-i", "/b.raw",
            "-filter_complex", `[0:v][1:v]xfade=transition=${transition}:duration=${duration}:offset=1`,
            "-fps_mode", "passthrough", "-pix_fmt", "gbrap", "-f", "rawvideo", "pipe:1"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () { if (pipe) for (let i = 0; i < first.length; i += 13) yield first.subarray(i, i + 13); })(),
          stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.concat(chunks);
        assert.equal(output.length, (rate + 8) * 32);
        assert.deepEqual(output.subarray(0, (rate + 1) * 32), first.subarray(0, (rate + 1) * 32),
          "pre-transition and transition-start frames retain every authored byte");
        if (rate === 4) assert.equal(output[4 * 32 + 24], 17, "transition-start alpha");

        // FFmpeg n7.0.2 vf_xfade.c FADE_TRANSITION and WIPELEFT_TRANSITION
        // apply the same blend/selection to every plane, including alpha.
        for (let frame = rate + 1; frame < rate + 8; frame++) {
          const elapsed = (frame - rate) / rate;
          const b = second.subarray((frame - rate) * 32, (frame - rate + 1) * 32);
          const actual = output.subarray(frame * 32, (frame + 1) * 32);
          if (elapsed >= duration) {
            assert.deepEqual(actual, b, `post-transition frame ${frame}`);
            continue;
          }
          const a = first.subarray(frame * 32, (frame + 1) * 32);
          const progress = 1 - elapsed / duration;
          for (let p = 0; p < 32; p++) {
            const expected = transition === "fade"
              ? Math.trunc(a[p]! * progress + b[p]! * (1 - progress))
              : p % 4 > Math.trunc(4 * progress) ? b[p]! : a[p]!;
            // The existing fade rounds RGB(A); FFmpeg truncates integer planes.
            assert.ok(Math.abs(actual[p]! - expected) <= (transition === "fade" ? 1 : 0),
              `frame ${frame}, plane ${Math.floor(p / 8)}, pixel ${p % 8}: ${actual[p]} != ${expected}`);
          }
        }
        assert.deepEqual(volume.toJSON(), before);
      });
    }
  }
}
