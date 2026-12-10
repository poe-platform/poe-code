import { readFuseDirectory, readFuseFile, statFusePath, symlinkFusePath, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createNodeRegexProvider } from "../../../src/node.js";
import { CommandRegistry, FsError, evaluateCommandSupport, toByteSource, type CommandContext } from "../../../src/contracts/index.js";

import { agentCommands } from "../../../src/index.js";
import { fixture } from "../helpers.js";

const provider = createNodeRegexProvider();

function profile(backing: ReturnType<typeof createMemoryFuseFileSystem>, unavailable: readonly (keyof FuseFileSystem)[], calls: string[] = []): FuseFileSystem {
  return new Proxy(backing, {
    get(target, property) {
      if (unavailable.includes(property as keyof FuseFileSystem)) return property === "read" || property === "readdir" ? async () => { throw new FsError("ENOTSUP"); } : undefined;
      const member = Reflect.get(target, property);
      return typeof member === "function" ? (...args: unknown[]) => {
        calls.push(String(property));
        return member.apply(target, args);
      } : member;
    },
  });
}

async function run(name: string, args: readonly string[], fs: FuseFileSystem, stdin = "match\nother\n") {
  const commands = new CommandRegistry();
  const plugin = agentCommands({ regexExecutor: provider });
  await plugin.setup({ commands, use() {}, registerFileSystem() {} });
  let stdout = "";
  let stderr = "";
  let pulls = 0;
  const context: CommandContext = {
    command: name, args, cwd: "/work", env: {}, fs, signal: new AbortController().signal,
    stdinIsDefault: false,
    stdin: { async *[Symbol.asyncIterator]() { pulls++; yield* toByteSource(stdin); } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  try { return { ...await commands.get(name)!.execute(context), stdout, stderr, pulls }; }
  finally { await plugin.dispose?.(); }
}

test("portable search definitions expose stdin, file, and special filesystem modes", async () => {
  const commands = new CommandRegistry();
  const plugin = agentCommands({ regexExecutor: provider });
  await plugin.setup({ commands, use() {}, registerFileSystem() {} });
  try {
    for (const name of ["grep", "rg", "sed"]) {
      const command = commands.get(name)!;
      const help = evaluateCommandSupport(command, new Proxy(createMemoryFuseFileSystem(), { get(target, key) { return key === "read" ? undefined : Reflect.get(target, key); } }));
      assert.equal(help.declared, true, command.name);
      assert.equal(help.status, "partial", command.name);
      assert.equal(help.modes.find(mode => mode.id === "stdin")?.status, "supported", command.name);
      assert.equal(help.modes.find(mode => mode.id === "file")?.status, "unsupported", command.name);
    }
    assert.ok(commands.get("rg")!.filesystemRequirements!.some(mode => mode.id === "ignore-file"));
    assert.ok(commands.get("sed")!.filesystemRequirements!.some(mode => mode.id === "in-place"));
  } finally { await plugin.dispose?.(); }
});

test("pure stdin works on readonly filesystems with unsupported file primitives", async () => {
  const calls: string[] = [];
  const fs = profile(await fixture(), ["read", "getattr", "readdir", "write", "append"], calls);
  for (const [name, args] of [["grep", ["match"]], ["rg", ["match", "-"]], ["sed", ["-n", "/match/p"]]] as const) {
    const result = await run(name, args, fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "match\n");
  }
  assert.deepEqual(calls, []);
});

test("max-count zero does not admit or read unused input files", async () => {
  const calls: string[] = [];
  const fs = profile(await fixture({ file: "match\n" }), ["read", "getattr", "readdir"], calls);
  for (const name of ["grep", "rg"]) {
    const result = await run(name, ["-m0", "match", "file"], fs);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.pulls, 0);
  }
  assert.deepEqual(calls, []);
});

test("pattern and script files use their actual read routes even with no input scan", async () => {
  const backing = await fixture({ patterns: "match\n", script: "p", file: "match\n" });
  const calls: string[] = [];
  const fs = profile(backing, ["read"], calls);
  for (const name of ["grep", "rg"]) {
    const result = await run(name, ["-m0", "-f", "patterns", "file"], fs);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /ENOTSUP/);
  }
  assert.match((await run("sed", ["-f", "script"], fs)).stderr, /ENOTSUP/);
  assert.ok(!calls.includes("read"));
  assert.match((await run("rg", ["-f", "patterns", "-"], profile(backing, ["read"]))).stderr, /ENOTSUP/);
});

test("rg --files admits directory traversal but no content reads when ignores are disabled", async () => {
  const backing = await fixture({ "tree/file": "match\n", "tree/.ignore": "absent\n" });
  const fs = profile(backing, ["read"]);
  const files = await run("rg", ["--files", "--no-ignore", "tree"], fs);
  assert.equal(files.exitCode, 0, files.stderr);
  assert.equal(files.stdout, "tree/file\n");
  const ignored = await run("rg", ["--files", "tree"], fs);
  assert.equal(ignored.exitCode, 2);
  assert.equal(ignored.stdout, "tree/file\n");
  assert.match(ignored.stderr, /ENOTSUP/);
  const noWalk = await run("rg", ["--files", "--no-ignore", "tree"], profile(backing, ["readdir"]));
  assert.equal(noWalk.exitCode, 2);
  assert.equal(noWalk.stdout, "");
  assert.match(noWalk.stderr, /ENOTSUP/);
});

