import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled maskedmax maps three high-depth inputs and preserves unselected chroma", async () => {
  // One 4x2 YUV420P10LE frame per input: eight luma and two samples per chroma plane.
  const inputs = [
    [1001, 800, 700, 600, 500, 400, 300, 200, 129, 513, 700, 901],
    [1004, 811, 693, 589, 503, 411, 293, 189, 1, 2, 3, 4],
    [1012, 803, 707, 597, 511, 403, 307, 197, 10, 20, 30, 40]
  ].map(samples => {
    const bytes = Buffer.alloc(samples.length * 2);
    samples.forEach((sample, index) => bytes.writeUInt16LE(sample, index * 2));
    return bytes;
  });
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [index, bytes] of inputs.entries()) await writeFuseFile(fs, `/in${index}`, bytes);
    let stderr = "";
    const command = createFfmpegCommand();
    const context = {
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    const args = ["-v", "error", "-y", ...inputs.flatMap((_, index) => [
      "-f", "rawvideo", "-pix_fmt", "yuv420p10le", "-s", "4x2", "-r", "5", "-i", `/in${index}`
    ]), "-filter_complex", "[0:v][1:v][2:v]maskedmax=planes=1[selected]",
    "-fps_mode", "passthrough", "-pix_fmt", "yuv420p10le", "-f", "rawvideo"];
    const result = await command.execute({ ...context, args: [...args, "-map", "[selected]", "/out"] });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 24);
    // Strictly farther wins; ties keep candidate 1 (693 and 293), not the larger sample.
    assert.deepEqual(Array.from({ length: 12 }, (_, index) => output.readUInt16LE(index * 2)),
      [1012, 811, 693, 589, 511, 411, 293, 189, 129, 513, 700, 901]);
    const invalid = await command.execute({ ...context, args: [...args, "-map", "[missing]", "/out"] });
    assert.notEqual(invalid.exitCode, 0);
    assert.ok(stderr.includes("missing"), stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), output);
    for (const [index, bytes] of inputs.entries()) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `/in${index}`)), bytes);
    }
  } finally { await fs.destroy(); }
});
