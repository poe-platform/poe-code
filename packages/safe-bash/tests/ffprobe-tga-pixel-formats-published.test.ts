import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe WASM 5.1.4 results: raw grayscale and RLE RGB555, both 4x2.
for (const [pixFmt, inputHex] of [
  ["gray", "000003000000000000000000040002000820141516172c2d2e2f"],
  ["rgb555le", "00000a000000000000000000040002001020031415161718191a1b032c2d2e2f30313233"]
] as const) {
  test(`bundled ffprobe reports Targa ${pixFmt} in streams and frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.tga", Buffer.from(inputHex, "hex"));
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries",
        "stream=pix_fmt:frame=pix_fmt", "-of", "json", "/in.tga"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), {
      frames: [{ pix_fmt: pixFmt }], programs: [],
      streams: [{ pix_fmt: pixFmt }], stream_groups: []
    });
  });
}
