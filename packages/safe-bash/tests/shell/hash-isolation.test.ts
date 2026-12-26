import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { basicCommands } from "../../src/commands/basic.js";

test("builtin pipelines do not traverse the inherited command hash table", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const iterate = Map.prototype[Symbol.iterator];
  let entries = 0;
  Map.prototype[Symbol.iterator] = function (this: Map<string, { path?: string }>) {
    if (this.get("t1")?.path === "/job") entries += this.size;
    return iterate.call(this);
  };
  try {
    const result = await shell.exec("hash -p /job t{1..1000}; for i in {1..12}; do : | :; done; hash -t t1");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "/job\n");
    assert.equal(result.stderr, "");
    assert.equal(entries, 0, "read-only stages must not copy the command hash table");
  } finally {
    Map.prototype[Symbol.iterator] = iterate;
  }
});

for (const [mutation, childTable] of [
  ["hash -p /other tool", "   0\t/other\n"],
  ["hash -p /other extra", "   0\t/job\n   0\t/other\n"],
  ["hash -d tool", ""],
  ["hash -r", ""],
  ["PATH=$PATH", ""],
  ["unset PATH", ""],
  ["declare -n pathref=PATH; pathref=$PATH", ""],
  ["tool", "   1\t/job\n"],
  ["tool >output", "   1\t/job\n"],
] as const) {
  test(`pipeline hash changes stay isolated: ${mutation}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/job", new TextEncoder().encode(":"), { mode: 0o755 });
    const shell = new Shell({ fs, env: { PATH: "/bin" } }).register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      hash -p /job tool
      { ${mutation}; hash >&2; echo ready; } | { read -r ready; hash; }
      hash
    `);
    const parentTable = "hits\tcommand\n   0\t/job\n";
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, parentTable.repeat(2));
    assert.equal(result.stderr, childTable ? `hits\tcommand\n${childTable}` : "hash: hash table empty\n");
  });
}

test("nested subshell hash mutations preserve each inherited snapshot", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    hash -p /parent tool
    (hash -p /child tool; (hash -d tool; hash); hash -t tool)
    hash -t tool
    hash -p /updated tool
    (hash -t tool)
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "hash: hash table empty\n/child\n/parent\n/updated\n");
  assert.equal(result.stderr, "");
});

test("checkhash replacement in a pipeline leaves the parent's cached path intact", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/tool", new TextEncoder().encode(":"), { mode: 0o755 });
  const shell = new Shell({ fs, env: { PATH: "/" } });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    hash -p /missing tool
    shopt -s checkhash
    : | { tool; hash; }
    hash
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "hits\tcommand\n   1\t/tool\nhits\tcommand\n   0\t/missing\n");
  assert.equal(result.stderr, "");
});

for (const [mutation, parentTable] of [
  ["hash -p /other tool", "hits\tcommand\n   0\t/other\n"],
  ["tool", "hits\tcommand\n   1\t/job\n"],
  ["hash -d tool", "hash: hash table empty\n"],
  ["hash -r", "hash: hash table empty\n"],
  ["PATH=$PATH", "hash: hash table empty\n"],
] as const) {
  test(`lastpipe parent changes preserve the running child's hash table: ${mutation}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/job", new TextEncoder().encode(":"), { mode: 0o755 });
    const shell = new Shell({ fs, env: { PATH: "/bin" } });
    context.after(() => shell.dispose());
    let markChanged!: () => void;
    const changed = new Promise<void>(resolve => { markChanged = resolve; });
    shell.register({ name: "wait-change", async execute() { await changed; return { exitCode: 0 }; } });
    shell.register({ name: "changed", execute() { markChanged(); return { exitCode: 0 }; } });
    const result = await shell.exec(`
      hash -p /job tool
      shopt -s lastpipe
      { /bin/wait-change; hash >&2; } | { ${mutation}; /bin/changed; }
      hash
    `);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, parentTable);
    assert.equal(result.stderr, "hits\tcommand\n   0\t/job\n");
  });
}
