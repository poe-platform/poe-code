import assert from "node:assert/strict";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Four opaque frames at 4 fps; colors identify both selected input frames.
const main = Buffer.from(Array.from({ length: 4 * 6 * 4 }, (_, i) => [0, 0, 100 + Math.floor(i / 24), 255]).flat());
const overlay = Buffer.from(Array.from({ length: 4 * 2 * 2 }, (_, i) => [200 + Math.floor(i / 4), 0, 0, 255]).flat());

for (const [name, schedule, options, positions] of [
  ["static default", "", "", [[0, 0], [0, 0], [0, 0], [0, 0]]],
  ["static x", "", "x=2:", [[2, 0], [2, 0], [2, 0], [2, 0]]],
  ["static y", "", "y=2:", [[0, 2], [0, 2], [0, 2], [0, 2]]],
  ["x", "0.25 overlay x 2;", "", [[0, 0], [2, 0], [2, 0], [2, 0]]],
  ["y", "0.25 overlay y 2;", "", [[0, 0], [0, 2], [0, 2], [0, 2]]],
  ["updates", "0.25 overlay x 2;0.5 overlay y 2;0.75 overlay x 4;", "", [[0, 0], [2, 0], [2, 2], [4, 2]]],
  ["init", "0.25 overlay x 2;0.5 overlay y 2;", "eval=init:", [[0, 0], [2, 0], [2, 2], [2, 2]]],
  ["named", "0.26 overlay@tile x 2;", "", [[0, 0], [0, 0], [2, 0], [2, 0]]],
  ["invalid update", "0.25 overlay x 2;0.5 overlay x unknown;0.75 overlay@absent y 2;", "", [[0, 0], [2, 0], [2, 0], [2, 0]]]
] as const) {
  for (const source of schedule ? ["file", "inline"] : ["file"]) {
    it(`overlay ${name} preserves exact pixels and timestamps (${source})`, async () => {
      const expected = Buffer.from(main);
      for (const [frame, [x, y]] of positions.entries()) {
        for (let row = 0; row < 2; row++) {
          expected.set(overlay.subarray(frame * 16 + row * 8, frame * 16 + row * 8 + 8),
            (frame * 24 + (y + row) * 6 + x) * 4);
        }
      }
      for (const format of ["rawvideo", "framecrc"]) {
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/in", main);
          await writeFuseFile(fs, "/in2", overlay);
          await writeFuseFile(fs, "/cmd", new TextEncoder().encode(schedule));
          const sender = schedule ? `[0:v]sendcmd=${source === "file" ? "f=/cmd" : `c='${schedule}'`}[m];[m]` : "[0:v]";
          let stderr = "";
          const result = await createFfmpegCommand().execute({
            fs,
            command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "6x4",
              "-framerate", "4", "-i", "/in", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "2x2",
              "-framerate", "4", "-i", "/in2", "-filter_complex", `${sender}[1:v]overlay${name === "named" ? "@tile" : ""}=${options}format=rgb[out]`,
              "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", format, "/out"],
            cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          const output = Buffer.from(await readFuseFile(fs, "/out"));
          if (format === "rawvideo") assert.deepEqual(output, expected);
          else {
            const lines = output.toString().trim().split("\n");
            assert.ok(lines.includes("#tb 0: 1/4"), output.toString());
            assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
              line.split(",").slice(0, 5).map(value => Number(value.trim()))),
            positions.map((_, frame) => [0, frame, frame, 1, 96]));
          }
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), overlay);
        } finally {
          await fs.destroy();
        }
      }
    });
  }
}
