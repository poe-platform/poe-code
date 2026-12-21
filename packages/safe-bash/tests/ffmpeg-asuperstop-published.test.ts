import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg keeps asuperstop state across 32-sample stereo frames", async () => {
  const input = Buffer.alloc(257 * 16);
  for (let i = 0; i < 257; i++) {
    input.writeDoubleLE((i % 7 - 3) / 128, i * 16);
    input.writeDoubleLE((i % 11 - 5) / 256, i * 16 + 8);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", "asetnsamples=n=32:p=0,asuperstop=centerf=1000:order=4:qfactor=1", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, 257 * 4);
    // Exact FFmpeg 7.0.2 and independent PCM16 biquad reference.
    assert.equal(createHash("sha256").update(output).digest("hex"), "117bee5489b30b368497dbfafa1316f8bb75fce1a99aab6876cc4dbbadadbc1c");
  } finally {
    await fs.destroy();
  }
});
