import { linkFusePath, mkdirFusePath, readFuseDirectory, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, createReadOnlyFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource } from "safe-bash-contracts";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createFindCommand } from "./index.js";

for (const predicate of ["-regex", "-iregex"]) test(`find -regextype posix-extended supports ${predicate} alternation`, async () => {
  const fs = await fixture({ "a/b/g.txt": "", "a/b/gXtxt": "" });
  const pattern = predicate === "-iregex" ? ".*/(B|G\\.TXT)" : ".*/(b|g\\.txt)";
  const args = [".", "-regextype", "posix-extended", predicate, pattern];
  const result = await run("find", args, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "./a/b\n./a/b/g.txt\n");

});

for (const operand of [[], ["unknown"]]) test(`find validates -regextype ${operand.join(" ")} before actions`, async () => {
  const fs = await fixture({ keep: "" });
  const args = ["keep", "-delete", "-regextype", ...operand];
  const result = await run("find", args, { fs });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /-regextype/);
  assert.ok(await statFusePath(fs, "/work/keep", { followFinal: false }));
});

async function fixture(files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const [path, contents] of Object.entries(files)) {
    const absolute = `/work/${path}`;
    await mkdirFusePath(fs, absolute.slice(0, absolute.lastIndexOf("/")), { recursive: true });
    await writeFuseFile(fs, absolute, new TextEncoder().encode(contents));
  }
  return fs;
}

