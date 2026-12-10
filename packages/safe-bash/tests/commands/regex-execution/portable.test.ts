import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { createNodeRegexProvider } from "../../../src/node.js";
import { test } from "node:test";
import * as browser from "../../../src/index.js";

const provider = createNodeRegexProvider();

test("public cooperative ERE primitives enforce shared work budgets and cancellation", async () => {
  const node = await import("../../../src/index.js");
  for (const name of ["EreLedger", "compileEre", "matchEre", "RegexExecutionError"] as const) assert.equal(browser[name], node[name]);
  assert.equal(typeof browser.EreLedger, "function");
  const ledger = new browser.EreLedger({ maxExpansionBytes: 4096, maxExpansionFields: 128 }, { work: 512 });
  const program = await browser.compileEre("^(a+)+$", ledger);
  await assert.rejects(browser.matchEre(program, "a".repeat(32) + "!", ledger), { resource: "work" });
  const cancelled = new AbortController();
  const reason = new Error("cancel ERE");
  const pending = browser.compileEre("a".repeat(4096), new browser.EreLedger({ maxExpansionBytes: 4096, maxExpansionFields: 128 }), cancelled.signal);
  cancelled.abort(reason);
  await assert.rejects(pending, error => error === reason);
});

test("default preset exposes search commands with explicit Node regex injection", async () => {
  assert.equal(typeof browser.agentCommands, "function");
  const shell = new browser.Shell({ fs: (browser.createMemoryFuseFileSystem()) }).use(browser.agentCommands({ regexExecutor: provider }));
  assert.equal((await shell.exec("grep x", { stdin: "x\n" })).exitCode, 0);
  assert.equal(shell.commands.list().length, 204);
  for (const name of ["lzma", "unlzma", "lzcat"]) assert.equal(shell.commands.has(name), true);
  for (const name of ["xq", "xmllint", "csplit", "pr", "tsort", "factor", "getopt", "hexdump", "hd", "iconv", "mdq"]) assert.equal(shell.commands.has(name), true);
  for (const source of ["printf 'first\\nsecond\\n' | grep second", "printf 'first\\nsecond\\n' | rg second", "printf 'first\\nsecond\\n' | sed -n '/second/p'"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "second\n");
  }
  await shell.dispose();
});

test("default registration preflights collisions and rejects invalid explicit providers", async () => {
  const commands = new browser.CommandRegistry();
  commands.register({ name: "rg", execute: () => ({ exitCode: 0 }) });
  const host = { commands, use() {}, registerFileSystem() {} };
  const plugin = browser.agentCommands({ regexExecutor: provider });
  assert.throws(() => plugin.setup(host), /already registered: rg/);
  assert.equal(commands.has("grep"), false);
  assert.equal(commands.has("sed"), false);
  await plugin.dispose?.();
  const replacement = browser.agentCommands({ regexExecutor: provider, replace: true });
  await replacement.setup(host);
  assert.equal(commands.has("grep"), true);
  assert.equal(commands.has("sed"), true);
  await replacement.dispose?.();
  assert.throws(() => browser.agentCommands({ regexExecutor: null! }), /bounded regex provider is required/);
});

test("portable pack preserves adversarial regex deadlines and sed step budgets", async () => {
  assert.equal(typeof browser.agentCommands, "function");
  const fs = browser.createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("a".repeat(40) + "!\n"));
  const shell = new browser.Shell({ fs: fs }).use(browser.agentCommands({ regexExecutor: provider, regex: { requestTimeoutMs: 20 }, text: { maxSteps: 20 } }));
  for (const source of ["grep -E '(a+)+$' /input", "rg '(a+)+$' /input"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /REQUEST_TIMEOUT/);
  }
  const result = await shell.exec("sed -n '/z/p' /input");
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /step limit/);
  await shell.dispose();
});

async function capabilityShell(unavailable: readonly (keyof browser.FuseFileSystem)[]) {
  const backing = browser.createMemoryFuseFileSystem();
  for (const [path, text] of Object.entries({ "/input": "first\nsecond\n", "/patterns": "second\n", "/script": "s/second/changed/", "/output": "keep", "/denied": "keep denied", "/extra": "extra\n" })) {
    await writeFuseFile(backing, path, new TextEncoder().encode(text));
  }
  const calls: string[] = [];
  const fs = new Proxy(backing, {
    get(target, property) {
      if (unavailable.includes(property as keyof browser.FuseFileSystem)) return property === "read" || property === "readdir" ? async () => { throw new browser.FsError("ENOTSUP"); } : undefined;
      const member = Reflect.get(target, property);
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        calls.push(String(property));
        return Reflect.apply(member, target, args);
      };
    },
  });
  const shell = new browser.Shell({ fs }).use(browser.agentCommands({ regexExecutor: provider }));
  return { shell, backing, calls, fs };
}

test("portable search help declares separate supported, unsupported, and unknown modes", async () => {
  const commands = new browser.CommandRegistry();
  const plugin = browser.agentCommands({ regexExecutor: provider });
  await plugin.setup({ commands, use() {}, registerFileSystem() {} });
  try {
    for (const name of ["grep", "rg", "sed"]) {
      const command = commands.get(name)!;
      const help = browser.evaluateCommandSupport(command, new Proxy(browser.createMemoryFuseFileSystem(), { get(target, key) { return key === "read" || key === "write" || key === "append" ? undefined : Reflect.get(target, key); } }));
      assert.equal(help.declared, true, name);
      assert.equal(help.modes.find(mode => mode.id === "stdin")?.status, "supported", name);
      assert.equal(help.modes.find(mode => mode.id === "file")?.status, "unsupported", name);
      assert.equal(browser.evaluateCommandSupport(command, browser.createMemoryFuseFileSystem()).modes.find(mode => mode.id === "file")?.status, "unknown", name);
    }
    const help = browser.evaluateCommandSupport(commands.get("sed")!, new Proxy(browser.createMemoryFuseFileSystem(), { get(target, key) { return key === "publish" || key === "write" ? undefined : Reflect.get(target, key); } }));
    for (const id of ["in-place", "backup", "script-output"]) assert.equal(help.modes.find(mode => mode.id === id)?.status, "unsupported", id);
  } finally { await plugin.dispose?.(); }
});

