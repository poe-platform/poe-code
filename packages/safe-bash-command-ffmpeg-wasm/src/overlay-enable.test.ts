import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Changing opaque colors identify the selected frame from each 4 fps input.
const main = Buffer.from(Array.from({ length: 4 * 24 }, (_, pixel) =>
  [0, 0, 100 + Math.floor(pixel / 24), 255]).flat());
const overlay = Buffer.from(Array.from({ length: 4 * 4 }, (_, pixel) =>
  [200 + Math.floor(pixel / 4), 0, 0, 255]).flat());

for (const [name, enable, commands, visible, mainCount = 4, overlayCount = 4, options = ""] of [
  ["default", "", "", [true, true, true, true]],
  ["enabled", "1", "", [true, true, true, true]],
  ["disabled", "0", "", [false, false, false, false]],
  ["alternating", "mod(n,2)", "", [false, true, false, true]],
  ["disable command", "", "0.25 overlay enable 0;", [true, false, false, false]],
  ["toggle commands", "", "0.25 overlay enable 0;0.5 overlay enable 1;", [true, false, true, true]],
  ["enable command", "0", "0.5 overlay enable 1;", [false, false, true, true]],
  ["main EOF", "", "0.25 overlay enable 0;", [true, false, false, false], 2],
  ["secondary EOF", "", "0.25 overlay enable 0;0.5 overlay enable 1;", [true, false, true, true], 4, 2],
  ["shortest", "", "0.25 overlay enable 0;", [true, false], 4, 2, ":shortest=1"],
  ["no repeat", "", "0.25 overlay enable 0;0.5 overlay enable 1;", [true, false, false, false], 4, 2, ":repeatlast=0"]
] as const) {
  test(`overlay honors ${name} without changing frame timing`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const input = main.subarray(0, mainCount * 96);
      const secondary = overlay.subarray(0, overlayCount * 16);
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", secondary);
      await writeFuseFile(fs, "/cmd", Buffer.from(commands));
      const expected = Buffer.concat(visible.map((_, frame) => {
        const start = Math.min(frame, mainCount - 1) * 96;
        return main.subarray(start, start + 96);
      }));
      for (const [frame, enabled] of visible.entries()) {
        if (!enabled) continue;
        for (let row = 0; row < 2; row++) {
          const start = Math.min(frame, overlayCount - 1) * 16 + row * 8;
          expected.set(overlay.subarray(start, start + 8),
            frame * 96 + row * 24);
        }
      }
      const sender = commands ? "[0:v]sendcmd=f=/cmd[m];[m]" : "[0:v]";
      const graph = `${sender}[1:v]overlay=format=rgb${options}${enable ? `:enable='${enable}'` : ""}[out]`;
      for (const format of ["rawvideo", "framecrc"]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-y",
            "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "6x4", "-framerate", "4", "-i", "/in",
            "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "2x2", "-framerate", "4", "-i", "/in2",
            "-filter_complex", graph, "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", format, "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        if (format === "rawvideo") assert.deepEqual(output, expected);
        else {
          const lines = output.toString().trim().split("\n");
          assert.ok(lines.includes("#tb 0: 1/4"), output.toString());
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
            line.split(",").slice(0, 5).map(value => Number(value.trim()))),
          visible.map((_, frame) => [0, frame, frame, 1, 96]));
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), secondary);
    } finally {
      await fs.destroy();
    }
  });
}

for (const buffered of [false, true]) {
  test(`sendcmd preserves ${buffered ? "buffered" : "direct"} single-input command delivery`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", main);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba",
          "-video_size", "6x4", "-framerate", "4", "-i", "/in", "-vf",
          `sendcmd=c='0.25 negate enable 0;',${buffered ? "reverse," : ""}negate`,
          "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const expected = buffered ? Buffer.concat([3, 2, 1, 0].map(frame => main.subarray(frame * 96, (frame + 1) * 96)))
        : main.map((byte, index) => index < 96 && index % 4 !== 3 ? 255 - byte : byte);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    } finally {
      await fs.destroy();
    }
  });
}
