import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, shellValueFromBytes, type ShellValue } from "safe-bash-contracts";
import { createPathchkCommand } from "./index.js";

async function runPathchk(args: ShellValue[], files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [p, c] of Object.entries(files)) {
    await writeFuseFile(fs, p, new TextEncoder().encode(c));
  }
  const cmd = createPathchkCommand();
  const argumentValues = createCommandArguments(args);
  const stderr = createBytePipe();
  const res = await cmd.execute({
    command: "pathchk",
    args: argumentValues.args,
    argumentValues,
    cwd: "/",
    env: {},
    fs: fs,
    stdin: createBytePipe().readable,
    stdout: createBytePipe().writable,
    stderr: stderr.writable,
    signal: new AbortController().signal,
  });
  await stderr.close();
  const chunks: Uint8Array[] = [];
  for await (const c of stderr.readable) chunks.push(c);
  return { exitCode: res.exitCode, stderr: Buffer.concat(chunks).toString("utf8") };
}

test("pathchk validates POSIX portability, leading dashes, component lengths, and non-directory ancestors", async () => {
  assert.equal((await runPathchk(["valid/path_name.txt"])).exitCode, 0);
  assert.equal((await runPathchk(["-p", "valid/short.txt"])).exitCode, 0);
  assert.equal((await runPathchk(["-p", "dir/component_longer_than_14_chars"])).exitCode, 1);
  assert.equal((await runPathchk(["-p", "dir/bad$char"])).exitCode, 1);
  assert.equal((await runPathchk(["-P", "dir/-leadingdash"])).exitCode, 1);
  assert.equal((await runPathchk(["-P", ""])).exitCode, 1);
  assert.equal((await runPathchk(["/file/child"], { "/file": "data" })).exitCode, 1);
});

test("pathchk checks directory components before parent traversal and trailing slashes", async () => {
  for (const path of ["/file/../other", "/file/", "/file//", "/file/.", "file/../other", "file/"]) {
    const result = await runPathchk([path], { "/file": "data" });
    assert.equal(result.exitCode, 1, path);
    assert.match(result.stderr, /Not a directory/);
  }
  for (const path of ["/missing/../other", "/missing/", "/", "/../other"]) {
    assert.equal((await runPathchk([path])).exitCode, 0, path);
  }
});

// Recorded GNU coreutils 9.7 diagnostics in the C locale.
const portable255 = "a/".repeat(127) + "a";
const portable256 = portable255 + "/";
const diagnosticCases: [ShellValue[], string][] = [
  [["-p", portable255], ""],
  [["-p", portable256], `pathchk: limit 255 exceeded by length 256 of file name '${portable256}'\n`],
  [["-p", ""], "pathchk: empty file name\n"],
  [[""], "pathchk: '': No such file or directory\n"],
  [["-p", "a'b"], "pathchk: non-portable character '\\'' in file name \"a'b\"\n"],
  [["-p", "a\nb"], "pathchk: non-portable character '\\n' in file name 'a'$'\\n''b'\n"],
  [["-p", "--", "x\u0007y"], "pathchk: non-portable character '\\a' in file name 'x'$'\\a''y'\n"],
  [["-p", "x\by"], "pathchk: non-portable character '\\b' in file name 'x'$'\\b''y'\n"],
  [["-p", "x\ty"], "pathchk: non-portable character '\\t' in file name 'x'$'\\t''y'\n"],
  [["-p", "x\vy"], "pathchk: non-portable character '\\v' in file name 'x'$'\\v''y'\n"],
  [["-p", "x\fy"], "pathchk: non-portable character '\\f' in file name 'x'$'\\f''y'\n"],
  [["-p", "x\ry"], "pathchk: non-portable character '\\r' in file name 'x'$'\\r''y'\n"],
  [["-p", "x\u001by"], "pathchk: non-portable character '\\033' in file name 'x'$'\\033''y'\n"],
  [["-p", "x\u0001y"], "pathchk: non-portable character '\\001' in file name 'x'$'\\001''y'\n"],
  [["-p", "x\\y"], "pathchk: non-portable character '\\\\' in file name 'x\\y'\n"],
  [["-p", "bad$name"], "pathchk: non-portable character '$' in file name 'bad$name'\n"],
  [["-P", "dir/-it's"], 'pathchk: leading \'-\' in a component of file name "dir/-it\'s"\n'],
  [["-P", "dir/-a\nb"], "pathchk: leading '-' in a component of file name 'dir/-a'$'\\n''b'\n"],
  [["-p", "a".repeat(15)], "pathchk: limit 14 exceeded by length 15 of file name component 'aaaaaaaaaaaaaaa'\n"],
  [["-p", "///" + "a".repeat(14) + "//b///"], ""],
  [["-p", "///b//" + "a".repeat(15) + "///"], "pathchk: limit 14 exceeded by length 15 of file name component 'aaaaaaaaaaaaaaa'\n"],
  [["--portability", "///a-b//c///"], ""],
  [["--portability", "--", "-x"], "pathchk: leading '-' in a component of file name '-x'\n"],
  [["--portability", "bad$///-x///"], "pathchk: leading '-' in a component of file name 'bad$///-x///'\n"],
  [["--portability", shellValueFromBytes(Uint8Array.of(255, 47, 47, 45, 120))], "pathchk: leading '-' in a component of file name ''$'\\357\\277\\275''//-x'\n"],
  [["-p", shellValueFromBytes(Uint8Array.of(97, 47, 47, 255))], "pathchk: non-portable character '\\357' in file name 'a//'$'\\357\\277\\275'\n"],
  [["--portability", "bad$/-x"], "pathchk: leading '-' in a component of file name 'bad$/-x'\n"],
  [["-p", "a".repeat(15) + "/$"], "pathchk: non-portable character '$' in file name 'aaaaaaaaaaaaaaa/$'\n"],
  [["--portability", portable256 + "-x"], `pathchk: leading '-' in a component of file name '${portable256}-x'\n`],
  [["-p", portable256 + "$"], `pathchk: non-portable character '$' in file name '${portable256}$'\n`],
  [[], "pathchk: missing operand\nTry 'pathchk --help' for more information.\n"],
  [["--bad"], "pathchk: unrecognized option '--bad'\nTry 'pathchk --help' for more information.\n"],
  [["-x"], "pathchk: invalid option -- 'x'\nTry 'pathchk --help' for more information.\n"],
];
for (const [args, stderr] of diagnosticCases) {
  test(`GNU diagnostic: ${JSON.stringify(args)}`, async () => {
    assert.deepEqual(await runPathchk(args), { exitCode: stderr ? 1 : 0, stderr });
  });
}

test("pathchk rejects an oversized portable operand before allocating its components", async (t) => {
  const name = "a/".repeat(2048);
  const split = String.prototype.split;
  t.mock.method(String.prototype, "split", function (this: string, separator: string | RegExp, limit?: number) {
    assert.notEqual(this, name, "an oversized operand must not allocate a component array");
    return Reflect.apply(split, this, [separator, limit]);
  });
  assert.deepEqual(await runPathchk(["-p", name]), {
    exitCode: 1,
    stderr: `pathchk: limit 255 exceeded by length 4096 of file name '${name}'\n`,
  });
});
