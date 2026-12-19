import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Independent explicit CIN -> depth 8 PNG -> RGBA decode recorded with
// @imagemagick/magick-wasm 0.0.47 (ImageMagick 7.1.2-37 Q8).
// The fixture has a big-endian header, image offset 2048 and 64x64 RGB8 samples.
const input = readFileSync(new URL("./fixtures/imagemagick-input.cin", import.meta.url));
const samples = [
  { x: 0, y: 0, rgba: [0, 13, 0, 255] },
  { x: 1, y: 0, rgba: [13, 50, 73, 255] },
  { x: 63, y: 0, rgba: [53, 34, 124, 255] },
  { x: 0, y: 1, rgba: [64, 73, 194, 255] },
  { x: 40, y: 15, rgba: [200, 50, 92, 255] },
  { x: 0, y: 32, rgba: [0, 13, 0, 255] },
  { x: 63, y: 63, rgba: [243, 223, 189, 255] },
];

test("bundled ImageMagick identifies and converts CIN by filename and explicit coder", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/input.cin", input);
    for (const source of ["input.cin", "cin:input.cin"]) {
      const identified = await shell.exec(`magick identify -format '%m %w %h;' ${source}`);
      assert.equal(identified.exitCode, 0, identified.stderr);
      assert.equal(identified.stderr, "");
      assert.equal(identified.stdout, "CIN 64 64;");
      const converted = await shell.exec(`magick ${source} -depth 8 output.png`);
      assert.equal(converted.exitCode, 0, converted.stderr);
      assert.equal(converted.stderr, "");
      const image = decodeImage(await readFuseFile(fs, "/output.png"));
      assert.equal(image.format, "png");
      assert.equal(image.width, 64);
      assert.equal(image.height, 64);
      for (const { x, y, rgba } of samples) {
        const offset = (y * image.width + x) * 4;
        const actual = [...image.data.subarray(offset, offset + 4)];
        // Q16 HDRI and Q8 logarithmic conversions differ at these samples by one level.
        assert.ok(actual.every((value, channel) => Math.abs(value - rgba[channel]!) <= 1),
          `${source} (${x},${y}): ${actual} versus ${rgba}`);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.cin"), new Uint8Array(input));
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("CIN reads packed big-endian RGB10 words across rows", async () => {
  const bytes = new Uint8Array(2048 + 24), view = new DataView(bytes.buffer);
  bytes.set(input.subarray(0, 2048));
  view.setUint32(20, bytes.length);
  for (let channel = 0; channel < 3; channel++) {
    const start = 196 + channel * 28;
    bytes[start + 2] = 10;
    view.setUint32(start + 4, 3); view.setUint32(start + 8, 2);
  }
  const film = [0, 95, 445, 512, 685, 1023, 800, 400, 0, 940, 300, 64, 445, 600, 900, 1023, 0, 685];
  for (let pixel = 0; pixel < 6; pixel++) {
    view.setUint32(2048 + pixel * 4, (film[pixel * 3]! << 22) | (film[pixel * 3 + 1]! << 12) | (film[pixel * 3 + 2]! << 2));
  }
  // Recorded independently using the same Q8 decoder as the attachment above.
  const expected = [0, 0, 108, 255, 140, 255, 255, 255, 255, 90, 0, 255, 255, 59, 0, 255, 108, 192, 255, 255, 255, 0, 255, 255];
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/packed.cin", bytes);
    const converted = await shell.exec("magick cin:packed.cin -depth 8 output.png");
    assert.equal(converted.exitCode, 0, converted.stderr);
    assert.equal(converted.stderr, "");
    const image = decodeImage(await readFuseFile(fs, "/output.png"));
    assert.equal(image.width, 3); assert.equal(image.height, 2);
    assert.equal(image.data.length, expected.length);
    for (let i = 0; i < expected.length; i++) assert.ok(Math.abs(image.data[i]! - expected[i]!) <= 1,
      `sample ${i}: ${image.data[i]} versus ${expected[i]}`);
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("buffered CIN stdin agrees with retained file input", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const stdout: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/input.cin", input);
    const retained = await shell.exec("magick cin:input.cin -depth 8 png:-");
    assert.equal(retained.exitCode, 0, retained.stderr);
    assert.equal(retained.stderr, "");
    const buffered = await createMagickCommand().execute({
      command: "magick", args: ["cin:-", "-depth", "8", "png:-"],
      fs, cwd: "/", env: {}, stdin: toByteSource(input), signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(buffered.exitCode, 0);
    assert.deepEqual(decodeImage(Buffer.concat(stdout)).data, decodeImage(retained.stdoutBytes).data);
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("CIN rejects invalid offsets and truncated pixels without changing the destination", async () => {
  const invalidOffset = new Uint8Array(input);
  new DataView(invalidOffset.buffer).setUint32(4, 700);
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const original = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/output.png", original);
    for (const bytes of [invalidOffset, input.subarray(0, 711), input.subarray(0, -1)]) {
      await writeFuseFile(fs, "/bad.cin", bytes);
      const result = await shell.exec("magick cin:bad.cin -depth 8 output.png");
      assert.equal(result.exitCode, 1, result.stderr);
      assert.notEqual(result.stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/output.png"), original);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const refusal of ["memory", "cancel"] as const) {
  test(`CIN ${refusal} refusal preserves output and releases reservations`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const reason = new Error(`CIN ${refusal} refused`), original = Uint8Array.of(1, 2, 3);
    let live = 0, reads = 0;
    try {
      await writeFuseFile(fs, "/input.cin", input);
      await writeFuseFile(fs, "/output.png", original);
      const observed = { ...fs, async read(...args: Parameters<typeof fs.read>) {
        assert.ok(live > 0, "reserve memory before reading input");
        const bytes = await fs.read(...args);
        reads++;
        assert.ok(bytes.length <= 65536, "bound input transfers");
        controller.abort(reason);
        return bytes;
      } };
      await assert.rejects(Promise.resolve(createMagickCommand().execute({
        command: "magick", args: ["cin:input.cin", "-depth", "8", "output.png"],
        fs: observed, cwd: "/", env: {}, signal: controller.signal, stdin: toByteSource(""),
        stdout: { async write() { assert.fail("unexpected output"); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
        memoryBudget: { reserve(bytes) {
          if (refusal === "memory") throw reason;
          live += bytes;
          return () => { live -= bytes; };
        } },
      })), error => error === reason);
      assert.equal(live, 0);
      assert.equal(reads, refusal === "memory" ? 0 : 1);
      assert.deepEqual(await readFuseFile(fs, "/output.png"), original);
    } finally { await fs.destroy(); }
  });
}
