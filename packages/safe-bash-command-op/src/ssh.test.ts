import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { test } from "node:test";
import { createObjectBackend, createOp, type OpItem, type OpObjectBackend } from "./index.js";

async function run(backend: OpObjectBackend, args: string[]) {
  let stdout = "";
  let stderr = "";
  const result = await createOp({ backend }).execute({
    args, env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async readFile() { assert.fail("SSH must not read host files"); },
    async writeFile() { assert.fail("SSH must not write host files"); }
  });
  return { ...result, stdout, stderr };
}

function backendWithKey(value: string) {
  return createObjectBackend({ vaults: [{ id: "vault", name: "Private" }], items: [{
    id: "key", title: "Key", vault: "vault", category: "SSH_KEY",
    fields: [{ id: "private_key", type: "SSHKEY", value }]
  }] });
}

for (const type of ["ed25519", "rsa2048"]) test(`SSH ${type} creation and format conversion work without hooks`, async () => {
  const backend = createObjectBackend({ vaults: [{ id: "vault", name: "Private" }] });
  const created = await run(backend, ["item", "create", "--ssh-generate-key", type, "--title", "Key", "--format", "json"]);
  assert.equal(created.exitCode, 0, created.stderr);
  assert.equal(created.stderr, "");
  const item = JSON.parse(created.stdout) as OpItem;
  assert.equal(item.category, "SSH_KEY");
  assert.equal(backend.snapshot().items?.length, 1);
  const original = String(item.fields!.find(field => field.id === "private_key")!.value);
  assert.ok(original.startsWith("-----BEGIN OPENSSH PRIVATE KEY-----\n"));
  const publicKey = String(item.fields!.find(field => field.id === "public_key")!.value);
  const blob = Buffer.from(publicKey.split(" ")[1]!, "base64");
  assert.equal(item.fields!.find(field => field.id === "fingerprint")!.value, `SHA256:${createHash("sha256").update(blob).digest("base64").split("=")[0]}`);
  const before = backend.snapshot();
  const raw = await run(backend, ["read", "op://Private/Key/private_key"]);
  assert.equal(raw.exitCode, 0, raw.stderr);
  assert.equal(raw.stdout.trim(), original.trim());
  const converted = await run(backend, ["read", "op://Private/Key/private_key?ssh-format=pkcs8"]);
  assert.equal(converted.exitCode, 0, converted.stderr);
  const key = createPrivateKey(converted.stdout);
  assert.equal(key.asymmetricKeyType, type === "ed25519" ? "ed25519" : "rsa");
  if (type === "rsa2048") assert.equal(key.asymmetricKeyDetails?.modulusLength, 2048);
  const jwk = createPublicKey(key).export({ format: "jwk" });
  if (type === "ed25519") assert.deepEqual(blob.subarray(19), Buffer.from(jwk.x!, "base64url"));
  else assert.deepEqual(blob.subarray(-256), Buffer.from(jwk.n!, "base64url"));
  const payload = Buffer.from("SSH key interoperability");
  assert.ok(verify(type === "ed25519" ? null : "sha256", payload, createPublicKey(key), sign(type === "ed25519" ? null : "sha256", payload, key)));
  for (const format of type === "ed25519" ? ["openssh", "pkcs8"] : ["openssh", "pkcs1", "pkcs8"]) {
    const result = await run(backend, ["read", `op://Private/Key/private_key?ssh-format=${format}`]);
    assert.equal(result.exitCode, 0, result.stderr);
    const opened = await run(backendWithKey(result.stdout), ["read", "op://Private/Key/private_key?ssh-format=openssh"]);
    assert.equal(opened.exitCode, 0, opened.stderr);
    const roundtrip = await run(backendWithKey(opened.stdout), ["read", "op://Private/Key/private_key?ssh-format=pkcs8"]);
    assert.equal(roundtrip.exitCode, 0, roundtrip.stderr);
    assert.deepEqual(createPrivateKey(roundtrip.stdout).export({ format: "jwk" }), key.export({ format: "jwk" }));
    if (format === "pkcs1") assert.deepEqual(createPrivateKey(result.stdout).export({ format: "jwk" }), key.export({ format: "jwk" }));
  }
  assert.deepEqual(backend.snapshot(), before, "conversion must not edit the stored key");
  const human = await run(backend, ["item", "get", "Key"]);
  assert.equal(human.exitCode, 0, human.stderr);
  assert.ok(human.stdout.includes(publicKey));
  assert.equal(human.stdout.includes("BEGIN OPENSSH PRIVATE KEY"), false);
});

// RFC 8032 section 7.1, test 1 seed in RFC 8410 PKCS#8 encoding.
const ed25519 = "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIJ1hsZ3v/VpguoRK9JLsLMREScVpezJpGXA7rAMcrn9g\n-----END PRIVATE KEY-----\n";

test("recorded Ed25519 seed converts through OpenSSH without changing its public key", async () => {
  const result = await run(backendWithKey(ed25519), ["read", "op://Private/Key/private_key?ssh-format=openssh"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const roundtrip = await run(backendWithKey(result.stdout), ["read", "op://Private/Key/private_key?ssh-format=pkcs8"]);
  assert.equal(roundtrip.exitCode, 0, roundtrip.stderr);
  assert.equal(Buffer.from(createPublicKey(createPrivateKey(roundtrip.stdout)).export({ format: "jwk" }).x!, "base64url").toString("hex"), "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
});

test("unsupported SSH transformations and invalid keys fail without output or mutation", async () => {
  const backend = backendWithKey(ed25519);
  const before = backend.snapshot();
  for (const format of ["pkcs1", "invalid"]) {
    const result = await run(backend, ["read", `op://Private/Key/private_key?ssh-format=${format}`]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
  assert.deepEqual(backend.snapshot(), before);
  for (const source of ["not a key", ed25519.replace("PRIVATE KEY", "ENCRYPTED PRIVATE KEY"), "x".repeat(32769)]) {
    const seeded = backendWithKey(source);
    const before = seeded.snapshot();
    const result = await run(seeded, ["read", "op://Private/Key/private_key?ssh-format=openssh"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.deepEqual(seeded.snapshot(), before);
  }
});


test("OpenSSH rejects damaged, encrypted, and mismatched key records", async () => {
  const result = await run(backendWithKey(ed25519), ["read", "op://Private/Key/private_key?ssh-format=openssh"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const bytes = Buffer.from(result.stdout.trim().split("\n").slice(1, -1).join(""), "base64");
  const publicOffset = 43;
  const privateOffset = publicOffset + bytes.readUInt32BE(39) + 4;
  for (const offset of [0, 19, 38, publicOffset + 20, privateOffset, privateOffset + 64, bytes.length - 1]) {
    const damaged = Buffer.from(bytes);
    damaged[offset] = damaged[offset]! ^ 255;
    const source = `-----BEGIN OPENSSH PRIVATE KEY-----\n${damaged.toString("base64")}\n-----END OPENSSH PRIVATE KEY-----\n`;
    const backend = backendWithKey(source);
    const before = backend.snapshot();
    const failed = await run(backend, ["read", "op://Private/Key/private_key?ssh-format=pkcs8"]);
    assert.equal(failed.exitCode, 1, `corruption at ${offset}`);
    assert.equal(failed.stdout, "");
    assert.deepEqual(backend.snapshot(), before);
  }
});
