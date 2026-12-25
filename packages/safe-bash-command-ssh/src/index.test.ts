import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createHash, createHmac, createPrivateKey, createPublicKey, verify} from "node:crypto";
import {RustHash} from "safe-bash-checksum-engine/hash";
import {readFileSync} from "node:fs";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext, CommandDefinition } from "safe-bash-contracts";
import { createSshCommand, createSshKeygenCommand, settings } from "./index.js";

async function runCmd(
  cmd: CommandDefinition,
  fs: FuseFileSystem,
  args: string[],
  stdinText = "",
  signal = new AbortController().signal,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const stdoutChunks: Uint8Array[] = [];
  const stderrChunks: Uint8Array[] = [];
  const stdinBytes = new TextEncoder().encode(stdinText);
  const ctx = {
    args,
    cwd: "/",
    env: {},
    fs,
    signal,
    stdin: (async function* () {
      if (stdinBytes.byteLength > 0) yield stdinBytes;
    })(),
    stdout: {
      async write(chunk: Uint8Array) {
        stdoutChunks.push(new Uint8Array(chunk));
      },
    },
    stderr: {
      async write(chunk: Uint8Array) {
        stderrChunks.push(new Uint8Array(chunk));
      },
    },
  } as unknown as CommandContext;

  const res = await cmd.execute(ctx);
  const concat = (arr: Uint8Array[]) => {
    const len = arr.reduce((a, b) => a + b.byteLength, 0);
    const out = new Uint8Array(len);
    let off = 0;
    for (const c of arr) {
      out.set(c, off);
      off += c.byteLength;
    }
    return new TextDecoder().decode(out);
  };
  return {
    exitCode: res.exitCode,
    stdout: concat(stdoutChunks),
    stderr: concat(stderrChunks),
  };
}

test("ssh and ssh-keygen export standard contract and settings", () => {
  assert.equal(createSshCommand().name, "ssh");
  assert.equal(createSshKeygenCommand().name, "ssh-keygen");
  assert.equal(settings().maxBufferedBytes, Infinity);
});

test("ssh-keygen rejects unsupported and incomplete options without creating keys", async () => {
  for (const args of [["--help"], ["--unknown"], ["-f"], ["-f", "/key", "--unknown"]]) {
    const fs = createMemoryFuseFileSystem();
    const result = await runCmd(createSshKeygenCommand(), fs, args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("unsupported option"));
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  }
});

test("ssh-keygen rejects unknown signature actions without creating directories or keys", async () => {
  for (const action of ["unknown", "", "SIGN"]) {
    const fs = createMemoryFuseFileSystem();
    const result = await runCmd(createSshKeygenCommand(), fs, ["-Y", action, "-f", "/new/key"]);
    assert.deepEqual(result, {
      exitCode: 1, stdout: "", stderr: `ssh-keygen: unsupported operation for -Y: "${action}"\n`,
    });
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  }
});

