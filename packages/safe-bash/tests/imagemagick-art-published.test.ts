import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

// PFS clip art: little-endian reserved/width/reserved/height, followed by
// MSB-first white=1 rows padded to even byte counts (ImageMagick coders/art.c).
function checkArt(bytes: Uint8Array, width: number, height: number): Uint8Array {
  assert.deepEqual([...bytes.subarray(0, 8)], [0, 0, width & 255, width >> 8, 0, 0, height & 255, height >> 8]);
  const rowBytes = Math.ceil(width / 8), stride = rowBytes + rowBytes % 2;
  assert.equal(bytes.length, 8 + stride * height);
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = bytes.subarray(8 + y * stride, 8 + (y + 1) * stride);
    for (let x = 0; x < width; x++) pixels[y * width + x] = (row[x >> 3]! >> (7 - x % 8)) & 1 ? 255 : 0;
    if (width % 8) assert.equal(row[rowBytes - 1]! & ((1 << (8 - width % 8)) - 1), 0);
  }
  return pixels;
}

test("bundled ImageMagick writes ART through suffix, prefix, stdout and -write", async () => {
  const png = readFileSync(new URL("./fixtures/imagemagick-picon.png", import.meta.url));
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/chart.png", png);
    for (const [destination, path] of [["sample.art", "sample.art"], ["art:prefart", "prefart"], ["ART:upper", "upper"], ["ART:-", undefined]] as const) {
      const result = await shell.exec(`magick chart.png ${destination}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const bytes = path ? await readFuseFile(fs, "/" + path) : result.stdoutBytes;
      const pixels = checkArt(bytes, 17, 11);
      assert.ok(pixels.includes(0) && pixels.includes(255));
      if (path) {
        const identified = await shell.exec(`identify -format '%m %wx%h' art:${path}`);
        assert.equal(identified.exitCode, 0, identified.stderr);
        assert.equal(identified.stdout, "ART 17x11");
        const reopened = await shell.exec(`magick art:${path} -depth 8 gray:-`);
        assert.equal(reopened.exitCode, 0, reopened.stderr);
        assert.deepEqual(reopened.stdoutBytes, pixels);
      }
    }
    const written = await shell.exec("magick chart.png -write art:written null:");
    assert.equal(written.exitCode, 0, written.stderr);
    assert.deepEqual(await readFuseFile(fs, "/written"), await readFuseFile(fs, "/sample.art"));
    const streamed = await shell.exec("magick png:- art:- < chart.png");
    assert.equal(streamed.exitCode, 0, streamed.stderr);
    assert.deepEqual(streamed.stdoutBytes, await readFuseFile(fs, "/sample.art"));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "prefart", "sample.art", "upper", "written"]);
    assert.deepEqual(await readFuseFile(fs, "/chart.png"), new Uint8Array(png));
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("ART preserves recorded monochrome row order and padding", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  // ImageMagick 7.1.2-35 output for three white=1 rows, including alignment bytes.
  const expected = Uint8Array.of(0, 0, 8, 0, 0, 0, 3, 0, 0x92, 0x92, 0x24, 0x24, 0x49, 0x49);
  try {
    await writeFuseFile(fs, "/chart.pbm", Buffer.concat([Buffer.from("P4\n8 3\n"), Uint8Array.of(0x6d, 0xdb, 0xb6)]));
    const result = await shell.exec("magick chart.pbm art:-");
    assert.equal(result.exitCode, 0, result.stderr);
    // Alignment bytes are not pixels: upstream versions either zero them or repeat the first row byte.
    assert.deepEqual(checkArt(result.stdoutBytes, 8, 3), checkArt(expected, 8, 3));
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const admission of ["memory", "cpu"] as const) {
  test(`ART ${admission} refusal preserves the destination and releases memory`, async () => {
    const fs = createMemoryFuseFileSystem(), reason = new Error(`${admission} budget exhausted`);
    const original = Uint8Array.of(1, 2, 3), stderr: Uint8Array[] = [];
    let live = 0;
    try {
      await writeFuseFile(fs, "/prefart", original);
      const result = await createMagickCommand().execute({
        command: "magick", args: ["-size", "17x11", "xc:red", "art:prefart"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
        stdout: { async write() { assert.fail("output before admission"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        memoryBudget: { reserve(bytes) { if (admission === "memory") throw reason; live += bytes; return () => { live -= bytes; }; } },
        ...(admission === "cpu" ? { checkBudget() { throw reason; } } : {}),
      });
      assert.equal(result.exitCode, 1);
      assert.ok(Buffer.concat(stderr).toString().includes(reason.message));
      assert.equal(live, 0);
      assert.deepEqual(await readFuseFile(fs, "/prefart"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefart"]);
    } finally { await fs.destroy(); }
  });
}

test("ART stdout obeys output admission and releases memory", async () => {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  let live = 0, peak = 0;
  try {
    const result = await createMagickCommand({ limits: { maxOutputBytes: 16 } }).execute({
      command: "magick", args: ["-size", "17x11", "xc:red", "art:-"],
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

test("cancelling ART conversion closes input and preserves the destination", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel ART input"), original = Uint8Array.of(1, 2, 3);
  let returned = false, live = 0;
  try {
    await writeFuseFile(fs, "/prefart", original);
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: "magick", args: ["-size", "17x11", "-depth", "8", "rgba:-", "art:prefart"],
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
    assert.deepEqual(await readFuseFile(fs, "/prefart"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefart"]);
  } finally { await fs.destroy(); }
});
