import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {mkdirFusePath, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import type {CommandContext} from "safe-bash-contracts";
import {createSshCommand, evalSyncSsh} from "./index.js";

async function setup(files: Record<string, string> = {}, maxBufferedBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, content] of Object.entries(files)) {
    await mkdirFusePath(fs, path.slice(0, path.lastIndexOf("/")) || "/", {recursive: true});
    await writeFuseFile(fs, path, new TextEncoder().encode(content));
  }
  const command = createSshCommand(maxBufferedBytes === undefined ? {} : {maxBufferedBytes});
  return {fs, async run(args: string[], env: Record<string, string> = {}, signal = new AbortController().signal) {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await command.execute({args, cwd: "/", env, fs, signal,
      stdin: (async function* () {})(), stdout: {write: async (b: Uint8Array) => {stdout.push(b.slice());}}, stderr: {write: async (b: Uint8Array) => {stderr.push(b.slice());}},
    } as unknown as CommandContext);
    return {...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString()};
  }};
}
const fields = (stdout: string) => Object.fromEntries(stdout.trimEnd().split("\n").map(line => [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)]));

test("ssh -G prints recorded OpenSSH LocalForward destination brackets", async () => {
  const {run, fs} = await setup({"/config": ""});
  // OpenSSH 9.6p1: ssh -G -F config -oForwardAgent=yes '-oLocalForward=8080 localhost:80' node.example.
  // IPv6 destinations are already bracketed; Unix socket destinations keep their path.
  for (const [destination, expected] of [
    ["localhost:80", "[localhost]:80"],
    ["127.0.0.1:80", "[127.0.0.1]:80"],
    ["[::1]:80", "[::1]:80"],
    ["/run/app:socket", "/run/app:socket"],
  ]) {
    const result = await run(["-G", "-F", "config", "-oForwardAgent=yes", `-oLocalForward=8080 ${destination}`, "node.example"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(fields(result.stdout).localforward, `8080 ${expected}`);
    assert.equal(fields(result.stdout).forwardagent, "yes");
  }
  assert.equal((await readFuseFile(fs, "/config")).byteLength, 0);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["config"]);
});

test("ssh -G applies command-line configuration and retains explicit login and port", async () => {
  const {run, fs} = await setup();
  // OpenSSH offline reference: ssh -G -F none -o User=alice -o Hostname=real.example alias.
  const result = await run(["-G", "-F", "none", "-o", "User=alice", "-o", "Hostname=real.example", "alias"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(fields(result.stdout).user, "alice");
  assert.equal(fields(result.stdout).hostname, "real.example");
  assert.equal(fields(result.stdout).host, "alias");
  assert.equal(fields(result.stdout).port, "22");
  const neighbor = await run(["-G", "-F", "none", "-p", "2222", "deploy@prod.example.com"]);
  assert.equal(neighbor.exitCode, 0, neighbor.stderr);
  assert.equal(fields(neighbor.stdout).user, "deploy");
  assert.equal(fields(neighbor.stdout).port, "2222");
  assert.equal(fields(neighbor.stdout).hostname, "prod.example.com");
  assert.equal((await readFuseDirectory(fs, "/")).length, 0);
});

test("ssh resolves Host patterns, includes, first values and additive identities", async () => {
  const config = 'Host alias !excluded\n HostName real.example\n User fileuser\n IdentityFile "keys/first key"\n Include /parts/*.conf\nHost *\n User fallback\n Port 2200\n BatchMode yes\n';
  const {run, fs} = await setup({"/config": config, "/parts/10.conf": "ServerAliveInterval 30\nIdentityFile keys/second\n", "/parts/20.conf": "ServerAliveInterval 99\n"});
  const result = await run(["-G", "-F", "config", "-o", "User=alice", "-p2222", "alias"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const values = fields(result.stdout);
  assert.equal(values.user, "alice");
  assert.equal(values.hostname, "real.example");
  assert.equal(values.port, "2222");
  assert.equal(values.batchmode, "yes");
  assert.equal(values.serveraliveinterval, "30");
  assert.ok(result.stdout.includes("identityfile keys/first key\nidentityfile keys/second\n"));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/config")), config);
  const excluded = await run(["-G", "-Fconfig", "excluded"]);
  assert.equal(fields(excluded.stdout).user, "fallback");
  assert.equal(fields(excluded.stdout).hostname, "excluded");
});

test("ssh loads virtual user and system defaults and -F none disables both", async () => {
  const {run} = await setup({"/home/alice/.ssh/config": "Host *\n User deploy\n", "/etc/ssh/ssh_config": "Host *\n Port 2200\n User system\n"});
  const result = await run(["-G", "alias"], {HOME: "/home/alice", USER: "alice"});
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(fields(result.stdout).user, "deploy");
  assert.equal(fields(result.stdout).port, "2200");
  const disabled = await run(["-G", "-Fnone", "alias"], {HOME: "/home/alice", USER: "alice"});
  assert.equal(fields(disabled.stdout).user, "alice");
  assert.equal(fields(disabled.stdout).port, "22");
  assert.equal(evalSyncSsh(["-G", "alias"]), undefined, "sync execution must not bypass virtual config");
});

test("ssh reports common options and applies the same settings to offline commands", async () => {
  const {run} = await setup({"/config": "Host alias\n HostName %h.example\n User alice\n Port 2222\n"});
  const result = await run(["-G", "-Fnone", "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=15", "-o", "ForwardAgent=yes", "-o", "UserKnownHostsFile=/hosts /hosts2", "-o", "ProxyCommand=echo %h %p", "alias"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(fields(result.stdout).stricthostkeychecking, "false");
  assert.equal(fields(result.stdout).connecttimeout, "15");
  assert.equal(fields(result.stdout).forwardagent, "yes");
  assert.equal(fields(result.stdout).userknownhostsfile, "/hosts /hosts2");
  assert.equal(fields(result.stdout).proxycommand, "echo %h %p");
  assert.deepEqual(await run(["-F/config", "alias", "echo", "ok"]), {exitCode: 0, stdout: "ssh:alice@alias.example:2222 echo ok\n", stderr: ""});
});

test("ssh -Q lists recorded key algorithms without requiring a destination or files", async () => {
  const {run, fs} = await setup();
  const result = await run(["-Q", "key"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  for (const key of ["ssh-ed25519", "ssh-ed25519-cert-v01@openssh.com", "ecdsa-sha2-nistp256", "ssh-rsa"]) assert.ok(result.stdout.split("\n").includes(key));
  assert.equal(evalSyncSsh(["-Qkey"]), result.stdout);
  const invalid = await run(["-Q", "bogus"]);
  assert.equal(invalid.exitCode, 255);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, 'Unsupported query "bogus"\r\n');
  assert.equal((await readFuseDirectory(fs, "/")).length, 0);
});

test("ssh -Q mac matches the recorded OpenSSH inventory without changing defaults or files", async () => {
  const config = "Host *\n User alice\n";
  const {run, fs} = await setup({"/config": config});
  const before = await readFuseDirectory(fs, "/");
  // Recorded OpenSSH 9.6 output; the same inventory is present in OpenSSH 9.8 mac.c.
  const stdout = "hmac-sha1\nhmac-sha1-96\nhmac-sha2-256\nhmac-sha2-512\nhmac-md5\nhmac-md5-96\numac-64@openssh.com\numac-128@openssh.com\nhmac-sha1-etm@openssh.com\nhmac-sha1-96-etm@openssh.com\nhmac-sha2-256-etm@openssh.com\nhmac-sha2-512-etm@openssh.com\nhmac-md5-etm@openssh.com\nhmac-md5-96-etm@openssh.com\numac-64-etm@openssh.com\numac-128-etm@openssh.com\n";
  assert.deepEqual(await run(["-Q", "mac"]), {exitCode: 0, stdout, stderr: ""});
  assert.equal((await run(["-Q", "MACs"])).stdout, stdout);
  assert.equal(evalSyncSsh(["-Qmac"]), stdout);
  const defaults = await run(["-G", "-Fnone", "alias"]);
  assert.equal(defaults.exitCode, 0, defaults.stderr);
  assert.equal(fields(defaults.stdout).macs, "umac-64-etm@openssh.com,umac-128-etm@openssh.com,hmac-sha2-256-etm@openssh.com,hmac-sha2-512-etm@openssh.com,hmac-sha1-etm@openssh.com,umac-64@openssh.com,umac-128@openssh.com,hmac-sha2-256,hmac-sha2-512,hmac-sha1");
  await assert.rejects(run(["-Q", "mac"], {}, AbortSignal.abort()));
  const bounded = await setup({}, 32);
  assert.deepEqual(await bounded.run(["-Q", "mac"]), {
    exitCode: 255, stdout: "", stderr: "ssh: output exceeds maximum buffered size of 32 bytes\n",
  });
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/config")), config);
});

test("ssh -Q sig matches recorded OpenSSH signature names including WebAuthn", async () => {
  const {run, fs} = await setup({"/config": "Host *\n User alice\n"});
  const before = await readFuseFile(fs, "/config");
  const directory = await readFuseDirectory(fs, "/");
  // Recorded OpenSSH 9.6 output; OpenSSH 9.8 retains the WebAuthn identifier.
  const stdout = "ssh-ed25519\nsk-ssh-ed25519@openssh.com\necdsa-sha2-nistp256\necdsa-sha2-nistp384\necdsa-sha2-nistp521\nsk-ecdsa-sha2-nistp256@openssh.com\nwebauthn-sk-ecdsa-sha2-nistp256@openssh.com\nssh-dss\nssh-rsa\nrsa-sha2-256\nrsa-sha2-512\n";
  assert.deepEqual(await run(["-Q", "sig"]), {exitCode: 0, stdout, stderr: ""});
  assert.equal(evalSyncSsh(["-Qsig"]), stdout);
  assert.equal((await run(["-Q", "CASignatureAlgorithms"])).stdout, stdout);
  const keys = await run(["-Q", "key-plain"]);
  assert.equal(keys.exitCode, 0, keys.stderr);
  assert.ok(!keys.stdout.includes("webauthn-"), "WebAuthn is a signature name, not a public-key name");
  await assert.rejects(run(["-Q", "sig"], {}, AbortSignal.abort()));
  const bounded = await setup({}, 32);
  assert.deepEqual(await bounded.run(["-Q", "sig"]), {
    exitCode: 255, stdout: "", stderr: "ssh: output exceeds maximum buffered size of 32 bytes\n",
  });
  assert.deepEqual(await readFuseFile(fs, "/config"), before);
  assert.deepEqual(await readFuseDirectory(fs, "/"), directory);
});

test("ssh rejects malformed, unknown and unsafe config instead of ignoring it", async () => {
  const {run} = await setup({"/config": "Host *\n Match exec touch /escaped\n User alice\n"});
  for (const option of ["UnknownOption=yes", "User", 'User="unterminated', "BatchMode=maybe", "ConnectTimeout=-1", "User=alice bob"]) {
    const result = await run(["-G", "-o", option, "alias"]);
    assert.equal(result.exitCode, 255, option);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
  assert.equal((await run(["-G", "-F", "/missing", "alias"])).exitCode, 255);
  const unsafe = await run(["-G", "-F", "/config", "alias"]);
  assert.equal(unsafe.exitCode, 255);
  assert.ok(unsafe.stderr.includes("exec"));
});

test("ssh bounds configuration reads and include recursion and preserves cancellation", async () => {
  const {run} = await setup({"/large": "#".repeat(64), "/cycle": "Include /cycle\n"}, 32);
  const large = await run(["-G", "-F/large", "alias"]);
  assert.equal(large.exitCode, 255);
  assert.ok(large.stderr.includes("maximum buffered size"));
  assert.equal((await run(["-G", "-F/cycle", "alias"])).exitCode, 255);
  const controller = new AbortController();
  const reason = new Error("stop"); controller.abort(reason);
  await assert.rejects(run(["-G", "alias"], {}, controller.signal), error => error === reason);
});

test("ssh preserves service ports, login precedence, Match and algorithm selection", async () => {
  const {run} = await setup({"/etc/services": "ssh 22/tcp\ncustom 2200/tcp aliasport\n", "/config": "Host alias\n User first\nMatch originalhost alias user first\n Port aliasport\nMatch all\n ServerAliveInterval 20\n"});
  const matched = await run(["-G", "-F/config", "alias"]);
  assert.equal(matched.exitCode, 0, matched.stderr);
  assert.equal(fields(matched.stdout).port, "2200");
  assert.equal(fields(matched.stdout).serveraliveinterval, "20");
  const selected = await run(["-G", "-Fnone", "-oUser=first", "-lsecond", "-paliasport", "-caes128-ctr", "-oHostKeyAlgorithms=+ssh-rsa", "third@alias"]);
  assert.equal(selected.exitCode, 0, selected.stderr);
  assert.equal(fields(selected.stdout).user, "first");
  assert.equal(fields(selected.stdout).port, "2200");
  assert.equal(fields(selected.stdout).ciphers, "aes128-ctr");
  assert.ok(fields(selected.stdout).hostkeyalgorithms!.endsWith(",ssh-rsa"));
  const removed = await run(["-G", "-Fnone", "-oCiphers=-aes*", "alias"]);
  assert.equal(fields(removed.stdout).ciphers, "chacha20-poly1305@openssh.com");
  const bad = await run(["-G", "-Fnone", "-oCiphers=unknown", "alias"]);
  assert.equal(bad.exitCode, 255);
  assert.deepEqual(await run(["-p", "invalid", "alias"]), {exitCode: 255, stdout: "", stderr: "Bad port 'invalid'\n"});
  assert.deepEqual(await run(["-V"]), {exitCode: 0, stdout: "", stderr: "OpenSSH_9.8p1, OpenSSL 3.3.2 3 Sep 2024\n"});
  assert.equal((await run(["-Q", "Ciphers"])).stdout, (await run(["-Q", "cipher"])).stdout);
});

test("ssh rejects non-query object names and bounds query output", async () => {
  const {run} = await setup();
  for (const name of ["constructor", "toString", "__proto__"]) {
    assert.equal(evalSyncSsh(["-Q", name]), undefined);
    assert.deepEqual(await run(["-Q", name]), {exitCode: 255, stdout: "", stderr: `Unsupported query "${name}"\r\n`});
  }
  const bounded = await setup({}, 32);
  const result = await bounded.run(["-Q", "key"]);
  assert.equal(result.exitCode, 255);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("maximum buffered size"));
});
