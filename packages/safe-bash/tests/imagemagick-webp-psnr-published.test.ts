import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

for (const alpha of [false, true]) for (const quality of [45, 75]) {
  test(`bundled WebP honors PSNR targets, passes and resets (alpha=${alpha}, quality=${quality})`, async () => {
    const width = alpha ? 40 : 80, height = alpha ? 31 : 61;
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const value = (x * 17 + y * 7) % 256;
      pixels.set([value, value, value, alpha ? 64 + (x * 5 + y * 11) % 192 : 255], (y * width + x) * 4);
    }
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const command = createMagickCommand();
    const context = {
      command: "magick", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: toByteSource(""),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    };
    try {
      await writeFuseFile(fs, "/detail.rgba", pixels);
      const result = await command.execute({ ...context, args: [
        "-size", `${width}x${height}`, "-depth", "8", "rgba:/detail.rgba", "-quality", String(quality),
        "-write", "/baseline.webp",
        "-define", "webp:target-psnr=25", "-write", "/low.webp",
        "-define", "webp:target-psnr=45", "-write", "/high.webp",
        "-define", "webp:pass=6", "-write", "/six.webp",
        "-define", "webp:pass=1", "-write", "/one.webp",
        "-define", "webp:pass=2", "-write", "/two.webp",
        "+define", "webp:pass", "-write", "/reset-pass.webp",
        "+define", "webp:target-psnr", "-write", "/reset-target.webp",
        "-define", "webp:target-psnr=45", "webp:-",
      ] });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      const names = ["baseline", "low", "high", "six", "one", "two", "reset-pass", "reset-target"];
      const outputs = await Promise.all(names.map(name => readFuseFile(fs, `/${name}.webp`)));
      const [baseline, low, high, six, one, two, resetPass, resetTarget] = outputs;
      assert.ok(low!.length < high!.length, "higher PSNR should spend more bytes");
      assert.notDeepEqual(high, baseline, "PSNR must change the encoded output");
      assert.deepEqual(high, six, "an omitted pass count uses six passes");
      // Upstream promotes pass=1 to six whenever a positive target is present.
      assert.deepEqual(high, one);
      assert.notDeepEqual(high, two, "an explicit two passes must limit the search");
      assert.deepEqual(high, resetPass);
      assert.deepEqual(baseline, resetTarget);
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(high!), "stream and retained output agree");

      stdout.length = 0;
      const decoded = await command.execute({ ...context, args: [
        ...names.map(name => `/${name}.webp`), "-depth", "8", "rgba:-",
      ] });
      assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      const rgba = Buffer.concat(stdout);
      assert.equal(rgba.length, names.length * pixels.length);
      const distortion = names.map((_, frame) => {
        let error = 0;
        for (let i = 0; i < pixels.length; i++) {
          const actual = rgba[frame * pixels.length + i]!;
          if (i % 4 === 3) assert.equal(actual, pixels[i], "alpha remains lossless");
          else error += (actual - pixels[i]!) ** 2;
        }
        return error;
      });
      assert.ok(distortion[2]! < distortion[1]!, "higher PSNR must reduce decoded distortion");
      assert.ok(distortion[2]! < distortion[0]!, "target 45 improves on the starting quality");
      assert.deepEqual(await readFuseFile(fs, "/detail.rgba"), pixels);
    } finally { await fs.destroy(); }
  });
}

for (const [limits, destination, message] of [
  [{ maxOutputBytes: 16 }, "webp:-", "Media output limit exceeded"],
  [{ maxFileBytes: 16 }, "/limited.webp", "Media file write limit exceeded"],
  [{ timeoutMs: 1 }, "webp:-", "Media execution deadline exceeded"],
] as const) {
  test(`targeted WebP encoding preserves ${message}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0, released = 0, written = 0;
    const stderr: Uint8Array[] = [];
    try {
      const result = await createMagickCommand({ limits }).execute({
        command: "magick", args: ["-size", "80x61", "gradient:", "-quality", "45", "-define", "webp:target-psnr=45", destination],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
        stdout: { async write(bytes) { written += bytes.length; } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { released += bytes; }; } },
      });
      assert.equal(result.exitCode, 1);
      assert.equal(Buffer.concat(stderr).toString(), `magick: ${message}\n`);
      assert.equal(written, 0);
      assert.equal(reserved, 256 * 1024 * 1024 + 2 * 65536);
      assert.equal(released, reserved, "failure must release the memory reservation");
    } finally { await fs.destroy(); }
  });
}

test("targeted WebP encoding respects caller memory admission", async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new Error("caller memory limit");
  const stderr: Uint8Array[] = [];
  try {
    const result = await createMagickCommand().execute({
      command: "magick", args: ["-size", "80x61", "gradient:", "-define", "webp:target-psnr=45", "webp:-"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write() { assert.fail("output before memory admission"); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      memoryBudget: { reserve() { throw reason; } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.concat(stderr).toString(), `magick: ${reason.message}\n`);
  } finally { await fs.destroy(); }
});

test("cancelling targeted WebP encoding retires the worker and input", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel targeted WebP");
  let returned = false, reserved = 0;
  try {
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: "magick", args: ["-size", "80x61", "-depth", "8", "rgba:-", "-define", "webp:target-psnr=45", "webp:-"],
      fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: { [Symbol.asyncIterator]() { return {
        next() { controller.abort(reason); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
        async return() { returned = true; return { done: true as const, value: undefined }; },
      }; } },
      stdout: { async write() { assert.fail("output after cancellation"); } }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    })), error => error === reason);
    assert.equal(returned, true);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