test("ssh-keygen matches allowed principals without a signature or filesystem writes", async () => {
  const fs = createMemoryFuseFileSystem();
  const { publicKey } = JSON.parse(readFileSync(new URL("../tests/fixtures/sshsig.json", import.meta.url), "utf8"));
  const allowed = new TextEncoder().encode([
    `# alice@example.com ${publicKey}`,
    `alice@example.com ${publicKey}`,
    `bob,?lice@*.com namespaces="file" ${publicKey}`,
    `*,!alice@example.com ${publicKey}`,
  ].join("\n") + "\n");
  await writeFuseFile(fs, "/allowed", allowed);
  const before = await readFuseDirectory(fs, "/");
  const command = createSshKeygenCommand();
  // Recorded OpenSSH output: matching principal lists, in file order; no namespace is required.
  assert.deepEqual(await runCmd(command, fs, ["-Y", "match-principals", "-I", "alice@example.com", "-f", "/allowed"]), {
    exitCode: 0, stdout: "alice@example.com\nbob,?lice@*.com\n", stderr: "",
  });
  await writeFuseFile(fs, "/allowed", new TextEncoder().encode(`bob ${publicKey}\n`));
  const unmatched = await runCmd(command, fs, ["-Y", "match-principals", "-I", "alice", "-f", "/allowed"]);
  // Recorded OpenSSH 9.6/9.8 no-match status: SSH_ERR_KEY_NOT_FOUND (-46) modulo 256.
  assert.deepEqual(unmatched, { exitCode: 210, stdout: "", stderr: "No principal matched.\n" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/allowed")), `bob ${publicKey}\n`);
  await writeFuseFile(fs, "/allowed", allowed);
  for (const args of [
    ["-Y", "match-principals"],
    ["-Y", "match-principals", "-I", "alice"],
    ["-Y", "match-principals", "-f", "/allowed"],
    ["-Y", "match-principals", "-I", "alice", "-f", "/new/allowed"],
  ]) {
    const result = await runCmd(command, fs, args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
  const bounded = await runCmd(createSshKeygenCommand({ maxBufferedBytes: 16 }), fs,
    ["-Y", "match-principals", "-I", "alice", "-f", "/allowed"]);
  assert.deepEqual(bounded, {
    exitCode: 1, stdout: "", stderr: "ssh-keygen: input exceeds maximum buffered size of 16 bytes\n",
  });
  await assert.rejects(runCmd(command, fs,
    ["-Y", "match-principals", "-I", "alice", "-f", "/allowed"], "", AbortSignal.abort()));
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  assert.deepEqual(await readFuseFile(fs, "/allowed"), allowed);
});

test("ssh-keygen finds each allowed principal on its own line without changing match-principals", async () => {
  const fs = createMemoryFuseFileSystem();
  const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/sshsig.json", import.meta.url), "utf8"));
  const files = {
    "/allowed": `alice,bob ${fixture.publicKey}\n`,
    "/signature": fixture.vectors[0].armor,
    "/unmatched": `# alice,bob ${fixture.publicKey}\n`,
  };
  for (const [path, content] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(content));
  const before = await readFuseDirectory(fs, "/");
  const command = createSshKeygenCommand();
  const args = ["-Y", "find-principals", "-f", "/allowed", "-s", "/signature"];
  // Recorded OpenSSH output: find splits the list; match retains it.
  assert.deepEqual(await runCmd(command, fs, args), { exitCode: 0, stdout: "alice\nbob\n", stderr: "" });
  assert.deepEqual(await runCmd(command, fs, ["-Y", "match-principals", "-I", "alice", "-f", "/allowed"]), {
    exitCode: 0, stdout: "alice,bob\n", stderr: "",
  });
  assert.deepEqual(await runCmd(command, fs, ["-Y", "find-principals", "-f", "/unmatched", "-s", "/signature"]), {
    exitCode: 1, stdout: "", stderr: "",
  });
  const bounded = await runCmd(createSshKeygenCommand({ maxBufferedBytes: 16 }), fs, args);
  assert.equal(bounded.exitCode, 1);
  assert.equal(bounded.stdout, "");
  assert.ok(bounded.stderr.includes("maximum buffered size of 16 bytes"));
  await assert.rejects(runCmd(command, fs, args, "", AbortSignal.abort()));
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  for (const [path, content] of Object.entries(files)) assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), content);
});

test("ssh-keygen generates Rust Ed25519 keys compatible with public keys, fingerprints and SSHSIG", async t => {
  for (const method of ["generateKey", "exportKey"] as const) {
    t.mock.method(crypto.subtle, method, () => { throw new Error("WebCrypto key generation unavailable"); });
  }
  const fs = createMemoryFuseFileSystem();
  const keygen = createSshKeygenCommand();

  const gen = await runCmd(keygen, fs, [
    "-t",
    "ed25519",
    "-f",
    "/home/user/.ssh/id_ed25519",
    "-C",
    "alice@example.com",
    "-N",
    "",
  ]);
  assert.equal(gen.exitCode, 0);
  assert.match(gen.stdout, /SHA256:/);

  const derived = await runCmd(keygen, fs, ["-y", "-f", "/home/user/.ssh/id_ed25519"]);
  assert.equal(derived.exitCode, 0);
  const pubOnDisk = new TextDecoder().decode(await readFuseFile(fs, "/home/user/.ssh/id_ed25519.pub"));
  assert.equal(derived.stdout.trim(), pubOnDisk.trim());

  const fpRes = await runCmd(keygen, fs, ["-l", "-f", "/home/user/.ssh/id_ed25519.pub"]);
  assert.equal(fpRes.exitCode, 0);
  assert.match(fpRes.stdout, /^256 SHA256:/);

  // Sign and verify payload with SSHSIG (-Y sign / -Y verify)
  await writeFuseFile(fs, "/commit.txt", new TextEncoder().encode("tree 12345\nauthor Alice\n\nsigned commit\n"));
  await writeFuseFile(fs,
    "/allowed_signers",
    new TextEncoder().encode(`alice@example.com ${pubOnDisk.trim()}\n`),
  );

  const signRes = await runCmd(keygen, fs, [
    "-Y",
    "sign",
    "-f",
    "/home/user/.ssh/id_ed25519",
    "-n",
    "git",
    "/commit.txt",
  ]);
  assert.equal(signRes.exitCode, 0);

  const principalsRes = await runCmd(keygen, fs, [
    "-Y",
    "find-principals",
    "-f",
    "/allowed_signers",
    "-s",
    "/commit.txt.sig",
  ]);
  assert.equal(principalsRes.exitCode, 0);
  assert.equal(principalsRes.stdout.trim(), "alice@example.com");

  const verifyRes = await runCmd(
    keygen,
    fs,
    [
      "-Y",
      "verify",
      "-f",
      "/allowed_signers",
      "-I",
      "alice@example.com",
      "-n",
      "git",
      "-s",
      "/commit.txt.sig",
    ],
    "tree 12345\nauthor Alice\n\nsigned commit\n",
  );
  assert.equal(verifyRes.exitCode, 0);
  assert.match(verifyRes.stdout, /Good "git" signature for alice@example\.com with ED25519 key SHA256:/);
});


test("SSHSIG authorization checks identity, namespace, key and comment lines", async () => {
  const fs = createMemoryFuseFileSystem();
  const cmd = createSshKeygenCommand();
  assert.equal((await runCmd(cmd, fs, ["-f", "/key"])).exitCode, 0);
  assert.equal((await runCmd(cmd, fs, ["-f", "/other"])).exitCode, 0);
  await writeFuseFile(fs, "/message", new TextEncoder().encode("message"));
  assert.equal((await runCmd(cmd, fs, ["-Y", "sign", "-f", "/key", "-n", "git", "/message"])).exitCode, 0);
  const pub = new TextDecoder().decode(await readFuseFile(fs, "/key.pub")).trim();
  const other = new TextDecoder().decode(await readFuseFile(fs, "/other.pub")).trim();
  const verify = ["-Y", "verify", "-f", "/allowed", "-I", "alice@example.com", "-n", "git", "-s", "/message.sig"];
  for (const line of ["", `# alice@example.com ${pub}`, `bob@example.com ${pub}`, `alice@example.com ${other}`, `alice@example.com namespaces="file" ${pub}`, `alice@example.com cert-authority ${pub}`, `alice@example.com unknown-option ${pub}`, `*,!alice@example.com ${pub}`]) {
    await writeFuseFile(fs, "/allowed", new TextEncoder().encode(line));
    const result = await runCmd(cmd, fs, verify, "message");
    assert.notEqual(result.exitCode, 0, line);
    assert.equal(result.stdout, "Could not verify signature.\n");
  }
  for (const line of [`alice@example.com ${pub}`, `bob,?lice@*.com namespaces="file,git" ${pub}`]) {
    await writeFuseFile(fs, "/allowed", new TextEncoder().encode(line));
    assert.equal((await runCmd(cmd, fs, verify, "message")).exitCode, 0, line);
  }
  const wrongNamespace = [...verify];
  wrongNamespace[7] = "file";
  assert.notEqual((await runCmd(cmd, fs, wrongNamespace, "message")).exitCode, 0);
  for (const missing of ["-f", "-I", "-n"]) {
    const args = [...verify];
    args.splice(args.indexOf(missing), 2);
    assert.notEqual((await runCmd(cmd, fs, args, "message")).exitCode, 0, missing);
  }
  await writeFuseFile(fs, "/allowed", new TextEncoder().encode(`  # alice@example.com ${pub}`));
  assert.notEqual((await runCmd(cmd, fs, ["-Y", "find-principals", "-f", "/allowed", "-s", "/message.sig"])).exitCode, 0);
});

test("ssh-keygen preserves a prior backup when the filesystem refuses a hard link", async t => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("host ssh-ed25519 key\n");
  const prior = new TextEncoder().encode("previous backup");
  await writeFuseFile(fs, "/hosts", original);
  await writeFuseFile(fs, "/hosts.old", prior);
  fs.link = t.mock.fn(async () => { throw new Error("hard links unavailable"); });
  const result = await runCmd(createSshKeygenCommand(), fs, ["-R", "host", "-f", "hosts"]);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.deepEqual(await readFuseFile(fs, "/hosts"), original);
  assert.deepEqual(await readFuseFile(fs, "/hosts.old"), prior);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["hosts", "hosts.old"]);
});

