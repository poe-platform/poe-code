import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

// ImageMagick's VIPS coder uses a 64-byte header followed by interleaved samples.
// Parse the header independently so a PNG fallback cannot pass a round trip.
function checkVips(bytes: Uint8Array, pixels: Uint8Array, depth = 8, littleEndian = false) {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(header.getUint32(0, littleEndian), 0x08f2a6b6);
  assert.equal(header.getUint32(4, littleEndian), 17);
  assert.equal(header.getUint32(8, littleEndian), 11);
  assert.equal(header.getUint32(12, littleEndian), 4, "RGBA bands");
  assert.equal(header.getUint32(20, littleEndian), depth === 16 ? 2 : 0, "unsigned band format");
  assert.equal(header.getUint32(24, littleEndian), 0, "uncompressed coding");
  assert.equal(header.getUint32(28, littleEndian), 22, "sRGB interpretation");
  assert.equal(bytes.length, 64 + pixels.length * depth / 8);
  for (let i = 0; i < pixels.length; i++) {
    assert.equal(depth === 16 ? header.getUint16(64 + i * 2, littleEndian) : bytes[64 + i], pixels[i]! * (depth === 16 ? 257 : 1), `sample ${i}`);
  }
}

test("bundled ImageMagick writes VIPS through suffix, prefix, stdout and -write", async () => {
  const colors = [255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 23, 94, 173, 64];
  const pixels = Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => colors[i % colors.length]!);
  const png = encodeImage({ width: 17, height: 11, data: pixels, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png", pngColorType: 6 }).data;
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/chart.png", png);
    for (const [destination, path] of [["sample.vips", "sample.vips"], ["vips:prefvips", "prefvips"], ["VIPS:upper", "upper"], ["VIPS:-", undefined]] as const) {
      const result = await shell.exec(`magick chart.png ${destination}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const bytes = path ? await readFuseFile(fs, "/" + path) : result.stdoutBytes;
      checkVips(bytes, pixels);
      if (path) {
        const reopened = await shell.exec(`magick ${path} -depth 8 rgba:-`);
        assert.equal(reopened.exitCode, 0, reopened.stderr);
        assert.deepEqual(reopened.stdoutBytes, pixels);
      }
    }
    const written = await shell.exec("magick chart.png -depth 16 -endian LSB -write vips:written null:");
    assert.equal(written.exitCode, 0, written.stderr);
    checkVips(await readFuseFile(fs, "/written"), pixels, 16, true);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "prefvips", "sample.vips", "upper", "written"]);
    assert.deepEqual(await readFuseFile(fs, "/chart.png"), png);
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const admission of ["memory", "cpu"] as const) {
  test(`VIPS ${admission} refusal preserves the destination and releases memory`, async () => {
    const fs = createMemoryFuseFileSystem(), reason = new Error(`${admission} budget exhausted`);
    const original = Uint8Array.of(1, 2, 3), stderr: Uint8Array[] = [];
    let live = 0;
    try {
      await writeFuseFile(fs, "/prefvips", original);
      const result = await createMagickCommand().execute({
        command: "magick", args: ["-size", "17x11", "xc:red", "vips:prefvips"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
        stdout: { async write() { assert.fail("output before admission"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        memoryBudget: { reserve(bytes) { if (admission === "memory") throw reason; live += bytes; return () => { live -= bytes; }; } },
        ...(admission === "cpu" ? { checkBudget() { throw reason; } } : {}),
      });
      assert.equal(result.exitCode, 1);
      assert.ok(Buffer.concat(stderr).toString().includes(reason.message));
      assert.equal(live, 0);
      assert.deepEqual(await readFuseFile(fs, "/prefvips"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefvips"]);
    } finally { await fs.destroy(); }
  });
}

test("VIPS stdout obeys output admission and releases memory", async () => {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  let live = 0, peak = 0;
  try {
    const result = await createMagickCommand({ limits: { maxOutputBytes: 16 } }).execute({
      command: "magick", args: ["-size", "17x11", "xc:red", "vips:-"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write() { assert.fail("output beyond limit"); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      memoryBudget: { reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.concat(stderr).toString(), "magick: Media output limit exceeded\n");
    assert.ok(peak > 0);
    assert.equal(live, 0);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  } finally { await fs.destroy(); }
});

test("cancelling VIPS conversion closes input and preserves the destination", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel VIPS input"), original = Uint8Array.of(1, 2, 3);
  let returned = false, live = 0;
  try {
    await writeFuseFile(fs, "/prefvips", original);
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: "magick", args: ["-size", "17x11", "-depth", "8", "rgba:-", "vips:prefvips"],
      fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: { [Symbol.asyncIterator]() { return {
        next() { controller.abort(reason); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
        async return() { returned = true; return { done: true as const, value: undefined }; },
      }; } },
      stdout: { async write() { assert.fail("output after cancellation"); } }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    })), error => error === reason);
    assert.equal(returned, true);
    assert.equal(live, 0);
    assert.deepEqual(await readFuseFile(fs, "/prefvips"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefvips"]);
  } finally { await fs.destroy(); }
});
