import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import type {CommandContext} from "safe-bash-contracts";
import {createGpgCommand} from "./index.js";
import {readCertificates, verifyMessage} from "./openpgp.js";

const fixture = JSON.parse(readFileSync(new URL("../tests/formats.json", import.meta.url), "utf8")) as {
  cases: {name: string; uid: string; fingerprint: string; public: string; secret: string; signature: string; revocation: string; payload: string}[];
};
const bytes = (hex: string) => Buffer.from(hex, "hex");
function command() {
  const fs = createMemoryFuseFileSystem();
  return {fs, async run(args: string[], input = new Uint8Array()): Promise<{exitCode: number; stdout: string; stderr: string}> {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createGpgCommand().execute({args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {yield input;})(),
      stdout: {async write(b: Uint8Array) {stdout.push(b.slice());}},
      stderr: {async write(b: Uint8Array) {stderr.push(b.slice());}},
    } as unknown as CommandContext);
    return {...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString()};
  }};
}
for (const row of fixture.cases) {
  test(`imports and verifies recorded GnuPG ${row.name} certificate`, async () => {
    const [cert] = await readCertificates(bytes(row.public));
    assert.equal(Buffer.from(cert!.fp).toString("hex").toUpperCase(), row.fingerprint);
    assert.ok(cert!.uids.includes(row.uid));
    const verified = await Promise.all(cert!.signers.map(s => verifyMessage(bytes(row.signature), s.fp, s.publicKey, bytes(row.payload))));
    assert.equal(verified.filter(Boolean).length, 1);
    if (row.name === "ed25519") {
      assert.equal(cert!.uids.length, 2);
      assert.equal(cert!.signers.length, 2);
      assert.equal(cert!.encryptionFingerprint.length, 20);
    }
    const {fs, run} = command();
    assert.equal((await run(["--import"], bytes(row.public))).exitCode, 0);
    const listing = await run(["--with-colons", "--list-keys", row.uid]);
    assert.equal(listing.exitCode, 0);
    assert.ok(listing.stdout.includes(row.fingerprint));
    const before = await readFuseFile(fs, "/home/user/.gnupg/keyring.json");
    await writeFuseFile(fs, "/signature", bytes(row.signature));
    const good = await run(["--status-fd=1", "--verify", "/signature", "-"], bytes(row.payload));
    assert.equal(good.exitCode, 0, good.stderr);
    assert.ok(good.stdout.includes("[GNUPG:] GOODSIG "));
    assert.ok(good.stdout.includes("[GNUPG:] VALIDSIG "));
    assert.equal((await run(["--verify", "/signature", "-"], new TextEncoder().encode("tampered"))).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/home/user/.gnupg/keyring.json"), before);
  });
  test(`imports recorded GnuPG ${row.name} secret packets without exporting private material`, async () => {
    const {fs, run} = command();
    const imported = await run(["--import"], bytes(row.secret));
    assert.equal(imported.exitCode, 0, imported.stderr);
    const listed = await run(["--with-colons", "--list-secret-keys"]);
    assert.ok(listed.stdout.includes("sec:"));
    assert.ok(listed.stdout.includes(row.fingerprint));
    const fields = listed.stdout.split("\n")[0]!.split(":");
    assert.equal(fields[1], "-");
    assert.equal(fields[8], "-");
    const signed = await run(["--armor", "--detach-sign", "--status-fd=2", "-o", "-"], bytes(row.payload));
    assert.equal(signed.exitCode, 0, signed.stderr);
    const hash = row.name === "ecdsa384" ? 9 : row.name === "ecdsa521" ? 10 : 8;
    const algorithm = row.name === "rsa" ? 1 : row.name === "ed25519" ? 22 : 19;
    assert.ok(signed.stderr.includes(`SIG_CREATED D ${algorithm} ${hash} 00 `), signed.stderr);
    await writeFuseFile(fs, "/created.sig", Buffer.from(signed.stdout));
    const verified = await run(["--status-fd=1", "--verify", "/created.sig", "-"], bytes(row.payload));
    assert.equal(verified.exitCode, 0, verified.stderr);
    assert.ok(verified.stderr.includes("[unknown]"));
    if (row.name === "ed25519") {
      const [cert] = await readCertificates(bytes(row.public));
      assert.ok(verified.stdout.includes(Buffer.from(cert!.signers[1]!.fp).toString("hex").toUpperCase()));
    }
    const exported = await run(["--armor", "--export"]);
    const armored = Buffer.from(exported.stdout.split("\n").filter(l => l && !l.startsWith("-") && !l.startsWith("=")).join(""), "base64");
    assert.equal((await readCertificates(armored)).length, 1);
    assert.ok(!armored.includes(bytes(row.secret)));
  });
  test(`imports ${row.name} revocation and retains it on reimport`, async () => {
    const {fs, run} = command();
    assert.equal((await run(["--import"], bytes(row.public))).exitCode, 0);
    const revoked = await run(["--import"], bytes(row.revocation));
    assert.equal(revoked.exitCode, 0, revoked.stderr);
    assert.equal((await run(["--import"], bytes(row.public))).exitCode, 0);
    assert.ok((await run(["--with-colons", "--list-keys"])).stdout.includes("pub:r:"));
    await writeFuseFile(fs, "/signature", bytes(row.signature));
    const result = await run(["--status-fd=2", "--verify", "/signature", "-"], bytes(row.payload));
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("[GNUPG:] REVKEYSIG "), result.stderr);
    assert.ok(!result.stderr.includes("[GNUPG:] GOODSIG "));
  });
}