test("ssh-keygen bounds every file input without modifying oversized known_hosts", async () => {
  const fs = createMemoryFuseFileSystem();
  const large = new Uint8Array(65).fill(65);
  await writeFuseFile(fs, "/large", large);
  const cmd = createSshKeygenCommand({ limits: { maxBufferedBytes: 64 } });
  for (const args of [["-y", "-f", "/large"], ["-l", "-f", "/large"], ["-F", "host", "-f", "/large"], ["-R", "host", "-f", "/large"], ["-Y", "sign", "-n", "file", "-f", "/large"], ["-Y", "verify", "-s", "/large"], ["-Y", "find-principals", "-s", "/large"]]) {
    const result = await runCmd(cmd, fs, args);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("maximum buffered size of 64 bytes"), result.stderr);
  }
  assert.deepEqual(await readFuseFile(fs, "/large"), large);
});


test("ssh-keygen bounds signing payloads and allowed signer files", async () => {
  const fs = createMemoryFuseFileSystem();
  const cmd = createSshKeygenCommand();
  assert.equal((await runCmd(cmd, fs, ["-f", "/key"])).exitCode, 0);
  await writeFuseFile(fs, "/large", new Uint8Array(513));
  await writeFuseFile(fs, "/message", new TextEncoder().encode("message"));
  assert.equal((await runCmd(cmd, fs, ["-Y", "sign", "-f", "/key", "-n", "git", "/message"])).exitCode, 0);
  const bounded = createSshKeygenCommand({ maxBufferedBytes: 512 });
  for (const args of [["-Y", "sign", "-f", "/key", "-n", "git", "/large"], ["-Y", "verify", "-f", "/large", "-I", "alice", "-n", "git", "-s", "/message.sig"], ["-Y", "find-principals", "-f", "/large", "-s", "/message.sig"]]) {
    const result = await runCmd(bounded, fs, args, "message");
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("maximum buffered size of 512 bytes"), result.stderr);
  }
  await assert.rejects(readFuseFile(fs, "/large.sig"));
});

