import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "../../mp4-ast/src/fixtures/apng-frame-count.json" with { type: "json" };

for (const { frames, inputHex } of fixtures) {
  test(`bundled ffprobe preserves RGB24 in ${frames} APNG frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/clip.png", Buffer.from(inputHex, "hex"));
    for (const demuxer of [[], ["-f", "apng"]]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", ...demuxer, "-count_packets", "-show_entries",
          "stream=pix_fmt:frame=pix_fmt", "-of", "json", "/clip.png"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = JSON.parse(stdout);
      assert.deepEqual(output.streams, [{ pix_fmt: "rgb24" }]);
      assert.deepEqual(output.frames, Array.from({ length: frames }, () => ({ pix_fmt: "rgb24" })));
    }
  });
}
