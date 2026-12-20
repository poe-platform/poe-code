import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import images from "./fixtures/jpeg-jps.json" with { type: "json" };

// Recorded FFprobe 5.1.4 frame projections for VRex JPS stereo descriptors.
for (const [sampling, hex] of Object.entries(images)) {
  test(`bundled ffprobe preserves JPEG ${sampling} stereo layouts, eye orders and controls`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const jpeg = Buffer.from(hex, "hex");
    await writeFuseFile(fs, "/plain.jpg", jpeg);
    for (const layout of [1, 2, 3]) for (const flags of [0, 4]) {
      const descriptor = Buffer.from([255, 227, 0, 16, 95, 74, 80, 83, 74, 80, 83, 95, 0, 4, 0, flags, layout, 1]);
      const input = Buffer.concat([jpeg.subarray(0, 2), descriptor, jpeg.subarray(2)]);
      await writeFuseFile(fs, "/in.jpg", input);
      for (const selection of ["frame=width,height:frame_side_data", "frame=width:frame_side_data=side_data_type"]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: input.length, maxOutputBytes: 8192
        } }).execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries", selection, "-of", "json", "/in.jpg"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(JSON.parse(stdout), { frames: [{ width: 16,
          ...(selection.includes("height") ? { height: 8 } : {}),
          side_data_list: [{ side_data_type: "Stereo 3D" }]
        }] }, `layout=${layout}, flags=${flags}, ${selection}`);
      }
    }
    for (const [file, selection, expected] of [
      ["/plain.jpg", "frame=width,height:frame_side_data", { frames: [{ width: 16, height: 8 }] }],
      ["/plain.jpg", "stream=width,height:stream_side_data", { programs: [], stream_groups: [], streams: [{ width: 16, height: 8 }] }],
      ["/in.jpg", "stream=width,height:stream_side_data", { programs: [], stream_groups: [], streams: [{ width: 16, height: 8 }] }],
      ["/in.jpg", "packet=stream_index:packet_side_data", { packets: [{ stream_index: 0 }] }]
    ] as const) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries", selection, "-of", "json", file],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), expected);
    }
  });
}
