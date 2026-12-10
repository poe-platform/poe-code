import { mkdirFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { CommandRegistry, FsError } from "../../src/contracts/index.js";

import { createStandardCommands, standardCommands } from "../../src/commands/index.js";
import { exprCommands } from "../../src/commands/expr/index.js";
import { agentCommands } from "../../src/plugins/index.js";
import { createReadOnlyFuseFileSystem } from "../../src/fs/readonly/index.js";
import { Shell } from "../../src/shell/index.js";
import { fixture, run } from "./helpers.js";

function wrapped(core: FuseFileSystem, overrides: Partial<FuseFileSystem>): FuseFileSystem {
  return new Proxy(core, { get(target, key) {
    const value: unknown = Reflect.get(Object.hasOwn(overrides, key) ? overrides : target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

const now = 1_700_000_000_000;

test("find access and change time predicates work through agentCommands", async context => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("touch a; find . -atime 0 -name a; find . -ctime 0 -name a; find . -ctime -1 -type f; touch -d 2001-01-01 old; find . -type f -anewer old | sort; find . -type f -cnewer old | sort");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "./a\n./a\n./a\n./a\n./a\n./old\n");
  for (const expression of ["-atime 0 -name a", "-ctime 0 -name a", "-ctime -1 -type f", "-type f -anewer old", "-type f -cnewer old"]) {
    const invocation = await shell.exec(`find . ${expression}`);
    assert.equal(invocation.exitCode, 0, invocation.stderr);
    assert.equal(invocation.stderr, "");
  }
});

test("find access predicates work after chmod in an agent shell", async context => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("touch a b; chmod +x a; find . -type f -executable; find . -type f -readable | sort");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "./a\n./a\n./b\n");
  const writable = await shell.exec("chmod a-w b; find . -type f -writable");
  assert.equal(writable.exitCode, 0);
  assert.equal(writable.stderr, "");
  assert.equal(writable.stdout, "./a\n");
});

test("find -newermt selects files touched after a date through agentCommands", async context => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("touch -d 2020-01-01 old; touch new; find . -type f -newermt '2020-06-01'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "./new\n");
  assert.equal((await statFusePath(fs, "/work/old")).mtimeNs, BigInt(Math.round((Date.UTC(2020, 0, 1)) * 1_000_000)));
});

for (const option of ["-iname", "-ipath"]) {
  for (const [pattern, names] of [
    ["[[:upper:]]*", ["README.md", "lower.txt", "Z", "a", "z"]],
    ["[[:lower:]]*", ["README.md", "lower.txt", "Z", "a", "z"]],
    ["[Z-a]*", ["Z", "[", "_", "a", "z"]],
    ["[![:upper:]]*", ["1.txt", "[", "_"]],
  ] as const) {
    test(`find ${option} preserves case-insensitive bracket pattern ${pattern}`, async () => {
      const fs = await fixture(Object.fromEntries(["README.md", "lower.txt", "Z", "[", "_", "a", "z", "1.txt"].map(name => [name, ""])));
      const result = await run("find", [".", "-type", "f", option, option === "-ipath" ? `./${pattern}` : pattern], { fs });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdout.trim().split("\n").sort(), names.map(name => `./${name}`).sort());
    });
  }
}

for (const [command, expected] of [
  [["echo", "+", "{}"], "+ ./a.txt\n"],
  [["expr", "1", "+", "1"], "2\n"],
  [["echo", "+", "-maxdepth", "0", "{}"], "+ -maxdepth 0 ./a.txt\n"],
  [["echo", "{}", "+literal", "+"], "./a.txt +literal +\n"],
] as const) {
  test(`find -exec keeps literal plus arguments: ${command.join(" ")}`, async () => {
    const fs = await fixture({ "a.txt": "" });
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands()).use(exprCommands());
    const result = await shell.exec(`find . -name a.txt -exec ${command.join(" ")} \\;`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

test("find batched -exec allows literal plus before its final placeholder", async () => {
  const fs = await fixture({ "a.txt": "", "b.txt": "" });
  const result = await run("find", [".", "-type", "f", "-exec", "echo", "+", "{}", "+"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "+ ./a.txt ./b.txt\n");
});

test("find -H follows argument links but keeps descendant links physical", async () => {
  const fs = await fixture({ "tree/file": "", "other/child": "" });
  await symlinkFusePath(fs, "tree", "/work/link");
  await symlinkFusePath(fs, "../other", "/work/tree/nested-link");
  await symlinkFusePath(fs, "file", "/work/tree/file-link");
  for (const [options, expected] of [
    [["-H"], "link/file\n"],
    [["-L", "-H"], "link/file\n"],
    [["-H", "-L"], "link/file\nlink/file-link\nlink/nested-link/child\n"],
    [["-H", "-P"], ""],
  ] as const) {
    const result = await run("find", [...options, "link", "-type", "f", "-print"], { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
});

test("find -H follows reference links and falls back for dangling argument links", async () => {
  const fs = await fixture({ candidate: "", reference: "" });
  await setattrFusePath(fs, "/work/reference", {atimeNs:BigInt(0)*1000000n,mtimeNs:BigInt(0)*1000000n});
  await symlinkFusePath(fs, "reference", "/work/reference-link");
  await symlinkFusePath(fs, "missing", "/work/dangling");
  const newer = await run("find", ["-H", "candidate", "-newer", "reference-link"], { fs });
  assert.equal(newer.exitCode, 0);
  assert.equal(newer.stdout, "candidate\n");
  const dangling = await run("find", ["-H", "dangling", "-type", "l"], { fs });
  assert.equal(dangling.exitCode, 0);
  assert.equal(dangling.stdout, "dangling\n");
  await symlinkFusePath(fs, "cycle", "/work/cycle");
  const cycle = await run("find", ["-H", "cycle"], { fs });
  assert.equal(cycle.exitCode, 1);
  assert.match(cycle.stderr, /ELOOP/u);
});

test("find -D tree emits a truthful virtual expression tree without changing stdout", async () => {
  const fs = await fixture({ "tree/file": "", "tree/skip": "" });
  const result = await run("find", ["-H", "-D", "tree", "tree", "(", "-name", "file", "-o", "-false", ")", "-print"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "tree/file\n");
  assert.match(result.stderr, /find: virtual expression tree \(evaluation order; no optimizer\)/u);
  assert.ok(result.stderr.includes('AND(OR(["-name","file"], ["-false"]), ["-print"])'));
  const implicit = await run("find", ["-D", "tree", "tree", "!", "-name", "skip"], { fs });
  assert.equal(implicit.exitCode, 0);
  assert.equal(implicit.stdout, "tree\ntree/file\n");
  assert.ok(implicit.stderr.includes('AND(NOT(["-name","skip"]), implicit -print)'));
});

test("find debug syntax fails before actions and option-like operands remain literal", async () => {
  const fs = await fixture({ "-D": "", keep: "" });
  for (const options of [["-D"], ["-D", "unknown"], ["-D", "stat"]]) {
    const result = await run("find", [...options, "keep", "-delete"], { fs });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(await statFusePath(fs, "/work/keep", {followFinal:false}));
  }
  const literal = await run("find", [".", "-name", "-D"], { fs });
  assert.equal(literal.exitCode, 0);
  assert.equal(literal.stdout, "./-D\n");
});

for (const [predicate, unit] of [["-mtime", 86_400_000], ["-mmin", 60_000]] as const) {
  const cases: readonly [string, readonly string[]][] = predicate === "-mtime" ? [
    ["0", ["zero", "below-one"]], ["1", ["one", "below-two"]],
    ["+1", []], ["-1", ["future", "zero", "below-one", "one"]],
    ["+0", ["below-two", "two"]], ["-0", ["future", "zero"]],
  ] : [
    ["0", ["future"]], ["1", ["zero", "below-one"]],
    ["+1", ["below-two", "two"]], ["-1", ["future", "zero", "below-one"]],
    ["+0", ["below-one", "one", "below-two", "two"]], ["-0", ["future"]],
  ];
  for (const [operand, expected] of cases) test(`find ${predicate} ${operand} uses exact elapsed-time boundaries`, async context => {
    context.mock.method(Date, "now", () => now);
    const ages = { future: -1, zero: 0, "below-one": unit - 1, one: unit, "below-two": unit * 2 - 1, two: unit * 2 };
    const fs = await fixture(Object.fromEntries(Object.keys(ages).map(name => [name, "data"])));
    for (const [name, age] of Object.entries(ages)) await setattrFusePath(fs, `/work/${name}`, {atimeNs:BigInt(now - age)*1000000n,mtimeNs:BigInt(now - age)*1000000n});
    const result = await run("find", [".", "-type", "f", predicate, operand], { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, [...expected].sort().map(name => `./${name}\n`).join(""));
  });

  for (const operand of [undefined, "", "x", "1.5", "--1", "++1", "1e2", "9007199254740991", "9007199254740992"]) {
    test(`find ${predicate} rejects ${JSON.stringify(operand)} before actions`, async () => {
      const fs = await fixture({ keep: "keep" });
      const args = ["keep", "-delete", predicate, ...(operand === undefined ? [] : [operand])];
      const result = await run("find", args, { fs });
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /requires an argument|invalid.*(time|number)/u);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/keep")), "keep");
    });
  }
}

test("find captures invocation time once rather than aging files during traversal", async context => {
  const fs = await fixture({ first: "", second: "" });
  for (const name of ["first", "second"]) await setattrFusePath(fs, `/work/${name}`, {atimeNs:BigInt(now - 59_999)*1000000n,mtimeNs:BigInt(now - 59_999)*1000000n});
  let clock = now;
  context.mock.method(Date, "now", () => clock);
  const core = fs;
  const view = wrapped(core, { async lookup(...args) { clock += 60_000; return core.lookup(...args); } });
  const result = await run("find", [".", "-type", "f", "-mmin", "1"], { fs: view });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "./first\n./second\n");
});

test("find -mtime signed boundaries retain GNU's strict older and one-second newer cutoff", async context => {
  context.mock.method(Date, "now", () => now);
  const fs = await fixture({ below: "", equal: "", above: "" });
  for (const [name, age] of [["below", 999], ["equal", 1000], ["above", 1001]] as const) {
    await setattrFusePath(fs, `/work/${name}`, {atimeNs:BigInt(now - age)*1000000n,mtimeNs:BigInt(now - age)*1000000n});
  }
  const result = await run("find", [".", "-type", "f", "-mtime", "-0"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "./below\n");
});

test("find -newer is strict and captures each reference before traversal", async () => {
  const fs = await fixture({ older: "", equal: "", newer: "", reference: "" });
  for (const [name, timestamp] of [["older", now - 1], ["equal", now], ["newer", now + 1], ["reference", now]] as const) {
    await setattrFusePath(fs, `/work/${name}`, {atimeNs:BigInt(timestamp)*1000000n,mtimeNs:BigInt(timestamp)*1000000n});
  }
  const core = fs;
  let referenceReads = 0;
  const view = wrapped(core, { async lookup(...args) {
    if (new TextDecoder().decode(args[1]) === "reference") referenceReads++;
    return core.lookup(...args);
  } });
  const result = await run("find", ["older", "equal", "newer", "-newer", "reference", "-newer", "reference"], { fs: view });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "newer\n");
  assert.equal(result.stderr, "");
  assert.equal(referenceReads, 1);
});

for (const expression of [["-delete", "-newer", "missing"], ["-false", "-a", "-newer", "missing"], ["-print", "-newer", "missing"]]) {
  test(`find reference failure precedes traversal: ${expression.join(" ")}`, async () => {
    const fs = await fixture({ keep: "keep" });
    const result = await run("find", ["keep", ...expression], { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /ENOENT.*missing/u);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/keep")), "keep");
  });
}

test("find -newer requires an operand and preserves option-looking reference names", async () => {
  const fs = await fixture({ keep: "", "-depth": "" });
  await setattrFusePath(fs, "/work/-depth", {atimeNs:BigInt(0)*1000000n,mtimeNs:BigInt(0)*1000000n});
  assert.equal((await run("find", ["keep", "-newer"], { fs })).exitCode, 2);
  const result = await run("find", ["keep", "-newer", "-depth"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "keep\n");
});

for (const follow of ["-P", "-L"]) test(`find ${follow} applies symlink policy to time and reference metadata`, async context => {
  context.mock.method(Date, "now", () => now);
  const fs = await fixture({ candidate: "", reference: "" });
  await setattrFusePath(fs, "/work/candidate", {atimeNs:BigInt(now - 60_000)*1000000n,mtimeNs:BigInt(now - 60_000)*1000000n});
  await setattrFusePath(fs, "/work/reference", {atimeNs:BigInt(now - 120_000)*1000000n,mtimeNs:BigInt(now - 120_000)*1000000n});
  await symlinkFusePath(fs, "reference", "/work/reference-link");
  await symlinkFusePath(fs, "candidate", "/work/candidate-link");
  const newer = await run("find", [follow, "candidate", "-newer", "reference-link"], { fs });
  assert.equal(newer.exitCode, 0);
  assert.equal(newer.stdout, follow === "-L" ? "candidate\n" : "");
  const age = await run("find", [follow, "candidate-link", "-mmin", "2"], { fs });
  assert.equal(age.exitCode, 0);
  assert.equal(age.stdout, follow === "-L" ? "candidate-link\n" : "");
});

test("find -delete removes files then empty directories without implicit print", async () => {
  const fs = await fixture({ "tree/nested/file": "data" });
  const calls: string[] = [];
  const core = fs;
  const view = wrapped(core, {
    async unlink(...args) { calls.push(`unlink:${new TextDecoder().decode(args[1])}`); return core.unlink!(...args); },
    async rmdir(...args) { calls.push(`rmdir:${new TextDecoder().decode(args[1])}`); return core.rmdir!(...args); },
  });
  const result = await run("find", ["tree", "-delete"], { fs: view });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(calls, ["unlink:file", "rmdir:nested", "rmdir:tree"]);
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

test("find -delete composes with AND, OR, negation, explicit print and short circuiting", async () => {
  for (const [expression, output, removed] of [
    [["-false", "-a", "-delete"], "", false],
    [["-true", "-o", "-delete"], "", false],
    [["-delete", "-a", "-print"], "file\n", true],
    [["!", "-delete", "-o", "-print"], "file\n", true],
    [["(", "-false", "-o", "-delete", ")", "-print0"], "file\0", true],
  ] as const) {
    const fs = await fixture({ file: "data" });
    const result = await run("find", ["file", ...expression], { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, output);
    assert.equal(result.stderr, "");
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), removed ? [] : ["file"]);
  }
});

test("find -delete failure is false for OR and leaves nonempty directories intact", async () => {
  const fs = await fixture({ "tree/child": "keep" });
  const result = await run("find", ["tree", "-maxdepth", "0", "-delete", "-o", "-print"], { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "tree\n");
  assert.match(result.stderr, /ENOTEMPTY/u);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/tree/child")), "keep");
});

test("find -delete preserves a child arriving after directory enumeration", async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/work/tree");
  const core = fs;
  const view = wrapped(core, { async rmdir(...args) {
    await writeFuseFile(fs, "/work/tree/arrived", new TextEncoder().encode("keep"));
    return core.rmdir!(...args);
  } });
  const result = await run("find", ["tree", "-delete"], { fs: view });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTEMPTY/u);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/tree/arrived")), "keep");
});

for (const explicitDepth of [false, true]) test(`find prune/delete requires explicit depth: ${explicitDepth}`, async () => {
  const fs = await fixture({ "tree/skip/child": "data" });
  const args = ["tree", ...(explicitDepth ? ["-depth"] : []), "-name", "skip", "-prune", "-o", "-delete", "-print"];
  const result = await run("find", args, { fs });
  assert.equal(result.exitCode, 1);
  if (explicitDepth) {
    assert.equal(result.stdout, "tree/skip/child\n");
    assert.match(result.stderr, /ENOTEMPTY/u);
    assert.deepEqual(await readFuseDirectory(fs, "/work/tree/skip"), []);
  } else {
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /-prune.*-depth|-depth.*-prune/u);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/tree/skip/child")), "data");
  }
});

test("find -delete honors mindepth and does not try to remove the default dot root", async () => {
  for (const args of [["-delete"], [".", "-mindepth", "1", "-delete"]]) {
    const fs = await fixture({ "tree/file": "data" });
    const result = await run("find", args, { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
  }
});

for (const follow of ["-P", "-L"]) test(`find ${follow} deletion traverses only when requested and unlinks the link`, async () => {
  const fs = await fixture({ "target/file": "keep" });
  await symlinkFusePath(fs, "target", "/work/link");
  const result = await run("find", [follow, "link", "-delete", "-print"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, follow === "-L" ? "link/file\nlink\n" : "link\n");
  assert.equal((await statFusePath(fs, "/work/target")).type, "directory");
  assert.deepEqual((await readFuseDirectory(fs, "/work/target")).map(entry => Buffer.from(entry.name).toString()), follow === "-L" ? [] : ["file"]);
  await assert.rejects(statFusePath(fs, "/work/link", {followFinal:false}), { code: "ENOENT" });
});

test("find -L -delete removes dangling links but refuses traversal cycles", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "missing", "/work/dangling");
  assert.equal((await run("find", ["-L", "dangling", "-delete"], { fs })).exitCode, 0);
  await symlinkFusePath(fs, ".", "/work/cycle");
  const result = await run("find", ["-L", "cycle", "-delete"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ELOOP/u);
});

test("find -delete respects readonly backends and returns false to OR", async () => {
  const memory = await fixture({ keep: "keep" });
  const result = await run("find", ["keep", "-delete", "-o", "-print"], { fs: createReadOnlyFuseFileSystem(memory) });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "keep\n");
  assert.match(result.stderr, /EROFS/u);
  assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/work/keep")), "keep");
});

for (const operation of ["unlink", "rmdir"] as const) {
  test(`find -delete refuses unavailable native ${operation}`, async () => {
    const memory = await fixture({ file: "keep" });
    await mkdirFusePath(memory, "/work/empty");
    let mutations = 0;
    const core = memory;
    const fs = new Proxy(core, { get(target, property) {
      if (property === operation) return undefined;
      if (property === "unlink" || property === "rmdir") return async () => { mutations++; };
      const member: unknown = Reflect.get(target, property);
      return typeof member === "function" ? member.bind(target) : member;
    } });
    const operand = operation === "unlink" ? "file" : "empty";
    const result = await run("find", [operand, "-delete"], { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/u);
    assert.equal(mutations, 0);
    assert.ok(await statFusePath(memory, `/work/${operand}`, {followFinal:false}));
  });
}

for (const reason of [false, 0, "", null]) {
  for (const operation of ["unlink", "rmdir", "lookup"] as const) {
    test(`find preserves falsey cancellation ${JSON.stringify(reason)} from ${operation}`, async () => {
      const fs = await fixture({ first: "data", second: "keep" });
      await mkdirFusePath(fs, "/work/empty");
      const core = fs;
      const controller = new AbortController();
      const cancel = () => { controller.abort(reason); throw reason; };
      const view = wrapped(core, operation === "unlink" ? { async unlink(...args) { await core.unlink!(...args); cancel(); } }
        : operation === "rmdir" ? { async rmdir() { cancel(); } } : { async lookup() { return cancel(); } });
      const args = operation === "lookup" ? ["first", "-newer", "second"] : [operation === "rmdir" ? "empty" : "first", "second", "-delete"];
      await assert.rejects(run("find", args, { fs: view, signal: controller.signal }), error => error === reason);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/second")), "keep");
      if (operation === "unlink") await assert.rejects(readFuseFile(fs, "/work/first"), { code: "ENOENT" });
    });
  }
}


test("find -delete preserves the existing directory-entry cap", async context => {
  const fs = await fixture({ "tree/first": "keep", "tree/second": "keep" });
  const commands = new CommandRegistry(createStandardCommands({ maxDirectoryEntries: 1 }));
  const shell = new Shell({ fs: fs, commands, cwd: "/work" });
  context.after(() => shell.dispose());
  const result = await shell.exec("find tree -delete");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EFBIG/u);
  assert.deepEqual((await readFuseDirectory(fs, "/work/tree")).map(entry => Buffer.from(entry.name).toString()), ["first", "second"]);
});

test("find treats -delete and -depth inside predicate/exec operands as literal values", async () => {
  const fs = await fixture({ "-depth": "keep", file: "keep" });
  const named = await run("find", [".", "-name", "-depth"], { fs });
  assert.equal(named.exitCode, 0);
  assert.equal(named.stdout, "./-depth\n");
  const result = await run("find", ["file", "-exec", "printf", "%s", "-delete", ";"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "-delete");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file")), "keep");
});

test("find -delete implies postorder even when the action is short-circuited", async () => {
  const fs = await fixture({ "tree/file": "keep" });
  const result = await run("find", ["tree", "-print", "-false", "-a", "-delete"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "tree/file\ntree\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/tree/file")), "keep");
});

test("find time predicates compose with destructive actions without implicit output", async context => {
  context.mock.method(Date, "now", () => now);
  const fs = await fixture({ old: "remove", recent: "keep", reference: "keep" });
  await setattrFusePath(fs, "/work/old", {atimeNs:BigInt(0)*1000000n,mtimeNs:BigInt(0)*1000000n});
  await setattrFusePath(fs, "/work/reference", {atimeNs:BigInt(now - 1)*1000000n,mtimeNs:BigInt(now - 1)*1000000n});
  const old = await run("find", [".", "-type", "f", "-mtime", "+1", "-delete"], { fs });
  assert.equal(old.exitCode, 0);
  assert.equal(old.stdout, "");
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["recent", "reference"]);
  const newer = await run("find", [".", "-type", "f", "-newer", "reference", "-delete"], { fs });
  assert.equal(newer.exitCode, 0);
  assert.equal(newer.stdout, "");
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["reference"]);
});

test("find keeps the captured reference timestamp even when an action deletes the reference", async () => {
  const fs = await fixture({ reference: "", newer: "" });
  await setattrFusePath(fs, "/work/reference", {atimeNs:BigInt(0)*1000000n,mtimeNs:BigInt(0)*1000000n});
  const result = await run("find", ["reference", "newer", "-delete", "-newer", "reference", "-print"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "newer\n");
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

test("find -L -newer falls back for dangling reference links but preserves permission failures", async context => {
  context.mock.method(Date, "now", () => now);
  const fs = await fixture({ candidate: "keep" });
  await setattrFusePath(fs, "/work/candidate", {atimeNs:BigInt(now + 1)*1000000n,mtimeNs:BigInt(now + 1)*1000000n});
  await symlinkFusePath(fs, "missing", "/work/reference");
  const result = await run("find", ["-L", "candidate", "-newer", "reference"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "candidate\n");
  const view = wrapped(fs, { async lookup() { throw new FsError("EACCES"); } });
  const denied = await run("find", ["-L", "candidate", "-delete", "-newer", "reference"], { fs: view });
  assert.equal(denied.exitCode, 1);
  assert.equal(denied.stdout, "");
  assert.match(denied.stderr, /EACCES/u);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/candidate")), "keep");
});

test("find output limits stop later deletions without rolling back completed ones", async context => {
  const fs = await fixture({ first: "remove", second: "keep" });
  const shell = new Shell({ fs: fs, commands: new CommandRegistry(createStandardCommands()), cwd: "/work", limits: { maxOutputBytes: 1 } });
  context.after(() => shell.dispose());
  await assert.rejects(shell.exec("find . -mindepth 1 -delete -print"), { limit: "maxOutputBytes" });
  await assert.rejects(statFusePath(fs, "/work/first", {followFinal:false}), { code: "ENOENT" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/second")), "keep");
});

test("find retains unsupported time/ownership/traversal syntax without deleting files", async () => {
  const fs = await fixture({ keep: "keep" });
  for (const expression of [["-daystart"], ["-user", "root"], ["-xdev"]]) {
    const result = await run("find", ["keep", "-delete", ...expression], { fs });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /unsupported expression/u);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/keep")), "keep");
  }
});
