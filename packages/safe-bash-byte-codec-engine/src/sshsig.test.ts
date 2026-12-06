import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {createHash, createPublicKey, verify} from "node:crypto";
import {formatSshSignature, parseSshSignature, sshSignaturePayload} from "./ssh.js";

const fixture: {payload: string; vectors: {algorithm: string; valid: boolean; armor: string}[]} = JSON.parse(readFileSync(new URL("../../safe-bash-command-ssh/tests/fixtures/sshsig.json", import.meta.url), "utf8"));
for (const vector of fixture.vectors.filter(vector => vector.valid)) {
  test(`shared Rust SSHSIG codec preserves OpenSSH ${vector.algorithm} signatures`, () => {
    const parsed = parseSshSignature(vector.armor);
    assert.equal(new TextDecoder().decode(parsed.namespace), "file");
    assert.equal(new TextDecoder().decode(parsed.hashAlgorithm), vector.algorithm);
    assert.equal(formatSshSignature(parsed.pubKey, parsed.namespace, parsed.hashAlgorithm, parsed.signature).replaceAll("\n", ""), vector.armor.replaceAll("\n", ""));
    const key = createPublicKey({key: {kty: "OKP", crv: "Ed25519", x: Buffer.from(parsed.pubKey).toString("base64url")}, format: "jwk"});
    const digest = createHash(vector.algorithm).update(fixture.payload).digest();
    assert.equal(verify(null, sshSignaturePayload(parsed.namespace, parsed.hashAlgorithm, digest), key, parsed.signature), true);
  });
}

test("SSHSIG codec retains large namespaces without a fixed transfer limit", () => {
  const namespace = new TextEncoder().encode("名前🙂".repeat(20000));
  const pubKey = new Uint8Array(32).fill(1), signature = new Uint8Array(64).fill(2);
  const hashAlgorithm = new TextEncoder().encode("sha512");
  assert.deepEqual(parseSshSignature(formatSshSignature(pubKey, namespace, hashAlgorithm, signature)), {pubKey, namespace, hashAlgorithm, signature});
});

test("SSHSIG parser rejects unsupported versions and algorithms but retains OpenSSH version zero", () => {
  const vector = fixture.vectors.find(vector => vector.valid)!;
  const raw = Buffer.from(vector.armor.split("\n").filter(line => !line.startsWith("-----")).join(""), "base64");
  const armor = (bytes: Uint8Array) => `-----BEGIN SSH SIGNATURE-----\n${Buffer.from(bytes).toString("base64")}\n-----END SSH SIGNATURE-----\n`;
  for (let length = 0; length < raw.length; length++) assert.throws(() => parseSshSignature(armor(raw.subarray(0, length))), /SSHSIG/);
  for (const version of [2, 0xffffffff]) {
    const bytes = Buffer.from(raw); bytes.writeUInt32BE(version, 6);
    assert.throws(() => parseSshSignature(armor(bytes)), /unsupported SSHSIG version/);
  }
  for (const offset of [raw.indexOf("ssh-ed25519"), raw.lastIndexOf("ssh-ed25519")]) {
    const bytes = Buffer.from(raw); bytes.write("ssh-invalid", offset);
    assert.throws(() => parseSshSignature(armor(bytes)), /invalid SSHSIG key\/signature/);
  }
  const bytes = Buffer.from(raw); bytes.writeUInt32BE(0, 6);
  assert.deepEqual(parseSshSignature(armor(bytes)), parseSshSignature(vector.armor));
});
