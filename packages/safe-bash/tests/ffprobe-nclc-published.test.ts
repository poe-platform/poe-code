import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixture from "../../mp4-ast/src/fixtures/mp4-nclc.json" with { type: "json" };

test("bundled FFprobe reads QuickTime nclc colors without inventing a range", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.mp4", Buffer.from(fixture.inputBase64, "base64"));
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: { maxInputBytes: 4096, maxOutputBytes: 8192, timeoutMs: 5000 } }).execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries", "stream=pix_fmt,color_range,color_space,color_transfer,color_primaries", "-of", "json", "/in.mp4"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout).streams, [fixture.cases[0]!.expected]);
  } finally { await fs.destroy(); }
});
