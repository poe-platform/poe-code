import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg n7.0.2 framesync.c injects EOF one shared time-base tick after
// the secondary's last PTS. A main frame at that last PTS is still emitted.
// These counts are source-derived, without invoking a native reference tool.
for (const [mainRate, mainCount, overlayRate, overlayCount, count, repeatCount = mainCount] of [
  [2, 4, 4, 4, 2],
  [4, 6, 2, 2, 3],
  [6, 8, 3, 2, 3],
  [4, 2, 2, 4, 2, 5],
  [2, 4, 2, 2, 2]
] as const) {
  for (const option of ["shortest=1", "eof_action=endall", ""]) {
    for (const pipe of [false, true]) {
      it(`overlay ${option || "repeat-last"}: ${mainCount}@${mainRate} + ${overlayCount}@${overlayRate}, ${pipe ? "stdin" : "file"}`, async () => {
        const main = Buffer.from(Array.from({ length: mainCount * 4 * 3 }, () => [16, 32, 48, 255]).flat());
        const overlay = Buffer.from(Array.from({ length: overlayCount * 2 * 2 }, () => [96, 112, 128, 255]).flat());
        const volume = Volume.fromJSON({ "/main.raw": main, "/overlay.raw": overlay });
        const stdout: Uint8Array[] = [];
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg",
          args: ["-v", "error",
            "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "4x3", "-framerate", String(mainRate), "-i", "/main.raw",
            "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "2x2", "-framerate", String(overlayRate), "-i", pipe ? "pipe:0" : "/overlay.raw",
            "-filter_complex", `[0:v][1:v]overlay=x=0:y=0:format=rgb${option ? `:${option}` : ""}`,
            "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {
            if (pipe) for (let offset = 0; offset < overlay.length; offset += 13) yield overlay.subarray(offset, offset + 13);
          })(),
          stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const frame = Buffer.from(Array.from({ length: 12 }, (_, pixel) =>
          pixel % 4 < 2 && pixel < 8 ? [96, 112, 128, 255] : [16, 32, 48, 255]).flat());
        const output = Buffer.concat(stdout);
        assert.equal(output.length / frame.length, option ? count : repeatCount);
        assert.deepEqual(output, Buffer.concat(Array<Buffer>(option ? count : repeatCount).fill(frame)));
        assert.deepEqual(volume.readFileSync("/main.raw"), main);
        assert.deepEqual(volume.readFileSync("/overlay.raw"), overlay);
      });
    }
  }
}
