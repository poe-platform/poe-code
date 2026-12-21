import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-fieldhint.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: compressed input files and exact native rawvideo output.
for (const fixture of cases) {
  test(`bundled fieldhint matches native bytes for ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const files = Object.entries(fixture.files).map(([path, bytes]) =>
      ["/" + path, inflateSync(Buffer.from(bytes, "base64"))] as const);
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args,
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(fixture.expected, "base64")));
    for (const [path, bytes] of files) assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), bytes);
    assert.equal(reserved, 0);
  });
}
