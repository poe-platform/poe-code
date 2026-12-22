import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-fillborders-margins.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output: two 16x12 frames, asymmetric borders 2/3/1/2.
// The translucent color is inert in margins mode, including on the alpha plane.
for (const fixture of reference) {
  test(`bundled fillborders margins preserves native ${fixture.format} samples`, async t => {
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
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, inflateSync(Buffer.from(fixture.output, "base64")));
    const planes = fixture.format === "gray" ? 1 : 4;
    assert.equal(output.length, 2 * planes * 16 * 12);
    for (let frame = 0; frame < 2; frame++) {
      for (let plane = 0; plane < planes; plane++) {
        const offset = (frame * planes + plane) * 16 * 12;
        // Corners retain the nearest interior sample, including GBRAP alpha.
        for (const [x, y, sourceX, sourceY] of [[0, 0, 2, 1], [15, 0, 12, 1], [0, 11, 2, 9], [15, 11, 12, 9]]) {
          assert.equal(output[offset + y! * 16 + x!], input[offset + sourceY! * 16 + sourceX!], `frame ${frame}, plane ${plane} corner`);
        }
        for (let y = 1; y < 10; y++) {
          assert.deepEqual(output.subarray(offset + y * 16 + 2, offset + y * 16 + 13),
            input.subarray(offset + y * 16 + 2, offset + y * 16 + 13), `frame ${frame}, plane ${plane} interior`);
        }
        // Vertical smoothing changes early columns but copies the final eight.
        assert.notEqual(output[offset + 2], output[offset + 16 + 2]);
        for (const [y, adjacent] of [[0, 1], [10, 9], [11, 10]]) {
          assert.deepEqual(output.subarray(offset + y! * 16 + 8, offset + (y! + 1) * 16),
            output.subarray(offset + adjacent! * 16 + 8, offset + (adjacent! + 1) * 16));
        }
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
