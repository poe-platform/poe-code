import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-readeia608-chp.json" with { type: "json" };

// FFmpeg 7.0.2 preserves these raw frames; only caption metadata changes with chp.
for (const recorded of fixture.cases) {
  const filter = recorded.args[recorded.args.indexOf("-vf") + 1]!;
  test(`bundled readeia608 checks caption parity: ${filter}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recorded.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const trace = stderr.split("\n")
      .filter(line => line.includes("lavfi.readeia608."))
      .map(line => line.slice(line.indexOf("lavfi.readeia608.")).trim());
    assert.deepEqual(trace, recorded.trace);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
