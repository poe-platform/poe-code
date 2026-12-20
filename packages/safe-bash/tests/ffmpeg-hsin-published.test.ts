import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg preserves half-sine gain at a PCM16 rounding boundary", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.alloc(64 * 16);
  input.writeDoubleLE(0.016680990222520394, 26 * 16);
  input.writeDoubleLE(-0.016680990222520394, 26 * 16 + 8);
  const expected = Buffer.alloc(64 * 4);
  expected.writeInt16LE(101, 26 * 4);
  expected.writeInt16LE(-101, 26 * 4 + 2);
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "11025", "-ac", "2", "-i", "/in",
        "-af", "aformat=sample_fmts=dblp,afade=t=in:ss=6:ns=17:c=qsin:silence=0.75:unity=0.25,"
          + "afade=t=out:ss=18:ns=29:c=hsin:silence=0.125:unity=0.875", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
  } finally { await fs.destroy(); }
});
