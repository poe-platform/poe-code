import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-deshake-contrast.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: contrast 1 admits textured blocks and detects -2px
// horizontal motion; contrast 255 excludes them. Both native repeats agree.
for (const entry of fixture.cases) {
  test(`bundled deshake rejects samples below contrast ${entry.contrast}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
    const expected = inflateSync(Buffer.from(entry.outputDeflate, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0, writes = 0;
    const write = fs.write!;
    fs.write = async (ino, fh, offset, bytes, options) => {
      assert.ok(reserved >= input.length + expected.length + Buffer.byteLength(entry.motionCsv),
        "frame and sidecar writes stay within admitted memory");
      writes++;
      return write(ino, fh, offset, bytes, options);
    };
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: entry.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    const motionCsv = new TextDecoder().decode(await readFuseFile(fs, "/motion.csv"));
    // Wasm preserves signed zero; the native recording prints positive zero.
    assert.equal(motionCsv.replaceAll("-0.000000", "0.000000"), entry.motionCsv);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(writes > 1);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
