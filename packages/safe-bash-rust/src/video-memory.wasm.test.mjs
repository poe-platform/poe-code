import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { RustWasmBash } from "./index.js";

for (const [file, expected] of [
  ["hevc-320x240-30.mp4", "e6e7fe388fbc8d3905933b2d7d8db7d466934801cdb138ace9a0c5a6169abb92"],
  ["vp9-320x240-30.webm", "f7bc40c8ae99e9f99e2487bb851fb67d99aab2e417eeb886039e3e1b29aa79fb"],
]) {
  test(`Wasm ${file} uses memory independently of encoded input admission`, async () => {
    const shell = new RustWasmBash({cwd: "/", forceNative: true, files: {
      "/input": readFileSync(new URL(`../tests/fixtures/video-compat/${file}`, import.meta.url)),
    }});
    try {
      for (const [maxInputBytes, maxMemoryBytes, error] of [
        [1024 * 1024, 16 * 1024 * 1024, /memory budget/],
        [32 * 1024 * 1024, 16 * 1024 * 1024, /memory budget/],
        [1024 * 1024, 64 * 1024 * 1024, null],
        [16 * 1024 * 1024, 64 * 1024 * 1024, null],
        [32768, 64 * 1024 * 1024, /EFBIG/],
      ]) {
        shell.setLimits({maxInputBytes, maxMemoryBytes});
        const result = await shell.exec("ffmpeg -v error -i /input -pix_fmt yuv420p -f rawvideo -");
        if (error) {
          assert.notEqual(result.exitCode, 0);
          assert.match(result.stderr, error);
          assert.equal(result.stdout, "");
        } else {
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stdoutBytes.length, 3_456_000);
          assert.equal(createHash("sha256").update(result.stdoutBytes).digest("hex"), expected);
        }
        assert.equal(shell._companion, null);
      }
    } finally { await shell.dispose(); }
  });
}