test("portable search rejects denied file operands and pattern/script files before reads", async () => {
  const { shell, calls } = await capabilityShell(["read"]);
  try {
    for (const source of ["grep second /input", "grep -f /patterns -", "rg second /input", "rg -f /patterns -", "sed p /input", "sed -f /script"]) {
      const result = await shell.exec(source, { stdin: "second\n" });
      assert.notEqual(result.exitCode, 0, source);
      assert.match(result.stderr, /ENOTSUP/, source);
    }
    assert.equal(calls.some(call => call === "read"), false);
    for (const source of ["grep second", "rg second -", "sed -n '/second/p'"]) {
      const result = await shell.exec(source, { stdin: "second\n" });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "second\n");
    }
  } finally { await shell.dispose(); }
});

test("script and pattern modes require native read support", async () => {
  const { shell, calls } = await capabilityShell(["read"]);
  try {
    for (const source of ["rg -f /patterns -", "sed -f /script"]) {
      const result = await shell.exec(source, { stdin: "second\n" });
      assert.match(result.stderr, /ENOTSUP/, source);
    }
    assert.equal(calls.some(call => call === "read"), false);
    assert.match((await shell.exec("grep -f /patterns /input")).stderr, /ENOTSUP/);
  } finally { await shell.dispose(); }
});

test("rg traversal admission is conditional and precedes unsupported directory methods", async () => {
  const { shell, calls } = await capabilityShell(["readdir"]);
  try {
    assert.equal((await shell.exec("rg second /input")).stdout, "second\n");
    calls.length = 0;
    const result = await shell.exec("rg --no-ignore second /");
    assert.match(result.stderr, /ENOTSUP/);
    assert.equal(calls.some(call => call === "readdir"), false);
  } finally { await shell.dispose(); }
  const listing = await capabilityShell(["read"]);
  await writeFuseFile(listing.backing, "/.ignore", Buffer.from("absent\n"));
  try {
    assert.equal((await listing.shell.exec("rg --files --no-ignore /")).exitCode, 0);
    const result = await listing.shell.exec("rg --files /");
    assert.match(result.stderr, /ENOTSUP/);
    assert.equal(listing.calls.some(call => call === "read"), false);
  } finally { await listing.shell.dispose(); }
});

test("sed distinguishes native publication refusal from output operation failures", async () => {
  for (const { unavailable, rejectWrite, source, exitCode, pulls: expectedPulls, output, mutations } of [
    { unavailable: "append", rejectWrite: true, source: "sed 'w /output'", exitCode: 1, pulls: 1, output: "", mutations: ["setattr", "write"] },
    { unavailable: "append", rejectWrite: false, source: "sed 'w /output'", exitCode: 0, pulls: 1, output: "second\n", mutations: ["setattr", "write"] },
    { unavailable: "publish", rejectWrite: false, source: "sed -i.bak -e 'w /output' /input", exitCode: 1, pulls: 0, output: "keep", mutations: [] },
    { unavailable: "append", rejectWrite: false, source: "sed -i -e 'w /output' /input", exitCode: 0, pulls: 0, output: "first\nsecond\n", mutations: ["setattr", "publish", "write", "write"] },
  ] as const) {
    const { shell, backing, calls } = await capabilityShell([unavailable]);
    await writeFuseFile(backing, "/input.bak", Buffer.from("original backup"));
    if (rejectWrite) backing.write = async () => { throw new browser.FsError("ENOTSUP"); };
    let pulls = 0;
    const stdin = { async *[Symbol.asyncIterator]() { pulls++; yield new TextEncoder().encode("second\n"); } };
    try {
      const result = await shell.exec(source, { stdin });
      assert.equal(result.exitCode, exitCode, source);
      if (exitCode !== 0) assert.match(result.stderr, /ENOTSUP/, source);
      else assert.equal(result.stderr, "", source);
      assert.equal(result.stdout, expectedPulls ? "second\n" : "", source);
      assert.equal(pulls, expectedPulls, source);
      assert.deepEqual(calls.filter(call => ["write", "append", "publish", "create", "setattr"].includes(call)), mutations, source);
      assert.equal(calls.filter(call => call === "open").length, calls.filter(call => call === "release").length, source);
      assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/output")), output);
      assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/input")), "first\nsecond\n");
      assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/input.bak")), "original backup");
    } finally { await shell.dispose(); }
  }
});

for (const target of ["input", "input.bak"]) test(`sed rejects missing native revision on ${target} before output initialization`, async () => {
  const { shell, backing, calls, fs } = await capabilityShell([]);
  await writeFuseFile(backing, "/input.bak", Buffer.from("original backup"));
  const lookup = fs.lookup.bind(fs);
  backing.lookup = async (parent, name, options) => {
    const entry = await lookup(parent, name, options);
    if (Buffer.from(name).toString() === target) {
      const { revision: ignoredRevision, ...attr } = entry.attr;
      return { ...entry, attr };
    }
    return entry;
  };
  try {
    const result = await shell.exec("sed -i.bak -e 'w /output' /input");
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /ENOTSUP/);
    assert.equal(calls.some(call => ["write", "append", "publish", "create"].includes(call)), false);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/output")), "keep");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/input.bak")), "original backup");
  } finally { await shell.dispose(); }
});
