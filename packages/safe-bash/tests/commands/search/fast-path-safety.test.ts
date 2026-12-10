import { mkdirFusePath, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createBoundedRegexProvider } from "../../../src/commands/regex-execution/bounded-provider.js";
import { RegexExecutor } from "../../../src/commands/regex-execution/portable.js";
import { createGrepCommands } from "../../../src/commands/search/grep.js";
import { Shell, agentCommands, cloudflareWorkerLimits, createMemoryFuseFileSystem } from "../../../src/index.js";
import { fixture, run } from "../helpers.js";

for (const command of ['rg --files /dir/input', 'rg -c -i hello /dir/input']) {
  test(`${command} preserves directory search permissions`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/dir');
    await writeFuseFile(fs, '/dir/input', new TextEncoder().encode('hello\n'));
    await setattrFusePath(fs, '/dir', {mode:0o444});
    const shell = new Shell({ fs: fs }).use(agentCommands());
    try {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /EACCES/);
    } finally { await shell.dispose(); }
  });
}

for (const sorted of [false, true]) test(`rg charges every directory, sorted insertion=${sorted}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/dir/sub', { recursive: true });
  for (const name of sorted ? ['a', 'z'] : ['z', 'a']) {
    await writeFuseFile(fs, `/dir/sub/${name}.txt`, new Uint8Array());
  }
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    await assert.rejects(shell.exec('rg --files /dir', { limits: { maxFileSystemOperations: 2 } }),
      { name: 'ShellLimitError', limit: 'maxFileSystemOperations' });
    const result = await shell.exec('rg --files /dir', { limits: { maxFileSystemOperations: 64 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '/dir/sub/a.txt\n/dir/sub/z.txt\n');
  } finally { await shell.dispose(); }
});

for (const middleware of [false, true]) for (const command of ['find /dir', 'find /dir -type f', 'find /dir -maxdepth 2', 'find /dir -name "*.txt"', 'rg --files /dir', 'rg --files -g "*.txt" /dir']) {
  test(`${command} rejects a zero filesystem budget, middleware=${middleware}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/dir/sub', { recursive: true });
    await writeFuseFile(fs, '/dir/sub/a.txt', new TextEncoder().encode('hello\n'));
    const shell = new Shell({ fs: fs }).use(agentCommands());
    if (middleware) shell.use((_context, next) => next());
    try {
      await assert.rejects(shell.exec(command, { limits: { maxFileSystemOperations: 0 } }),
        { name: 'ShellLimitError', limit: 'maxFileSystemOperations' });
    } finally { await shell.dispose(); }
  });
}

for (const [command, content, expected] of [
  ['grep hello /input', 'hello café\n', 'hello café\n'],
  ['grep hello /input', 'hello\n'.repeat(12000), 'hello\n'.repeat(12000)],
  ['grep hello /input', 'hello\n'.repeat(4096), 'hello\n'.repeat(4096)],
  ['rg -c -i hello /input', 'hello\n'.repeat(1200), '1200\n'],
  ['rg -c -i hello /input', 'hello\n'.repeat(12000), '12000\n'],
] as const) {
  test(`${command} charges native operations when reading ${content.length} bytes`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/input', new TextEncoder().encode(content));
    const shell = new Shell({ fs: fs }).use(agentCommands());
    try {
      await assert.rejects(shell.exec(command, { limits: { maxFileSystemOperations: 1 } }), { limit: "maxFileSystemOperations" });
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await shell.exec(command, { limits: { maxFileSystemOperations: 64 } });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, expected);
      }
    } finally { await shell.dispose(); }
  });
}

for (const size of [65535, 65536, 65537]) {
  for (const terminated of [false, true]) test(`ASCII grep preserves the final newline at ${size} bytes, terminated=${terminated}`, async () => {
    const line = "x".repeat(size);
    const fs = await fixture({ input: line + (terminated ? "\n" : "") });
    const result = await run("grep", ["x", "input"], { fs, commands: createGrepCommands(new RegexExecutor(createBoundedRegexProvider())) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdoutBytes.length, size + 1);
    assert.equal(result.stdout, line + "\n");
  });
}

for (const command of ["grep hello /work/input", "grep -i hello /work/input", "rg hello /work/input", "rg -c hello /work/input", "rg -l hello /work/input"]) {
  test(`${command} enforces the filesystem operation budget`, async () => {
    const fs = await fixture({ input: "hello\n" });
    const shell = new Shell({ fs: fs }).use(agentCommands());
    assert.equal((await shell.exec(command)).exitCode, 0);
    try {
      const result = await shell.exec(command, { limits: { maxFileSystemOperations: 0 } });
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
    } catch (error) {
      assert.equal((error as Error).name, "ShellLimitError");
    }
  });
}

for (const profile of ["default", "cloudflare"] as const) {
  test(`rg preserves explicit root and relative filenames with ${profile} limits`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from("2\n3\n"));
    await mkdirFusePath(fs, "/search");
    await writeFuseFile(fs, "/search/input", Buffer.from("2\n3\n"));
    const shell = new Shell({ fs: fs, cwd: "/" }).use(agentCommands());
    const options = profile === "cloudflare" ? { limits: cloudflareWorkerLimits } : {};
    try {
      for (const [command, expected] of [
        ["rg -l 2 /", "/input\n/search/input\n"],
        ["rg -c 2 /", "/input:1\n/search/input:1\n"],
        ["rg --files /", "/input\n/search/input\n"],
        ["rg -l 2 //", "//input\n//search/input\n"],
        ["rg -l 2 .", "./input\n./search/input\n"],
        ["rg -l 2 /search", "/search/input\n"],
        ["rg -l 2 search", "search/input\n"],
        ["cd /search; rg -l 2", "input\n"],
      ] as const) {
        const result = await shell.exec(command, options);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(expected), command);
      }
    } finally { await shell.dispose(); }
  });
}

for (const bytes of [Buffer.from("hello\0world\n"), Buffer.from([104, 101, 108, 108, 111, 255, 10]), Buffer.from([255, 10]), Buffer.from([104, 101, 108, 108, 111, 195, 10])]) {
  for (const input of ["file", "stdin"] as const) {
    test(`ASCII grep skips binary subject ${bytes.toString("hex")} from ${input}`, async () => {
      const fs = await fixture({ input: bytes });
      const result = await run("grep", ["hello", input === "file" ? "input" : "-"], { fs, commands: createGrepCommands(new RegexExecutor(createBoundedRegexProvider())), ...(input === "stdin" ? { stdin: bytes } : {}) });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "");
    });
  }
}

test("ASCII grep yields while scanning large nonmatching input", async () => {
  const fs = await fixture({ input: "miss\n".repeat(40_000) });
  let yielded = false;
  const timer = setTimeout(() => { yielded = true; }, 0);
  try {
    assert.equal((await run("grep", ["hello", "input"], { fs, commands: createGrepCommands(new RegexExecutor(createBoundedRegexProvider())) })).exitCode, 1);
    assert.equal(yielded, true);
  } finally { clearTimeout(timer); }
});

test("ASCII grep preserves valid UTF-8 subjects and anchored matching", async () => {
  const fs = await fixture({ input: "hello café 🌍\nother hello\n" });
  const result = await run("grep", ["^hello", "input"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "hello café 🌍\n");
});