const signatures: {payload: string; publicKey: string; successOutput: Record<string, string>; verifyFailure: {exitCode: number; stdout: string}; vectors: {algorithm: string; valid: boolean; armor: string}[]} = JSON.parse(readFileSync(new URL("../tests/fixtures/sshsig.json", import.meta.url), "utf8"));
test("SSHSIG failed verification prints the recorded OpenSSH result and preserves diagnostics and files", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = {"/signature": signatures.vectors[0]!.armor, "/allowed": `alice ${signatures.publicKey}\n`};
  for (const [path, content] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(content));
  for (const [namespace, identity, input, diagnostic] of [
    ["file", "alice", "tampered", "cryptographic error"],
    ["other", "alice", signatures.payload, "signature namespace does not match requested namespace"],
    ["file", "eve", signatures.payload, "signer is not authorized by allowed signers"],
  ] as const) {
    const result = await runCmd(createSshKeygenCommand(), fs, ["-Y", "verify", "-n", namespace, "-I", identity, "-f", "/allowed", "-s", "/signature"], input);
    // OpenSSH returns 255 (recorded in the fixture); retain the command's failure status.
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, signatures.verifyFailure.stdout);
    assert.equal(result.stderr, `ssh-keygen: ${diagnostic}\n`);
  }
  for (const [path, content] of Object.entries(files)) assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), content);
});
for (const vector of signatures.vectors) {
  test(`SSHSIG ${vector.valid ? "verifies" : "rejects"} the declared ${vector.algorithm} hash through Rust`, async t => {
    for (const method of ["verify", "importKey"] as const) {
      t.mock.method(crypto.subtle, method, () => { throw new Error("WebCrypto verification unavailable"); });
    }
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/signature", new TextEncoder().encode(vector.armor));
    await writeFuseFile(fs, "/allowed", new TextEncoder().encode(`alice ${signatures.publicKey}\n`));
    for (const mode of ["check-novalidate", "verify"]) {
      const args = ["-Y", mode, "-n", "file", "-s", "/signature"];
      if (mode === "verify") args.push("-I", "alice", "-f", "/allowed");
      const result = await runCmd(createSshKeygenCommand(), fs, args, signatures.payload);
      assert.equal(result.exitCode, vector.valid ? 0 : 1, result.stderr);
      if (vector.valid) assert.deepEqual(result, { exitCode: 0, stdout: signatures.successOutput[mode], stderr: "" });
      else assert.equal(result.stdout, mode === "verify" ? signatures.verifyFailure.stdout : "");
      assert.equal((await runCmd(createSshKeygenCommand(), fs, args, "tampered")).exitCode, 1);
      if (vector.valid && mode === "check-novalidate") {
        assert.deepEqual(await runCmd(createSshKeygenCommand(), fs, [...args, "-I", "unvalidated"], signatures.payload), result);
      }
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/signature")), vector.armor);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/allowed")), `alice ${signatures.publicKey}\n`);
  });
}

