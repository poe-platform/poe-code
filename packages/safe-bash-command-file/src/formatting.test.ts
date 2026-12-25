import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evalSyncFile } from "./index.js";
import { run } from "./helpers.js";

// Recorded file/libmagic 5.45 output, using UTF-8 filenames and LF text.
test("filenames align after separators in normal and NUL-prefixed output", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from("hello\n");
  for (const name of ["a", "longname"]) await writeFuseFile(fs, "/" + name, bytes);
  for (const [flags, expected] of [
    [[], "a:        ASCII text\nlongname: ASCII text\n"],
    [["-F="], "a=        ASCII text\nlongname= ASCII text\n"],
    [["-0"], "a\0:        ASCII text\nlongname\0: ASCII text\n"],
    [["-00"], "a\0ASCII text\0longname\0ASCII text\0"],
    [["-b"], "ASCII text\nASCII text\n"],
    [["--mime-type"], "a:        text/plain\nlongname: text/plain\n"],
  ] as const) {
    const args = [...flags, "a", "longname"];
    const result = await run(args, {}, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, ""); assert.equal(result.stdout, expected);
    if (!flags.some(flag => flag === "-0" || flag === "-00")) assert.equal(evalSyncFile(undefined, args, () => bytes), expected);
  }
  assert.deepEqual(await readFuseFile(fs, "/a"), new Uint8Array(bytes));
});

test("filename controls use octal bytes and padding counts escaped and wide characters", async () => {
  const fs = createMemoryFuseFileSystem();
  const names = ["bad\n\t\x1b", "a\\b", "雪", "e\u0301", "longname"];
  for (const name of names) await writeFuseFile(fs, "/" + name, Buffer.from("hello\n"));
  const result = await run(names, {}, { fs });
  assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
  assert.equal(result.stdout, "bad\\012\\011\\033: ASCII text\na\\b:             ASCII text\n雪:              ASCII text\né:              ASCII text\nlongname:        ASCII text\n");
});

test("raw filename tabs count as one formatting column in C and UTF-8 locales", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["tab\tname", "new\nname", "a"]) await writeFuseFile(fs, "/" + name, Buffer.from("hello\n"));
  for (const locale of ["C", "C.UTF-8"]) {
    for (const [flags, name, expected] of [
      [["-r"], "tab\tname", "tab\tname: ASCII text\na:        ASCII text\n"],
      [["--raw"], "tab\tname", "tab\tname: ASCII text\na:        ASCII text\n"],
      [[], "tab\tname", "tab\\011name: ASCII text\na:           ASCII text\n"],
      [["-r"], "new\nname", "new\nname: ASCII text\na:        ASCII text\n"],
      [[], "new\nname", "new\\012name: ASCII text\na:           ASCII text\n"],
    ] as const) {
      const result = await run([...flags, name, "a"], {}, { fs, env: { TZ: "UTC", LC_ALL: locale } });
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, ""); assert.equal(result.stdout, expected);
    }
  }
});

test("alignment preserves independent filename-list groups and output budgets", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/names", Buffer.from("a\nlongname\n"));
  await writeFuseFile(fs, "/a", Buffer.from("hello\n"));
  await writeFuseFile(fs, "/longname", Buffer.from("hello\n"));
  const result = await run(["-f", "names", "-F=", "a"], {}, { fs });
  assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
  assert.equal(result.stdout, "a:        ASCII text\nlongname: ASCII text\na= ASCII text\n");
  const limited = await run(["a", "longname"], { limits: { maxOutputBytes: 18 } }, { fs });
  assert.equal(limited.exitCode, 1); assert.equal(limited.stdout, "");
  assert.ok(limited.stdoutBytes.length + limited.stderrBytes.length <= 18);
});

test("synchronous filename lists defer when distinct groups need separate alignment", () => {
  const read = (name: string) => Buffer.from(name === "names" ? "a\nlongname\n" : "hello\n");
  assert.equal(evalSyncFile(undefined, ["-f", "names"], read), "a:        ASCII text\nlongname: ASCII text\n");
  assert.equal(evalSyncFile(undefined, ["-f", "names", "a"], read), undefined);
  assert.equal(evalSyncFile(undefined, ["-f", "names", "-f", "names"], read), undefined);
  assert.equal(evalSyncFile(undefined, ["bad\u202ename"], read), undefined);
});
