import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "../../mp4-ast/src/fixtures/apng-keyframes.json" with { type: "json" };

// Recorded FFprobe flags cover canvas dependencies, disposal and split chunks.
for (const { name, inputHex, flags } of fixtures) {
  test(`bundled ffprobe respects APNG disposal for ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.apng", Buffer.from(inputHex, "hex"));
    for (const options of [[], ["-f", "apng"]]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe",
        args: ["-v", "error", ...options, "-show_entries", "packet=flags", "-of", "json", "/in.apng"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), { packets: flags.map(flags => ({ flags })) });
    }
  });
}
