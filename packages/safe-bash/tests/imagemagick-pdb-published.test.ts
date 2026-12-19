import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

const pixels = Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => i % 4 === 3 ? i % 256 : (Math.floor(i / 4) % 16) * 17);
const png = encodeImage({ width: 64, height: 64, data: pixels, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png", pngColorType: 6 }).data;

// Independent Palm ImageViewer reader, per ImageMagick 7.1.2-35 coders/pdb.c.
// PDB wraps inverted grayscale samples in database records; it is not PALM bitmap.
function readPdb(bytes: Uint8Array, width = 64, height = 64): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(new TextDecoder().decode(bytes.subarray(60, 68)), "vIMGView");
  assert.equal(view.getUint32(72), 0); // no chained record list
  assert.equal(view.getUint16(76), 1);
  const record = view.getUint32(78);
  assert.equal(record, 86);
  assert.deepEqual([...bytes.subarray(82, 86)], [0x40, 0x6f, 0x80, 0]);
  assert.equal(bytes[record + 32], 1); // RLE
  assert.equal(bytes[record + 33], 0); // two-bit grayscale
  const storedWidth = view.getUint16(record + 54);
  assert.equal(storedWidth, Math.ceil(width / 16) * 16);
  assert.equal(view.getUint16(record + 56), height);
  const packed = new Uint8Array(storedWidth * height / 4);
  let input = record + 58, output = 0;
  while (output < packed.length) {
    assert.ok(input < bytes.length, "complete RLE packet");
    const control = bytes[input++]!, count = control > 128 ? control - 127 : control + 1;
    assert.ok(output + count <= packed.length, "bounded RLE packet");
    if (control > 128) {
      assert.ok(input < bytes.length, "complete repeated byte");
      packed.fill(bytes[input++]!, output, output + count);
    } else {
      assert.ok(input + count <= bytes.length, "complete literal packet");
      packed.set(bytes.subarray(input, input + count), output);
      input += count;
    }
    output += count;
  }
  assert.equal(input, bytes.length);
  return Uint8Array.from({ length: storedWidth * height }, (_, i) => (3 - ((packed[i >>> 2]! >>> (6 - (i % 4) * 2)) & 3)) * 85);
}

test("bundled ImageMagick writes Palm Database records through suffix, prefix and retained files", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const expected = pixels.filter((_, i) => i % 4 === 0).map(value => Math.floor(value / 64) * 85);
  try {
    await writeFuseFile(fs, "/large.png", png);
    for (const [destination, path] of [["sample.pdb", "sample.pdb"], ["pdb:prefpdb", "prefpdb"], ["PDB:upper", "upper"], ["-write pdb:written null:", "written"]] as const) {
      const result = await shell.exec(`magick large.png ${destination}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(readPdb(await readFuseFile(fs, "/" + path)), expected);
      const reopened = await shell.exec(`magick pdb:${path} -depth 8 gray:-`);
      assert.equal(reopened.exitCode, 0, reopened.stderr);
      assert.deepEqual(reopened.stdoutBytes, expected);
    }
    const padded = await shell.exec("magick large.png -crop 17x11+0+0 +repage pdb:padded");
    assert.equal(padded.exitCode, 0, padded.stderr);
    assert.deepEqual(readPdb(await readFuseFile(fs, "/padded"), 17, 11), Uint8Array.from({ length: 32 * 11 }, (_, i) => i % 32 < 17 ? Math.floor((i % 32 % 16) / 4) * 85 : 255));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["large.png", "padded", "prefpdb", "sample.pdb", "upper", "written"]);
    assert.deepEqual(await readFuseFile(fs, "/large.png"), png);
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const refusal of ["cpu", "memory", "file", "stdout", "cancel", "none"] as const) {
  test(`PDB output honors ${refusal} admission and preserves refused destinations`, async () => {
    const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("KEEP");
    const controller = new AbortController(), reason = new Error(`refused ${refusal}`);
    let reading = false, live = 0, peak = 0, stderr = "";
    try {
      await writeFuseFile(fs, "/large.png", png);
      await writeFuseFile(fs, "/out.pdb", original);
      const observed = { ...fs, async read(...args: Parameters<typeof fs.read>) {
        const bytes = await fs.read(...args);
        reading = true;
        if (refusal === "cancel") controller.abort(reason);
        return bytes;
      } };
      const result = createMagickCommand({ limits: { maxFileBytes: refusal === "file" ? 64 : 65536, maxOutputBytes: refusal === "stdout" ? 64 : 65536 } }).execute({
        command: "magick", args: ["/large.png", refusal === "stdout" ? "pdb:-" : "pdb:/out.pdb"], fs: observed, cwd: "/", env: {}, signal: controller.signal,
        stdin: toByteSource(""), stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { if (reading && refusal === "cpu") throw reason; },
        memoryBudget: { reserve(bytes) {
          if (refusal === "memory") throw reason;
          live += bytes; peak = Math.max(peak, live);
          return () => { live -= bytes; };
        } },
      });
      if (refusal === "cancel" || refusal === "memory" || refusal === "cpu") await assert.rejects(Promise.resolve(result), error => error === reason);
      else {
        assert.equal((await result).exitCode, refusal === "none" ? 0 : 1, stderr);
        if (refusal !== "none") assert.ok(stderr.includes("limit"), stderr);
      }
      assert.equal(live, 0);
      if (refusal !== "memory") assert.ok(peak > 0);
      if (refusal === "cpu") assert.ok(reading);
      if (refusal === "none") assert.deepEqual(readPdb(await readFuseFile(fs, "/out.pdb")), pixels.filter((_, i) => i % 4 === 0).map(value => Math.floor(value / 64) * 85));
      else assert.deepEqual(await readFuseFile(fs, "/out.pdb"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["large.png", "out.pdb"]);
    } finally { await fs.destroy(); }
  });
}

for (const refusal of ["cpu", "cancel"] as const) {
  test(`PDB ${refusal} after encoding discards staged output`, async () => {
    const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("KEEP");
    const controller = new AbortController(), reason = new Error(refusal);
    let encoded = false, live = 0;
    try {
      await writeFuseFile(fs, "/large.png", png);
      await writeFuseFile(fs, "/out.pdb", original);
      await assert.rejects(async () => createMagickCommand().execute({
        command: "magick", args: ["/large.png", "-write", "pdb:/out.pdb", "-print", "encoded", "null:"],
        fs, cwd: "/", env: {}, signal: controller.signal, stdin: toByteSource(""),
        stdout: { async write() { encoded = true; if (refusal === "cancel") controller.abort(reason); } },
        stderr: { async write() {} }, checkBudget() { if (encoded && refusal === "cpu") throw reason; },
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      }), error => error === reason);
      assert.ok(encoded);
      assert.equal(live, 0);
      assert.deepEqual(await readFuseFile(fs, "/out.pdb"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["large.png", "out.pdb"]);
    } finally { await fs.destroy(); }
  });
}
