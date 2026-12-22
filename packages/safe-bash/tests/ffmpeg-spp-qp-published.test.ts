import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-spp-qp.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output: three YUV444P frames at default spp quality.
for (const fixture of fixtures) {
  test(`bundled spp matches recorded quantizer output: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.expected, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    const planeBytes = fixture.size * fixture.size;
    assert.equal(output.length, planeBytes * 3 * 3, "all three YUV444P frames");
    for (let frame = 0; frame < 3; frame++) {
      for (const [plane, name] of ["Y", "U", "V"].entries()) {
        const start = (frame * 3 + plane) * planeBytes;
        assert.equal(Buffer.compare(output.subarray(start, start + planeBytes),
          expected.subarray(start, start + planeBytes)), 0, `frame ${frame} plane ${name}`);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(peak > input.length, "reserves runtime and scratch memory");
    assert.ok(checks > 1, "checks the execution budget while running");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}
