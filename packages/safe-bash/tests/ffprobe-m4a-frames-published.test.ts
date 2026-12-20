import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

for (const [format, width, height] of [["jpeg", 16, 8], ["png", 12, 6]] as const) {
  test(`bundled FFprobe lists the M4A ${format} attached frame`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = readFileSync(new URL(`../../safe-bash-command-ffprobe/src/fixtures/m4a-${format}-cover.m4a`, import.meta.url));
    await writeFuseFile(fs, "/in.m4a", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-select_streams", "v:0",
        "-show_entries", "frame=stream_index,width,height", "-of", "json", "/in.m4a"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(JSON.parse(stdout), { frames: [{ stream_index: 1, width, height }] });
  });
}
