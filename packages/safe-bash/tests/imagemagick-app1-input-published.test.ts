import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

// Authored orientation 6 profile; recorded ImageMagick 7.1.2-35 Q16-HDRI
// output is APP1:1x1:exif, an opaque white pixel, and the original EXIF bytes.
const exif = Buffer.from("45786966000049492a0008000000010012010300010000000600000000000000", "hex");

test("bundled ImageMagick reads APP1 metadata as a white EXIF carrier", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/meta.exif", exif);
  const command = createMagickCommand();
  let stderr = "";
  const context = { command: "magick", fs, cwd: "/", env: {}, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("file output must not write stdout"); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    signal: AbortSignal.timeout(10000) };
  for (const args of [
    ["APP1:meta.exif", "-format", "%m:%wx%h:%[profiles]", "info:out.meta"],
    ["APP1:meta.exif", "-depth", "8", "rgba:out.raw"],
    ["APP1:meta.exif", "EXIF:out.bin"]
  ]) {
    assert.equal((await command.execute({ ...context, args })).exitCode, 0, stderr);
    assert.equal(stderr, "");
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.meta")), "APP1:1x1:exif");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), Buffer.from("ffffffff", "hex"));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.bin")), exif);
  const stdout: Uint8Array[] = [];
  assert.equal((await command.execute({ ...context, args: ["APP1:meta.exif", "EXIF:-"],
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } } })).exitCode, 0, stderr);
  assert.deepEqual(Buffer.concat(stdout), exif);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/meta.exif")), exif);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
    ["meta.exif", "out.bin", "out.meta", "out.raw"]);
});

test("bundled APP1 input preserves destinations on resource failures and is distinct from APP1JPEG", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const original = new TextEncoder().encode("KEEP");
  await writeFuseFile(fs, "/meta.exif", exif);
  await writeFuseFile(fs, "/out.bin", original);
  for (const { args, limits, diagnostic } of [
    { args: ["APP1:meta.exif", "EXIF:out.bin"], limits: { maxInputBytes: exif.length - 1 }, diagnostic: "input limit exceeded" },
    { args: ["APP1:meta.exif", "EXIF:out.bin"], limits: { maxFileBytes: exif.length - 1 }, diagnostic: "file write limit exceeded" },
    { args: ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0", "APP1:meta.exif", "rgba:out.bin"], limits: {}, diagnostic: "cache resources exhausted" },
    { args: ["APP1JPEG:meta.exif", "EXIF:out.bin"], limits: {}, diagnostic: "no IPTC profile available" }
  ]) {
    let stderr = "";
    const result = await createMagickCommand({ limits }).execute({ command: "magick", args, fs, cwd: "/", env: {},
      stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
      stdout: { async write() { assert.fail("failed input must not write stdout"); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 1, stderr);
    assert.ok(stderr.includes(diagnostic), stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.bin"), original);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/meta.exif")), exif);
  }
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
    ["meta.exif", "out.bin"]);
});
