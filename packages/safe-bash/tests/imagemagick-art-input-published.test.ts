import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-35 independently recorded this PFS clip-art chart and RGB output.
// Rows contain one pixel byte and one padding byte, which must not become pixels.
const chart = Buffer.from("0000080000000300929224244949", "hex");
const expectedRgb = Buffer.from("ffffff000000000000ffffff000000000000ffffff000000000000000000ffffff000000000000ffffff000000000000000000ffffff000000000000ffffff000000000000ffffff", "hex");
const original = Buffer.from("AABAAAAAQAAOOOGOPDDHDjjjhzzww54448MccOOOGHPLDHnjjjxxzw444Y48MMcOOOOHPPDDnjjjwxxw444Yc8sMeeOOPHHPDjjhjjwwxw4444c88MOeOOPDHHDjjhhzywx54448cc8OOOGOPDDHDjjjhzzww54448MccOOOGHPLDHnjjjxxzw444Y48MMcOOOOHPPDDnjjjwxxw444Yc8sMeeOOPHHPDjjhjjwwxw4444c88MOeOOPDHHDjjhhzywx54448cc8OOOGOPDDHDjjjhzzww54448MccOOOGHPLDHnjjjxxzw444Y48MMcOOOOHPPDDnjjjwxxw444Yc8sMeeOOPHHPDjjhjjwwxw4444c88MOeOOPDHHDjjhhzywx54448cc8OOOGOPDDHDjjjhzzww54448MccOOOGHPLDHnjjjxxzw444Y48MMcOOOOHPPDDnjjjwxxw444Yc8sMeeOOPHHPDjjhjjwwxw4444c88MOeOOPDHHDjjhhzywx54448cc8OOOGOPDDHDjjjhzzww54448MccOOOGHPLDHnjjjxxzw444Y48MMcOOOOHPPDDnjjjwxxw444Yc8sMeeOOPHHPDjjhjjwwxw4444c88MOeOOPDHHDjjhhzywx54448cc8OOOGOPDDHDjjjhzzww54448MccOOOGHPLDHnjjjxxzw==", "base64");

test("bundled ART filename and explicit coder identify and convert retained inputs", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    for (const [bytes, width, height] of [[chart, 8, 3], [original, 64, 64]] as const) {
      await writeFuseFile(fs, "/input.art", bytes);
      for (const input of ["input.art", "art:input.art"]) {
        const identified = await shell.exec(`magick identify -format '%m %w %h;' ${input}`);
        assert.equal(identified.exitCode, 0, identified.stderr);
        assert.equal(identified.stdout, `ART ${width} ${height};`);
        const converted = await shell.exec(`magick ${input} -depth 8 out.png`);
        assert.equal(converted.exitCode, 0, converted.stderr);
        const image = decodeImage(await readFuseFile(fs, "/out.png"));
        assert.equal(image.width, width); assert.equal(image.height, height);
        if (bytes === chart) {
          const rgb = image.data.filter((_, i) => i % 4 !== 3);
          assert.deepEqual(Buffer.from(rgb), expectedRgb);
          assert.ok(image.data.every((value, i) => i % 4 !== 3 || value === 255));
        }
      }
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("bundled ART buffered input handles odd widths and word-padded rows", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const cases = [
      { input: chart, expected: expectedRgb },
      { input: Buffer.from("0000070000000300929224244949", "hex"),
        expected: Buffer.concat([expectedRgb.subarray(0, 21), expectedRgb.subarray(24, 45), expectedRgb.subarray(48, 69)]) },
      { input: Buffer.from("000009000000020092802480", "hex"), rows: ["100100101", "001001001"] },
      { input: Buffer.from("0000110000000200924980aa24920055", "hex"), rows: ["10010010010010011", "00100100100100100"] }
    ];
    for (const fixture of cases) {
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createMagickCommand().execute({ command: "magick", args: ["art:-", "-depth", "8", "rgb:-"],
        fs, cwd: "/", env: {}, stdin: toByteSource(fixture.input), signal: AbortSignal.timeout(5000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      const expected = fixture.expected ?? Buffer.from(fixture.rows!.join("").split("").flatMap(bit => Array<number>(3).fill(bit === "1" ? 255 : 0)));
      assert.deepEqual(Buffer.concat(stdout), expected);
    }
  } finally { await fs.destroy(); }
});

test("bundled ART failures preserve outputs and release their memory reservation", async () => {
  const fs = createMemoryFuseFileSystem(), saved = Uint8Array.of(42);
  try {
    for (const [input, maxInputBytes] of [[chart.subarray(0, 11), 1024], [chart, chart.length - 1]] as const) {
      let live = 0, reservations = 0;
      await writeFuseFile(fs, "/input.art", input);
      await writeFuseFile(fs, "/out.png", saved);
      const result = await createMagickCommand({ limits: { maxInputBytes } }).execute({
        command: "magick", args: ["art:input.art", "out.png"], fs, cwd: "/", env: {},
        stdin: toByteSource(""), signal: AbortSignal.timeout(5000),
        stdout: { async write() { assert.fail("Unexpected output"); } }, stderr: { async write() {} },
        memoryBudget: { reserve(bytes) { reservations++; live += bytes; return () => { live -= bytes; }; } }
      });
      assert.equal(result.exitCode, 1);
      assert.deepEqual(await readFuseFile(fs, "/out.png"), saved);
      assert.ok(reservations > 0);
      assert.equal(live, 0);
    }
  } finally { await fs.destroy(); }
});

test("bundled ART cancellation closes buffered input and preserves the reason", { timeout: 5000 }, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel ART input");
  let returned = false;
  try {
    await assert.rejects(async () => createMagickCommand().execute({
      command: "magick", args: ["art:-", "null:"], fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: { [Symbol.asyncIterator]() { return {
        next() { controller.abort(reason); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
        async return() { returned = true; return { done: true as const, value: undefined }; }
      }; } },
      stdout: { async write() {} }, stderr: { async write() {} }
    }), error => error === reason);
    assert.ok(returned);
  } finally { await fs.destroy(); }
});
