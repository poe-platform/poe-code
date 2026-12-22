import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-showspatial-windows.json" with { type: "json" };

// Recorded single-thread FFmpeg 7.0.2 RGB24 output, including the default Hann window.
for (const window of fixture.windows) test(`bundled showspatial win_func=${window.name} matches native pixels`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from(fixture.input, "base64"));
  await writeFuseFile(fs, "/in", input);
  const args = [...fixture.args];
  if (window.name !== "base") {
    args[args.indexOf("-filter_complex") + 1] =
      `[0:a]showspatial=size=64x48:rate=25:win_size=1024:win_func=${window.name}[v]`;
  }
  let stderr = "", reserved = 0, checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  const expected = inflateSync(Buffer.from(window.expected, "base64"));
  assert.equal(output.length, 64 * 48 * 3 * 3);
  assert.equal(Buffer.compare(output, expected), 0, "recorded RGB24 frames");
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});
