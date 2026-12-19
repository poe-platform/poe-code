import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const frameBytes = 16 * 16 * 3;
const input = Uint8Array.from({ length: frameBytes * 2 }, (_, i) => (i * 73 + Math.floor(i / 16) * 41) % 256);

async function run(options: string, format = "framehash") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "16x16",
        "-framerate", "4", "-i", "/in", "-vf", `showinfo${options ? `=${options}` : ""}`,
        "-vsync", "0", "-pix_fmt", "yuv444p", "-f", format, "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    return {
      output: await readFuseFile(fs, "/out"),
      frames: stderr.split("\n").filter(line => line.includes(" n:")).map(line => line.slice(line.indexOf("]") + 1))
    };
  } finally {
    await fs.destroy();
  }
}

test("bundled showinfo accepts SEI ASCII options without SEI and keeps checksums independent", async () => {
  const control = await run("");
  const hashes = new TextDecoder().decode(control.output).split("\n")
    .filter(line => line && !line.startsWith("#")).map(line => line.split(",").at(-1)!.trim());
  assert.deepEqual(hashes, [0, 1].map(n => createHash("sha256")
    .update(input.subarray(n * frameBytes, (n + 1) * frameBytes)).digest("hex")));
  assert.equal(control.frames.length, 2);
  assert.ok(control.frames.every(line => line.includes(" checksum:") && line.includes(" plane_checksum:")));

  for (const options of ["udu_sei_as_ascii=0", "udu_sei_as_ascii=1",
    "checksum=1:udu_sei_as_ascii=0", "udu_sei_as_ascii=1:checksum=1"]) {
    const result = await run(options);
    assert.deepEqual(result.output, control.output, options);
    assert.deepEqual(result.frames, control.frames, options);
  }

  const unchecked = await run("checksum=0");
  assert.equal(unchecked.frames.length, 2);
  assert.ok(unchecked.frames.every(line => !line.includes("checksum:")));
  for (const options of ["checksum=0:udu_sei_as_ascii=1", "udu_sei_as_ascii=0:checksum=0"]) {
    const result = await run(options);
    assert.deepEqual(result.output, control.output, options);
    assert.deepEqual(result.frames, unchecked.frames, options);
  }
  assert.deepEqual((await run("udu_sei_as_ascii=1", "rawvideo")).output, input);
});