test("SSH fingerprints, SSHSIG digests and hashed hosts use shared Rust hashing", async t => {
  t.mock.method(globalThis.crypto.subtle, "digest", async () => { throw new Error("WebCrypto digest unavailable"); });
  const importKey = globalThis.crypto.subtle.importKey.bind(globalThis.crypto.subtle);
  t.mock.method(globalThis.crypto.subtle, "importKey", (...args: Parameters<SubtleCrypto["importKey"]>) => {
    if (args[0] === "raw") throw new Error("WebCrypto HMAC unavailable");
    return importKey(...args);
  });
  const fs = createMemoryFuseFileSystem();
  const cmd = createSshKeygenCommand();
  const generated = await runCmd(cmd, fs, ["-f", "/key"]);
  assert.equal(generated.exitCode, 0, generated.stderr);
  const pub = new TextDecoder().decode(await readFuseFile(fs, "/key.pub")).trim();
  const blob = Buffer.from(pub.split(" ")[1]!, "base64");
  const fingerprint = createHash("sha256").update(blob).digest("base64").replace(/=+$/u, "");
  assert.ok((await runCmd(cmd, fs, ["-l", "-f", "/key.pub"])).stdout.includes(`SHA256:${fingerprint}`));
  const signed = await runCmd(cmd, fs, ["-Y", "sign", "-f", "/key", "-n", "file"], signatures.payload);
  assert.equal(signed.exitCode, 0, signed.stderr);
  await writeFuseFile(fs, "/signature", new TextEncoder().encode(signed.stdout));
  assert.equal((await runCmd(cmd, fs, ["-Y", "check-novalidate", "-n", "file", "-s", "/signature"], signatures.payload)).exitCode, 0);
  for (const vector of signatures.vectors.filter(v => v.valid)) {
    await writeFuseFile(fs, "/signature", new TextEncoder().encode(vector.armor));
    assert.equal((await runCmd(cmd, fs, ["-Y", "check-novalidate", "-n", "file", "-s", "/signature"], signatures.payload)).exitCode, 0);
  }
  const salt = Buffer.alloc(20, 41);
  const hashed = `|1|${salt.toString("base64")}|${createHmac("sha1", salt).update("example.com").digest("base64")}`;
  const record = `${hashed} ${pub}\n`;
  await writeFuseFile(fs, "/hosts", new TextEncoder().encode(record));
  assert.equal((await runCmd(cmd, fs, ["-F", "example.com", "-f", "/hosts", "-q"])).stdout, record);
  assert.equal((await runCmd(cmd, fs, ["-F", "other.example", "-f", "/hosts", "-q"])).stdout, "");
  assert.equal((await runCmd(cmd, fs, ["-R", "example.com", "-f", "/hosts"])).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/hosts")), "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/hosts.old")), record);
});

test("hashed-host scans remain cancellable while Rust processes nonmatching records", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel host search");
  const update = RustHash.prototype.update;
  let started = false;
  t.mock.method(RustHash.prototype, "update", function (this: RustHash, bytes: Uint8Array) {
    if (!started) {
      started = true;
      setTimeout(() => controller.abort(reason), 0);
    }
    return update.call(this, bytes);
  });
  const salt = Buffer.alloc(20, 7);
  const record = `|1|${salt.toString("base64")}|${createHmac("sha1", salt).update("other.example").digest("base64")} ${signatures.publicKey}\n`;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/hosts", new TextEncoder().encode(record.repeat(1024)));
  await assert.rejects(runCmd(createSshKeygenCommand(), fs, ["-F", "example.com", "-f", "/hosts", "-q"], "", controller.signal), error => error === reason);
});

for (const failWrite of [false, true]) test(`Rust SSH keys clear host seed bytes after creation (write failure: ${failWrite})`, async t => {
  let seed: Uint8Array | undefined;
  t.mock.method(crypto, "getRandomValues", <T extends ArrayBufferView | null>(array: T): T => {
    assert.ok(array instanceof Uint8Array || array instanceof Uint32Array);
    array.fill(19);
    if (array instanceof Uint8Array) seed = array;
    return array;
  });
  const fs = createMemoryFuseFileSystem();
  if (failWrite) fs.create = t.mock.fn(async () => { throw new Error("write failed"); });
  const result = await runCmd(createSshKeygenCommand(), fs, ["-f", "/key"]);
  assert.equal(result.exitCode, failWrite ? 1 : 0, result.stderr);
  assert.ok(seed && seed.length === 32 && seed.every(byte => byte === 0));
  if (failWrite) {
    assert.match(result.stderr, /write failed/);
    await assert.rejects(readFuseFile(fs, "/key"));
  } else {
    const key = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 19)]), type: "pkcs8", format: "der"});
    const publicKey = createPublicKey(key).export({type: "spki", format: "der"}).subarray(-32);
    const line = new TextDecoder().decode(await readFuseFile(fs, "/key.pub"));
    assert.deepEqual(Buffer.from(line.split(" ")[1]!, "base64").subarray(-32), publicKey);
    assert.equal((await statFusePath(fs, "/key")).mode! & 0o777, 0o600);
  }
});