test("rg file input honors the read route and does not require directory primitives", async () => {
  const backing = await fixture({ file: "match\n" });
  const calls: string[] = [];
  const result = await run("rg", ["match", "file"], profile(backing, ["readdir"], calls));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "match\n");
  assert.ok(calls.includes("open"));
  assert.ok(calls.includes("read"));
});

test("rg depth zero does not admit unused directory or content operations", async () => {
  const calls: string[] = [];
  const backing = await fixture({ "tree/file": "match\n" });
  const fs = profile(backing, ["read", "readdir"], calls);
  const result = await run("rg", ["--files", "--no-ignore", "--max-depth", "0", "tree"], fs);
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(calls.every(call => ["getattr", "lookup", "forget"].includes(call)));
});

test("rg directory symlink canonicalization does not require an unvisited child's listing", async () => {
  const backing = await fixture({ "tree/file": "match\n", "other/file": "match\n" });
  await symlinkFusePath(backing, "../other", "/work/tree/link");
  const fs = backing;
  const opendir = fs.opendir.bind(fs);
  fs.opendir = async (ino, options) => {
    assert.notEqual(new TextDecoder().decode((await fs.getpath!(ino)).bytes()), "/work/other");
    return opendir(ino, options);
  };
  const result = await run("rg", ["--files", "--no-ignore", "--follow", "--max-depth", "1", "tree"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "tree/file\n");
});

test("rg uses native lookup metadata and retained handles for enumerated files", async () => {
  const backing = await fixture({ "tree/file": "match\n" });
  const calls: string[] = [];
  const result = await run("rg", ["--no-ignore", "match", "tree"], profile(backing, [], calls));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "tree/file:match\n");
  assert.ok(calls.includes("lookup"));
  assert.ok(calls.includes("open"));
  assert.ok(calls.includes("release"));
});

test("native reads work without conditional publication while in-place writes are refused", async () => {
  const backing = await fixture({ file: "match\n", output: "keep" });
  const calls: string[] = [];
  const fs = profile(backing, ["publish"], calls);
  for (const [name, args, stdout] of [["grep", ["match", "file"], "match\n"], ["rg", ["match", "file"], "match\n"], ["sed", ["s/match/new/", "file"], "new\n"]] as const) {
    const result = await run(name, args, fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
  }
  calls.length = 0;
  const refused = await run("sed", ["-i.bak", "s/match/new/;w output", "file"], fs);
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr, /ENOTSUP/);
  assert.equal(refused.stdout, "");
  assert.equal(refused.pulls, 0);
  assert.equal(calls.some(call => ["write", "append", "publish", "create"].some(method => call.startsWith(method))), false);
  assert.deepEqual((await readFuseDirectory(backing, "/work")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), ["file", "output"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file")), "match\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/output")), "keep");
});

test("sed mutation modes reject before output initialization, input consumption, or backups", async () => {
  for (const [args, capabilities] of [
    [["-i", "s/match/new/", "file"], ["write"]],
    [["-i.bak", "w output", "file"], ["publish"]],
    [["w output"], ["write"]],
    [["s/match/new/w output"], ["write"]],
  ] as const) {
    const backing = await fixture({ file: "match\n", output: "keep" });
    const result = await run("sed", args, profile(backing, capabilities));
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /ENOTSUP|EROFS/);
    assert.equal(result.stdout, "");
    assert.equal(result.pulls, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file")), "match\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/output")), "keep");
    await assert.rejects(statFusePath(backing, "/work/file.bak"), { code: "ENOENT" });
  }
});

test("sed preflights all selected in-place paths before changing the first", async () => {
  const backing = await fixture({ first: "match\n", second: "match\n" });
  const fs = backing;
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (parent, name, options) => {
    const entry = await lookup(parent, name, options);
    if (Buffer.from(name).toString() === "second") {
      const { revision: ignoredRevision, ...attr } = entry.attr;
      return { ...entry, attr };
    }
    return entry;
  };
  assert.match((await run("sed", ["-i", "s/match/new/", "first", "second"], fs)).stderr, /ENOTSUP/);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/first")), "match\n");
});

test("sed lazy reads and grep quiet mode do not admit skipped paths", async () => {
  const backing = await fixture({ first: "match\n", second: "match\n", extra: "extra\n" });
  const fs = backing;
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (parent, name, options) => {
    if (["second", "extra"].includes(Buffer.from(name).toString())) throw new FsError("EACCES");
    return lookup(parent, name, options);
  };
  assert.equal((await run("grep", ["-q", "match", "first", "second"], fs)).exitCode, 0);
  assert.equal((await run("rg", ["-q", "match", "first", "second"], fs)).exitCode, 0);
  assert.equal((await run("sed", ["q", "first", "second"], fs)).exitCode, 0);
  assert.equal((await run("sed", ["-n", "2r extra"], fs, "one\n")).exitCode, 0);
  const reached = await run("sed", ["r extra"], fs, "one\n");
  assert.equal(reached.exitCode, 0);
  assert.equal(reached.stdout, "one\n");
});
