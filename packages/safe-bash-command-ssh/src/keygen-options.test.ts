import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {readFuseDirectory, readFuseFile, statFusePath, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import type {CommandContext} from "safe-bash-contracts";
import {createSshKeygenCommand} from "./index.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
function setup(env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  const command = createSshKeygenCommand();
  const run = async (args: string[]) => {
    let stdout = "", stderr = "";
    const result = await command.execute({
      fs, args, cwd: "/", env, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: {async write(bytes: Uint8Array) {stdout += decoder.decode(bytes);}},
      stderr: {async write(bytes: Uint8Array) {stderr += decoder.decode(bytes);}},
    } as unknown as CommandContext);
    return {...result, stdout, stderr};
  };
  return {fs, run};
}

test("keygen uses the virtual home and identity for default keys and inspection", async () => {
  const {fs, run} = setup({HOME: "/users/alice", USER: "alice", LOGNAME: "ignored", HOSTNAME: "workstation"});
  assert.deepEqual(await run(["-q", "-N", ""]), {exitCode: 0, stdout: "", stderr: ""});
  const publicKey = decoder.decode(await readFuseFile(fs, "/users/alice/.ssh/id_ed25519.pub"));
  assert.ok(publicKey.endsWith(" alice@workstation\n"));
  assert.equal((await statFusePath(fs, "/users/alice/.ssh/id_ed25519")).mode! & 0o777, 0o600);
  for (const args of [["-y"], ["-y", "-f", "~/.ssh/id_ed25519"]]) {
    assert.deepEqual(await run(args), {exitCode: 0, stdout: publicKey, stderr: ""});
  }
  const fingerprint = await run(["-l"]);
  assert.equal(fingerprint.exitCode, 0, fingerprint.stderr);
  assert.ok(fingerprint.stdout.endsWith(" alice@workstation (ED25519)\n"));
  assert.deepEqual(await run(["-l", "-f", "~/.ssh/id_ed25519.pub"]), fingerprint);
  await writeFuseFile(fs, "/users/alice/.ssh/known_hosts", encoder.encode("example.test " + publicKey));
  for (const args of [["-q", "-F", "example.test"], ["-qFexample.test", "-f~/.ssh/known_hosts"]]) {
    assert.deepEqual(await run(args), {exitCode: 0, stdout: "example.test " + publicKey, stderr: ""});
  }
  await assert.rejects(statFusePath(fs, "/home/user"));
});

test("keygen accepts bundled flags and attached values while preserving explicit comments", async () => {
  const {fs, run} = setup({USER: "alice", HOSTNAME: "workstation"});
  // OpenSSH short-option contract: -qt ed25519 and -qted25519 equal -q -t ed25519.
  assert.deepEqual(await run(["-qted25519", "-f/key", "-C", "", "-N", ""]), {exitCode: 0, stdout: "", stderr: ""});
  const publicKey = decoder.decode(await readFuseFile(fs, "/key.pub"));
  assert.ok(!publicKey.includes("alice@workstation"));
  assert.deepEqual(await run(["-qyf/key"]), {exitCode: 0, stdout: publicKey, stderr: ""});
  const fingerprint = await run(["-qlf/key.pub"]);
  assert.equal(fingerprint.exitCode, 0, fingerprint.stderr);
  assert.ok(fingerprint.stdout.startsWith("256 SHA256:"));
  assert.deepEqual(await run(["-qcf/key", "-Calice@example.test"]), {exitCode: 0, stdout: "", stderr: ""});
  assert.ok((await run(["-yf/key"])).stdout.endsWith(" alice@example.test\n"));
});

test("keygen keeps deterministic sandbox fallbacks and honors LOGNAME", async () => {
  for (const [env, comment] of [[{}, "user@safe-bash"], [{LOGNAME: "bob"}, "bob@safe-bash"]] as const) {
    const {fs, run} = setup(env);
    const result = await run(["-N", ""]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.includes("Your identification has been saved in /home/user/.ssh/id_ed25519\n"));
    assert.equal(result.stderr, "");
    assert.ok(decoder.decode(await readFuseFile(fs, "/home/user/.ssh/id_ed25519.pub")).endsWith(` ${comment}\n`));
  }
});

test("keygen rejects incomplete and unknown bundled flags before creating files", async () => {
  for (const args of [["-qf"], ["-qt"], ["-q?"], ["-qf/key", "-N"], ["-qf/key", "--unknown"]]) {
    const {fs, run} = setup();
    const result = await run(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  }
});
