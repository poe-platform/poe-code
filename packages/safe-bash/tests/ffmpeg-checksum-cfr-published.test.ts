import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-checksum-cfr.json" with { type: "json" };

// Recorded native FFmpeg 7.0.2/8.0.1 outputs: duplicate PTS and six numbered PNGs.
// The selected runtime preserves FFmpeg 7 setpts rate stripping by default.
// Explicit -r synchronization differs from fps=; both retain complete checksum rows.
for (const item of [...fixture.cases, ...fixture.sequenceCases]) {
  test(`bundled ffmpeg checksum synchronization: ${item.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const files = "expected" in item
      ? Object.entries(fixture.files).map(([path, hex]) => [`/${path}`, Buffer.from(hex, "hex")] as const)
      : [["/in", inflateSync(Buffer.from(fixture.input, "base64"))] as const];
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: item.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, "exitCode" in item ? item.exitCode : 0, stderr);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
    for (const [path, bytes] of files) assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), bytes);
    if (result.exitCode !== 0) {
      assert.ok(stderr.includes("non-CFR"), stderr);
      await assert.rejects(readFuseFile(fs, "/out"));
      return;
    }
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    if ("expected" in item) assert.equal(output.toString(), item.expected);
    else assert.equal(createHash("sha256").update(output).digest("hex"), item.sha256, output.toString());
  });
}