test("SSH key generation fails without host entropy before writing a key", async t => {
  t.mock.method(crypto, "getRandomValues", () => { throw new Error("entropy unavailable"); });
  const fs = createMemoryFuseFileSystem();
  const result = await runCmd(createSshKeygenCommand(), fs, ["-f", "/key"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /entropy unavailable/);
  await assert.rejects(readFuseFile(fs, "/key"));
  await assert.rejects(readFuseFile(fs, "/key.pub"));
});

test("Rust SSHSIG signing and verification preserve namespaces larger than the transfer buffer", async t => {
  for (const method of ["sign", "verify", "importKey"] as const) {
    t.mock.method(crypto.subtle, method, () => { throw new Error("WebCrypto signatures unavailable"); });
  }
  const fs = createMemoryFuseFileSystem(), command = createSshKeygenCommand();
  const namespace = "file:" + "λ".repeat(35000);
  assert.equal((await runCmd(command, fs, ["-f", "/key"])).exitCode, 0);
  const signature = await runCmd(command, fs, ["-Y", "sign", "-f", "/key", "-n", namespace], "signed data");
  assert.equal(signature.exitCode, 0, signature.stderr);
  const raw = Buffer.from(signature.stdout.split("\n").filter(line => !line.startsWith("-----")).join(""), "base64");
  let offset = 10;
  const pubBlob = raw.subarray(offset + 4, offset + 4 + raw.readUInt32BE(offset));
  const key = createPublicKey({key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pubBlob.subarray(-32)]), format: "der", type: "spki"});
  offset += 4 + pubBlob.length;
  const fieldsStart = offset;
  for (let i = 0; i < 3; i++) offset += 4 + raw.readUInt32BE(offset);
  const sigBlob = raw.subarray(offset + 4, offset + 4 + raw.readUInt32BE(offset));
  const digest = createHash("sha512").update("signed data").digest();
  const length = Buffer.alloc(4);
  length.writeUInt32BE(digest.length);
  const signedBytes = Buffer.concat([raw.subarray(0, 6), raw.subarray(fieldsStart, offset), length, digest]);
  assert.equal(verify(null, signedBytes, key, sigBlob.subarray(8 + sigBlob.readUInt32BE(0))), true);
  await writeFuseFile(fs, "/signature", new TextEncoder().encode(signature.stdout));
  const args = ["-Y", "check-novalidate", "-n", namespace, "-s", "/signature"];
  const result = await runCmd(command, fs, args, "signed data");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.startsWith(`Good "${namespace}" signature`));
  const tampered = await runCmd(command, fs, args, "altered data");
  assert.equal(tampered.exitCode, 1);
  assert.equal(tampered.stdout, "");
});

test("SSHSIG signing rejects a private key with a mismatched public key", async () => {
  const fs = createMemoryFuseFileSystem(), command = createSshKeygenCommand();
  assert.equal((await runCmd(command, fs, ["-f", "/key"])).exitCode, 0);
  const pem = new TextDecoder().decode(await readFuseFile(fs, "/key"));
  const raw = Buffer.from(pem.split("\n").filter(line => !line.startsWith("-----")).join(""), "base64");
  let offset = 15;
  for (let i = 0; i < 3; i++) offset += 4 + raw.readUInt32BE(offset);
  offset += 4; // number of keys
  offset += 4 + raw.readUInt32BE(offset); // public key blob
  offset += 4 + 8; // private blob length and check integers
  offset += 4 + raw.readUInt32BE(offset); // key type
  raw[offset + 4]! ^= 1; // public key inside the private section
  await writeFuseFile(fs, "/key", new TextEncoder().encode(`-----BEGIN OPENSSH PRIVATE KEY-----\n${raw.toString("base64")}\n-----END OPENSSH PRIVATE KEY-----\n`));
  await writeFuseFile(fs, "/message", new TextEncoder().encode("message"));
  const result = await runCmd(command, fs, ["-Y", "sign", "-f", "/key", "-n", "file", "/message"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  await assert.rejects(readFuseFile(fs, "/message.sig"));
});

for (const corruption of ["future version", "public key algorithm", "signature algorithm"]) {
  test(`SSHSIG rejects an unsupported ${corruption}`, async () => {
    const vector = signatures.vectors.find(vector => vector.valid && vector.algorithm === "sha512")!;
    const raw = Buffer.from(vector.armor.split("\n").filter(line => !line.startsWith("-----")).join(""), "base64");
    if (corruption === "future version") raw.writeUInt32BE(2, 6);
    else raw.write("ssh-invalid", corruption === "public key algorithm" ? raw.indexOf("ssh-ed25519") : raw.lastIndexOf("ssh-ed25519"));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/signature", new TextEncoder().encode(`-----BEGIN SSH SIGNATURE-----\n${raw.toString("base64")}\n-----END SSH SIGNATURE-----\n`));
    const result = await runCmd(createSshKeygenCommand(), fs, ["-Y", "check-novalidate", "-n", "file", "-s", "/signature"], signatures.payload);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
  });
}

// OpenSSH key lifecycle contract: -p preserves identity, -c updates both comments,
// -y accepts -P, and -A creates only missing host keys below the supplied prefix.
test("ssh-keygen supports encrypted software keys and their lifecycle", async () => {
  const fs = createMemoryFuseFileSystem();
  const cmd = createSshKeygenCommand();
  for (const [type, bits] of [["ed25519", "256"], ["ecdsa", "256"], ["rsa", "2048"]]) {
    const file = `/id_${type}`;
    const generated = await runCmd(cmd, fs, ["-a", "1", "-q", "-t", type!, "-b", bits!, "-N", "first", "-C", "before", "-f", file]);
    assert.deepEqual(generated, {exitCode: 0, stdout: "", stderr: ""});
    const original = await readFuseFile(fs, file);
    const signed = await runCmd(cmd, fs, ["-Y", "sign", "-P", "first", "-f", file, "-n", "file"], "payload");
    assert.equal(signed.exitCode, 0, signed.stderr);
    await writeFuseFile(fs, "/signature", new TextEncoder().encode(signed.stdout));
    assert.equal((await runCmd(cmd, fs, ["-Y", "check-novalidate", "-n", "file", "-s", "/signature"], "payload")).exitCode, 0);
    const pub = new TextDecoder().decode(await readFuseFile(fs, file + ".pub"));
    assert.equal((await statFusePath(fs, file)).mode! & 0o777, 0o600);
    assert.equal((await runCmd(cmd, fs, ["-y", "-P", "wrong", "-f", file])).exitCode, 255);
    assert.equal((await runCmd(cmd, fs, ["-y", "-P", "first", "-f", file])).stdout, pub);
    const rejected = await runCmd(cmd, fs, ["-a", "1", "-p", "-P", "wrong", "-N", "second", "-f", file]);
    assert.equal(rejected.exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, file), original);
    assert.equal((await runCmd(cmd, fs, ["-a", "1", "-p", "-P", "first", "-N", "second", "-f", file])).exitCode, 0);
    assert.equal((await runCmd(cmd, fs, ["-a", "1", "-c", "-P", "second", "-C", "after", "-f", file])).exitCode, 0);
    assert.equal((await runCmd(cmd, fs, ["-y", "-P", "second", "-f", file])).stdout, pub.replace("before", "after"));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, file + ".pub")), pub.replace("before", "after"));
    assert.equal((await runCmd(cmd, fs, ["-a", "1", "-p", "-P", "second", "-N", "", "-f", file])).exitCode, 0);
    assert.equal((await runCmd(cmd, fs, ["-y", "-f", file])).stdout, pub.replace("before", "after"));
    assert.equal((await runCmd(cmd, fs, ["-l", "-f", file + ".pub"])).exitCode, 0);
  }
});

