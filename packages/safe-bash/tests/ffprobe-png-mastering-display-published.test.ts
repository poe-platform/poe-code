import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg n7.0.2 pngdec.c reads mDCv coordinates over 50000 and luminance over
// 10000. FFprobe preserves those denominators instead of reducing the fractions.
const inputs = {
  rgb: "89504e470d0a1a0a0000000d4948445200000010000000020802000000de8fcba6000000186d4443768a48390821349baa199608fc3d134042009896800000003290a24e140000000c49444154789c6360a035000000620001b1060ee00000000049454e44ae426082",
  rgba: "89504e470d0a1a0a0000000d494844520000001000000002080600000051ed5cf1000000186d4443768a48390821349baa199608fc3d134042009896800000003290a24e140000000c49444154789c636018680000008200015ff59b250000000049454e44ae426082"
};
const mastering = {
  side_data_type: "Mastering display metadata",
  red_x: "35400/50000", red_y: "14600/50000",
  green_x: "8500/50000", green_y: "39850/50000",
  blue_x: "6550/50000", blue_y: "2300/50000",
  white_point_x: "15635/50000", white_point_y: "16450/50000",
  min_luminance: "50/10000", max_luminance: "10000000/10000"
};

for (const [name, hex] of Object.entries(inputs)) {
  test(`bundled ffprobe reports PNG ${name} mastering display metadata and selection`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = Buffer.from(hex, "hex");
    // Remove the complete mDCv chunk for an otherwise identical untagged control.
    const plain = Buffer.concat([bytes.subarray(0, 33), bytes.subarray(69)]);
    await writeFuseFile(fs, "/in.png", bytes);
    await writeFuseFile(fs, "/plain.png", plain);
    const command = createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192 } });
    for (const [file, entries, sideData] of [
      ["/in.png", "frame=width,height:frame_side_data", [mastering]],
      ["/in.png", "frame=width,height:frame_side_data=side_data_type", [{ side_data_type: mastering.side_data_type }]],
      ["/plain.png", "frame=width,height:frame_side_data", undefined]
    ] as const) {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries", entries, "-of", "json", file],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), {
        frames: [{ width: 16, height: 2, ...(sideData ? { side_data_list: sideData } : {}) }]
      });
    }
  });
}
