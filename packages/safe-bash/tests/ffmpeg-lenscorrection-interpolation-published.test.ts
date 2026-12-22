import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-lenscorrection-interpolation.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 bytes for two YUV444P frames, including every Y, U and V sample.
for (const size of [32, 40]) {
  test(`bundled lenscorrection interpolates ${size}x${size} samples with i=1`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const outputs: Buffer[] = [];
    for (const fixture of fixtures.filter(value => value.args.includes(`${size}x${size}`))) {
      const input = inflateSync(Buffer.from(fixture.input, "base64"));
      const expected = inflateSync(Buffer.from(fixture.output, "base64"));
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      let reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", ...fixture.args], fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 2 * 3 * size * size);
      assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, fixture.name);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
      outputs.push(output);
    }
    assert.equal(outputs.length, 2);
    const [nearest, bilinear] = outputs;
    assert.equal(nearest!.reduce((count, value, index) => count + Number(value !== bilinear![index]), 0),
      size === 32 ? 3700 : 5799);
  });
}
