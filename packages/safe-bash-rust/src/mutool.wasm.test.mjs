import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {decodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs";
import {RustWasmBash} from "./index.js";

const input = readFileSync(new URL("../../safe-bash-command-mupdf-wasm/src/fixtures/shapes.pdf", import.meta.url));
const command = "mutool draw -N -q -F png -o /rendered.png /shapes.pdf";

test("forceNative mutool renders the recorded PDF in caller SafeFS without a companion", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/shapes.pdf", input);
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const result = await shell.exec(command, {fs});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    const png = decodePng(await readFuseFile(fs, "/rendered.png"));
    assert.deepEqual([png.width, png.height], [128, 128]);
    assert.equal(createHash("sha256").update(png.data).digest("hex"),
      "ac6be32f69543e2ef892aa5579aa9fe204969e18b6b4c35ecbf19dbe59173827");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/shapes.pdf")), input);
    assert.equal(shell._companion, null);
    for (const script of ["command -v mutool", "which mutool"]) {
      const found = await shell.exec(script, {fs});
      assert.equal(found.exitCode, 0, found.stderr);
      assert.ok(found.stdout.includes("mutool"));
    }
  } finally {await shell.dispose();}
});

test("forceNative mutool preserves the destination on invalid input and SafeFS quota failure", async () => {
  for (const invalid of [false, true]) {
    const fs = createMemoryFuseFileSystem(invalid ? {} : {maxBytes: input.length + 4});
    await writeFuseFile(fs, "/shapes.pdf", invalid ? Buffer.from("invalid") : input);
    await writeFuseFile(fs, "/rendered.png", Buffer.from("KEEP"));
    const shell = new RustWasmBash({cwd: "/", forceNative: true});
    try {
      const result = await shell.exec(command, {fs});
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.includes("mutool:"), result.stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/rendered.png")).toString(), "KEEP");
      assert.equal(shell._companion, null);
    } finally {await shell.dispose();}
  }
});

test("forceNative mutool honours cancellation during input reads", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/shapes.pdf", input);
  await writeFuseFile(backing, "/rendered.png", Buffer.from("KEEP"));
  const controller = new AbortController();
  const cancelled = new Error("cancel mutool read");
  const fs = {...backing, async read(...args) {
    controller.abort(cancelled);
    return backing.read(...args);
  }};
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    await assert.rejects(shell.exec(command, {fs, signal: controller.signal}), error => error === cancelled);
    assert.equal(Buffer.from(await readFuseFile(backing, "/rendered.png")).toString(), "KEEP");
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("forceNative mutool admits raster memory before replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/shapes.pdf", input);
  await writeFuseFile(fs, "/rendered.png", Buffer.from("KEEP"));
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const result = await shell.exec(command, {fs, limits: {maxMemoryBytes: 100_000}});
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("memory"), result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/rendered.png")).toString(), "KEEP");
  } finally {await shell.dispose();}
});
