import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { standardCommands } from "../../src/commands/index.js";

for (const assignment of [
  "PATH=$PATH",
  "PATH=/other",
  "PATH+=:",
  "export PATH=$PATH",
  "declare PATH=$PATH",
  'read -r PATH <<< "$PATH"',
  'printf -v PATH %s "$PATH"',
  'for PATH in "$PATH"; do :; done',
  "declare -n pathref=PATH; pathref=$PATH",
  "PATH=$PATH :",
  "f() { local PATH=$PATH; }; f",
]) {
  test(`PATH assignment clears the command hash table: ${assignment}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/a");
    await mkdirFusePath(fs, "/b");
    for (const directory of ["a", "b"]) {
      await writeFuseFile(fs, `/${directory}/tool`, new TextEncoder().encode("#!/bin/sh\n"), { mode: 0o755 });
    }
    const shell = new Shell({ fs: fs, env: { PATH: "/a" } }).use(standardCommands());
    const result = await shell.exec(`hash -p /b/tool tool; ${assignment}; hash -l; hash -t tool; echo "after=$?"`);
    assert.equal(result.stdout, "after=1\n");
    assert.match(result.stderr, /hash: tool: not found\n$/);
    assert.equal(result.exitCode, 0);
  });
}

test("PATH assignment in a subshell clears only the child hash table", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { PATH: "/a" } });
  const result = await shell.exec("hash -p /b/tool tool; (PATH=$PATH; hash -l); hash -t tool");
  assert.equal(result.stdout, "/b/tool\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const [declaration, expected] of [
  ["declare PATH", "selected\n"],
  ["declare -x PATH", "selected\n"],
  ["typeset PATH", "selected\n"],
  ["readonly PATH; declare PATH", "selected\n"],
  ["f() { local -I PATH; job; }; f", "selected\nselected\n"],
  ["export PATH", "alternate\n"],
  ["declare -p PATH >/dev/null", "alternate\n"],
  ["declare -n pathref=PATH; declare pathref", "alternate\n"],
] as const) {
  test(`PATH declaration selects the expected executable: ${declaration}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/job", new TextEncoder().encode("#!/bin/bash\necho selected\n"), { mode: 0o755 });
    await writeFuseFile(fs, "/work/alt", new TextEncoder().encode("#!/bin/bash\necho alternate\n"), { mode: 0o755 });
    const shell = new Shell({ fs, cwd: "/work", env: { PATH: ".:/bin" } }).use(standardCommands());
    try {
      const result = await shell.exec(`hash -p ./alt job; ${declaration}; job`);
      assert.equal(result.stdout, expected);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    } finally {
      await shell.dispose();
    }
  });
}

test("unrelated assignments and export without assignment preserve pinned commands", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { PATH: "/a" } });
  const result = await shell.exec("hash -p /b/tool tool; other=value; export PATH; hash -t tool");
  assert.equal(result.stdout, "/b/tool\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("rejected readonly PATH assignments preserve pinned commands", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { PATH: "/a" } });
  const result = await shell.exec("hash -p /b/tool tool; readonly PATH; export PATH=/other; hash -t tool");
  assert.equal(result.stdout, "/b/tool\n");
  assert.match(result.stderr, /PATH: readonly variable\n$/);
  assert.equal(result.exitCode, 0);
});
