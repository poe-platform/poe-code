import { createMountFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, resolveFusePath, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";

import { FsError } from "../../src/contracts/index.js";
import { evaluateCommandSupport } from "../../src/contracts/command-requirements.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { copyCheckedSource } from "../../src/commands/copy-source.js";
import { fixture, run } from "./helpers.js";
import * as browser from "../../src/index.js";
import * as root from "../../src/index.js";

function view(native: FuseFileSystem, overrides: { [Key in keyof FuseFileSystem]?: FuseFileSystem[Key] | undefined }): FuseFileSystem {
  return new Proxy(native, { get(target, key) {
    const owner = Object.hasOwn(overrides, key) ? overrides : target;
    const member: unknown = Reflect.get(owner, key);
    return typeof member === "function" ? member.bind(owner) : member;
  } });
}

for (const existing of [false, true]) test(`cross-device move uses guarded native publication, existing=${existing}`, async () => {
  const backing = await fixture({ source: "payload", ...existing ? { target: "previous" } : {} });
  const fs = view(backing, { async rename() { throw new FsError("EXDEV"); } });
  const definition = filesystemCommands().find(command => command.name === "mv")!;
  assert.equal(evaluateCommandSupport(definition, fs).status, "partial");
  const result = await run("mv", ["source", "target"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/target")).toString(), "payload");
  assert.equal(result.stderr, "");
  await assert.rejects(statFusePath(backing, "/work/source"), { code: "ENOENT" });
});

test("cross-device move admits source removal and destination publication before content effects", async () => {
  for (const denied of ["unlink", "publish"] as const) for (const existing of [false, true]) {
    const backing = await fixture({ source: "payload", ...existing ? { target: "previous" } : {} }), native = backing;
    let reads = 0, writes = 0;
    const fs = view(native, {
      async rename() { throw new FsError("EXDEV"); }, [denied]: undefined,
      async read(...args) { reads++; return native.read(...args); },
      async write(...args) { writes++; return native.write!(...args); },
    });
    const result = await run("mv", ["source", "target"], { fs });
    assert.equal(result.exitCode, 1, denied);
    assert.match(result.stderr, /ENOTSUP/u);
    assert.equal(reads, 0); assert.equal(writes, 0);
    if (existing) assert.equal(Buffer.from(await readFuseFile(backing, "/work/target")).toString(), "previous");
    else await assert.rejects(statFusePath(backing, "/work/target"), { code: "ENOENT" });
    assert.equal(Buffer.from(await readFuseFile(backing, "/work/source")).toString(), "payload");
  }
});

test("cross-mount transfers use native handles and guarded publication", async () => {
  for (const command of ["cp", "mv"]) for (const missing of [false, true]) {
    const source = await fixture({ source: "payload" }), target = await fixture(missing ? {} : { target: "previous" });
    const fs = createMountFuseFileSystem([
      { path: "/", core: (await fixture()), readOnly: false },
      { path: "/source", core: source, readOnly: false },
      { path: "/target", core: target, readOnly: false },
    ]);
    try {
      const result = await run(command, ["/source/work/source", "/target/work/target"], { fs });
      assert.equal(result.exitCode, 0, `${command} missing=${missing}: ${result.stderr}`);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(target, "/work/target")).toString(), "payload");
      if (command === "mv") await assert.rejects(statFusePath(source, "/work/source"), { code: "ENOENT" });
      else assert.equal(Buffer.from(await readFuseFile(source, "/work/source")).toString(), "payload");
      assert.deepEqual((await readFuseDirectory(target, "/work")).map(entry => Buffer.from(entry.name).toString()), ["target"]);
    } finally { await fs.destroy(); }
  }
});

test("direct and command copies use bounded exclusive native creation", async () => {
  const backing = await fixture({ source: "payload" }), native = backing;
  const flags: string[] = [], bounds: number[] = [];
  const fs = view(native, {
    async create(...args) { flags.push(args[2].flag); return native.create!(...args); },
    async read(...args) { bounds.push(args[3]); return native.read(...args); },
  });
  const expected = await resolveFusePath(fs, "/work/source");
  try {
    const { context } = await run("true", [], { fs });
    await copyCheckedSource(context, "/work/source", "/work/proof", expected, true);
  } finally { await expected.forget(); }
  const result = await run("cp", ["--remove-destination", "source", "new"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(flags, ["wx", "wx"]);
  assert.ok(bounds.length > 0 && bounds.every(size => size > 0 && size <= 65536));
  for (const path of ["source", "proof", "new"]) assert.equal(Buffer.from(await readFuseFile(backing, `/work/${path}`)).toString(), "payload");
});

for (const permissions of [true, false, undefined]) test(`copy creation modes follow declared destination permissions=${permissions}`, async () => {
  const backing = await fixture({ source: "payload" }), native = backing;
  await setattrFusePath(backing, "/work/source", {mode:0o600});
  const modes: (number | undefined)[] = [];
  const fs = view(native, {
    async lookup(...args) {
      const entry = await native.lookup(...args);
      const { permissions: ignored, ...attr } = entry.attr;
      void ignored;
      return { ...entry, attr: { ...attr, ...(permissions === undefined ? {} : { permissions }) } };
    },
    async getattr(...args) {
      const { permissions: ignored, ...attr } = await native.getattr(...args);
      void ignored;
      return { ...attr, ...(permissions === undefined ? {} : { permissions }) };
    },
    async create(...args) { modes.push(args[2].mode); return native.create!(...args); },
  });
  const result = await run("cp", ["source", "new"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(modes, [permissions === true ? 0o600 : undefined]);
  assert.equal((await statFusePath(backing, "/work/new")).mode! & 0o7777, permissions === true ? 0o600 : 0o666);
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/source")).toString(), "payload");
});

test("capability evaluation and admission are shared public browser and root APIs", () => {
  assert.equal("evaluateCommandSupport" in browser, true);
  assert.equal("assertCommandRequirements" in browser, true);
  assert.equal(Reflect.get(browser, "evaluateCommandSupport"), evaluateCommandSupport);
  assert.equal(Reflect.get(root, "evaluateCommandSupport"), evaluateCommandSupport);
  assert.equal(Reflect.get(root, "assertCommandRequirements"), Reflect.get(browser, "assertCommandRequirements"));
});

test("command help distinguishes missing operations from dynamic inode support", () => {
  const fs = createMemoryFuseFileSystem();
  const command = filesystemCommands().find(command => command.name === "touch")!;
  const support = evaluateCommandSupport(command, view(fs, { setattr: undefined }));
  assert.equal(support.status, "partial");
  assert.equal(support.modes.find(mode => mode.id === "create")?.status, "unknown");
  assert.equal(support.modes.find(mode => mode.id === "existing")?.status, "unsupported");
  assert.equal(evaluateCommandSupport(filesystemCommands().find(command => command.name === "mkdir")!, view(fs, { mkdir: undefined })).status, "unsupported");
  assert.equal(evaluateCommandSupport({ name: "custom", execute: () => ({ exitCode: 0 }) }, fs).status, "partial");
  assert.deepEqual(evaluateCommandSupport({ filesystemRequirements: [] }, fs), { status: "supported", declared: true, modes: [] });
});

test("default pure and optional-file commands retain honest capability help", () => {
  const commands = new Map(browser.createAgentCommands().map(command => [command.name, command]));
  for (const name of ["true", "false", "echo", "pwd", "basename", "dirname", "printf", "mkdir", "touch", "cp", "mv", "rm", "rmdir", "ln", "readlink", "realpath", "ls", "cat", "head", "tail", "wc", "tee", "tr", "sort", "uniq", "cut", "test", "["]) {
    const command = commands.get(name)!;
    assert.equal(evaluateCommandSupport(command, createMemoryFuseFileSystem()).declared, true, command.name);
    if (["echo", "printf", "true", "false", "basename", "dirname", "tr"].includes(command.name)) {
      assert.equal(evaluateCommandSupport(command, createMemoryFuseFileSystem()).status, "supported", command.name);
    }
    if (["cat", "cut", "sort", "uniq", "head", "tail", "wc"].includes(command.name)) {
      const fs = new Proxy(createMemoryFuseFileSystem(), { get(target, key) { return key === "read" || key === "write" ? undefined : Reflect.get(target, key); } });
      const support = evaluateCommandSupport(command, fs);
      assert.equal(support.status, "partial", command.name);
      assert.equal(support.modes.find(mode => mode.id === "stdin")?.status, "supported", command.name);
      assert.equal(support.modes.find(mode => mode.id === "file")?.status, "unsupported", command.name);
    }
  }
});

test("text file input and output modes fail before reading stdin or truncating output", async () => {
  const backing = await fixture({ input: "b\na\n", output: "keep" }), native = backing;
  const fs = new Proxy(native, { get(target, key) { return key === "read" || key === "write" ? undefined : Reflect.get(target, key); } });
  for (const [command, args, exitCode] of [["cut", ["-b1", "input"], 1], ["sort", ["input"], 2], ["uniq", ["input", "output"], 1]] as const) {
    const result = await run(command, args, { fs });
    assert.equal(result.exitCode, exitCode, command);
    assert.equal(result.stdout, "", command);
    assert.match(result.stderr, /ENOTSUP/u, command);
  }
  let pulls = 0;
  const stdin = { async *[Symbol.asyncIterator]() { pulls++; yield new TextEncoder().encode("b\na\n"); } };
  for (const [command, args, exitCode] of [["sort", ["-o", "output"], 2], ["uniq", ["-", "output"], 1]] as const) {
    const result = await run(command, args, { fs, stdin });
    assert.equal(result.exitCode, exitCode, command);
    assert.match(result.stderr, /ENOTSUP/u, command);
    assert.equal(pulls, 0, command);
    assert.equal(Buffer.from(await readFuseFile(backing, "/work/output")).toString(), "keep", command);
  }
  assert.equal((await run("cut", ["-b1"], { fs, stdin: "abc\n" })).stdout, "a\n");
});

test("pwd and predicates admit inode operations without blocking pure expressions", async () => {
  const backing = await fixture({ file: "x" });
  const fs = view(backing, {
    async lookup() { throw new FsError("ENOTSUP"); },
    async access() { throw new FsError("ENOTSUP"); },
  });
  assert.equal((await run("pwd", [], { fs })).exitCode, 0);
  assert.equal((await run("pwd", ["-P"], { fs })).exitCode, 1);
  assert.equal((await run("test", ["1", "-eq", "1"], { fs })).exitCode, 0);
  assert.equal((await run("test", ["-e", "file"], { fs })).exitCode, 1);
  assert.match((await run("test", ["-r", "file"], { fs })).stderr, /ENOTSUP/u);
});

test("predicate lookup preserves ordinary missing-path results", async () => {
  for (const flag of ["-e", "-r"]) {
    const result = await run("test", [flag, "missing/file"], { fs: (await fixture()) });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "");
  }
});

test("every portable filesystem-family command exposes requirements, including inspection", () => {
  const expected = ["cp", "ln", "ls", "mkdir", "mv", "readlink", "realpath", "rm", "rmdir", "touch"];
  assert.deepEqual(filesystemCommands().map(command => command.name).sort(), expected);
  for (const command of filesystemCommands()) assert.equal(evaluateCommandSupport(command, createMemoryFuseFileSystem()).declared, true, command.name);
});

test("inspection commands honor unsupported directory and path operations", async () => {
  const backing = await fixture({ source: "keep" });
  const noListing = view(backing, { async opendir() { throw new FsError("ENOTSUP"); } });
  assert.equal((await run("ls", ["."], { fs: noListing })).exitCode, 1);
  assert.equal((await run("ls", ["-d", "source"], { fs: noListing })).exitCode, 0);
  assert.equal((await run("realpath", ["source"], { fs: view(backing, { async lookup() { throw new FsError("ENOTSUP"); } }) })).exitCode, 1);
});

test("path-specific inspection refusal rejects later operands before earlier mutations", async () => {
  const backing = await fixture({ existing: "keep" }), native = backing;
  const fs = view(native, { async lookup(...args) {
    if (Buffer.from(args[1]).toString() === "existing") throw new FsError("ENOTSUP");
    return native.lookup(...args);
  } });
  assert.equal((await run("touch", ["new", "existing"], { fs })).exitCode, 1);
  await assert.rejects(statFusePath(backing, "/work/new"), { code: "ENOENT" });
});

test("rmdir -p admits removal before removing children", async () => {
  const backing = await fixture();
  await mkdirFusePath(backing, "/work/parent/child", { recursive: true });
  assert.equal((await run("rmdir", ["-p", "parent/child"], { fs: view(backing, { rmdir: undefined }) })).exitCode, 1);
  assert.equal((await statFusePath(backing, "/work/parent/child")).type, "directory");
});

test("touch admits all known requirements before creating any operand", async () => {
  const backing = await fixture({ existing: "keep" });
  const fs = view(backing, { setattr: undefined });
  const result = await run("touch", ["new", "existing"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  await assert.rejects(statFusePath(backing, "/work/new"), { code: "ENOENT" });
  assert.equal((await run("touch", ["new"], { fs })).exitCode, 0);
});

test("touch missing needs native creation independently of existing timestamp updates", async () => {
  const backing = await fixture({ existing: "keep", reference: "time" });
  const fs = view(backing, { create: undefined });
  assert.equal((await run("touch", ["missing"], { fs })).exitCode, 1);
  await assert.rejects(statFusePath(backing, "/work/missing"), { code: "ENOENT" });
  assert.equal((await run("touch", ["-c", "missing"], { fs })).exitCode, 0);
  assert.equal((await run("touch", ["existing"], { fs })).exitCode, 0);
  assert.equal((await run("touch", ["-r", "reference", "missing"], { fs: view(backing, { setattr: undefined }) })).exitCode, 1);
  await assert.rejects(statFusePath(backing, "/work/missing"), { code: "ENOENT" });
});

test("known unavailable native operations are refused before mutation", async () => {
  for (const [command, args, operation] of [
    ["mkdir", ["new"], "mkdir"], ["mkdir", ["-p", "new/deep"], "mkdir"],
    ["mv", ["source", "target"], "rename"], ["cp", ["source", "target"], "write"],
    ["rm", ["source"], "unlink"], ["rm", ["-r", "directory"], "rmdir"],
    ["rmdir", ["directory"], "rmdir"], ["ln", ["-sf", "source", "target"], "symlink"],
    ["ln", ["-f", "source", "target"], "link"],
  ] as const) {
    const backing = await fixture({ source: "source", target: "keep" });
    await mkdirFusePath(backing, "/work/directory");
    const result = await run(command, args, { fs: view(backing, { [operation]: undefined }) });
    assert.equal(result.exitCode, 1, command);
    assert.match(result.stderr, /ENOTSUP/u, command);
    assert.equal(Buffer.from(await readFuseFile(backing, "/work/target")).toString(), "keep", command);
    assert.equal(Buffer.from(await readFuseFile(backing, "/work/source")).toString(), "source", command);
    assert.equal((await statFusePath(backing, "/work/directory")).type, "directory", command);
    await assert.rejects(statFusePath(backing, "/work/new"), { code: "ENOENT" });
  }
});

test("recursive copy preflights nested link operations before making destination directories", async () => {
  const backing = await fixture({ "tree/file": "payload" });
  await symlinkFusePath(backing, "file", "/work/tree/link");
  const result = await run("cp", ["-R", "tree", "new"], { fs: view(backing, { symlink: undefined }) });
  assert.equal(result.exitCode, 1);
  await assert.rejects(statFusePath(backing, "/work/new"), { code: "ENOENT" });
});

test("readlink is independent of the ability to create links", async () => {
  const backing = await fixture({ source: "keep" });
  await symlinkFusePath(backing, "source", "/work/link");
  const result = await run("readlink", ["link"], { fs: view(backing, { symlink: undefined }) });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "source\n");
  assert.equal((await run("readlink", ["link"], { fs: view(backing, { async readlink() { throw new FsError("ENOTSUP"); } }) })).exitCode, 1);
});
