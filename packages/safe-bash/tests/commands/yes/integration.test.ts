import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { dirname } from "node:path";
import test from "node:test";
import { agentCommands, createMemoryFuseFileSystem, Shell } from "../../../src/index.js";
import { yesCommands } from "../../../src/commands/yes/index.js";

const pipelines = [
  "yes | head -n 3; printf 'status:%s\\n' \"${PIPESTATUS[@]}\"",
  "set -o pipefail; yes hello world | head -c 19; printf '\\nstatus:%s\\n' \"${PIPESTATUS[@]}\"",
  "yes '' '' | head -c 7; printf '\\nstatus:%s\\n' \"${PIPESTATUS[@]}\"",
  "yes -- --help | head -n 2; printf 'status:%s\\n' \"${PIPESTATUS[@]}\"",
  "yes | head -c 0; printf 'status:%s\\n' \"${PIPESTATUS[@]}\"",
  "yes -n | cat; printf 'status:%s\\n' \"${PIPESTATUS[@]}\"",
];

test("bare shells gain yes through the default agent preset", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) });
  try {
    assert.equal((await shell.exec("command -v yes")).exitCode, 1);
    shell.use(agentCommands());
    const result = await shell.exec("yes ready | head -n 2");
    assert.equal(result.stdout, "ready\nready\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  } finally {
    await shell.dispose();
  }
});

test("default agent yes supports explicit plugin replacement", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  try {
    assert.equal((await shell.exec("command -v yes")).exitCode, 0);
    assert.equal((await shell.exec("yes --help")).exitCode, 0);
    shell.use(yesCommands({ replace: true }));
    const result = await shell.exec("yes explicit | head -n 1");
    assert.equal(result.stdout, "explicit\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  } finally {
    await shell.dispose();
  }
});

test("a VFS script can consume yes and continue after its producer closes", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/job.sh", new TextEncoder().encode("yes item | head -n 2 > /work/items\ncat /work/items\nprintf done\\\\n\n"));
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const result = await shell.exec("sh /work/job.sh");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "item\nitem\ndone\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/items")), "item\nitem\n");
  } finally {
    await shell.dispose();
  }
});

test("independent GNU yes shell comparisons preserve bytes, diagnostics and pipeline statuses", async context => {
  const binary = process.env.SAFE_BASH_YES_GNU_ORACLE;
  if (!binary) {
    context.skip("Requires SAFE_BASH_YES_GNU_ORACLE pointing to GNU coreutils 9.7 yes");
    return;
  }
  const version = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 2000 });
  assert.ifError(version.error);
  assert.equal(version.status, 0);
  assert.equal(version.stdout.split("\n")[0], "yes (GNU coreutils) 9.7");
  for (const source of pipelines) {
    const native: SpawnSyncReturns<Buffer> = spawnSync("/bin/bash", ["--noprofile", "--norc", "-c", source], {
      env: { PATH: `${dirname(binary)}:/usr/bin:/bin`, LC_ALL: "C", TZ: "UTC" },
      timeout: 2000,
      maxBuffer: 128 * 1024,
    });
    assert.ifError(native.error);
    assert.equal(native.signal, null);
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
    try {
      const virtual = await shell.exec(source);
      assert.equal(virtual.exitCode, native.status, source);
      assert.deepEqual(Buffer.from(virtual.stdoutBytes), native.stdout, source);
      assert.deepEqual(Buffer.from(virtual.stderrBytes), native.stderr, source);
    } finally {
      await shell.dispose();
    }
  }
});