test("ssh-keygen creates missing host keys without replacing existing identities", async () => {
  const fs = createMemoryFuseFileSystem();
  const cmd = createSshKeygenCommand();
  // RSA generation is covered above; reuse a recorded identity here to keep
  // this host-path/skip test independent of probabilistic prime search.
  const rsa = importedKeys.cases.find(key => key.type === "rsa")!;
  await mkdirFusePath(fs, "/prefix/etc/ssh", {recursive: true});
  await writeFuseFile(fs, "/prefix/etc/ssh/ssh_host_rsa_key", new TextEncoder().encode(rsa.privateKey));
  await writeFuseFile(fs, "/prefix/etc/ssh/ssh_host_rsa_key.pub", new TextEncoder().encode(rsa.publicKey));
  assert.equal((await runCmd(cmd, fs, ["-p", "-P", importedKeys.password, "-N", "", "-f", "/prefix/etc/ssh/ssh_host_rsa_key"])).exitCode, 0);
  const result = await runCmd(cmd, fs, ["-A", "-f", "/prefix"]);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const type of ["rsa", "ecdsa", "ed25519"]) {
    const path = `/prefix/etc/ssh/ssh_host_${type}_key`;
    const before = await readFuseFile(fs, path);
    assert.equal((await runCmd(cmd, fs, ["-A", "-f", "/prefix"])).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, path), before);
    assert.equal((await runCmd(cmd, fs, ["-y", "-f", path])).stdout, new TextDecoder().decode(await readFuseFile(fs, path + ".pub")));
  }
});

