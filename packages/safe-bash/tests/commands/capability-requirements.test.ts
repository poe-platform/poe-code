import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs";
import type { FileSystem, FileSystemCapabilities } from "@poe-code/safe-fs/runtime-core";
import { evaluateCommandSupport } from "../../src/contracts/command-requirements.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { fixture, run } from "./helpers.js";
import * as browser from "../../src/index.js";
import * as root from "../../src/index.js";

for (const existing of [false, true]) test(`cross-mount move without backend rename or rm preserves overwrite safety, existing=${existing}`, async () => {
  const source = await fixture({ source: "payload" });
  const target = await fixture(existing ? { target: "previous" } : {});
  const fs = new root.MountFileSystem({ root: await fixture(), mounts: {
    "/source": restricted(source, { rename: false, remove: false }),
    "/target": restricted(target, { rename: false }),
  } });
  const definition = filesystemCommands().find(command => command.name === "mv")!;
  assert.equal(evaluateCommandSupport(definition, fs.fuse!).status, "partial");
  const result = await run("mv", ["/source/work/source", "/target/work/target"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await target.readFile("/work/target")), "payload");
  assert.equal(result.stderr, "");
  await assert.rejects(source.stat("/work/source"), { code: "ENOENT" });
});

test("cross-mount move admits source removal and destination publication before content effects", async () => {
  for (const denied of ["remove", "copy"] as const) for (const existing of [false, true]) {
    const source = await fixture({ source: "payload" });
    const target = await fixture(existing ? { target: "previous" } : {});
    const fs = new root.MountFileSystem({ root: await fixture(), mounts: {
      "/source": restricted(source, denied === "remove" ? { remove: false, atomicEntryRemoval: false } : {}),
      "/target": restricted(target, denied === "copy" ? { copy: false, exclusiveCopy: false,
        write: false, streamingWrite: false, exclusiveCreate: false, atomicFileStaging: false } : {}),
    } });
    const result = await run("mv", ["/source/work/source", "/target/work/target"], { fs });
    assert.equal(result.exitCode, 1, denied);
    assert.match(result.stderr, /ENOTSUP/u);
    if (existing) assert.equal(new TextDecoder().decode(await target.readFile("/work/target")), "previous");
    else await assert.rejects(target.stat("/work/target"), { code: "ENOENT" });
    assert.equal(new TextDecoder().decode(await source.readFile("/work/source")), "payload");
  }
});

test("cross-mount transfers use streaming or staging without native copy modes", async () => {
  for (const command of ["cp", "mv"]) for (const missing of [false, true]) {
    const source = await fixture({ source: "payload" });
    const target = await fixture(missing ? {} : { target: "previous" });
    let nativeCopies = 0;
    const destination = new Proxy(restricted(target, { rename: false, copy: false, exclusiveCopy: false }), {
      get(backing, property) {
        if (property === "copyFile") return async () => { nativeCopies++; assert.fail("native destination copy is not this route"); };
        return Reflect.get(backing, property);
      },
    });
    const fs = new root.MountFileSystem({ root: await fixture(), mounts: { "/source": source, "/target": destination } });
    await fs.copyFile("/source/work/source", "/target/work/proof", { exclusive: true });
    assert.equal(new TextDecoder().decode(await target.readFile("/work/proof")), "payload");
    const result = await run(command, ["/source/work/source", "/target/work/target"], { fs });
    assert.equal(result.exitCode, 0, `${command} missing=${missing}: ${result.stderr}`);
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await target.readFile("/work/target")), "payload");
    assert.equal(nativeCopies, 0);
    if (command === "mv") await assert.rejects(source.stat("/work/source"), { code: "ENOENT" });
    else assert.equal(new TextDecoder().decode(await source.readFile("/work/source")), "payload");
    assert.deepEqual((await target.readdir("/work")).map(entry => entry.name), ["proof", "target"]);
  }
});

