import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test, {before, after} from "node:test";
import {createRustWasmBash} from "./index.js";

let shell;
before(async () => {shell = await createRustWasmBash({forceNative: true, cwd: "/"});});
after(async () => {await shell?.dispose();});

test("truncate keeps signed 64-bit size limits in the full Wasm shell", async () => {
  for (const size of ["9223372036854775807", "-9223372036854775808", "-8E", "0QiB", " MD"] ) {
    const result = await shell.exec(`LC_ALL=C truncate -c -s '${size}' /absent`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""], size);
  }
  const overflow = await shell.exec("LC_ALL=C truncate -c -s '8E' /absent");
  assert.deepEqual([overflow.exitCode, overflow.stderr], [1, "truncate: Invalid number: '8E': Value too large for defined data type\n"]);
  assert.equal(shell._companion, null);
});

test("truncate retains relative modes and rounding after repeated sizes in Wasm", async () => {
  for (const [args, expected] of [
    ["-s '<4'", 4], ["-s '>8'", 8], ["-s '/4'", 4], ["-s '%4'", 8],
    ["-s '+1' -s 3", 9], ["-s '-1' -s 3", 9], ["-s '/1' -s 4", 4], ["-s '-8E'", 0],
  ]) {
    await writeFuseFile(shell.fs, "/file", new TextEncoder().encode("abcdef"));
    const result = await shell.exec(`truncate ${args} /file`);
    assert.deepEqual([result.exitCode, result.stderr], [0, ""], args);
    assert.equal((await statFusePath(shell.fs, "/file")).size, BigInt(expected), args);
  }
});

test("truncate reports raw invalid size bytes after whitespace and a modifier in Wasm", async () => {
  const result = await shell.exec("LC_ALL=C truncate -cs $' \\t<  \\377' /absent");
  assert.deepEqual([result.exitCode, result.stderr], [1, "truncate: Invalid number: '\\377'\n"]);
  const multiple = await shell.exec("truncate -cs +1 -s +2 /absent");
  assert.deepEqual([multiple.exitCode, multiple.stderr], [1, "truncate: multiple relative modifiers specified\nTry 'truncate --help' for more information.\n"]);
});