const importedKeys: {password: string; cases: {type: string; privateKey: string; publicKey: string; fingerprint: string}[]} = JSON.parse(readFileSync(new URL("../tests/fixtures/key-lifecycle.json", import.meta.url), "utf8"));
test("ssh-keygen reads and signs with recorded encrypted OpenSSH identities", async () => {
  const fs = createMemoryFuseFileSystem(), cmd = createSshKeygenCommand();
  for (const key of importedKeys.cases) {
    await writeFuseFile(fs, "/imported", new TextEncoder().encode(key.privateKey));
    const derived = await runCmd(cmd, fs, ["-y", "-P", importedKeys.password, "-f", "/imported"]);
    assert.deepEqual(derived, {exitCode: 0, stdout: key.publicKey, stderr: ""});
    await writeFuseFile(fs, "/imported.pub", new TextEncoder().encode(key.publicKey));
    assert.equal((await runCmd(cmd, fs, ["-l", "-f", "/imported.pub"])).stdout, key.fingerprint);
    const signed = await runCmd(cmd, fs, ["-Y", "sign", "-P", importedKeys.password, "-n", "file", "-f", "/imported"], "payload");
    assert.equal(signed.exitCode, 0, signed.stderr);
    await writeFuseFile(fs, "/signature", new TextEncoder().encode(signed.stdout));
    await writeFuseFile(fs, "/allowed", new TextEncoder().encode("alice " + key.publicKey));
    assert.equal((await runCmd(cmd, fs, ["-Y", "verify", "-n", "file", "-I", "alice", "-f", "/allowed", "-s", "/signature"], "payload")).exitCode, 0);
  }
});

test("ssh-keygen rejects hardware keys, excessive work and overwrite attempts before side effects", async () => {
  const fs = createMemoryFuseFileSystem(), cmd = createSshKeygenCommand();
  for (const args of [["-t", "ed25519-sk"], ["-t", "ecdsa-sk"], ["-t", "rsa", "-b", "8192"], ["-t", "ecdsa", "-b", "123"], ["-a", "65"], ["-a", "0"]]) {
    const result = await runCmd(cmd, fs, [...args, "-f", "/key"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  }
  await writeFuseFile(fs, "/key.pub", new TextEncoder().encode("preserve"));
  assert.equal((await runCmd(cmd, fs, ["-q", "-f", "/key"])).exitCode, 1);
  await assert.rejects(readFuseFile(fs, "/key"));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/key.pub")), "preserve");
});

test("ssh-keygen bounds imported bcrypt work before changing the key", async () => {
  const key = importedKeys.cases[0]!;
  const raw = Buffer.from(key.privateKey.split("\n").filter(line => !line.startsWith("-----")).join(""), "base64");
  let position = 15;
  for (let i = 0; i < 2; i++) position += 4 + raw.readUInt32BE(position);
  const length = raw.readUInt32BE(position);
  raw.writeUInt32BE(65, position + length);
  const armor = "-----BEGIN OPENSSH PRIVATE KEY-----\n" + raw.toString("base64").match(/.{1,70}/g)!.join("\n") + "\n-----END OPENSSH PRIVATE KEY-----\n";
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/key", new TextEncoder().encode(armor));
  const result = await runCmd(createSshKeygenCommand(), fs, ["-p", "-P", importedKeys.password, "-N", "new", "-f", "/key"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("bcrypt limit of 64 rounds"), result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/key")), armor);
});


test("ssh-keygen comment changes preserve unencrypted keys despite an unnecessary -P", async () => {
  const fs = createMemoryFuseFileSystem(), cmd = createSshKeygenCommand();
  assert.equal((await runCmd(cmd, fs, ["-f", "/key", "-N", ""])).exitCode, 0);
  assert.equal((await runCmd(cmd, fs, ["-c", "-P", "unused", "-C", "updated", "-f", "/key"])).exitCode, 0);
  const result = await runCmd(cmd, fs, ["-y", "-f", "/key"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.endsWith(" updated\n"));
});

// OpenSSH rejects these malformed string lengths for both -y and -Y sign.
// The bytes remain unchanged so a decoder that ignores lengths would accept them.
for (const offset of [121, 157]) test(`ssh-keygen rejects oversized Ed25519 field at ${offset} without side effects`, async () => {
  const fixture: {privateKey: string} = JSON.parse(readFileSync(new URL("../tests/fixtures/sshsig-signing.json", import.meta.url), "utf8"));
  const raw = Buffer.from(fixture.privateKey.split("\n").filter(line => !line.startsWith("-----")).join(""), "base64");
  raw.writeUInt32BE(raw.readUInt32BE(offset) + 1, offset);
  const base64 = raw.toString("base64"), lines: string[] = [];
  for (let i = 0; i < base64.length; i += 70) lines.push(base64.slice(i, i + 70));
  const pem = new TextEncoder().encode("-----BEGIN OPENSSH PRIVATE KEY-----\n" + lines.join("\n") + "\n-----END OPENSSH PRIVATE KEY-----\n");
  const fs = createMemoryFuseFileSystem(), command = createSshKeygenCommand();
  await writeFuseFile(fs, "/key", pem);
  await writeFuseFile(fs, "/message", new TextEncoder().encode("message"));
  const before = await readFuseDirectory(fs, "/");
  for (const args of [["-y"], ["-Y", "sign", "-n", "file", "/message"]]) {
    const result = await runCmd(command, fs, [...args, "-f", "/key"]);
    assert.equal(result.exitCode, args[0] === "-y" ? 255 : 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("invalid OpenSSH private key"), result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/key"), pem);
    assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  }
});
