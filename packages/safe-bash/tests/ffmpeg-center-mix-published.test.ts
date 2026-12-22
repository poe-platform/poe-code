import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg applies center, surround and LFE gains before stereo normalization", async t => {
  const frames = [
    ...Array.from({ length: 6 }, (_, active) =>
      Array.from({ length: 6 }, (_, channel) => channel === active ? 32767 : 0)),
    ...[32767, -32768, 20000, -20000, 1, -1].map(sample => Array<number>(6).fill(sample)),
    [5000, -6234, 7468, -8702, 9936, -11170]
  ];
  const input = Buffer.alloc(frames.length * 12);
  frames.flat().forEach((sample, index) => input.writeInt16LE(sample, index * 2));
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stderr = "", reserved = 0, checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "6", "-i", "/in",
      "-af", "aresample=ochl=stereo:clev=0.25:slev=0.5:lfe_mix_level=0.25", "-f", "s16le", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  // Recorded FFmpeg 7.0.2 PCM16 output, including asymmetric Q15 rounding.
  const expected = [17006, 0, 0, 17006, 4251, 4251, 3006, 3006, 8502, 0, 0, 8504,
    32765, 32767, -32766, -32768, 19999, 20000, -19999, -20000, 1, 1, -1, -1, 5344, -5964];
  assert.deepEqual(Array.from({ length: output.length / 2 }, (_, index) => output.readInt16LE(index * 2)), expected);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
});