async function run(command: string, args: readonly string[], options: { fs?: FuseFileSystem } = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command, args, cwd: "/work", env: {}, fs: (options.fs ?? await fixture()),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const predicate of ["-name", "-iname"]) test(`find ${predicate} treats all-slash roots as /`, async () => {
  const result = await run("find", ["///", "-maxdepth", "0", predicate, "/"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "///\n");
});

for (const [size, expected] of [["0G", "empty\n"], ["1G", "odd\neven\n"], ["1w", "even\n"], ["+1w", "odd\n"], ["-1w", "empty\n"]] as const) {
  test(`find -size ${size} rounds sizes in the requested unit`, async () => {
    const fs = await fixture({ empty: "", odd: "abc", even: "ab" });
    const result = await run("find", ["empty", "odd", "even", "-size", size], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  });
}

for (const root of ["./", ".///", "././"]) test(`find ${root} -delete preserves the current directory`, async () => {
  const fs = await fixture({ "sub/file": "" });
  const result = await run("find", [root, "-delete"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

for (const [args, expected] of [
  [["--", "dir", "-name", "file.txt"], "dir/sub/file.txt\n"],
  [["-L", "--", "dir", "-name", "sub"], "dir/sub\n"],
  [["dir", "-maxdepth", "1", "-a", "-name", "sub"], "dir/sub\n"],
  [["dir", "-name", "sub", "-a", "-depth"], "dir/sub\n"],
  [["dir", "(", "-maxdepth", "0", ")"], "dir\n"],
  [["dir", "!", "-mindepth", "1"], ""],
  [["dir", "-false", "-o", "-maxdepth", "0"], "dir\n"],
  [["dir", "-false", "-a", "-maxdepth", "0", "-o", "-true"], "dir\n"],
  [["dir//", "-name", "sub"], "dir//sub\n"],
  [["dir////", "-wholename", "dir/sub"], ""],
  [["dir////", "-wholename", "dir////sub"], "dir////sub\n"],
  [["dir", "-iwholename", "DIR/SUB"], "dir/sub\n"],
  [["dir", "-type", "f,d"], "dir\ndir/sub\ndir/sub/file.txt\n"],
  [["dir", "-type", "b,p,s"], ""],
  [["dir", "-name", "-depth", "-o", "-name", "sub"], "dir/sub\n"],
] as const) test(`find preserves expression semantics: ${args.join(" ")}`, async () => {
  const fs = await fixture({ "dir/sub/file.txt": "" });
  const result = await run("find", args, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected);
});

for (const [predicate, operand, expected] of [
  ["-perm", "640", "file\n"], ["-perm", "u=rw,g=r", "file\n"],
  ["-perm", "-600", "file\n"], ["-perm", "/111", ""],
  ["-perm", "/400", "file\n"], ["-perm", "/000", "file\n"],
  ["-perm", "600", ""], ["-links", "2", "file\n"],
  ["-links", "+1", "file\n"], ["-links", "-3", "file\n"],
  ["-links", "1", ""],
] as const) test(`find ${predicate} ${operand} matches metadata`, async () => {
  const fs = await fixture({ file: "" });
  await setattrFusePath(fs, "/work/file", { mode: 0o640 });
  await linkFusePath(fs, "/work/file", "/work/alias");
  const result = await run("find", ["file", predicate, operand], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
});

for (const args of [["-maxdepth", "-1"], ["-mindepth"], ["-perm", "888"], ["-links", "1.5"], ["-type", "f,"], ["-type", "ff"]]) {
  test(`find validates before actions: ${args.join(" ")}`, async () => {
    const fs = await fixture({ keep: "" });
    const result = await run("find", ["keep", "-delete", ...args], { fs });
    assert.equal(result.exitCode, 2);
    assert.ok(await statFusePath(fs, "/work/keep", { followFinal: false }));
  });
}

for (const [predicate, mode] of [["-readable", 0o400], ["-writable", 0o200], ["-executable", 0o100]] as const) {
  test(`find ${predicate} tests access without consuming the next expression`, async () => {
    const fs = await fixture({ allowed: "", denied: "" });
    await setattrFusePath(fs, "/work/allowed", { mode: mode });
    await setattrFusePath(fs, "/work/denied", { mode: 0 });
    const result = await run("find", [".", "-type", "f", predicate, "-print"], { fs });
    assert.deepEqual(result, { exitCode: 0, stdout: "./allowed\n", stderr: "" });
    const negated = await run("find", [".", "-type", "f", "!", predicate], { fs });
    assert.deepEqual(negated, { exitCode: 0, stdout: "./denied\n", stderr: "" });
  });

  test(`find ${predicate} follows targets even with -P and rejects dangling links`, async () => {
    const fs = await fixture({ allowed: "", denied: "" });
    await setattrFusePath(fs, "/work/allowed", { mode: mode });
    await setattrFusePath(fs, "/work/denied", { mode: 0 });
    for (const target of ["allowed", "denied", "missing"]) await symlinkFusePath(fs, target, `/work/${target}-link`);
    const result = await run("find", ["-P", ".", "-type", "l", predicate], { fs });
    assert.deepEqual(result, { exitCode: 0, stdout: "./allowed-link\n", stderr: "" });
  });

  test(`find ${predicate} short circuits and defers synchronous evaluation to filesystem access`, async context => {
    const fs = await fixture({ file: "" });
    const access = context.mock.method(fs, "access", async () => { assert.fail("short-circuited access"); });
    const result = await run("find", ["file", "-true", "-o", predicate], { fs });
    assert.deepEqual(result, { exitCode: 0, stdout: "file\n", stderr: "" });
    assert.equal(access.mock.callCount(), 0);
  });
}

test("find -writable respects read-only filesystem policy", async () => {
  const fs = createReadOnlyFuseFileSystem(await fixture({ file: "" }));
  const result = await run("find", ["file", "-writable", "-o", "-readable"], { fs });
  assert.deepEqual(result, { exitCode: 0, stdout: "file\n", stderr: "" });
  assert.deepEqual(await run("find", ["file", "-writable"], { fs }), { exitCode: 0, stdout: "", stderr: "" });
});

test("find access predicates report filesystem failures other than denied access", async context => {
  const fs = await fixture({ file: "" });
  context.mock.method(fs, "access", async () => { throw new FsError("EIO", { path: "/work/file" }); });
  const result = await run("find", ["file", "-readable"], { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.notEqual(result.stderr, "");
});

for (const [type, mode] of [["b", 0o060000], ["p", 0o010000], ["s", 0o140000], ["f", 0o100000]] as const) {
  for (const observed of ["roots", "scan", "listing"]) {
    test(`find keeps ${type} selection and formatting consistent for ${observed}`, async context => {
      const fs = await fixture({ special: "" });
      context.after(() => fs.destroy());
      const lookup = fs.lookup.bind(fs);
      const mockedLookup = context.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
        const entry = await lookup(...args);
        return new TextDecoder().decode(args[1]) === "special" ? { ...entry, attr: { ...entry.attr, type: type === "p" ? "fifo" : type === "s" ? "socket" : "file", mode: mode | 0o640 } } : entry;
      });
      const stat = await statFusePath(fs, "/work/special", { followFinal: false });
      const scan = context.mock.fn(async () => [{ path: new TextEncoder().encode("special"), type: stat.type, attr: stat }]);
      if (observed === "scan") fs.scanTree = scan;
      mockedLookup.mock.resetCalls();
      const forget = context.mock.method(fs, "forget");
      const read = context.mock.method(fs, "read", async () => { assert.fail("type checks must not read contents"); });
      const roots = observed === "roots" ? ["special"] : ["/work", "-mindepth", "1", ...(observed === "listing" ? ["-perm", "640"] : [])];
      for (const requested of new Set([type, "f", "b", "b,f", "f,b"])) {
        const result = await run("find", [...roots, "-type", requested, "-printf", "%y:%Y"], { fs });
        assert.deepEqual(result, { exitCode: 0, stdout: requested.split(",").includes(type) ? `${type}:${type}` : "", stderr: "" }, requested);
      }
      assert.deepEqual(await run("find", [...roots, "-printf", "%y:%Y"], { fs }), {
        exitCode: 0, stdout: `${type}:${type}`, stderr: "",
      });
      if (observed === "scan") {
        assert.ok(scan.mock.callCount() > 0);
        assert.ok(mockedLookup.mock.calls.every(call => new TextDecoder().decode(call.arguments[1]) !== "special"), "reuse admitted metadata");
      }
      assert.equal(forget.mock.callCount(), mockedLookup.mock.callCount());
      assert.equal(read.mock.callCount(), 0);
    });
  }
}

test("find -links reports unavailable metadata instead of guessing", async context => {
  const fs = await fixture({ file: "" });
  const core = fs, lookup = core.lookup.bind(core);
  context.mock.method(core, "lookup", async (...args: Parameters<typeof core.lookup>) => {
    const entry = await lookup(...args);
    const { nlink: ignoredNlink, ...attr } = entry.attr;
    return { ...entry, attr };
  });
  const result = await run("find", ["file", "-links", "1"], { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("link count unavailable"));
});

test("find supports -regex, -iregex, and -quit", async () => {
  const fs = await fixture({ foo: "hi", bar: "lo" });
  const r1 = await run("find", ["/work", "-regex", ".*foo"], { fs });
  assert.equal(r1.exitCode, 0);
  assert.equal(r1.stdout, "/work/foo\n");

  const r2 = await run("find", ["/work", "-iregex", ".*FOO"], { fs });
  assert.equal(r2.exitCode, 0);
  assert.equal(r2.stdout, "/work/foo\n");

  const r3 = await run("find", ["/work/foo", "/work/bar", "-print", "-quit"], { fs });
  assert.equal(r3.exitCode, 0);
  assert.equal(r3.stdout, "/work/foo\n");
});

test("find supports comma operator and -perm X on directories", async () => {
  const fs = await fixture({ foo: "hi" });
  const r1 = await run("find", ["/work/foo", "-name", "foo", ",", "-name", "foo"], { fs });
  assert.equal(r1.exitCode, 0);
  assert.equal(r1.stdout, "/work/foo\n");

  const r2 = await run("find", ["/work", "-maxdepth", "0", "-perm", "/a+X"], { fs });
  assert.equal(r2.exitCode, 0);
  assert.equal(r2.stdout, "/work\n");
});
