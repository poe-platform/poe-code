import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg n7 rows: split retains the sibling's reference; swaprect
// requests writable input even when its rectangle has zero width and height.
const cases = [
  { filter: "null", rows: [0, 1, 2, 3] },
  { filter: "setfield=prog,fieldorder=tff", rows: [0, 1, 2, 3] },
  { filter: "setfield=tff,fieldorder=tff", rows: [0, 1, 2, 3] },
  { filter: "setfield=bff,fieldorder=tff", rows: [1, 2, 3, 1] },
  { filter: "setfield=tff,fieldorder=bff", rows: [2, 0, 1, 2] },
  { filter: "swaprect=0:0:0:0:0:0,setfield=bff,fieldorder=tff", rows: [1, 2, 3, 2] },
  { filter: "swaprect=0:0:0:0:0:0,setfield=tff,fieldorder=bff", rows: [1, 0, 1, 2] }
];
const frames = [0, 80].map(offset => Buffer.from([10, 11, 20, 21, 30, 31, 40, 41].map(value => value + offset)));

for (const { filter, rows } of cases) for (const format of ["rawvideo", "framecrc"]) {
  it(`fieldorder shared input: ${filter} (${format})`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.concat(frames) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s", "2x4", "-r", "5", "-i", "/in",
        "-filter_complex", `[0:v]split=2[a][b];[a]${filter}[c];[c][b]hstack=inputs=2[out]`,
        "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", format, "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const expected = frames.map(frame => Buffer.concat(rows.flatMap((source, row) => [
      frame.subarray(source * 2, source * 2 + 2), frame.subarray(row * 2, row * 2 + 2)
    ])));
    const output = volume.readFileSync("/out") as Buffer;
    if (format === "rawvideo") assert.deepEqual(output, Buffer.concat(expected));
    else {
      const lines = output.toString().split("\n");
      assert.ok(lines.includes("#tb 0: 1/5"));
      const packets = lines.filter(line => line && !line.startsWith("#")).map(line => line.split(",").map(value => value.trim()));
      assert.deepEqual(packets, expected.map((frame, index) => {
        let sum = 0;
        let weighted = 0;
        for (const value of frame) { sum = (sum + value) % 65521; weighted = (weighted + sum) % 65521; }
        return ["0", String(index), String(index), "1", "16", `0x${(weighted * 65536 + sum).toString(16).padStart(8, "0")}`];
      }));
    }
  });
}
