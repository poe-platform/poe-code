import assert from "node:assert/strict";
import test from "node:test";
import {readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/shell.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {sshCommands} from "../../src/commands/ssh/index.js";

// OpenSSH rejects an Ed25519 key-pair field declaring 65 bytes instead of 64.
test("bundled SSH rejects oversized private fields in commands and substitutions", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(sshCommands());
  t.after(() => shell.dispose());
  assert.equal((await shell.exec("ssh-keygen -q -t ed25519 -N '' -f /key")).exitCode, 0);
  const valid = await shell.exec("ssh-keygen -y -f /key");
  assert.equal(valid.exitCode, 0, valid.stderr);
  assert.equal(valid.stdout, new TextDecoder().decode(await readFuseFile(fs, "/key.pub")));
  const raw = Buffer.from(new TextDecoder().decode(await readFuseFile(fs, "/key")).split("\n").filter(line => !line.startsWith("-----")).join(""), "base64");
  assert.equal(raw.readUInt32BE(157), 64);
  raw.writeUInt32BE(65, 157);
  const base64 = raw.toString("base64"), lines: string[] = [];
  for (let i = 0; i < base64.length; i += 70) lines.push(base64.slice(i, i + 70));
  const key = new TextEncoder().encode("-----BEGIN OPENSSH PRIVATE KEY-----\n" + lines.join("\n") + "\n-----END OPENSSH PRIVATE KEY-----\n");
  await writeFuseFile(fs, "/key", key);
  await writeFuseFile(fs, "/message", new TextEncoder().encode("message"));
  const before = await readFuseDirectory(fs, "/");
  for (const [command, exitCode] of [
    ["ssh-keygen -y -f /key", 255],
    ["for i in 1 2 3; do out=$(ssh-keygen -y -f /key); status=$?; done; exit \"$status\"", 255],
    ["ssh-keygen -Y sign -n file -f /key /message", 1],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("invalid OpenSSH private key"), result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/key"), key);
    assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  }
});
