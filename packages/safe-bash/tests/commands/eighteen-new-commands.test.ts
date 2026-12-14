import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, Shell, agentCommands } from "../../src/index.js";

test("Shell executes built-in identity, filesystem and platform commands over VFS", async t => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands({ muscleMemory: true }));
  t.after(() => shell.dispose());

  // 1. Identity & platform shims (mentioning Sandbox and VFS-ish/GNU)
  const idOut = await shell.exec("id && whoami && uname -a && hostname && nproc");
  assert.equal(idOut.exitCode, 0, idOut.stderr);
  assert.match(idOut.stdout, /uid=1000\(sandbox\)/);
  assert.match(idOut.stdout, /\bsandbox\b/);
  assert.match(idOut.stdout, /Sandbox.*VFS-ish\/GNU/);

  // 3. df over VFS
  const dfRes = await shell.exec("df -h -T /");
  assert.equal(dfRes.exitCode, 0, dfRes.stderr);
  assert.match(dfRes.stdout, /Filesystem\s+Type\s+Size/);
  assert.match(dfRes.stdout, /vfs/);

  // 4. Small GNU coreutils + checksum/compression + locale
  const utilsRes = await shell.exec(`
    yes "ping" | head -n 2
    shuf -i 10-10
    printf "hello" | dd bs=1 count=5 status=none
    echo ""
    numfmt --to=iec 2048
    FOO=world bash -c 'echo "hello $FOO" | envsubst'
    cal 9 1752 | head -n 1
    pathchk /valid/path
    getconf PAGESIZE
    printf "abc" | sha512sum
    printf "compress-me" | bzip2 -c | bunzip2 -c
    echo ""
    locale -a | head -n 3
    locale charmap
  `);
  assert.equal(utilsRes.exitCode, 0, utilsRes.stderr);
  assert.equal(utilsRes.stderr, "");
  const lines = utilsRes.stdout.trim().split("\n");
  assert.equal(lines[0], "ping");
  assert.equal(lines[1], "ping");
  assert.equal(lines[2], "10");
  assert.equal(lines[3], "hello");
  assert.equal(lines[4], "2.0K");
  assert.equal(lines[5], "hello world");
  assert.match(lines[6]!, /September 1752/);
  assert.equal(lines[7], "4096");
  assert.match(lines[8]!, /^ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f\s+-$/);
  assert.equal(lines[9], "compress-me");
  assert.equal(lines[10], "C");
  assert.equal(lines[13], "UTF-8");
});


test("ncal formats leap-year February", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands({ muscleMemory: true }));
  t.after(() => shell.dispose());
  const result = await shell.exec("ncal 2 2024 | head -n 1");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /February 2024/);
});
