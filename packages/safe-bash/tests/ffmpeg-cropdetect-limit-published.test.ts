import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-cropdetect-limit.json" with { type: "json" };

// The intensity-24 border qualifies at limit=16, but not at limit=32.
for (const sample of reference.cases) {
  test(`bundled cropdetect ${sample.metadata.at(-1)} matches recorded gray borders`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(reference.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: sample.args,
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const lines = stderr.split("\n");
    assert.deepEqual(lines.filter(line => line.includes("] x1:"))
      .map(line => line.slice(line.indexOf("] ") + 2)), sample.reports);
    assert.deepEqual(lines.filter(line => line.includes("lavfi.cropdetect."))
      .map(line => line.slice(line.indexOf("lavfi.cropdetect."))),
    Array.from({ length: reference.frameCount }, () => sample.metadata).flat());
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}
