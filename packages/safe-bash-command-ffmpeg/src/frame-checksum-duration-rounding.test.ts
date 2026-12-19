import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 passthrough: llrint rounds retained durations to even, while
// timestamp rescaling rounds half ticks upward. Framestep keeps source duration.
const hashes = [
  "390aeeb2f30c59cb0595ce9f7a1cad55e35280ca32de021815caf3e7211abc24",
  "9047d738dd9dddc68213b4aef41e59f4fa8a5014ad0e6d4fbac5819902f2a5d9",
  "d7697570462f7562b83e81258de0f1e41832e98072e44c36ec8efec46786e24e",
  "93ccf25b78706fdc6a82f98b6b7a1ca441de9d5522fd27d7ed7913c19b6fb944",
  "7b346904f63cc07f1d8cc2d88d7dae08a3f088a0e4159d5214c27a6571a51eb4",
  "4706484582ca019815d7824470954fa03beef340e1335c66367923bab0f2f9c5"
];
for (const [clock, duration, timestamps] of [
  [10, 2, [0, 3, 5, 8, 10, 13]],
  [14, 4, [0, 4, 7, 11, 14, 18]],
  [1000, 250, [0, 250, 500, 750, 1000, 1250]],
  [8, 2, [0, 2, 4, 6, 8, 10]]
] as const) {
  for (const [filter, step] of [["null", 1], ["framestep=3", 3]] as const) {
    it(`rounds retained ${filter} checksum durations at encoder clock 1/${clock}`, async () => {
      const input = Buffer.from("141414142525252536363636474747475858585869696969", "hex");
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "2x2", "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-enc_time_base", `1:${clock}`,
          "-pix_fmt", "gray", "-f", "framehash", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = volume.readFileSync("/out", "utf8") as string;
      assert.ok(output.includes(`#tb 0: 1/${clock}\n`), output);
      const rows = output.trim().split("\n").filter(line => !line.startsWith("#"))
        .map(line => line.split(",").map(field => field.trim()));
      assert.deepEqual(rows, hashes.flatMap((hash, index) => index % step ? [] : [
        ["0", String(timestamps[index]), String(timestamps[index]), String(duration), "4", hash]
      ]));
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}
