import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

// Native ImageMagick reports GRADIENT for generated PLASMA, PNG after encoding.
for (const input of ["PLASMA:fractal", "PLASMA:red-blue"]) {
  test(`bundled ${input} preserves GRADIENT identity without changing pixels`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    const command = createMagickCommand();
    const context = {
      command: "magick", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    try {
      const renders: Uint8Array[] = [];
      for (const seed of ["123", "124"]) {
        const args = ["-seed", seed, "-size", "3x3", input];
        const baseline = await command.execute({ ...context, args: [...args, "-depth", "8", "rgba:/baseline"] });
        assert.equal(baseline.exitCode, 0, stderr);
        const pixels = await readFuseFile(fs, "/baseline");
        assert.equal(pixels.length, 36);
        renders.push(pixels);
        for (let repeat = 0; repeat < 2; repeat++) {
          const result = await command.execute({ ...context, args: [
            ...args, "-format", "%m:%wx%h", "-write", "info:/meta",
            "-depth", "8", "-write", "rgba:/pixels", "/out.png"
          ] });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/meta")), "GRADIENT:3x3");
          assert.deepEqual(await readFuseFile(fs, "/pixels"), pixels);
        }
        const result = await command.execute({ ...context, args: [
          "/out.png", "-format", "%m:%wx%h", "-write", "info:/png-meta", "-depth", "8", "rgba:/png-pixels"
        ] });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/png-meta")), "PNG:3x3");
        assert.deepEqual(await readFuseFile(fs, "/png-pixels"), pixels);
      }
      assert.notDeepEqual(renders[0], renders[1]);
    } finally { await fs.destroy(); }
  });
}

test("bundled PLASMA respects a zero pixel-cache budget", async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    const original = new TextEncoder().encode("keep");
    await writeFuseFile(fs, "/out.png", original);
    const result = await createMagickCommand().execute({
      command: "magick", args: ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0",
        "-seed", "123", "-size", "3x3", "PLASMA:fractal", "/out.png"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("cache resources exhausted"), stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.png"), original);
  } finally { await fs.destroy(); }
});

test("bundled PLASMA respects the WASM execution deadline", async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    const original = new TextEncoder().encode("keep");
    await writeFuseFile(fs, "/out.png", original);
    const result = await createMagickCommand({ limits: { timeoutMs: 1 } }).execute({
      command: "magick", args: ["-seed", "123", "-size", "1024x1024", "PLASMA:fractal", "/out.png"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("Media execution deadline exceeded"), stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.png"), original);
  } finally { await fs.destroy(); }
});
