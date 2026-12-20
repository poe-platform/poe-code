import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Two 2x4 frames at 5 fps. Recorded FFmpeg writable-frame row mappings:
// bff -> tff: [1, 2, 3, 2]; tff -> bff: [1, 0, 1, 2].
// The 10-bit fixture includes low bits that an RGBA round trip would lose.
const fixtures = [
  { pixelFormat: "gray", input: "1320303d4d5a6a77424f5f6c7c8999a6", planes: 1, stride: 2 },
  { pixelFormat: "yuv444p10le", input:
    "e903000024003b005f0076009a00b10072008900ad00c400e800ff0023013a01fb00120136014d0171018801ac01c301" +
    "5a0071009500ac00d000e7000b012201e300fa001e013501590170019401ab016c018301a701be01e201f9011d023402",
  planes: 3, stride: 4 }
];

for (const { pixelFormat, input: hex, planes, stride } of fixtures) for (const target of ["tff", "bff"]) {
  test(`bundled fieldorder timeline preserves ${pixelFormat} samples, timing and metadata to ${target}`, async () => {
    const input = Buffer.from(hex, "hex");
    const frameSize = planes * stride * 4;
    const rows = target === "tff" ? [1, 2, 3, 2] : [1, 0, 1, 2];
    const source = target === "tff" ? "bff" : "tff";
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      for (const [enable, active] of [["0", [false, false]], ["1", [true, true]], ["eq(n,1)", [false, true]]] as const) {
        const expected = Buffer.concat(active.flatMap((enabled, frame) =>
          Array.from({ length: planes }, (_, plane) => (enabled ? rows : [0, 1, 2, 3]).map(row => {
            const offset = frame * frameSize + (plane * 4 + row) * stride;
            return input.subarray(offset, offset + stride);
          })).flat()));
        for (const format of ["rawvideo", "framecrc"]) {
          let stderr = "";
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            args: ["-hide_banner", "-nostats", "-v", "info", "-y", "-f", "rawvideo", "-pix_fmt", pixelFormat,
              "-s", "2x4", "-r", "5", "-i", "/in", "-vf",
              `swaprect=0:0:0:0:0:0,setfield=${source},fieldorder=${target}:enable='${enable}',showinfo`,
              "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          const output = Buffer.from(await readFuseFile(fs, "/out"));
          if (format === "rawvideo") assert.deepEqual(output, expected, `enable=${enable}`);
          else {
            const lines = output.toString().trim().split("\n");
            assert.ok(lines.includes("#tb 0: 1/5"));
            assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())),
              active.map((_, frame) => {
                let sum = 0, weighted = 0;
                for (const value of expected.subarray(frame * frameSize, (frame + 1) * frameSize)) {
                  sum = (sum + value) % 65521;
                  weighted = (weighted + sum) % 65521;
                }
                return ["0", String(frame), String(frame), "1", String(frameSize),
                  `0x${(weighted * 65536 + sum).toString(16).padStart(8, "0")}`];
              }));
          }
          const info = stderr.split("\n").filter(line => line.includes("showinfo") && line.includes(" n:"));
          assert.equal(info.length, 2, stderr);
          for (const [frame, enabled] of active.entries()) {
            const order = enabled ? target : source;
            assert.ok(info[frame]!.includes(` i:${order === "tff" ? "T" : "B"} `), info[frame]);
            assert.ok(info[frame]!.includes(` pts_time:${frame / 5} `), info[frame]);
          }
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}