test("verifies every concatenated signature and fails when any signature is bad", async () => {
  const {fs, run} = command();
  const [first, second] = fixture.cases;
  assert.equal((await run(["--import"], Buffer.concat([bytes(first!.public), bytes(second!.public)]))).exitCode, 0);
  const signatures = Buffer.concat([bytes(first!.signature), bytes(second!.signature)]);
  await writeFuseFile(fs, "/signature", signatures);
  const good = await run(["--status-fd=1", "--verify", "/signature", "-"], bytes(first!.payload));
  assert.equal(good.exitCode, 0, good.stderr);
  assert.equal(good.stdout.split("[GNUPG:] GOODSIG ").length, 3);
  signatures[signatures.length - 1]! ^= 1;
  await writeFuseFile(fs, "/signature", signatures);
  const bad = await run(["--status-fd=1", "--verify", "/signature", "-"], bytes(first!.payload));
  assert.equal(bad.exitCode, 1);
  assert.ok(bad.stderr.includes("BAD signature"));
});

// GnuPG 2.4.4, using the recorded ed25519 signing-subkey fixture in formats.json.
// ERRSIG fields: key ID, public-key/hash algorithms, class, timestamp, reason, fingerprint.
const missingKeyStatus = "[GNUPG:] ERRSIG BACA65DEB88715FE 22 10 00 1735689600 9 A42189C6E0620A9606523067BACA65DEB88715FE\n[GNUPG:] NO_PUBKEY BACA65DEB88715FE\n";

for (const fd of [undefined, "1", "2", "-1"]) test(`verification distinguishes missing keys and bad signatures with status fd ${fd}`, async () => {
  const row = fixture.cases.find(row => row.name === "ed25519")!;
  const {fs, run} = command();
  await writeFuseFile(fs, "/signature", bytes(row.signature));
  // A different available key must not turn a missing signing subkey into BADSIG.
  await run(["--import"], bytes(fixture.cases.find(row => row.name === "rsa")!.public));
  const before = await readFuseFile(fs, "/home/user/.gnupg/keyring.json");
  const args = [...(fd === undefined ? [] : ["--status-fd", fd]), "--verify", "/signature", "-"];
  const missing = await run(args, bytes(row.payload));
  assert.equal(missing.exitCode, 2, missing.stderr);
  assert.equal(missing.stdout, fd === "1" ? missingKeyStatus : "");
  assert.equal(missing.stderr, (fd === "2" ? missingKeyStatus : "") + "gpg: Can't check signature: No public key\n");
  assert.deepEqual(await readFuseFile(fs, "/home/user/.gnupg/keyring.json"), before);

  assert.equal((await run(["--import"], bytes(row.public))).exitCode, 0);
  const bad = await run(args, bytes("00"));
  assert.equal(bad.exitCode, 1, bad.stderr);
  const status = fd === "1" ? bad.stdout : bad.stderr;
  if (fd === "1" || fd === "2") assert.ok(status.includes("[GNUPG:] BADSIG BACA65DEB88715FE "), status);
  else assert.ok(!status.includes("[GNUPG:]"));
  assert.ok(bad.stderr.includes("BAD signature"));
  assert.ok(!status.includes("NO_PUBKEY") && !status.includes("GOODSIG"));
  if (fd !== "1") assert.equal(bad.stdout, "");

  const good = await run(args, bytes(row.payload));
  assert.equal(good.exitCode, 0, good.stderr);
  const goodStatus = fd === "1" ? good.stdout : good.stderr;
  if (fd === "1" || fd === "2") {
    assert.ok(goodStatus.includes("[GNUPG:] GOODSIG BACA65DEB88715FE "));
    assert.ok(goodStatus.includes("[GNUPG:] VALIDSIG A42189C6E0620A9606523067BACA65DEB88715FE "));
  } else assert.ok(!goodStatus.includes("[GNUPG:]"));
  if (fd !== "1") assert.equal(good.stdout, "");
});

test("missing-key errors retain exit status 2 alongside bad signatures in either order", async () => {
  const {fs, run} = command();
  const [known, missing] = fixture.cases;
  await run(["--import"], bytes(known!.public));
  for (const signatures of [[known!, missing!], [missing!, known!]]) {
    await writeFuseFile(fs, "/signature", Buffer.concat(signatures.map(row => bytes(row.signature))));
    const result = await run(["--status-fd=1", "--verify", "/signature", "-"], bytes("00"));
    assert.equal(result.exitCode, 2);
    assert.ok(result.stdout.includes("[GNUPG:] BADSIG "));
    assert.ok(result.stdout.includes("[GNUPG:] ERRSIG "));
    assert.ok(result.stdout.includes("[GNUPG:] NO_PUBKEY "));
    assert.ok(!result.stdout.includes("[GNUPG:] GOODSIG "));
  }
});

test("public reimports preserve secret material and certificate updates do not count as new keys", async () => {
  const row = fixture.cases.find(row => row.name === "ed25519")!;
  const {fs, run} = command();
  assert.equal((await run(["--import"], bytes(row.public))).exitCode, 0);
  const upgraded = await run(["--import"], bytes(row.secret));
  assert.equal(upgraded.exitCode, 0, upgraded.stderr);
  assert.ok(!upgraded.stderr.includes("imported:"), upgraded.stderr);
  const before = JSON.parse(Buffer.from(await readFuseFile(fs, "/home/user/.gnupg/keyring.json")).toString());
  const duplicate = await run(["--import"], bytes(row.public));
  assert.equal(duplicate.exitCode, 0, duplicate.stderr);
  assert.ok(duplicate.stderr.includes("unchanged: 1"), duplicate.stderr);
  assert.deepEqual(JSON.parse(Buffer.from(await readFuseFile(fs, "/home/user/.gnupg/keyring.json")).toString()), before);
  const signed = await run(["--armor", "--detach-sign"], bytes(row.payload));
  assert.equal(signed.exitCode, 0, signed.stderr);
});
