import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage, decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Inspect TIFF image directories independently of the image decoder.
function directories(bytes: Uint8Array) {
  assert.ok(bytes[0] === 73 || bytes[0] === 77, "TIFF byte order marker");
  assert.equal(bytes[1], bytes[0]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), little = bytes[0] === 73;
  assert.equal(view.getUint16(2, little), 42, "classic TIFF signature");
  const pages = [];
  for (let offset = view.getUint32(4, little); offset;) {
    const count = view.getUint16(offset, little), tags = new Map<number, number>();
    for (let i = 0; i < count; i++) {
      const at = offset + 2 + i * 12;
      tags.set(view.getUint16(at, little), view.getUint16(at + 2, little) === 3 ? view.getUint16(at + 8, little) : view.getUint32(at + 8, little));
    }
    pages.push([tags.get(256), tags.get(257), tags.get(254) ?? 0]);
    assert.ok(pages.length < 10, "finite directory chain");
    offset = view.getUint32(offset + 2 + count * 12, little);
  }
  return pages;
}

for (const [width, height] of [[17, 11], [260, 132]] as const) {
  test(`bundled PTIF writes TIFF directories through file and stdout paths (${width}x${height})`, async () => {
    const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => [210, 30, 60, 128][i % 4]!);
    const png = encodeImage({ width, height, data, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;
    const expected = width === 17 ? [[17, 11, 0]] : [[260, 132, 0], [130, 66, 1], [65, 33, 1]];
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/chart.png", png);
      for (const [destination, path] of [["sample.ptif", "sample.ptif"], ["ptif:prefptif", "prefptif"], ["PTIF:upper", "upper"], ["upper.PTIF", "upper.PTIF"], ["ptif:-", undefined]] as const) {
        const result = await shell.exec(`magick chart.png -depth 8 ${destination}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const bytes = path ? await readFuseFile(fs, `/${path}`) : result.stdoutBytes;
        assert.deepEqual(directories(bytes), expected, destination);
        for (let page = 0; page < expected.length; page++) {
          const decoded = decodeImage(bytes, { page });
          assert.deepEqual([decoded.width, decoded.height], expected[page]!.slice(0, 2));
          for (let i = 0; i < decoded.data.length; i++) assert.equal(decoded.data[i], data[i % 4], `page ${page}, sample ${i}`);
        }
      }
      const result = await shell.exec("magick chart.png -depth 8 -write ptif:copy ordinary.tif");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(directories(await readFuseFile(fs, "/copy")), expected);
      assert.deepEqual(directories(await readFuseFile(fs, "/ordinary.tif")), [[width, height, 0]]);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "copy", "ordinary.tif", "prefptif", "sample.ptif", "upper", "upper.PTIF"]);
      assert.deepEqual(await readFuseFile(fs, "/chart.png"), png);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

for (const admission of ["memory", "cpu"] as const) {
  test(`PTIF ${admission} refusal preserves output and creates no literal prefix file`, async () => {
    const fs = createMemoryFuseFileSystem(), reason = new Error(`${admission} budget exhausted`);
    const original = Uint8Array.of(1, 2, 3), stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/prefptif", original);
      const result = await createMagickCommand().execute({
        command: "magick", args: ["-size", "260x132", "xc:red", "ptif:prefptif"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
        stdout: { async write() { assert.fail("output before admission"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        ...(admission === "memory" ? { memoryBudget: { reserve() { throw reason; } } } : { checkBudget() { throw reason; } }),
      });
      assert.equal(result.exitCode, 1);
      assert.ok(Buffer.concat(stderr).toString().includes(reason.message));
      assert.deepEqual(await readFuseFile(fs, "/prefptif"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefptif"]);
    } finally { await fs.destroy(); }
  });
}

test("PTIF stdout respects output admission and releases memory", async () => {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  let reserved = 0, released = 0;
  try {
    const result = await createMagickCommand({ limits: { maxOutputBytes: 16 } }).execute({
      command: "magick", args: ["-size", "260x132", "xc:red", "ptif:-"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write() { assert.fail("output beyond limit"); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { released += bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.concat(stderr).toString(), "magick: Media output limit exceeded\n");
    assert.ok(reserved > 0);
    assert.equal(released, reserved);
  } finally { await fs.destroy(); }
});

test("cancelling PTIF conversion closes input and preserves the destination", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel PTIF input"), original = Uint8Array.of(1, 2, 3);
  let returned = false, reserved = 0;
  try {
    await writeFuseFile(fs, "/prefptif", original);
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: "magick", args: ["-size", "260x132", "-depth", "8", "rgba:-", "ptif:prefptif"],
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
    assert.deepEqual(await readFuseFile(fs, "/prefptif"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefptif"]);
  } finally { await fs.destroy(); }
});
