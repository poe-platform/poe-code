import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

for (const alpha of [false, true]) {
  test(`bundled ImageMagick writes Sun raster for RAS suffix, prefix and stdout (alpha=${alpha})`, async () => {
    const width = 17, height = 11, pixels = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) pixels.set([i % 256, i * 7 % 256, i * 13 % 256, alpha ? i % 256 : 255], i * 4);
    const png = encodeImage({ width, height, data: pixels, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: alpha }, { format: "png", pngColorType: alpha ? 6 : 2 }).data;
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/chart.png", png);
      for (const [destination, path] of [["sample.ras", "sample.ras"], ["ras:prefras", "prefras"], ["RAS:upper", "upper"], ["ras:-", undefined]] as const) {
        const result = await shell.exec(`magick chart.png ${destination}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const bytes = path ? await readFuseFile(fs, `/${path}`) : result.stdoutBytes;
        const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        assert.equal(header.getUint32(0), 0x59a66a95, destination);
        assert.equal(header.getUint32(4), width);
        assert.equal(header.getUint32(8), height);
        const channels = alpha ? 4 : 3, stride = (width * channels + 1) & ~1;
        assert.equal(header.getUint32(12), channels * 8);
        assert.equal(header.getUint32(16), stride * height);
        assert.equal(header.getUint32(20), 3, "RT_FORMAT_RGB");
        assert.equal(header.getUint32(24), 0, "no colormap");
        assert.equal(header.getUint32(28), 0);
        assert.equal(bytes.length, 32 + stride * height);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          const pixel = (y * width + x) * 4, offset = 32 + y * stride + x * channels;
          assert.deepEqual(Array.from(bytes.subarray(offset, offset + channels)), [
            ...(alpha ? [pixels[pixel + 3]] : []), pixels[pixel], pixels[pixel + 1], pixels[pixel + 2],
          ]);
        }
      }
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "prefras", "sample.ras", "upper"]);
      assert.deepEqual(await readFuseFile(fs, "/chart.png"), png);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

for (const admission of ["memory", "cpu"] as const) {
  test(`RAS ${admission} refusal preserves existing output and prefix paths`, async () => {
    const fs = createMemoryFuseFileSystem(), reason = new Error(`${admission} budget exhausted`);
    const original = Uint8Array.of(1, 2, 3), stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/prefras", original);
      const result = await createMagickCommand().execute({
        command: "magick", args: ["-size", "17x11", "xc:red", "ras:prefras"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
        stdout: { async write() { assert.fail("output before admission"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        ...(admission === "memory" ? { memoryBudget: { reserve() { throw reason; } } } : { checkBudget() { throw reason; } }),
      });
      assert.equal(result.exitCode, 1);
      assert.ok(Buffer.concat(stderr).toString().includes(reason.message), Buffer.concat(stderr).toString());
      assert.deepEqual(await readFuseFile(fs, "/prefras"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefras"]);
    } finally { await fs.destroy(); }
  });
}

test("RAS stdout respects the output limit and releases memory", async () => {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  let reserved = 0, released = 0;
  try {
    const result = await createMagickCommand({ limits: { maxOutputBytes: 16 } }).execute({
      command: "magick", args: ["-size", "17x11", "xc:red", "ras:-"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write() { assert.fail("output beyond limit"); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { released += bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.concat(stderr).toString(), "magick: Media output limit exceeded\n");
    assert.ok(reserved > 0);
    assert.equal(released, reserved);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  } finally { await fs.destroy(); }
});

test("cancelling RAS conversion closes input and preserves the destination", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel RAS input"), original = Uint8Array.of(1, 2, 3);
  let returned = false, reserved = 0;
  try {
    await writeFuseFile(fs, "/prefras", original);
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: "magick", args: ["-size", "17x11", "-depth", "8", "rgba:-", "ras:prefras"],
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
    assert.deepEqual(await readFuseFile(fs, "/prefras"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefras"]);
  } finally { await fs.destroy(); }
});
