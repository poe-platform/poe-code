import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeCcittFaxChunks } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { pdftoppmCommands } from "../src/commands/pdftoppm/index.js";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";

const fixture = new URL("./fixtures/pdftoppm-group4/", import.meta.url);
const input = new Uint8Array(readFileSync(new URL("input.pdf", fixture)));
const original = JSON.parse(readFileSync(new URL("original.json", fixture), "utf8"));
const command = "pdftoppm -r 72 -singlefile -tiff -mono -tiffcompression ccittfax4 /input.pdf /page";

async function checkTiff(bytes: Uint8Array, compression: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), tags = new Map<number, number>();
  assert.equal(view.getUint16(0, true), 0x4949);
  const ifd = view.getUint32(4, true);
  for (let i = 0; i < view.getUint16(ifd, true); i++) {
    const at = ifd + 2 + i * 12;
    tags.set(view.getUint16(at, true), view.getUint32(at + 8, true));
  }
  assert.deepEqual([tags.get(256), tags.get(257), tags.get(258), tags.get(259), tags.get(262), tags.get(277), tags.get(296)], [33, 17, 1, compression, 1, 1, 2]);
  for (const tag of [282, 283]) assert.equal(view.getUint32(tags.get(tag)!, true) / view.getUint32(tags.get(tag)! + 4, true), 72);
  const strip = bytes.subarray(tags.get(273)!, tags.get(273)! + tags.get(279)!);
  const parts: Uint8Array[] = [];
  if (compression === 4) {
    for await (const part of decodeCcittFaxChunks(async function* () { yield strip; }, { K: -1, Columns: 33, Rows: 17, BlackIs1: true })) parts.push(part);
  } else parts.push(strip);
  const packed = Buffer.concat(parts);
  assert.equal(packed.length, 5 * 17);
  const gray = Uint8Array.from({ length: 561 }, (_, i) => (packed[Math.floor(i / 33) * 5 + ((i % 33) >>> 3)]! & (128 >>> (i % 33 % 8))) ? 255 : 0);
  assert.equal(createHash("sha256").update(gray).digest("hex"), original.graySha256);
  assert.equal(Array.from(gray).filter(value => value === 0).length, 167);
}

test("bundled pdftoppm writes Group 4 TIFF matching recorded Poppler pixels through Shell", async () => {
  await checkTiff(new Uint8Array(readFileSync(new URL("original.tif", fixture))), 4);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({
    fs, cwd: "/", env: { TMPDIR: "/scratch" },
    limits: { maxMemoryBytes: 66 * 1024 * 1024, maxOutputBytes: 1024 * 1024, maxWallClockMs: 10000 },
  }).use(pdftoppmCommands({
    limits: { memoryBytes: 64 * 1024 * 1024, maxInputBytes: 1024 * 1024, maxOutputBytes: 1024 * 1024 },
  }));
  try {
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", input);
    await writeFuseFile(fs, "/page.tif", new TextEncoder().encode("KEEP TIFF"));
    await writeFuseFile(fs, "/keep", new TextEncoder().encode("KEEP"));
    // Admission and caller cancellation must leave the existing destination intact.
    await assert.rejects(shell.exec(command, { limits: { maxMemoryBytes: 1024 * 1024 } }), { name: "ShellLimitError" });
    const reason = new Error("cancel Group 4 before rendering");
    await assert.rejects(shell.exec(command, { signal: AbortSignal.abort(reason) }), error => error === reason);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/page.tif")), "KEEP TIFF");
    const result = await shell.exec(command);
    assert.equal(result.exitCode, original.exitCode, result.stderr);
    assert.equal(result.stdout, original.stdout);
    assert.equal(result.stderr, original.stderr);
    await checkTiff(await readFuseFile(fs, "/page.tif"), 4);
    const none = await shell.exec("pdftoppm -r 72 -singlefile -tiff -mono -tiffcompression none /input.pdf /none");
    assert.equal(none.exitCode, 0, none.stderr);
    await checkTiff(await readFuseFile(fs, "/none.tif"), 1);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/keep")), "KEEP");
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await shell.dispose(); await fs.destroy(); }
});
