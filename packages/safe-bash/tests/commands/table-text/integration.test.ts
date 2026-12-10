import { mkdirFusePath, readFuseDirectory, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { CommandRegistry, type PluginHost } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { Shell } from "../../../src/shell/index.js";
import { standardCommands } from "../../../src/commands/index.js";
import { tableTextCommands, createTableTextCommands } from "../../../src/commands/table-text/index.js";
import { fixture, runTable } from "./helpers.js";

test("table plugin registers only missing names and preflights replacement atomically", () => {
  assert.deepEqual(createTableTextCommands().map(command => command.name), ["paste", "comm", "join"]);
  const original = { name: "join", execute: () => ({ exitCode: 23 }) };
  const host: PluginHost = { commands: new CommandRegistry([original]), use() {}, registerFileSystem() {} };
  assert.throws(() => tableTextCommands().setup(host), /already registered/u);
  assert.deepEqual(host.commands.list().map(command => command.name), ["join"]);
  tableTextCommands({ replace: true }).setup(host);
  assert.equal(host.commands.list().length, 3);
  assert.notEqual(host.commands.get("join")!.execute, original.execute);
});

test("native memory: actual shell header/outer join/cut/paste pipeline", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs: fs, env: { LC_ALL: "C" } }).use(standardCommands()).use(tableTextCommands());
    try {
      const result = await shell.exec("printf 'id name\n1 alice\n2 bob\n' > people; printf 'id color\n1 red\n2 blue\n3 green\n' > colors; join --header -a2 -e '-' -o auto people colors | cut -d ' ' -f2,3 | paste -sd, -");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "name color,alice red,bob blue,- green\n");
      assert.equal(Buffer.from(await readFuseFile(fs, "/people")).toString(), "id name\n1 alice\n2 bob\n");
      assert.equal(Buffer.from(await readFuseFile(fs, "/colors")).toString(), "id color\n1 red\n2 blue\n3 green\n");
      const common = await shell.exec("printf 'b\na\n' | sort > first; printf 'c\nb\n' | sort > second; comm -12 first second | paste -sd, -");
      assert.equal(common.exitCode, 0, common.stderr); assert.equal(common.stdout, "b\n");
      const binary = await shell.exec("printf 'a\\000b\\000' | paste -z - -");
      assert.equal(binary.exitCode, 0, binary.stderr); assert.deepEqual(binary.stdoutBytes, Uint8Array.of(97, 9, 98, 0));
    } finally { await shell.dispose(); }
});

test("readonly wrapper permits pure table composition without mutations", async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/left", Buffer.from("a one\n")); await writeFuseFile(base, "/right", Buffer.from("a two\n"));
  const fs = createReadOnlyFuseFileSystem(base);
  const shell = new Shell({ fs: fs }).use(tableTextCommands());
  try {
    const result = await shell.exec("join /left /right");
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, "a one two\n");
    assert.equal((await readFuseDirectory(base, "/")).length, 2);
  } finally { await shell.dispose(); }
});

for (const captured of [false, true]) {
  for (const [option, left, right, expected, exitCode, stderr] of [
    ["--hea", "k A\nk B\nq C\n", "k X\nk Y\np Z\n", "k A X\nk B Y\n", 0, ""],
    ["--ignore", "A left\n", "a right\n", "A left right\n", 0, ""],
    ["--check", "b\na\n", "b\na\n", "", 1, "join: /left:2: is not sorted: a\n"],
    ["--nocheck", "b\na\n", "b\na\n", "b\na\n", 0, ""],
    ["--nochi", "a\n", "a\n", "", 1, "join: unrecognized option '--nochi'\nTry 'join --help' for more information.\n"],
    ["--he", "a\n", "a\n", "", 1, "join: option '--he' is ambiguous; possibilities: '--header' '--help'\nTry 'join --help' for more information.\n"],
  ] as const) {
    test(`join long-option prefix ${option} ${captured ? "in command substitution" : "directly"}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/left", Buffer.from(left));
      await writeFuseFile(fs, "/right", Buffer.from(right));
      const shell = new Shell({ fs: fs, env: { LC_ALL: "C" } }).use(standardCommands()).use(tableTextCommands());
      try {
        const command = `join ${option} /left /right`;
        const result = await shell.exec(captured ? `value=$(${command}); status=$?; printf '%s' "$value"; exit "$status"` : command);
        assert.equal(result.exitCode, exitCode, result.stderr);
        assert.equal(result.stdout, captured ? expected.trimEnd() : expected);
        assert.equal(result.stderr, stderr);
      } finally { await shell.dispose(); }
    });
  }
}

test("actual bounded downstream pipeline closes a large paste input", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/large", Buffer.from("line\n".repeat(100_000)));
  const shell = new Shell({ fs: fs }).use(standardCommands()).use(tableTextCommands());
  try {
    const result = await shell.exec("paste /large | head -c 5", { signal: AbortSignal.timeout(2000) });
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, "line\n");
  } finally { await shell.dispose(); }
});

test("file byte streams preserve literal relative and symbolic VFS paths", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/work"); await symlinkFusePath(fs, "./-literal", "/work/alias");
  const result = await runTable(fixture("paste", ["--", "alias", "./-literal"], { "-literal": "bytes\n" }), {}, { fs: fs });
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdoutHex, Buffer.from("bytes\tbytes\n").toString("hex"));
});

test("directory input fails without treating it as an empty file", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/work"); await mkdirFusePath(fs, "/work/directory");
  const result = await runTable(fixture("comm", ["directory", "right"], { right: "a\n" }), {}, { fs: fs });
  assert.equal(result.exitCode, 1); assert.equal(result.stderr, "comm: directory: Is a directory\n"); assert.equal(result.stdoutHex, "");
});
