import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

for (const alpha of [false, true]) for (const quality of [45, 75]) {
  test(`bundled WebP shapes spatial quantization (alpha=${alpha}, quality=${quality})`, async () => {
    const width = alpha ? 40 : 80, height = alpha ? 31 : 61, pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const value = x < 32 ? 80 + y : (x * 37 + y * 71) % 256;
      pixels.set([value, value, value, alpha ? (x * 7 + y * 11) % 256 : 255], (y * width + x) * 4);
    }
    const fs = createMemoryFuseFileSystem(), command = createMagickCommand();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const context = {
      command: "magick", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    };
    try {
      await writeFuseFile(fs, "/blocks.rgba", pixels);
      const encoded = await command.execute({ ...context, args: [
        "-size", `${width}x${height}`, "-depth", "8", "rgba:/blocks.rgba", "-quality", String(quality),
        "-write", "/default.webp",
        "-define", "webp:sns-strength=50", "-write", "/medium.webp",
        "-define", "webp:sns-strength=0", "-write", "/zero.webp",
        "-define", "webp:sns-strength=100", "-write", "/full.webp",
        "+define", "webp:sns-strength", "-write", "/reset.webp",
        "-define", "webp:sns-strength=100", "webp:-",
      ] });
      assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
      const zero = await readFuseFile(fs, "/zero.webp"), full = await readFuseFile(fs, "/full.webp");
      assert.notDeepEqual(full, zero);
      const medium = await readFuseFile(fs, "/medium.webp");
      assert.deepEqual(medium, await readFuseFile(fs, "/default.webp"), "default SNS strength is 50");
      const weak = quantizers(zero), normal = quantizers(medium), strong = quantizers(full);
      assert.equal(Math.max(...weak) - Math.min(...weak), 0, "zero disables quantizer shaping");
      assert.ok(Math.max(...strong) - Math.min(...strong) > Math.max(...normal) - Math.min(...normal), "stronger shaping widens the quantizer distribution");
      assert.deepEqual(await readFuseFile(fs, "/reset.webp"), await readFuseFile(fs, "/default.webp"));
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(full), "buffered stdout and retained output agree");
      stdout.length = 0;
      const decoded = await command.execute({ ...context, args: ["/zero.webp", "/full.webp", "-depth", "8", "rgba:-"] });
      assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      const rgba = Buffer.concat(stdout);
      assert.equal(rgba.length, pixels.length * 2);
      assert.notDeepEqual(rgba.subarray(0, pixels.length), rgba.subarray(pixels.length), "shaping affects decoded pixels");
      for (let frame = 0; frame < 2; frame++) for (let i = 3; i < pixels.length; i += 4)
        assert.equal(rgba[frame * pixels.length + i], pixels[i], "alpha remains exact");
    } finally { await fs.destroy(); }
  });
}

// Inspect the VP8 segment quantizers without depending on the encoder implementation.
function quantizers(webp: Uint8Array): number[] {
  const riff = Buffer.from(webp);
  let offset = 12;
  while (riff.toString("ascii", offset, offset + 4) !== "VP8 ") {
    const size = riff.readUInt32LE(offset + 4);
    offset += 8 + size + (size & 1);
    assert.ok(offset < riff.length, "lossy WebP must contain a VP8 chunk");
  }
  const bytes = riff.subarray(offset + 8 + 10);
  let range = 255, value = bytes[0]! * 256 + bytes[1]!, at = 2, bits = 0;
  const bit = () => {
    const split = 1 + ((range - 1) >> 1), one = value >= split * 256;
    if (one) { value -= split * 256; range -= split; } else range = split;
    while (range < 128) {
      range *= 2; value *= 2;
      if (++bits === 8) { value += bytes[at++] ?? 0; bits = 0; }
    }
    return Number(one);
  };
  const literal = (length: number) => { let n = 0; while (length--) n = n * 2 + bit(); return n; };
  const signed = (length: number) => { const n = literal(length); return bit() ? -n : n; };
  bit(); bit(); // color space, clamping
  const segmented = bit(), values = [0, 0, 0, 0];
  let absolute = 0;
  if (segmented) {
    const map = bit(), data = bit();
    if (data) {
      absolute = bit();
      for (let i = 0; i < 4; i++) if (bit()) values[i] = signed(7);
      for (let i = 0; i < 4; i++) if (bit()) signed(6);
    }
    if (map) for (let i = 0; i < 3; i++) if (bit()) literal(8);
  }
  bit(); literal(6); literal(3); // loop filter
  if (bit() && bit()) for (let i = 0; i < 8; i++) if (bit()) signed(6);
  literal(2); // token partitions
  const base = literal(7);
  return segmented ? values.map(q => Math.max(0, Math.min(127, absolute ? q : base + q))) : [base];
}

for (const [limits, destination, message] of [
  [{ maxOutputBytes: 16 }, "webp:-", "Media output limit exceeded"],
  [{ maxFileBytes: 16 }, "/limited.webp", "Media file write limit exceeded"],
  [{ timeoutMs: 1 }, "webp:-", "Media execution deadline exceeded"],
] as const) {
  test(`SNS WebP encoding preserves ${message}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0, released = 0, written = 0;
    const stderr: Uint8Array[] = [];
    try {
      const result = await createMagickCommand({ limits }).execute({
        command: "magick", args: ["-size", "80x61", "gradient:", "-quality", "45", "-define", "webp:sns-strength=100", destination],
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

test("SNS WebP encoding respects caller memory admission", async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new Error("caller memory limit");
  const stderr: Uint8Array[] = [];
  try {
    const result = await createMagickCommand().execute({
      command: "magick", args: ["-size", "80x61", "gradient:", "-define", "webp:sns-strength=100", "webp:-"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write() { assert.fail("output before memory admission"); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      memoryBudget: { reserve() { throw reason; } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.concat(stderr).toString(), `magick: ${reason.message}\n`);
  } finally { await fs.destroy(); }
});

test("cancelling SNS WebP encoding retires the worker and input", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel SNS WebP");
  let returned = false, reserved = 0;
  try {
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: "magick", args: ["-size", "80x61", "-depth", "8", "rgba:-", "-define", "webp:sns-strength=100", "webp:-"],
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
