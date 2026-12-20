import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg n7.0.2 pngdec.c divides PNG cLLi values by 10000. These RGB/RGBA
// fixtures store 10000000 and 4000000: max content 1000, max average 400.
const inputs = {
  rgb: "89504e470d0a1a0a0000000d4948445200000010000000020802000000de8fcba600000008634c4c6900989680003d0900d78293730000000c49444154789c6360a035000000620001b1060ee00000000049454e44ae426082",
  rgba: "89504e470d0a1a0a0000000d494844520000001000000002080600000051ed5cf100000008634c4c6900989680003d0900d78293730000000c49444154789c636018680000008200015ff59b250000000049454e44ae426082"
};

for (const [name, hex] of Object.entries(inputs)) {
  test(`bundled ffprobe reports PNG ${name} content light levels and field selection`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const tagged = Buffer.from(hex, "hex");
    // Remove the complete cLLi chunk, retaining IHDR, IDAT and IEND unchanged.
    const plain = Buffer.concat([tagged.subarray(0, 33), tagged.subarray(53)]);
    for (const [filename, bytes] of [["/tagged.png", tagged], ["/plain.png", plain]] as const) {
      await writeFuseFile(fs, filename, bytes);
      const command = createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192 } });
      for (const [selection, sideData] of [
        ["frame_side_data", { side_data_type: "Content light level metadata", max_content: 1000, max_average: 400 }],
        ["frame_side_data=side_data_type", { side_data_type: "Content light level metadata" }],
        ["frame_side_data=", {}]
      ] as const) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries",
            `frame=width,height:${selection}`, "-of", "json", filename],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(JSON.parse(stdout), { frames: [{ width: 16, height: 2,
          ...(bytes === tagged ? { side_data_list: [sideData] } : {}) }] }, `${filename}: ${selection}`);
      }
    }
  });
}
