import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

async function list(args: string[], configuration: LsCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir/sub", { recursive: true });
  for (const name of ["keep", "skip.tmp", "a1", "b2", ".secret", ".skip.tmp", "backup~", "star*", "--hide", "sub/keep", "sub/skip.tmp"]) {
    await writeFuseFile(fs, `/dir/${name}`, new Uint8Array());
  }
  for (const [name, target] of [["link", "dir"], ["file-link", "dir/keep"], ["dangling", "missing"], ["dir/inner-link", "../dir/keep"]]) {
    await symlinkFusePath(fs, target!, `/${name}`);
  }
  let stdout = "", stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args, fs, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// Compact recorded cases from GNU coreutils ls 9.4, LC_ALL=C.
const visible = "--hide\na1\nb2\nbackup~\ninner-link\nkeep\nskip.tmp\nstar*\nsub\n";
for (const args of [["-I", "*.tmp"], ["-I*.tmp"], ["--ignore", "*.tmp"], ["--ignore=*.tmp"], ["--hide=*.tmp"], ["--hide", "*.tmp"]]) {
  test(`ls filters directory names with ${args.join(" ")}`, async () => {
    assert.deepEqual(await list([...args, "dir"]), { exitCode: 0, stdout: visible.replace("skip.tmp\n", ""), stderr: "" });
  });
}

test("ls ignore patterns accumulate and support shell patterns and escapes", async () => {
  assert.deepEqual(await list(["-I", "[ab][[:digit:]]", "--ignore=star\\*", "--hide=*.tmp", "-BI", "inner-?ink", "dir"]), {
    exitCode: 0, stdout: "--hide\nkeep\nsub\n", stderr: "",
  });
  assert.deepEqual(await list(["--ignore=", "dir"]), { exitCode: 0, stdout: visible, stderr: "" });
  for (const option of ["-I", "--ignore", "--hide"]) {
    assert.deepEqual(await list([option, "-l", "dir"]), { exitCode: 0, stdout: visible, stderr: "" });
  }
});

test("ls ignore preserves leading dots unless explicitly matched, including dot entries", async () => {
  assert.deepEqual(await list(["-aI", "*", "dir"]), { exitCode: 0, stdout: ".\n..\n.secret\n.skip.tmp\n", stderr: "" });
  assert.deepEqual(await list(["-aI.*", "dir"]), { exitCode: 0, stdout: visible, stderr: "" });
  assert.deepEqual(await list(["-aI\\.*", "dir"]), { exitCode: 0, stdout: visible, stderr: "" });
  assert.deepEqual(await list(["-aI[.]*", "dir"]), { exitCode: 0, stdout: "--hide\n.\n..\n.secret\n.skip.tmp\n" + visible.slice(7), stderr: "" });
  assert.deepEqual(await list(["-AI*.tmp", "dir"]), { exitCode: 0, stdout: "--hide\n.secret\n.skip.tmp\n" + visible.slice(7).replace("skip.tmp\n", ""), stderr: "" });
});

test("ls all and almost-all disable hide in either option order but retain ignore", async () => {
  for (const args of [["--hide=*", "-a"], ["-a", "--hide=*"]]) {
    assert.deepEqual(await list([...args, "dir"]), { exitCode: 0, stdout: "--hide\n.\n..\n.secret\n.skip.tmp\n" + visible.slice(7), stderr: "" });
  }
  assert.deepEqual(await list(["--hide=*", "-AI*", "dir"]), { exitCode: 0, stdout: ".secret\n.skip.tmp\n", stderr: "" });
});

test("ls filters before recursion but never filters explicit operands", async () => {
  assert.deepEqual(await list(["-RI", "*.tmp", "--hide=sub", "dir"]), {
    exitCode: 0, stdout: "dir:\n" + visible.replace("skip.tmp\n", "").replace("sub\n", ""), stderr: "",
  });
  assert.deepEqual(await list(["-RI", "*", "dir/sub"]), { exitCode: 0, stdout: "dir/sub:\n", stderr: "" });
  assert.deepEqual(await list(["--ignore=*", "--hide=*", "dir/skip.tmp"]), { exitCode: 0, stdout: "dir/skip.tmp\n", stderr: "" });
  assert.deepEqual(await list(["--", "dir/--hide"]), { exitCode: 0, stdout: "dir/--hide\n", stderr: "" });
});

test("ls pattern options require an argument", async () => {
  for (const args of [["-I"], ["--ignore"], ["--hide"]]) {
    const result = await list(args);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("requires an argument"), result.stderr);
  }
});

test("ls H follows operand links without following links within directories", async () => {
  for (const args of [["-HF"], ["--dereference-command-line", "-F"], ["-LHF"]]) {
    assert.deepEqual(await list([...args, "link"]), { exitCode: 0, stdout: visible.replace("inner-link\n", "inner-link@\n").replace("sub\n", "sub/\n"), stderr: "" });
    assert.deepEqual(await list([...args, "-d", "file-link", "link"]), { exitCode: 0, stdout: "file-link\nlink/\n", stderr: "" });
  }
  assert.deepEqual(await list(["-HLF", "link"]), { exitCode: 0, stdout: visible.replace("sub\n", "sub/\n"), stderr: "" });
  const long = await list(["-Hl", "--time-style=+fixed", "file-link"]);
  assert.deepEqual(long, { exitCode: 0, stdout: "-rw-rw-rw- 1 0 0 0 fixed file-link\n", stderr: "" });
});

test("ls directory-only dereferencing follows directory operands even with d or l", async () => {
  const option = "--dereference-command-line-symlink-to-dir";
  for (const args of [[option], ["-L", option], ["-H", option]]) {
    assert.deepEqual(await list([...args, "-dF", "link", "file-link", "dangling"]), { exitCode: 0, stdout: "dangling@\nfile-link@\nlink/\n", stderr: "" });
  }
  assert.deepEqual(await list([option, "-L", "-dF", "file-link"]), { exitCode: 0, stdout: "file-link\n", stderr: "" });
  const long = await list([option, "-l", "--time-style=+fixed", "link"]);
  assert.equal(long.exitCode, 0, long.stderr);
  assert.ok(long.stdout.includes("inner-link -> ../dir/keep\n"), long.stdout);
  assert.ok(long.stdout.includes(" fixed keep\n"), long.stdout);
});

test("ls retains implicit directory following and reports broken explicit dereferences", async () => {
  assert.deepEqual(await list(["link"]), { exitCode: 0, stdout: visible, stderr: "" });
  assert.deepEqual(await list(["-dF", "link", "file-link", "dangling"]), { exitCode: 0, stdout: "dangling@\nfile-link@\nlink@\n", stderr: "" });
  for (const args of [["-H"], ["-L"]]) {
    const result = await list([...args, "dangling"]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("dangling"), result.stderr);
  }
});

test("ls selection does not bypass directory admission or recursion limits", async () => {
  const limited = await list(["-I*", "dir"], { limits: { maxDirectoryEntries: 1 } });
  assert.notEqual(limited.exitCode, 0);
  assert.ok(limited.stderr.includes("EFBIG"), limited.stderr);
  const recursive = await list(["-HR", "link"], { limits: { maxRecursiveDirectoryDepth: 0 } });
  assert.notEqual(recursive.exitCode, 0);
  assert.ok(recursive.stderr.includes("depth limit"), recursive.stderr);
});
