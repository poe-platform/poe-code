import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled asetpts accepts wall-clock predicates without changing PCM", async () => {
  const input = Buffer.alloc(160);
  for (let i = 0; i < 80; i++) input.writeInt16LE(100 + 17 * i, i * 2);
  for (const variable of ["RTCTIME", "RTCSTART"]) {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-af", `asetnsamples=n=8:p=0,asetpts=PTS+16,asetpts='gte(${variable},0)',aselect='eq(pts,1)'`,
          "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    } finally {
      await fs.destroy();
    }
  }
});
