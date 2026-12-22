import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-vidstabtransform-debug.json" with { type: "json" };

// Two single-thread FFmpeg 7.0.2 recordings agree on all frame and sidecar bytes.
// Both debug modes render the same six frames from the ASCII detector sidecar.
for (const entry of fixture.cases) {
  test(`bundled vidstabtransform debug=${entry.debug} preserves global motion diagnostics`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
    const expected = inflateSync(Buffer.from(fixture.outputDeflate, "base64"));
    await writeFuseFile(fs, "/in", input);
    for (const [path, text] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, new TextEncoder().encode(text));
    }
    let stderr = "", reserved = 0, checks = 0, writes = 0;
    const write = fs.write!;
    fs.write = async (ino, fh, offset, bytes, options) => {
      assert.ok(reserved >= input.length + expected.length + Buffer.byteLength(entry.motions ?? ""),
        "frame and diagnostic writes stay within admitted memory");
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
    if (entry.motions === null) {
      await assert.rejects(readFuseFile(fs, "/global_motions.trf"), { code: "ENOENT" });
    } else {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/global_motions.trf")), entry.motions);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    for (const [path, text] of Object.entries(fixture.files)) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), text);
    }
    assert.ok(writes > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
