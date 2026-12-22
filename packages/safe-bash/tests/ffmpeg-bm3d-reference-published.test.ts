import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-bm3d-reference.json" with { type: "json" };

// Two FFmpeg 7.0.2 captures agreed on these three-frame basic estimates.
for (const fixture of fixtures) {
  test(`bundled ${fixture.name} matches native bytes and synchronized timestamps`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, input] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, inflateSync(Buffer.from(input, "base64")));
    }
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(fixture.expected, "base64")));
    const timestamps = stderr.split("\n").filter(line => line.includes("Parsed_showinfo") && line.includes("pts_time:"))
      .map(line => line.split("pts_time:")[1]!.trimStart().split(" ")[0]);
    assert.deepEqual(timestamps, fixture.trace);
    for (const [path, input] of Object.entries(fixture.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), inflateSync(Buffer.from(input, "base64")));
    }
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
