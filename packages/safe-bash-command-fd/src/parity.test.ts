import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createFdCommand, evalSyncFd, type SyncFdVfsNode } from "./index.js";

const names = ["a.c", "b.h", "c.txt", "nested.js", "nested.ts"];
const directory: SyncFdVfsNode = { type: "directory", size: 0,
  children: names.map(name => ({ name, type: "file", size: 0 })) };

for (const args of [["-g", "*.[ch]"], ["-g", "*.{c,h}"], [".", "-E", "*.{js,ts}"], [".", "-E", "*.[ch]"], ["-g", "*["], ["-g", "*.{c,h"]]) {
  test(`fd delegates complex globs to the shared matcher: ${args.join(" ")}`, () => {
    assert.equal(evalSyncFd(["-I", ...args], "/work", path => path === "/work" ? directory : undefined), undefined);
  });
}

for (const [args, expected] of [
  [["-g", "*.[ch]"], "a.c\nb.h\n"],
  [["-g", "*.{c,h}"], "a.c\nb.h\n"],
  [[".", "-E", "*.{js,ts}"], "a.c\nb.h\nc.txt\n"],
  [[".", "-E", "*.[ch]"], "c.txt\nnested.js\nnested.ts\n"],
  [["--search-path", "/work", "nested"], "/work/nested.js\n/work/nested.ts\n"],
] as const) {
  test(`fd search parity: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    for (const name of names) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
    let stdout = "", stderr = "";
    const result = await createFdCommand().execute({ command: "fd", args, cwd: "/work", env: {}, fs:fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, expected);
    assert.equal(stderr, "");
  });
}

for (const root of ["/does-not-exist", "/file"]) {
  test(`fd rejects a non-directory search root: ${root}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array());
    let stdout = "", stderr = "";
    const result = await createFdCommand().execute({ command: "fd", args: ["foo", root], cwd: "/", env: {}, fs:fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.ok(stderr.includes(root), stderr);
  });
}

test('synchronous fd defers ignore discovery and keeps unrestricted searches fast', () => {
  const inspect = (path: string) => path === '/work' ? directory : undefined;
  // This shortcut has no environment or file reader to resolve global rules.
  assert.equal(evalSyncFd(['-e', 'txt'], '/work', inspect), undefined);
  assert.equal(evalSyncFd(['-I', '-e', 'txt'], '/work', inspect), 'c.txt\n');
  const repository: SyncFdVfsNode = { ...directory, children: [
    ...directory.children!, { name: '.git', type: 'directory', size: 0 },
  ] };
  assert.equal(evalSyncFd(['--no-global-ignore-file', '-e', 'txt'], '/work',
    path => path === '/work' ? repository : undefined), undefined);
});

// fd v10.2.0: zero disables the result cap; extension filters match a suffix,
// including dotfiles when hidden entries are enabled.
for (const [args, expected] of [
  [[], 'a.bashrc\nb.txt\n'],
  [['--max-results=0'], 'a.bashrc\nb.txt\n'],
  [['--max-results', '0'], 'a.bashrc\nb.txt\n'],
  [['--max-results=1'], 'a.bashrc\n'],
  [['-H', '-e', 'bashrc'], '.bashrc\na.bashrc\n'],
  [['-H', '-e', '.bashrc'], '.bashrc\na.bashrc\n'],
  [['-H', '-e', 'BASHRC'], '.bashrc\na.bashrc\n'],
  [['-e', 'bashrc'], 'a.bashrc\n'],
  [['-H', '-e', 'txt'], 'b.txt\n'],
  [['-H', '-e', 'missing'], ''],
] as const) {
  for (const sync of [false, true]) test(`fd result and extension limits (${sync ? 'sync' : 'async'}): ${args.join(' ')}`, async () => {
    const names = ['.bashrc', 'a.bashrc', 'b.txt'];
    const argv = ['-I', ...args];
    if (sync) {
      const directory: SyncFdVfsNode = { type: 'directory', size: 0,
        children: names.map(name => ({ name, type: 'file', size: 0 })) };
      assert.equal(evalSyncFd(argv, '/work', path => path === '/work' ? directory : undefined), expected);
      return;
    }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/work');
    for (const name of names) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
    let stdout = '', stderr = '';
    const result = await createFdCommand().execute({ command: 'fd', args: argv, cwd: '/work', env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: '' });
  });
}
