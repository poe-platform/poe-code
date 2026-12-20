import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture } from "./helpers.js";

// Recorded FFmpeg outputs: three 4x2 frames at 3 fps, swapping (0,0) and (3,1).
// The 10-bit fixture exercises whole little-endian samples in all three planes.
const fixtures = [
  {
    pixelFormat: "gray", frameSize: 8,
    input: "0d203346596c7f923245586b7e91a4b7576a7d90a3b6c9dc",
    swapped: "92203346596c7f0db745586b7e91a432dc6a7d90a3b6c957",
    inputCrc: [135266940, 222561188, 309855436],
    swappedCrc: [196280956, 283575204, 370869452]
  },
  {
    pixelFormat: "yuv444p10le", frameSize: 48,
    input:
      "0d0020003300460059006c007f009200660079008c009f00b200c500d800eb00bf00d200e500f8000b011e0131014401" +
      "3200450058006b007e009100a400b7008b009e00b100c400d700ea00fd001001e400f7000a011d013001430156016901" +
      "57006a007d009000a300b600c900dc00b000c300d600e900fc000f012201350109011c012f014201550168017b018e01",
    swapped:
      "920020003300460059006c007f000d00eb0079008c009f00b200c500d80066004401d200e500f8000b011e013101bf00" +
      "b700450058006b007e009100a400320010019e00b100c400d700ea00fd008b006901f7000a011d01300143015601e400" +
      "dc006a007d009000a300b600c90057003501c300d600e900fc000f012201b0008e011c012f014201550168017b010901",
    inputCrc: [190254032, 976489547, 1227885511],
    swappedCrc: [322374608, 874646603, 1360006087]
  }
];

for (const { pixelFormat, frameSize, input: hex, swapped, inputCrc, swappedCrc } of fixtures) {
  for (const [enable, active] of [
    [undefined, [true, true, true]],
    ["0", [false, false, false]],
    ["1", [true, true, true]],
    ["eq(n,1)", [false, true, false]]
  ] as const) {
    test(`bundled swaprect preserves ${pixelFormat} samples and timing with enable=${enable ?? "default"}`, async t => {
      const input = Buffer.from(hex, "hex");
      const filtered = Buffer.from(swapped, "hex");
      const expected = Buffer.concat(active.map((enabled, frame) =>
        (enabled ? filtered : input).subarray(frame * frameSize, (frame + 1) * frameSize)));
      const fs = await fixture({ "/in": input });
      t.after(() => fs.destroy());
      const filter = "swaprect=w=1:h=1:x1=0:y1=0:x2=3:y2=1" +
        (enable === undefined ? "" : `:enable='${enable}'`);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: new AbortController().signal,
        args: ["-hide_banner", "-nostats", "-v", "error", "-f", "rawvideo",
        "-pix_fmt", pixelFormat, "-s", "4x2", "-r", "3", "-i", "/in",
        "-filter_complex", `[0:v]${filter},split[raw][crc]`,
        "-map", "[raw]", "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", "rawvideo", "/out",
        "-map", "[crc]", "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", "framecrc", "/frames"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      const lines = Buffer.from(await readFuseFile(fs, "/frames")).toString().trim().split("\n");
      assert.ok(lines.includes("#tb 0: 1/3"));
      assert.deepEqual(lines.filter(line => !line.startsWith("#"))
        .map(line => line.split(",").map(value => Number(value.trim()))),
      active.map((enabled, frame) => [0, frame, frame, 1, frameSize, (enabled ? swappedCrc : inputCrc)[frame]]));
    });
  }
}
