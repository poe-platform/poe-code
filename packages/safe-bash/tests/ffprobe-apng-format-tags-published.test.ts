import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "../../mp4-ast/src/fixtures/apng-stream-tags.json" with { type: "json" };

// FFprobe 7.0.2 omits format tags for both plain APNGs and frame-local tEXt.
for (const { name, inputHex } of fixtures) {
  test(`bundled ffprobe omits empty APNG format tags: ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/clip.png", Buffer.from(inputHex, "hex"));
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-count_packets", "-show_entries",
        "format_tags", "-of", "json", "/clip.png"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), { format: {} });
  });
}
