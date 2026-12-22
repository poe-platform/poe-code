import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-cellauto-rule.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 frame checksums for identical seeds and different rules.
for (const size of new Set(cases.map(entry => entry.size))) {
  test(`bundled cellauto selects rule 30 and 110 bits at ${size}`, async t => {
    const outputs: string[] = [];
    for (const { rule, args, expected } of cases.filter(entry => entry.size === size)) {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
      assert.equal(output, expected, `rule ${rule} native frame checksums`);
      assert.ok(checks > 1, "generation must keep consulting the caller budget");
      assert.ok(peak >= output.length, "working and output memory must be admitted");
      assert.equal(reserved, 0);
      outputs.push(output);
    }
    assert.equal(outputs.length, 2);
    assert.notEqual(outputs[0], outputs[1], "changing the rule must change the generated frames");
  });
}
