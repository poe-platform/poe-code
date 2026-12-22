import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-addroi-bounds.json" with { type: "json" };

// FFmpeg 7.0.2 recordings; no native reference commands run in tests or CI.
for (const fixture of fixtures) {
  test(`bundled addroi clips to frame bounds: ${fixture.name}`, async t => {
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(fixture.expected, "base64")));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const regions = stderr.split("\n").filter(line => line.includes(", region: "));
    assert.deepEqual(regions.map(line => line.slice(line.indexOf("index: ") + "index: ".length).trim()), fixture.trace);
    assert.ok(checks > 1, "checks the execution budget while running");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}
