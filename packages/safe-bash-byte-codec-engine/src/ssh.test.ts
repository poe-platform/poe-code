import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {
  formatOpenSshEd25519PrivateKey, parseOpenSshEd25519PrivateKey,
  parseOpenSshEd25519PublicKey, sshEd25519PubkeyBlob,
} from "./ssh.js";

const fixture: {privateKey: string; publicKey: string; seedHex: string; check: number} = JSON.parse(readFileSync(new URL("../tests/ssh-key.json", import.meta.url), "utf8"));
const seed = new Uint8Array(Buffer.from(fixture.seedHex, "hex"));
const publicBlob = Buffer.from(fixture.publicKey.split(" ")[1]!, "base64");
const pubKey = new Uint8Array(publicBlob.subarray(-32));
const armor = (raw: Uint8Array) => `-----BEGIN OPENSSH PRIVATE KEY-----\n${Buffer.from(raw).toString("base64")}\n-----END OPENSSH PRIVATE KEY-----\n`;
const raw = Buffer.from(fixture.privateKey.split("\n").slice(1, -2).join(""), "base64");

test("Rust SSH key codecs match an OpenSSH-generated key byte for byte", () => {
  assert.deepEqual(parseOpenSshEd25519PrivateKey(fixture.privateKey), {seed, pubKey, comment: "alice@example.test"});
  assert.deepEqual(parseOpenSshEd25519PublicKey(fixture.publicKey), {pubKey, comment: "alice@example.test"});
  assert.deepEqual(sshEd25519PubkeyBlob(pubKey), new Uint8Array(publicBlob));
  const encoded = formatOpenSshEd25519PrivateKey(seed, pubKey, "alice@example.test", fixture.check);
  assert.equal(encoded, fixture.privateKey);
});

test("SSH key codecs retain long Unicode comments and own their output", () => {
  const comment = "名前🙂".repeat(20000);
  const encoded = formatOpenSshEd25519PrivateKey(seed, pubKey, comment, 0xffffffff);
  const parsed = parseOpenSshEd25519PrivateKey(encoded);
  assert.deepEqual(parsed, {seed, pubKey, comment});
  formatOpenSshEd25519PrivateKey(new Uint8Array(32), new Uint8Array(32), "next", 0);
  assert.deepEqual(parsed, {seed, pubKey, comment});
});

test("SSH key parsing rejects truncated fields, overflowing lengths and other algorithms", () => {
  for (let length = 0; length < raw.length; length++) {
    assert.equal(parseOpenSshEd25519PrivateKey(armor(raw.subarray(0, length))), undefined, `length ${length}`);
  }
  const wrongAlgorithm = Buffer.from(raw);
  wrongAlgorithm.write("ssh-invalid", wrongAlgorithm.lastIndexOf("ssh-ed25519"));
  assert.equal(parseOpenSshEd25519PrivateKey(armor(wrongAlgorithm)), undefined);
  const overflow = Buffer.from(raw);
  overflow.writeUInt32BE(0xffffffff, 15);
  assert.equal(parseOpenSshEd25519PrivateKey(armor(overflow)), undefined);
  for (let length = 0; length < publicBlob.length; length++) {
    assert.equal(parseOpenSshEd25519PublicKey(`ssh-ed25519 ${publicBlob.subarray(0, length).toString("base64")}`), undefined);
  }
});

test("SSH key text parsing retains existing Base64 and comment handling", () => {
  const b64 = fixture.publicKey.split(" ")[1]!.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  assert.deepEqual(parseOpenSshEd25519PublicKey(`host ssh-ed25519 ${b64}  alice\t comment `), {pubKey, comment: "alice comment"});
  assert.deepEqual(parseOpenSshEd25519PrivateKey(fixture.privateKey.replaceAll("\n", "\r\n")), {seed, pubKey, comment: "alice@example.test"});
});

// Field offsets in the recorded OpenSSH key: header (15), public blob (43),
// private block (98), inner public key (125), key pair (161), comment (229).
for (const [name, offset, bytes] of [
  ["unequal check integers", 98, [0, 0, 0, 0]],
  ["invalid padding", 249, [0]],
  ["zero keys", 35, [0, 0, 0, 0]],
  ["multiple keys", 35, [0, 0, 0, 2]],
  ["unsupported cipher", 19, [...Buffer.from("nope")]],
  ["unsupported KDF", 27, [...Buffer.from("nope")]],
  ["nonempty KDF options", 31, [0, 0, 0, 1]],
  ["invalid outer public key algorithm", 47, [...Buffer.from("ssh-invalid")]],
  ["inconsistent outer public key", 62, [0]],
  ["inconsistent inner public key", 125, [0]],
  ["inconsistent key-pair public key", 193, [0]],
  ["oversized public key", 121, [0, 0, 0, 33]],
  ["oversized key pair", 157, [0, 0, 0, 65]],
  ["truncated comment", 225, [255, 255, 255, 255]],
] as const) {
  test(`SSH private key parsing rejects ${name}`, () => {
    const corrupt = Buffer.from(raw);
    corrupt.set(bytes, offset);
    assert.equal(parseOpenSshEd25519PrivateKey(armor(corrupt)), undefined);
  });
}

test("SSH private key parsing rejects trailing data and unaligned private blocks", () => {
  const trailing = Buffer.concat([raw, Buffer.from([4])]);
  assert.equal(parseOpenSshEd25519PrivateKey(armor(trailing)), undefined);
  trailing.writeUInt32BE(raw.readUInt32BE(94) + 1, 94);
  assert.equal(parseOpenSshEd25519PrivateKey(armor(trailing)), undefined);
});

test("SSH private keys accept empty comments and every padding length", () => {
  for (let length = 0; length < 8; length++) {
    const comment = "x".repeat(length);
    assert.deepEqual(parseOpenSshEd25519PrivateKey(
      formatOpenSshEd25519PrivateKey(seed, pubKey, comment, 0),
    ), {seed, pubKey, comment});
  }
});

test("SSH public key blobs reject trailing bytes", () => {
  const trailing = Buffer.concat([publicBlob, Buffer.from([0])]);
  assert.equal(parseOpenSshEd25519PublicKey(`ssh-ed25519 ${trailing.toString("base64")}`), undefined);
  const corrupt = Buffer.concat([raw.subarray(0, 94), Buffer.from([0]), raw.subarray(94)]);
  corrupt.writeUInt32BE(trailing.length, 39);
  assert.equal(parseOpenSshEd25519PrivateKey(armor(corrupt)), undefined);
});
