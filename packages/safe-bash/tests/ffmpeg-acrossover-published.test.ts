import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled acrossover retains low/high band state across 32-sample frames", async t => {
  const input = new Uint8Array(257 * 8);
  const view = new DataView(input.buffer);
  for (let i = 0; i < 257; i++) view.setFloat64(i * 8, (i % 7 - 3) / 16, true);
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  let reserved = 0;
  let peak = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in",
      "-filter_complex", "[0:a]asetnsamples=n=32:p=0,acrossover=split=1000:order=2nd:precision=double[lo][hi];" +
        "[lo]aformat=channel_layouts=mono[l];[hi]aformat=channel_layouts=mono[h];[l][h]amerge=inputs=2[out]",
      "-map", "[out]", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) {
      reserved += bytes;
      peak = Math.max(peak, reserved);
      return () => { reserved -= bytes; };
    } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = await readFuseFile(fs, "/out");
  assert.equal(output.length, 257 * 4);
  // FFmpeg 7.0.2 and an independent Q=0.5 biquad model agree on [low, -high].
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "0ec8c4d48048a8a670dd0fb93129e2aa625f6ef6d95f38ac2246ced01b0365d0");
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
  assert.ok(peak > 0);
  assert.equal(reserved, 0);
});