test("direct and command copies use bounded exclusive creation without streaming writes", async () => {
  for (const command of ["cp", "mv"]) {
    const source = await fixture({ source: "payload" });
    const target = await fixture();
    const flags: string[] = [];
    let streamWrites = 0;
    const createOnly = new Proxy(restricted(target, { copy: false, exclusiveCopy: false,
      write: false, streamingWrite: false, exclusiveCreate: true }), {
      get(backing, property) {
        if (property === "writeStream") return async () => { streamWrites++; assert.fail("unsupported streaming write must not be invoked"); };
        if (property === "open") return async (path: string, options: Parameters<NonNullable<FileSystem["open"]>>[1]) => {
          assert.equal(options?.creation, "exclusive");
          flags.push("wx");
          return target.open!(path, options);
        };
        if (property === "writeFile") return async (path: string, bytes: Uint8Array, options: Parameters<FileSystem["writeFile"]>[2]) => {
          assert.equal(options?.flag, "wx");
          flags.push(options?.flag ?? "");
          await target.writeFile(path, bytes, options);
        };
        return Reflect.get(backing, property);
      },
    });
    const fs = new root.MountFileSystem({ root: await fixture(), mounts: { "/source": source, "/target": createOnly } });
    await fs.copyFile("/source/work/source", "/target/work/proof", { exclusive: true });
    assert.equal(new TextDecoder().decode(await target.readFile("/work/proof")), "payload");
    const result = await run(command, ["/source/work/source", "/target/work/new"], { fs });
    assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await target.readFile("/work/new")), "payload");
    assert.deepEqual(flags, ["wx", "wx"]);
    assert.equal(streamWrites, 0);
    if (command === "mv") await assert.rejects(source.stat("/work/source"), { code: "ENOENT" });
    else assert.equal(new TextDecoder().decode(await source.readFile("/work/source")), "payload");
    assert.deepEqual((await target.readdir("/work")).map(entry => entry.name), ["new", "proof"]);
  }
});

test("copy creation modes follow the destination path's declared permissions", async () => {
  for (const permissions of [true, false, undefined]) {
    const source = await fixture({ source: "payload" });
    await source.chmod("/work/source", 0o600);
    const target = await fixture();
    const destination = new Proxy(target, {
      get(backing, property) {
        if (property === "capabilitiesFor") return async () => ({ ...backing.capabilities, permissions });
        const member = Reflect.get(backing, property);
        return typeof member === "function" ? member.bind(backing) : member;
      },
    });
    const fs = new root.MountFileSystem({ root: await fixture(), mounts: { "/source": source, "/target": destination } });
    const result = await run("cp", ["/source/work/source", "/target/work/new"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await target.readFile("/work/new")), "payload");
    assert.equal((await target.stat("/work/new")).mode & 0o7777, permissions === true ? 0o600 : 0o666);
    assert.equal(new TextDecoder().decode(await source.readFile("/work/source")), "payload");
    assert.equal((await source.stat("/work/source")).mode & 0o7777, 0o600);
  }
});

