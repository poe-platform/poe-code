import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { evalSyncFile } from "./index.js";
import { run } from "./helpers.js";

for (const [args, expected, fallback] of [
  [["-f", "names", "-F="], "input: ASCII text\n", false],
  [["-F=", "-f", "names"], "input= ASCII text\n", false],
  [["-F=", "-f", "names", "-F:"], "input= ASCII text\n", false],
  [["-f", "names", "--separator", "="], "input: ASCII text\n", false],
  [["--separator==", "--files-from=names"], "input= ASCII text\n", false],
  [["--files-from=names", "--separator=="], "input: ASCII text\n", false],
  [["-f", "names", "-F=", "input"], "input: ASCII text\ninput= ASCII text\n", true],
  [["-f", "names", "--separator", "=", "input"], "input: ASCII text\ninput= ASCII text\n", true],
] as const) {
  test(`sync filename-list separator order: ${args.join(" ")}`, async () => {
    const files = new Map([["names", Buffer.from("input\n")], ["input", Buffer.from("hello\n")]]);
    const fs = createMemoryFuseFileSystem();
    for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
    const result = await run(args, {}, { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
    const reads: string[] = [];
    const sync = evalSyncFile(undefined, args, name => {
      reads.push(name);
      return files.get(name);
    }, name => files.has(name) ? "file" : "missing");
    assert.equal(sync, fallback ? undefined : result.stdout);
    assert.deepEqual(reads, fallback ? ["names"] : ["names", "input"]);
  });
}

test("sync filename lists retain the 16384-byte input ceiling", () => {
  for (const size of [16384, 16385]) {
    const input = Buffer.alloc(size, 65);
    input[size - 1] = 10;
    const result = evalSyncFile(undefined, ["-f", "names", "-F="], name =>
      name === "names" ? Buffer.from("input\n") : input, () => "file");
    assert.equal(result, size === 16384 ? "input: ASCII text\n" : undefined);
    assert.equal(evalSyncFile(input, ["-"]), size === 16384 ? "/dev/stdin: ASCII text\n" : undefined);

    const name = "a".repeat(size - 1);
    const reads: string[] = [];
    const listed = evalSyncFile(undefined, ["-f", "names", "-F="], path => {
      reads.push(path);
      return path === "names" ? Buffer.from(`${name}\n`) : Buffer.from("hello\n");
    }, () => "file");
    assert.equal(listed, size === 16384 ? `${name}: ASCII text\n` : undefined);
    assert.deepEqual(reads, size === 16384 ? ["names", name] : ["names"]);
  }
});

for (const source of ["names", "-"]) {
  test(`sync filename lists preserve a leading BOM for fallback from ${source}`, async () => {
    const list = Buffer.from("\uFEFFinput\n");
    const files = new Map([
      ["names", list],
      ["input", Buffer.from("hello\n")],
      ["\uFEFFinput", Buffer.from('{ "x": 1 }')],
    ]);
    const fs = createMemoryFuseFileSystem();
    for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
    const args = ["-f", source];
    const reads: string[] = [];
    const stats: string[] = [];
    const sync = evalSyncFile(list, args, name => {
      reads.push(name);
      return files.get(name);
    }, name => {
      stats.push(name);
      return files.has(name) ? "file" : "missing";
    });
    assert.equal(sync, undefined);
    assert.deepEqual(reads, source === "names" ? ["names"] : []);
    assert.deepEqual(stats, []);
    const result = await run(args, {}, { fs, stdin: toByteSource(list) });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "\\357\\273\\277input: JSON text data\n");
  });
}

test("sync filename lists reject invalid UTF-8 before looking up targets", () => {
  for (const bytes of [Buffer.from([0x80]), Buffer.from([0xc3])]) {
    const result = evalSyncFile(bytes, ["-f", "-"], () => {
      assert.fail("must not read target files");
    }, () => {
      assert.fail("must not look up target files");
    });
    assert.equal(result, undefined);
  }
});
