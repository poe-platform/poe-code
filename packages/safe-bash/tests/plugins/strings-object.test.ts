import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { stringsCommands } from "../../src/commands/strings/index.js";

test("strings scans the whole ELF file when no initialized data section is selected", async t => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(stringsCommands());
  t.after(() => shell.dispose());
  const input = new Uint8Array(203), view = new DataView(input.buffer);
  input.set([127, 69, 76, 70, 2, 1, 1]);
  view.setUint16(16, 1, true);
  view.setUint16(18, 62, true);
  view.setUint32(20, 1, true);
  view.setBigUint64(40, 64n, true);
  view.setUint16(52, 64, true);
  view.setUint16(58, 64, true);
  view.setUint16(60, 2, true);
  view.setUint32(132, 1, true);
  view.setBigUint64(152, 192n, true);
  view.setBigUint64(160, 11n, true);
  input.set(new TextEncoder().encode("Debug text\0"), 192);
  await writeFuseFile(fs, "/input.o", input);
  const result = await shell.exec("strings -d -t x /input.o > /labels");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/labels")), "     c0 Debug text\n");
  assert.deepEqual(await readFuseFile(fs, "/input.o"), input);
});

test("published strings filters COFF sections through the shell and preserves file offsets", async t => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(stringsCommands());
  t.after(() => shell.dispose());
  // GNU strings -d -t x: one initialized data section and one debug section.
  const input = new Uint8Array(Buffer.from("ZIYCAAAAAAAAAAAAAAAAAAAAAAAuZGF0YQAAAAAAAAAAAAAAEAAAAGQAAAAAAAAAAAAAAAAAAABAAADALmRlYnVnAAAAAAAAAAAAABAAAAB0AAAAAAAAAAAAAAAAAAAAQAAAQlZpc2libGUgcGF5bG9hZABIaWRkZW4gZGVidWcAAAAA", "base64"));
  await writeFuseFile(fs, "/input.obj", input);
  const result = await shell.exec("strings -d -T pe-x86-64 -t x /input.obj > /labels");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/labels")), "     64 Visible payload\n");
  assert.deepEqual(await readFuseFile(fs, "/input.obj"), input);
  const all = await shell.exec("strings -a /input.obj");
  assert.equal(all.exitCode, 0, all.stderr);
  assert.ok(all.stdout.includes("Hidden debug\n"), all.stdout);
});
