import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: isolated FL, FR and LFE, full-scale samples and signed ties.
const input = Buffer.from("ff7f000000000000ff7f000000000000ff7fff7fff7fff7f008000800080204e204e204ee0b1e0b1e0b1010001000100ffffffffffff8813a6e72c1d", "hex");

for (const [filter, expected] of [
  ["aformat=channel_layouts=mono", [16384, 16384, 0, 32767, -32768, 20000, -20000, 1, -1, -617]],
  ["aresample=ochl=mono", [16384, 16384, 0, 32767, -32768, 20000, -20000, 1, -1, -617]],
  ["aresample=ochl=mono:lfe_mix_level=0.5", [12104, 12104, 8559, 32766, -32767, 19999, -19999, 1, -1, 1495]]
] as const) {
  test(`bundled ffmpeg downmixes 2.1 PCM16 with ${filter}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "3", "-i", "/in",
        "-af", filter, "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, expected.length * 2);
    assert.deepEqual(expected.map((_, index) => output.readInt16LE(index * 2)), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