function restricted(fs: FileSystem, capabilities: FileSystemCapabilities): FileSystem {
  return new Proxy(fs, {
    get(target, property) {
      if (property === "capabilities") return { ...target.capabilities, ...capabilities };
      const member = Reflect.get(target, property);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
}

test("capability evaluation and admission are shared public browser and root APIs", () => {
  assert.equal("evaluateCommandSupport" in browser, true);
  assert.equal("assertCommandRequirements" in browser, true);
  assert.equal(Reflect.get(browser, "evaluateCommandSupport"), evaluateCommandSupport);
  assert.equal(Reflect.get(root, "evaluateCommandSupport"), evaluateCommandSupport);
  assert.equal(Reflect.get(root, "assertCommandRequirements"), Reflect.get(browser, "assertCommandRequirements"));
});

test("command help distinguishes missing operations from dynamic inode support", () => {
  const fs = new MemoryFileSystem().fuse!;
  const command = filesystemCommands().find(command => command.name === "touch")!;
  const restricted = new Proxy(fs, { get(target, key) { return key === "setattr" ? undefined : Reflect.get(target, key); } });
  const support = evaluateCommandSupport(command, restricted);
  assert.equal(support.status, "partial");
  assert.equal(support.modes.find(mode => mode.id === "create")?.status, "unknown");
  assert.equal(support.modes.find(mode => mode.id === "existing")?.status, "unsupported");
  const noMkdir = new Proxy(fs, { get(target, key) { return key === "mkdir" ? undefined : Reflect.get(target, key); } });
  assert.equal(evaluateCommandSupport(filesystemCommands().find(command => command.name === "mkdir")!, noMkdir).status, "unsupported");
  assert.equal(evaluateCommandSupport({ name: "custom", execute: () => ({ exitCode: 0 }) }, fs).status, "partial");
  assert.deepEqual(evaluateCommandSupport({ filesystemRequirements: [] }, fs), { status: "supported", declared: true, modes: [] });
});

test("default pure and optional-file commands retain honest capability help", () => {
  const commands = new Map(browser.createAgentCommands().map(command => [command.name, command]));
  for (const name of ["true", "false", "echo", "pwd", "basename", "dirname", "printf", "mkdir", "touch", "cp", "mv", "rm", "rmdir", "ln", "readlink", "realpath", "ls", "cat", "head", "tail", "wc", "tee", "tr", "sort", "uniq", "cut", "test", "["]) {
    const command = commands.get(name)!;
    assert.equal(evaluateCommandSupport(command, new MemoryFileSystem().fuse!).declared, true, command.name);
    if (["echo", "printf", "true", "false", "basename", "dirname", "tr"].includes(command.name)) {
      assert.equal(evaluateCommandSupport(command, new MemoryFileSystem().fuse!).status, "supported", command.name);
    }
    if (["cat", "cut", "sort", "uniq", "head", "tail", "wc"].includes(command.name)) {
      const support = evaluateCommandSupport(command, new Proxy(new MemoryFileSystem().fuse!, { get(target, key) { return key === "read" || key === "write" ? undefined : Reflect.get(target, key); } }));
      assert.equal(support.status, "partial", command.name);
      assert.equal(support.modes.find(mode => mode.id === "stdin")?.status, "supported", command.name);
      assert.equal(support.modes.find(mode => mode.id === "file")?.status, "unsupported", command.name);
    }
  }
});

test("text file input and output modes fail before reading stdin or truncating output", async () => {
  const backing = await fixture({ input: "b\na\n", output: "keep" });
  const fs = restricted(backing, { read: false, streamingRead: false, retainedRead: false, write: false, streamingWrite: false });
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
    assert.equal(result.stdout, "", command);
    assert.match(result.stderr, /ENOTSUP/u, command);
    assert.equal(pulls, 0, command);
    assert.equal(new TextDecoder().decode(await backing.readFile("/work/output")), "keep", command);
  }
  assert.equal((await run("cut", ["-b1"], { fs, stdin: "abc\n" })).stdout, "a\n");
});

test("pwd and predicates admit filesystem modes without blocking pure expressions", async () => {
  const fs = restricted(await fixture({ file: "x" }), { realpath: false, stat: false, access: false });
  assert.equal((await run("pwd", [], { fs })).exitCode, 0);
  assert.equal((await run("pwd", ["-P"], { fs })).exitCode, 1);
  assert.equal((await run("test", ["1", "-eq", "1"], { fs })).exitCode, 0);
  assert.equal((await run("test", ["-e", "file"], { fs })).exitCode, 1);
  assert.match((await run("test", ["-r", "file"], { fs })).stderr, /ENOTSUP/u);
});

test("predicate capability lookup preserves ordinary missing-path results", async () => {
  const backing = await fixture();
  const fs = new Proxy(backing, {
    get(target, property) {
      if (property === "capabilitiesFor") return async () => { throw Object.assign(new Error("missing parent"), { code: "ENOENT" }); };
      const member = Reflect.get(target, property);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  for (const flag of ["-e", "-r"]) {
    const result = await run("test", [flag, "missing/file"], { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "");
  }
});

test("every portable filesystem-family command exposes requirements, including inspection", () => {
  const expected = ["cp", "ln", "ls", "mkdir", "mv", "readlink", "realpath", "rm", "rmdir", "touch"];
  assert.deepEqual(filesystemCommands().map(command => command.name).sort(), expected);
  for (const command of filesystemCommands()) assert.equal(evaluateCommandSupport(command, new MemoryFileSystem().fuse!).declared, true, command.name);
});

test("inspection commands honor known unsupported listing and canonicalization", async () => {
  const backing = await fixture({ source: "keep" });
  assert.equal((await run("ls", ["."], { fs: restricted(backing, { readdir: false }) })).exitCode, 1);
  assert.equal((await run("ls", ["-d", "source"], { fs: restricted(backing, { readdir: false }) })).exitCode, 0);
  assert.equal((await run("realpath", ["source"], { fs: restricted(backing, { realpath: false }) })).exitCode, 1);
});

test("path-specific requirements reject later operands before earlier mutations", async () => {
  const backing = await fixture({ existing: "keep" });
  const fs = new Proxy(backing, {
    get(target, property) {
      if (property === "capabilitiesFor") return async (path: string) => ({
        ...target.capabilities, timestamps: path !== "/work/existing", exclusiveCreate: true,
      });
      const member = Reflect.get(target, property);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  assert.equal((await run("touch", ["new", "existing"], { fs })).exitCode, 1);
  await assert.rejects(backing.stat("/work/new"), { code: "ENOENT" });
});

test("rmdir -p admits parent capabilities before removing children", async () => {
  const backing = await fixture();
  await backing.mkdir("/work/parent/child", { recursive: true });
  const fs = new Proxy(backing, {
    get(target, property) {
      if (property === "capabilitiesFor") return async (path: string) => ({
        ...target.capabilities, removeDirectory: path !== "/work/parent",
      });
      const member = Reflect.get(target, property);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  assert.equal((await run("rmdir", ["-p", "parent/child"], { fs })).exitCode, 1);
  assert.equal((await backing.stat("/work/parent/child")).type, "directory");
});

test("touch admits all known requirements before creating any operand", async () => {
  const backing = await fixture({ existing: "keep" });
  const fs = restricted(backing, { exclusiveCreate: true, timestamps: false });
  const result = await run("touch", ["new", "existing"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  await assert.rejects(backing.stat("/work/new"), { code: "ENOENT" });
  assert.equal((await run("touch", ["new"], { fs })).exitCode, 0);
});

test("touch missing needs exclusive creation, not ordinary write or timestamp updates", async () => {
  const backing = await fixture({ existing: "keep", reference: "time" });
  const fs = restricted(backing, { write: true, exclusiveCreate: false, timestamps: true });
  assert.equal((await run("touch", ["missing"], { fs })).exitCode, 1);
  await assert.rejects(backing.stat("/work/missing"), { code: "ENOENT" });
  assert.equal((await run("touch", ["-c", "missing"], { fs })).exitCode, 0);
  assert.equal((await run("touch", ["existing"], { fs })).exitCode, 0);
  const noTimes = restricted(backing, { exclusiveCreate: true, timestamps: false });
  assert.equal((await run("touch", ["-r", "reference", "missing"], { fs: noTimes })).exitCode, 1);
  await assert.rejects(backing.stat("/work/missing"), { code: "ENOENT" });
});

test("mandatory methods do not override known unsupported filesystem modes", async () => {
  for (const [command, args, capabilities] of [
    ["mkdir", ["new"], { explicitDirectories: false }],
    ["mkdir", ["-p", "new/deep"], { recursiveMkdir: false }],
    ["mv", ["source", "target"], { rename: false }],
    ["cp", ["source", "target"], { streamingWrite: false }],
    ["cp", ["source", "target"], { retainedRead: false }],
    ["rm", ["source"], { remove: false }],
    ["rm", ["-r", "directory"], { recursiveRemove: false }],
    ["rmdir", ["directory"], { removeDirectory: false }],
    ["ln", ["-sf", "source", "target"], { symlinks: false }],
    ["ln", ["-f", "source", "target"], { hardlinks: false }],
  ] as const) {
    const backing = await fixture({ source: "source", target: "keep" });
    await backing.mkdir("/work/directory");
    const result = await run(command, args, { fs: restricted(backing, capabilities) });
    assert.equal(result.exitCode, 1, command);
    assert.match(result.stderr, /ENOTSUP/u, command);
    assert.equal(new TextDecoder().decode(await backing.readFile("/work/target")), "keep", command);
    assert.equal(new TextDecoder().decode(await backing.readFile("/work/source")), "source", command);
    assert.equal((await backing.stat("/work/directory")).type, "directory", command);
    await assert.rejects(backing.stat("/work/new"), { code: "ENOENT" });
  }
});

test("recursive copy preflights nested link requirements before making destination directories", async () => {
  const backing = await fixture({ "tree/file": "payload" });
  await backing.symlink("file", "/work/tree/link");
  const result = await run("cp", ["-R", "tree", "new"], { fs: restricted(backing, { symlinks: false }) });
  assert.equal(result.exitCode, 1);
  await assert.rejects(backing.stat("/work/new"), { code: "ENOENT" });
});

test("readlink is independent of the ability to create links", async () => {
  const backing = await fixture({ source: "keep" });
  await backing.symlink("source", "/work/link");
  const result = await run("readlink", ["link"], { fs: restricted(backing, { symlinks: false, readlink: true }) });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "source\n");
  assert.equal((await run("readlink", ["link"], { fs: restricted(backing, { readlink: false }) })).exitCode, 1);
});
