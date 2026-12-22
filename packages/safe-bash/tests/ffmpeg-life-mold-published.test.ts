import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-life-mold.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: speeds 1/64, black/red mold, and three seeded grid sizes.
for (const fixture of fixtures) {
  test(`bundled life mold matches native RGB24: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(createHash("sha256").update(output).digest("hex"), fixture.sha256);
    assert.ok(checks > 1, "generation must consult the caller budget");
    assert.ok(peak >= output.length, "live frames must be admitted");
    assert.equal(reserved, 0);
  });
}
