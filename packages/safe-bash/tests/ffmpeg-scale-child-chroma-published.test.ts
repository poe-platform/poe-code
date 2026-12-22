import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-scale-child-chroma.json" with { type: "json" };

// Recorded FFmpeg n8.1.4-42-g989534991c, -cpuflags 0 -filter_threads 1.
// The shared scale reference uses scalar rounding, matching Wasm; native SIMD
// differs by one in 14 of 216 bytes, including with no child options.
// FFmpeg's scale filter overwrites swscale's child chroma positions with its
// own positions, so src/dst_h/v_chr_pos=0 and =256 preserve the default pixels.
for (const filter of ["scale=12:12", ...fixture.filters]) {
  test(`bundled scale preserves filter chroma positions with ${filter}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    const args = [...fixture.args];
    args[args.indexOf("-vf") + 1] = filter;
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.expectedHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024, "accounts for the bounded runtime heap");
    assert.equal(reserved, 0);
  });
}
