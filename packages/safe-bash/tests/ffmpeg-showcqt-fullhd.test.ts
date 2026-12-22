import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-showcqt-fullhd.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 RGB24 frames with -cpuflags 0: text=0 and legacy fullhd.
// Native x86 optimizations change 17 color bytes by one in the 960x540 frame;
// the portable native path matches Wasm exactly. Reference execution stays outside CI.
for (const fixture of fixtures) test(`bundled ${fixture.name} preserves native dimensions and pixels`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from(fixture.input, "base64"));
  await writeFuseFile(fs, "/in", input);
  let stderr = "", reserved = 0, checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  const expected = inflateSync(Buffer.from(fixture.expected, "base64"));
  assert.equal(output.length, fixture.width * fixture.height * 3);
  assert.equal(Buffer.compare(output, expected), 0, "recorded RGB24 pixels");
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});
