import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = "00010209103280be00010209103280be00010209103280be";

// Recorded with @ffmpeg/core 0.12.10, using one 4x2 YUV444P frame.
for (const [expression, expected] of [
  ["val", "00010209103280be10101010103280be10101010103280be"],
  ["val+1", "0102030a113381bf10101010103280be10101010103280be"],
  ["st(0,42)", "2a2a2a2a2a2a2a2a10101010103280be10101010103280be"],
  ["st(0,ld(0)+1)", "0102030a113381bf10101010103280be10101010103280be"],
  ["ld(0)+val", "00010209103280be10101010103280be10101010103280be"],
  ["st(0,val)+ld(0)", "000204122064ffff10101010103280be10101010103280be"],
  ["st(0,ld(0)+1)+ld(0)", "020406142266ffff10101010103280be10101010103280be"]
]) {
  it(`bundled FFmpeg matches recorded lutyuv c0=${expression}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", Buffer.from(input, "hex"));
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", "4x2", "-framerate", "1", "-i", "/in", "-vf", `lutyuv=c0='${expression}'`,
          "-frames:v", "1", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected);
      assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), input);
    } finally { await fs.destroy(); }
  });
}

it("bundled lutyuv isolates component and enable registers, reuses tables, and resets each invocation", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfmpegCommand();
  // Each plane starts with zero registers. Enable also starts at zero and
  // advances independently, enabling frame 0 and leaving frame 1 untouched.
  const filtered = "2a2a2a2a2a2a2a2a00010209103280be0102030a113381bf";
  try {
    await writeFuseFile(fs, "/in", Buffer.from(input.repeat(2), "hex"));
    for (const enable of ["1", "lt(st(0,ld(0)+1),3)", "lt(st(0,ld(0)+1),3)"]) {
      let stderr = "";
      const result = await command.execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", "4x2", "-framerate", "1", "-i", "/in", "-vf",
          `lutyuv=c0='st(0,42)':c1='ld(0)+val':c2='st(0,ld(0)+1)':enable='${enable}'`,
          "-frames:v", "2", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"),
        filtered + (enable === "1" ? filtered : input));
    }
  } finally { await fs.destroy(); }
});
