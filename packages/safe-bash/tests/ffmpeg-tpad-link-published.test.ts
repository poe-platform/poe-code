import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-tpad-link.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: round the frame interval once in the link clock,
// then advance by that integer. The selected stream's EOF is later than its
// last retained frame; stop padding must start at that EOF.
for (const sample of fixture.cases) {
  test(`bundled ffmpeg ${sample.name} advances by rounded link ticks`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: sample.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: {
        reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        }
      }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), sample.expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak > 0 && peak <= 512 * 1024 * 1024 + 2 * 65536, `peak reservation: ${peak}`);
    assert.equal(reserved, 0);
  });
}
