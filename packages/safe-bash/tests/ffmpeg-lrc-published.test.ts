import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const ending of ["\n", "\r\n"]) {
  test(`bundled ffmpeg decodes LRC ${JSON.stringify(ending)} without extra caption breaks`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/input.lrc", new TextEncoder().encode(
      `[00:01.00]First${ending}[00:03.00]Second${ending}`
    ));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      // Select the first cue so its known end is independent of final-cue duration handling.
      command: "ffmpeg", args: ["-v", "error", "-i", "/input.lrc", "-frames:s", "1", "/output.srt"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.srt")),
      "1\n00:00:01,000 --> 00:00:03,000\nFirst\n\n");
  });
}
