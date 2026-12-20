import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg n7.0.2 pngdec.c creates frame-only Stereo 3D data for sTER modes 0/1.
// Recorded FFprobe 5.1.4 results agree for RGB (2) and RGBA (6).
const cases = [
  {
    "name": "left/2",
    "hex": "89504e470d0a1a0a0000000d4948445200000010000000020802000000de8fcba6000000017354455201b5e4b59c0000000c49444154789c6360a035000000620001b1060ee00000000049454e44ae426082"
  },
  {
    "name": "left/6",
    "hex": "89504e470d0a1a0a0000000d494844520000001000000002080600000051ed5cf1000000017354455201b5e4b59c0000000c49444154789c636018680000008200015ff59b250000000049454e44ae426082"
  },
  {
    "name": "right/2",
    "hex": "89504e470d0a1a0a0000000d4948445200000010000000020802000000de8fcba6000000017354455200c2e3850a0000000c49444154789c6360a035000000620001b1060ee00000000049454e44ae426082"
  },
  {
    "name": "right/6",
    "hex": "89504e470d0a1a0a0000000d494844520000001000000002080600000051ed5cf1000000017354455200c2e3850a0000000c49444154789c636018680000008200015ff59b250000000049454e44ae426082"
  }
];
const tagged = Buffer.from(cases[0]!.hex, "hex");
cases.push({ name: "untagged", hex: Buffer.concat([tagged.subarray(0, 33), tagged.subarray(46)]).toString("hex") });

for (const fixture of cases) {
  test(`bundled ffprobe reports frame-only PNG stereo metadata: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = Buffer.from(fixture.hex, "hex");
    await writeFuseFile(fs, "/in.png", bytes);
    const command = createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 8192
    } });
    for (const sideData of ["frame_side_data=side_data_type", "frame_side_data"]) {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "ffprobe",
        args: ["-v", "error", "-show_entries", `frame=width,height:${sideData}:packet=stream_index:packet_side_data:stream=index:stream_side_data`, "-of", "json", "/in.png"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = JSON.parse(stdout);
      assert.deepEqual(output.streams, [{ index: 0 }]);
      assert.deepEqual(output.packets_and_frames, [
        { type: "packet", stream_index: 0 },
        { type: "frame", width: 16, height: 2,
          ...(fixture.name === "untagged" ? {} : { side_data_list: [{ side_data_type: "Stereo 3D" }] }) }
      ]);
    }
  });
}
