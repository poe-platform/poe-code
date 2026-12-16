import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, pbkdf2Sync, sign} from "node:crypto";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts";
import { createGpgCommand, settings } from "./index.js";

async function runGpg(
  fs: FuseFileSystem,
  args: string[],
  stdinText = "",
  maxBufferedBytes = Infinity,
  env: Record<string, string> = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const cmd = createGpgCommand({ maxBufferedBytes });
  const stdoutChunks: Uint8Array[] = [];
  const stderrChunks: Uint8Array[] = [];
  const stdinBytes = new TextEncoder().encode(stdinText);
  const ctx = {
    args,
    cwd: "/",
    env,
    fs,
    signal: new AbortController().signal,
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

test("gpg command exports standard contract and settings", () => {
  const def = createGpgCommand();
  assert.equal(def.name, "gpg");
  assert.equal(settings().maxBufferedBytes, Infinity);
});

for (const help of ["--help", "-h"]) test(`gpg ${help} describes the supported profile without executing commands`, async () => {
  const fs = createMemoryFuseFileSystem();
  const before = await readFuseDirectory(fs, "/");
  const result = await runGpg(fs, [help, "--quick-generate-key", "Alice"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /Usage: gpg/);
  assert.match(result.stdout, /--output/);
  assert.match(result.stdout, /PGPSYM1/);
  assert.match(result.stdout, /trust/i);
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
});

for (const [option, value] of [["--cipher-algo", "AES128"], ["--s2k-digest-algo", "SHA512"], ["--s2k-cipher-algo", "AES128"], ["--s2k-mode", "3"], ["--s2k-count", "65536"], ["--pinentry-mode", "ask"]] as const) {
  for (const args of [[option, value], [`${option}=${value}`]]) {
    test(`gpg rejects unsupported cryptographic controls before effects: ${args.join(" ")}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/output", new TextEncoder().encode("keep"));
      const result = await runGpg(fs, ["--symmetric", "--output", "/output", ...args], "message");
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(option));
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "keep");
    });
  }
}

test("gpg accepts equals output paths, stdout, and explicit loopback passphrases", async () => {
  const fs = createMemoryFuseFileSystem();
  const encrypted = await runGpg(fs, ["--pinentry-mode", "loopback", "--passphrase=secret", "-c", "--output=/encrypted"], "message");
  assert.equal(encrypted.exitCode, 0, encrypted.stderr);
  assert.equal(encrypted.stdout, "");
  const decrypted = await runGpg(fs, ["--pinentry-mode=loopback", "--passphrase=secret", "-d", "--output=-", "/encrypted"]);
  assert.deepEqual(decrypted, {exitCode: 0, stdout: "message", stderr: ""});
});

for (const operation of ["symmetric", "decrypt", "export", "detach-sign"]) {
  test(`gpg ${operation} creates files exclusively unless --yes is supplied`, async () => {
    const fs = createMemoryFuseFileSystem();
    await runGpg(fs, ["--quick-generate-key", "Alice"]);
    await writeFuseFile(fs, "/message", new TextEncoder().encode("message"));
    assert.equal((await runGpg(fs, ["--symmetric", "--passphrase=secret", "/message"])).exitCode, 0);
    const args = operation === "decrypt" ? ["--decrypt", "--passphrase=secret", "/message.gpg"]
      : operation === "symmetric" ? ["--symmetric", "--passphrase=secret", "/message"]
      : operation === "export" ? ["--export", "--armor"] : ["--detach-sign", "/message"];
    await writeFuseFile(fs, "/output", new TextEncoder().encode("keep"));
    const refused = await runGpg(fs, [...args, "--output", "/output"]);
    assert.equal(refused.exitCode, 2, refused.stderr);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, /exist/i);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "keep");
    const replaced = await runGpg(fs, [...args, "--output", "/output", "--yes"]);
    assert.equal(replaced.exitCode, 0, replaced.stderr);
    assert.notEqual(new TextDecoder().decode(await readFuseFile(fs, "/output")), "keep");
    assert.equal((await runGpg(fs, [...args, "--output", "/fresh"])).exitCode, 0);
  });
}

test("gpg does not infer identity trust from locally generated secret material", async () => {
  const fs = createMemoryFuseFileSystem();
  const generated = await runGpg(fs, ["--quick-generate-key", "Alice"]);
  assert.equal(generated.exitCode, 0);
  assert.match(generated.stdout, /\[unknown\]/);
  const listing = await runGpg(fs, ["--list-secret-keys"]);
  assert.match(listing.stdout, /\[ unknown\]/);
  const colons = await runGpg(fs, ["--with-colons", "--list-secret-keys"]);
  const fields = colons.stdout.split("\n")[0]!.split(":");
  assert.equal(fields[1], "-");
  assert.equal(fields[8], "-");
  await writeFuseFile(fs, "/message", new TextEncoder().encode("message"));
  assert.equal((await runGpg(fs, ["--detach-sign", "/message"])).exitCode, 0);
  const verified = await runGpg(fs, ["--status-fd=1", "--verify", "/message.sig", "/message"]);
  assert.equal(verified.exitCode, 0);
  assert.match(verified.stdout, /GOODSIG/);
  assert.match(verified.stdout, /VALIDSIG/);
  assert.match(verified.stderr, /\[unknown\]/);
});

test("gpg rejects unknown options instead of reporting success", async () => {
  const result = await runGpg(createMemoryFuseFileSystem(), ["--unknown-nonexistent-flag"]);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "gpg: unknown option: --unknown-nonexistent-flag\n");
});

for (const args of [
  ["--unknown-nonexistent-flag"],
  ["--unknown-nonexistent-flag", "--version"],
  ["--version", "--unknown-nonexistent-flag"],
  ["--quick-generate-key", "--unknown-nonexistent-flag", "Alice"],
  ["--detach-sign", "--output", "/output", "--unknown-nonexistent-flag", "/payload"],
]) test(`gpg rejects unknown options before effects: ${args.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/payload", new TextEncoder().encode("message"));
  const before = await readFuseDirectory(fs, "/");
  let reads = 0;
  const readFile = fs.read;
  fs.read = (...parameters) => { reads++; return readFile(...parameters); };
  const result = await runGpg(fs, args);
  assert.deepEqual(result, { exitCode: 2, stdout: "", stderr: "gpg: unknown option: --unknown-nonexistent-flag\n" });
  assert.equal(reads, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
});

test("gpg preserves noninteractive armor options and literal option-like filenames", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/-payload", new TextEncoder().encode("message"));
  assert.equal((await runGpg(fs, ["--quick-generate-key", "Signer"])).exitCode, 0);
  const result = await runGpg(fs, ["--batch", "--yes", "--no-tty", "--armor", "--detach-sign", "-o", "-", "--", "-payload"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /-----BEGIN PGP SIGNATURE-----/);
  await writeFuseFile(fs, "/signature", new TextEncoder().encode(result.stdout));
  const verified = await runGpg(fs, ["--verify", "/signature", "/-payload"]);
  assert.equal(verified.exitCode, 0, verified.stderr);
});

test("gpg generates Ed25519 keys, lists keys, signs detached PGP signatures, and verifies them", async () => {
  const fs = createMemoryFuseFileSystem();

  const gen = await runGpg(fs, ["--quick-generate-key", "Alice <alice@example.com>", "ed25519", "sign", "never"]);
  assert.equal(gen.exitCode, 0);
  assert.match(gen.stdout, /Alice <alice@example\.com>/);

  const list = await runGpg(fs, ["--list-secret-keys"]);
  assert.equal(list.exitCode, 0);
  assert.match(list.stdout, /Alice <alice@example\.com>/);

  await writeFuseFile(fs, "/payload.txt", new TextEncoder().encode("tree abcdef\nauthor Alice\n\nsigned commit\n"));
  const sign = await runGpg(fs, [
    "--detach-sign",
    "--armor",
    "-u",
    "Alice <alice@example.com>",
    "-o",
    "/payload.txt.asc",
    "/payload.txt",
  ]);
  assert.equal(sign.exitCode, 0);
  const sigText = new TextDecoder().decode(await readFuseFile(fs, "/payload.txt.asc"));
  assert.match(sigText, /-----BEGIN PGP SIGNATURE-----/);

  const verify = await runGpg(fs, ["--status-fd=1", "--verify", "/payload.txt.asc", "/payload.txt"]);
  assert.equal(verify.exitCode, 0);
  assert.match(verify.stdout, /\[GNUPG:\] GOODSIG/);
  assert.match(verify.stderr, /Good signature from "Alice <alice@example\.com>"/);
});


test("gpg requires the signing public key in the verification keyring", async () => {
  const fs = createMemoryFuseFileSystem();
  assert.equal((await runGpg(fs, ["--quick-generate-key", "Alice"])).exitCode, 0);
  const sign = await runGpg(fs, ["--armor", "--detach-sign", "-u", "Alice"], "message");
  assert.equal(sign.exitCode, 0);
  const clean = createMemoryFuseFileSystem();
  await writeFuseFile(clean, "/signature", new TextEncoder().encode(sign.stdout));
  const missing = await runGpg(clean, ["--status-fd=1", "--verify", "/signature", "-"], "message");
  assert.equal(missing.exitCode, 2);
  assert.match(missing.stdout, /\[GNUPG:\] ERRSIG /);
  assert.match(missing.stdout, /\[GNUPG:\] NO_PUBKEY /);
  assert.doesNotMatch(missing.stdout, /GOODSIG|VALIDSIG/);
  const exported = await runGpg(fs, ["--armor", "--export"]);
  assert.equal((await runGpg(clean, ["--import"], exported.stdout)).exitCode, 0);
  assert.equal((await runGpg(clean, ["--verify", "/signature", "-"], "message")).exitCode, 0);
});

test("gpg rejects a cryptographically valid signature with a forged hashed key ID", async () => {
  const fs = createMemoryFuseFileSystem();
  assert.equal((await runGpg(fs, ["--quick-generate-key", "Attacker"])).exitCode, 0);
  const sign = await runGpg(fs, ["--armor", "--detach-sign", "-u", "Attacker"], "message");
  const keys = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/home/user/.gnupg/keyring.json"))) as { seedHex: string; pubHex: string; keyIdHex: string }[];
  const key = keys[0]!;
  const packet = Buffer.from(sign.stdout.split("\n").filter(l => l && !l.startsWith("-") && !l.startsWith("=")).join(""), "base64");
  const body = packet.subarray(packet[1] === 255 ? 6 : 2);
  const headerEnd = 6 + body.readUInt16BE(4);
  for (let offset = 6; offset < headerEnd; offset += 1 + body[offset]!) {
    if (body[offset + 1] === 33) body.fill(0x42, offset + 3, offset + 1 + body[offset]!);
  }
  const trailer = Buffer.alloc(6);
  trailer[0] = 4; trailer[1] = 255; trailer.writeUInt32BE(headerEnd, 2);
  const digest = await crypto.subtle.digest("SHA-256", Buffer.concat([Buffer.from("message"), body.subarray(0, headerEnd), trailer]));
  const privateKey = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", d: Buffer.from(key.seedHex, "hex").toString("base64url"), x: Buffer.from(key.pubHex, "hex").toString("base64url") }, "Ed25519", false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, digest));
  const unhashedEnd = headerEnd + 2 + body.readUInt16BE(headerEnd);
  const mpi = (half: Uint8Array) => {
    const start = half.findIndex(b => b !== 0);
    const bytes = half.subarray(start < 0 ? half.length : start);
    const bits = bytes.length * 8 - (bytes.length ? Math.clz32(bytes[0]!) - 24 : 0);
    return Buffer.concat([Buffer.from([bits >> 8, bits & 255]), bytes]);
  };
  body.fill(0x42, headerEnd + 6, unhashedEnd); // match the forged fingerprint's low 64 bits
  const forged = Buffer.concat([body.subarray(0, unhashedEnd), new Uint8Array(digest).subarray(0, 2),
    mpi(signature.subarray(0, 32)), mpi(signature.subarray(32))]);
  const encoded = Buffer.concat([Buffer.from([0xc2, forged.length]), forged]);
  await writeFuseFile(fs, "/forged", new TextEncoder().encode(`-----BEGIN PGP SIGNATURE-----\n${encoded.toString("base64")}\n-----END PGP SIGNATURE-----\n`));
  const result = await runGpg(fs, ["--status-fd=1", "--verify", "/forged", "-"], "message");
  assert.equal(result.exitCode, 2);
  assert.match(result.stdout, /\[GNUPG:\] NO_PUBKEY 4242424242424242/);
  assert.doesNotMatch(result.stdout, /GOODSIG|VALIDSIG/);
});

test("gpg bounds import, signing, signature and payload file inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/large", new Uint8Array(65));
  for (const args of [["--import", "/large"], ["--detach-sign", "/large"], ["--verify", "/large"]]) {
    const result = await runGpg(fs, args, "", 64);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("maximum buffered size of 64 bytes"), result.stderr);
  }
});


test("gpg bounds verification payload files after reading a valid signature", async () => {
  const fs = createMemoryFuseFileSystem();
  assert.equal((await runGpg(fs, ["--quick-generate-key", "Signer"])).exitCode, 0);
  const sign = await runGpg(fs, ["--armor", "--detach-sign"], "message");
  assert.equal(sign.exitCode, 0);
  await writeFuseFile(fs, "/signature", new TextEncoder().encode(sign.stdout));
  await writeFuseFile(fs, "/large", new Uint8Array(513));
  const result = await runGpg(fs, ["--verify", "/signature", "/large"], "", 512);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("maximum buffered size of 512 bytes"), result.stderr);
  assert.equal(result.stdout, "");
});

test("gpg supports symmetric encryption (-c) and decryption (-d) with --passphrase and rejects wrong passphrases", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sales.csv", new TextEncoder().encode("region,q1,q2\nNA,120,150\n"));

  const enc = await runGpg(fs, ["--batch", "--passphrase", "secret123", "-c", "--output", "/sales.csv.gpg", "/sales.csv"]);
  assert.equal(enc.exitCode, 0);

  const dec = await runGpg(fs, ["--batch", "--passphrase", "secret123", "-d", "/sales.csv.gpg"]);
  assert.equal(dec.exitCode, 0);
  assert.equal(dec.stdout, "region,q1,q2\nNA,120,150\n");

  const bad = await runGpg(fs, ["--batch", "--passphrase", "wrong", "-d", "/sales.csv.gpg"]);
  assert.notEqual(bad.exitCode, 0);
  assert.match(bad.stderr, /decryption failed/);

  const armorEnc = await runGpg(fs, ["--batch", "--passphrase=secret123", "--armor", "--symmetric", "/sales.csv"]);
  assert.equal(armorEnc.exitCode, 0);
  const ascBytes = await readFuseFile(fs, "/sales.csv.asc");
  assert.match(new TextDecoder().decode(ascBytes), /-----BEGIN PGP MESSAGE-----/);
  const armorDec = await runGpg(fs, ["--batch", "--passphrase=secret123", "--decrypt", "/sales.csv.asc"]);
  assert.equal(armorDec.exitCode, 0);
  assert.equal(armorDec.stdout, "region,q1,q2\nNA,120,150\n");
});


for (const length of [0, 17, 65521]) test(`gpg symmetric encryption interoperates with Node without WebCrypto for ${length} bytes`, async t => {
  for (const method of ["deriveKey", "encrypt", "decrypt"] as const) {
    t.mock.method(globalThis.crypto.subtle, method, () => { throw new Error("WebCrypto symmetric path unavailable"); });
  }
  const fs = createMemoryFuseFileSystem(), passphrase = "sëcret🔑";
  const plaintext = Uint8Array.from({length}, (_, i) => i * 197 + 11);
  await writeFuseFile(fs, "/plain", plaintext);
  for (const armor of [false, true]) {
    const result = await runGpg(fs, ["--yes", "--passphrase", passphrase, "-c", ...(armor ? ["--armor"] : []), "-o", "/cipher", "/plain"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = await readFuseFile(fs, "/cipher");
    const envelope = armor ? Buffer.from(new TextDecoder().decode(bytes).split("\n").filter(line => line && !line.startsWith("-----")).join(""), "base64") : bytes;
    assert.equal(Buffer.from(envelope.subarray(0, 8)).toString(), "PGPSYM1\0");
    const key = pbkdf2Sync(passphrase, envelope.subarray(8, 24), 10000, 32, "sha256");
    const decipher = createDecipheriv("aes-256-gcm", key, envelope.subarray(24, 36));
    decipher.setAuthTag(envelope.subarray(-16));
    assert.deepEqual(new Uint8Array(Buffer.concat([decipher.update(envelope.subarray(36, -16)), decipher.final()])), plaintext);
    const decrypted = await runGpg(fs, ["--yes", "--passphrase", passphrase, "-d", "-o", "/result", "/cipher"]);
    assert.equal(decrypted.exitCode, 0, decrypted.stderr);
    assert.deepEqual(await readFuseFile(fs, "/result"), plaintext);
  }
  const salt = new Uint8Array(16).fill(3), nonce = new Uint8Array(12).fill(7);
  const cipher = createCipheriv("aes-256-gcm", pbkdf2Sync(passphrase, salt, 10000, 32, "sha256"), nonce);
  const envelope = Buffer.concat([Buffer.from("PGPSYM1\0"), salt, nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  await writeFuseFile(fs, "/node", envelope);
  const decrypted = await runGpg(fs, ["--yes", "--passphrase", passphrase, "-d", "-o", "/result", "/node"]);
  assert.equal(decrypted.exitCode, 0, decrypted.stderr);
  assert.deepEqual(await readFuseFile(fs, "/result"), plaintext);
  envelope[envelope.length - 1]! ^= 1;
  await writeFuseFile(fs, "/node", envelope);
  const rejected = await runGpg(fs, ["--passphrase", passphrase, "-d", "-o", "/result", "/node"]);
  assert.equal(rejected.exitCode, 2);
  assert.match(rejected.stderr, /Bad session key/);
  assert.deepEqual(await readFuseFile(fs, "/result"), plaintext);
});

test("gpg verifies public certificates and detached signatures without WebCrypto verification or hashing", async t => {
  const source = createMemoryFuseFileSystem();
  assert.equal((await runGpg(source, ["--quick-generate-key", "Alice"])).exitCode, 0);
  const signature = await runGpg(source, ["--armor", "--detach-sign"], "signed data");
  assert.equal(signature.exitCode, 0);
  const exported = await runGpg(source, ["--armor", "--export"]);
  assert.equal(exported.exitCode, 0);
  for (const method of ["verify", "importKey", "digest"] as const) {
    t.mock.method(globalThis.crypto.subtle, method, () => { throw new Error("WebCrypto verification unavailable"); });
  }
  const fs = createMemoryFuseFileSystem();
  const imported = await runGpg(fs, ["--import"], exported.stdout);
  assert.equal(imported.exitCode, 0, imported.stderr);
  await writeFuseFile(fs, "/signature", new TextEncoder().encode(signature.stdout));
  const verified = await runGpg(fs, ["--status-fd=1", "--verify", "/signature", "-"], "signed data");
  assert.equal(verified.exitCode, 0, verified.stderr);
  assert.match(verified.stdout, /GOODSIG/);
  const invalid = await runGpg(fs, ["--status-fd=1", "--verify", "/signature", "-"], "tampered data");
  assert.notEqual(invalid.exitCode, 0);
  assert.doesNotMatch(invalid.stdout, /GOODSIG/);
});

test("legacy public-only keyrings verify independent Ed25519 signatures through Rust", async t => {
  const key = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 19)]), type: "pkcs8", format: "der"});
  const publicKey = createPublicKey(key).export({type: "spki", format: "der"}).subarray(-32);
  const keyId = createHash("sha256").update(publicKey).digest().subarray(-8);
  const head = Buffer.concat([Buffer.from([4, 0, 22, 8, 0, 10, 9, 16]), keyId]);
  const trailer = Buffer.from([4, 255, 0, 0, 0, head.length]);
  const hash = createHash("sha256").update("legacy message").update(head).update(trailer).digest();
  const signature = sign(null, hash, key);
  const body = Buffer.concat([head, Buffer.from([0, 34, 33, 156]), publicKey, hash.subarray(0, 2), Buffer.from([1, 0]), signature.subarray(0, 32), Buffer.from([1, 0]), signature.subarray(32)]);
  const packet = Buffer.concat([Buffer.from([194, body.length]), body]);
  for (const method of ["verify", "importKey", "digest"] as const) {
    t.mock.method(globalThis.crypto.subtle, method, () => { throw new Error("WebCrypto verification unavailable"); });
  }
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/home/user/.gnupg", {recursive: true});
  await writeFuseFile(fs, "/home/user/.gnupg/keyring.json", new TextEncoder().encode(JSON.stringify([{uid: "Legacy Alice", keyIdHex: keyId.toString("hex").toUpperCase(), pubHex: publicKey.toString("hex") }])));
  await writeFuseFile(fs, "/signature", packet);
  const result = await runGpg(fs, ["--status-fd=1", "--verify", "/signature", "-"], "legacy message");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /GOODSIG/);
  assert.match(result.stderr, /Legacy Alice/);
  packet[packet.length - 1]! ^= 1;
  await writeFuseFile(fs, "/signature", packet);
  const rejected = await runGpg(fs, ["--status-fd=1", "--verify", "/signature", "-"], "legacy message");
  assert.notEqual(rejected.exitCode, 0);
  assert.doesNotMatch(rejected.stdout, /GOODSIG/);
});

test("gpg generates and signs OpenPGP keys without WebCrypto signing or hashing", async t => {
  for (const method of ["generateKey", "exportKey", "importKey", "sign", "verify", "digest"] as const) {
    t.mock.method(globalThis.crypto.subtle, method, () => { throw new Error("WebCrypto Ed25519 unavailable"); });
  }
  const fs = createMemoryFuseFileSystem();
  const generated = await runGpg(fs, ["--quick-generate-key", "Rust Alice"]);
  assert.equal(generated.exitCode, 0, generated.stderr);
  const signed = await runGpg(fs, ["--armor", "--detach-sign"], "signed data");
  assert.equal(signed.exitCode, 0, signed.stderr);
  const exported = await runGpg(fs, ["--armor", "--export"]);
  const recipient = createMemoryFuseFileSystem();
  assert.equal((await runGpg(recipient, ["--import"], exported.stdout)).exitCode, 0);
  await writeFuseFile(recipient, "/signature", new TextEncoder().encode(signed.stdout));
  const verified = await runGpg(recipient, ["--verify", "/signature", "-"], "signed data");
  assert.equal(verified.exitCode, 0, verified.stderr);
  assert.match(verified.stderr, /Rust Alice/);
});

test("gpg rejects mismatched stored secret keys before replacing signatures", async () => {
  const fs = createMemoryFuseFileSystem();
  assert.equal((await runGpg(fs, ["--quick-generate-key", "Alice"])).exitCode, 0);
  const path = "/home/user/.gnupg/keyring.json";
  const keys = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, path))) as {seedHex: string}[];
  keys[0]!.seedHex = "42".repeat(32);
  await writeFuseFile(fs, path, new TextEncoder().encode(JSON.stringify(keys)));
  await writeFuseFile(fs, "/signature", new TextEncoder().encode("preserve"));
  const result = await runGpg(fs, ["--yes", "--detach-sign", "-o", "/signature"], "signed data");
  assert.notEqual(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/signature")), "preserve");
});

test("gpg erases generated seed bytes after saving the matching Rust-derived public key", async t => {
  let entropy: Uint8Array | undefined;
  t.mock.method(crypto, "getRandomValues", <T extends ArrayBufferView | null>(array: T): T => {
    assert.ok(array instanceof Uint8Array);
    entropy = array;
    array.fill(19);
    return array;
  });
  const fs = createMemoryFuseFileSystem();
  const result = await runGpg(fs, ["--quick-generate-key", "Alice"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(entropy && entropy.length === 32 && entropy.every(byte => byte === 0));
  const keys = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/home/user/.gnupg/keyring.json"))) as {seedHex: string; pubHex: string}[];
  const seed = Buffer.alloc(32, 19);
  const key = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), type: "pkcs8", format: "der"});
  assert.equal(keys[0]!.seedHex, seed.toString("hex"));
  assert.equal(keys[0]!.pubHex, createPublicKey(key).export({type: "spki", format: "der"}).subarray(-32).toString("hex"));
});

test("gpg refuses key generation when host entropy fails", async t => {
  t.mock.method(crypto, "getRandomValues", () => { throw new Error("entropy unavailable"); });
  const fs = createMemoryFuseFileSystem();
  const result = await runGpg(fs, ["--quick-generate-key", "Alice"]);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /entropy unavailable/);
  await assert.rejects(readFuseFile(fs, "/home/user/.gnupg/keyring.json"));
});

for (const args of [
  ["--quick-generate-key"],
  ["--quick-generate-key", ""],
  ["--symmetric", "--quick-generate-key", "Alice"],
  ["--quick-generate-key", "Alice", "rsa4096"],
  ["--quick-generate-key", "Alice", "ed25519", "encrypt"],
  ["--quick-generate-key", "Alice", "ed25519", "sign", "1y"],
  ["--quick-generate-key", "Alice", "ed25519", "sign", "never", "extra"],
  ["--passphrase", "secret", "--quick-generate-key", "Alice"],
  ["--passphrase-file", "/secret", "--quick-generate-key", "Alice"],
  ["--passphrase-fd", "0", "--quick-generate-key", "Alice"],
  ["--gen-key", "Alice"],
  ["--full-generate-key", "Alice"],
  ["--edit-key", "Alice"],
  ["--delete-keys", "Alice"],
  ["--export-secret-keys", "Alice"],
  ["--import-ownertrust"],
]) test(`gpg rejects unsupported key management without effects: ${args.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const before = await readFuseDirectory(fs, "/");
  const result = await runGpg(fs, args, "secret");
  assert.equal(result.exitCode, 2, JSON.stringify(result));
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.startsWith("gpg: "));
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
});

test("gpg accepts explicit unprotected Ed25519 signing keys with no expiry", async () => {
  const fs = createMemoryFuseFileSystem();
  const result = await runGpg(fs, ["--passphrase", "", "--quick-gen-key", "Alice", "ed25519", "sign", "0"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const listed = await runGpg(fs, ["--with-colons", "--list-secret-keys"]);
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.ok(listed.stdout.includes("sec:-:255:22:"));
  assert.equal(listed.stdout.split(":")[6], "");
});

test("gpg encrypts to a recipient and decrypts authenticated OpenPGP messages", async () => {
  const fs = createMemoryFuseFileSystem();
  assert.equal((await runGpg(fs, ["--quick-generate-key", "Recipient <recipient@example.com>"])).exitCode, 0);
  const encrypted = await runGpg(fs, ["--encrypt", "--recipient", "recipient@example.com", "--armor", "--status-fd=2"], "recipient message\n");
  assert.equal(encrypted.exitCode, 0, encrypted.stderr);
  assert.match(encrypted.stdout, /^-----BEGIN PGP MESSAGE-----/);
  assert.match(encrypted.stderr, /\[GNUPG:\] END_ENCRYPTION/);
  const decrypted = await runGpg(fs, ["--decrypt", "--status-fd=2"], encrypted.stdout);
  assert.equal(decrypted.exitCode, 0, decrypted.stderr);
  assert.equal(decrypted.stdout, "recipient message\n");
  assert.match(decrypted.stderr, /\[GNUPG:\] DECRYPTION_OKAY/);
});

test("gpg imports a native encryption certificate and secret key, then decrypts a recorded GnuPG message", async () => {
  const {default: fixture} = await import("../tests/recipient.json", {with: {type: "json"}});
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/public", Buffer.from(fixture.public, "hex"));
  await writeFuseFile(fs, "/secret", Buffer.from(fixture.secret, "hex"));
  await writeFuseFile(fs, "/message", Buffer.from(fixture.message, "hex"));
  const imported = await runGpg(fs, ["--import", "/public"]);
  assert.equal(imported.exitCode, 0, imported.stderr);
  const encrypted = await runGpg(fs, ["-e", "-rrecipient@example.test", "-a"], fixture.plaintext);
  assert.equal(encrypted.exitCode, 0, encrypted.stderr);
  const missing = await runGpg(fs, ["-d", "/message"]);
  assert.equal(missing.exitCode, 2);
  assert.equal(missing.stdout, "");
  const secret = await runGpg(fs, ["--import", "/secret"]);
  assert.equal(secret.exitCode, 0, secret.stderr);
  const decrypted = await runGpg(fs, ["-d", "/message"]);
  assert.equal(decrypted.exitCode, 0, decrypted.stderr);
  assert.equal(decrypted.stdout, fixture.plaintext);
  assert.equal((await runGpg(fs, ["-d"], encrypted.stdout)).stdout, fixture.plaintext);
});

test("gpg rejects tampered recipient ciphertext without replacing output or releasing plaintext", async () => {
  const {default: fixture} = await import("../tests/recipient.json", {with: {type: "json"}});
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/secret", Buffer.from(fixture.secret, "hex"));
  assert.equal((await runGpg(fs, ["--import", "/secret"])).exitCode, 0);
  const corrupted = Buffer.from(fixture.message, "hex");
  corrupted[corrupted.length - 1]! ^= 1;
  await writeFuseFile(fs, "/message", corrupted);
  await writeFuseFile(fs, "/output", new TextEncoder().encode("keep"));
  const result = await runGpg(fs, ["--yes", "-d", "-o", "/output", "/message"]);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "keep");
});

test("gpg resolves multiple recipients from public-only keyrings and preserves file overwrite rules", async () => {
  const alice = createMemoryFuseFileSystem(), bob = createMemoryFuseFileSystem(), sender = createMemoryFuseFileSystem();
  for (const [fs, name] of [[alice, "Alice"], [bob, "Bob"]] as const) {
    assert.equal((await runGpg(fs, ["--quick-generate-key", name])).exitCode, 0);
    const exported = await runGpg(fs, ["--export", "--armor"]);
    assert.equal((await runGpg(sender, ["--import"], exported.stdout)).exitCode, 0);
  }
  await writeFuseFile(sender, "/payload", new TextEncoder().encode("two recipients\n"));
  const encrypted = await runGpg(sender, ["-e", "-r", "Alice", "--recipient=Bob", "/payload"]);
  assert.equal(encrypted.exitCode, 0, encrypted.stderr);
  const ciphertext = await readFuseFile(sender, "/payload.gpg");
  assert.equal((await runGpg(sender, ["-e", "-r", "Alice", "/payload"])).exitCode, 2);
  assert.deepEqual(await readFuseFile(sender, "/payload.gpg"), ciphertext);
  for (const fs of [alice, bob]) {
    await writeFuseFile(fs, "/encrypted", ciphertext);
    const result = await runGpg(fs, ["-d", "/encrypted"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "two recipients\n");
  }
});

test("gpg rejects missing, ambiguous and signing-only recipients before creating output", async () => {
  const fs = createMemoryFuseFileSystem();
  assert.equal((await runGpg(fs, ["--quick-generate-key", "Signer", "ed25519", "sign"])).exitCode, 0);
  assert.equal((await runGpg(fs, ["--quick-generate-key", "Alice One"])).exitCode, 0);
  assert.equal((await runGpg(fs, ["--quick-generate-key", "Alice Two"])).exitCode, 0);
  for (const args of [[], ["-r", "Missing"], ["-r", "Signer"], ["-r", "Alice"]]) {
    const result = await runGpg(fs, ["-e", ...args, "-o", "/output"], "payload");
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    await assert.rejects(readFuseFile(fs, "/output"));
  }
  const bounded = await runGpg(fs, ["-e", "-r", "Alice One", "-o", "/output"], "too large", 4);
  assert.equal(bounded.exitCode, 2);
  assert.match(bounded.stderr, /maximum buffered size/);
  await assert.rejects(readFuseFile(fs, "/output"));
});

test("gpg verifies SEIPD integrity and bounds native compressed output", async () => {
  const {default: fixture} = await import("../tests/recipient.json", {with: {type: "json"}});
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/secret", Buffer.from(fixture.secret, "hex"));
  assert.equal((await runGpg(fs, ["--import", "/secret"])).exitCode, 0);
  const seipd = Buffer.from(fixture.seipdMessage, "hex");
  await writeFuseFile(fs, "/message", seipd);
  const valid = await runGpg(fs, ["-d", "/message"]);
  assert.equal(valid.exitCode, 0, valid.stderr);
  assert.equal(valid.stdout, fixture.seipdPlaintext);
  seipd[seipd.length - 1]! ^= 1;
  await writeFuseFile(fs, "/message", seipd);
  assert.equal((await runGpg(fs, ["-d", "/message"])).exitCode, 2);
  const compressed = Buffer.from(fixture.compressedMessage, "hex");
  assert.ok(compressed.length < 1024);
  await writeFuseFile(fs, "/message", compressed);
  const limited = await runGpg(fs, ["-d", "/message"], "", 1024);
  assert.equal(limited.exitCode, 2);
  assert.equal(limited.stdout, "");
  const expanded = await runGpg(fs, ["-d", "/message"], "", 32768);
  assert.equal(expanded.exitCode, 0, expanded.stderr);
  assert.equal(expanded.stdout, "expanded message\n".repeat(1024));
});

// GnuPG's documented home precedence: --homedir, GNUPGHOME, then HOME/.gnupg.
for (const [env, options, directory] of [
  [{HOME: "/alice"}, [], "/alice/.gnupg"],
  [{HOME: "/alice", GNUPGHOME: "/keys"}, [], "/keys"],
  [{HOME: "/alice", GNUPGHOME: "/keys"}, ["--homedir", "/override"], "/override"],
  [{GNUPGHOME: "/keys"}, ["--homedir=relative"], "/relative"],
] as const) test(`gpg selects and isolates keyring ${directory}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const generated = await runGpg(fs, [...options, "--quick-gen-key", "Alice"], "", Infinity, env);
  assert.equal(generated.exitCode, 0, generated.stderr);
  assert.ok((await readFuseFile(fs, directory + "/keyring.json")).length);
  assert.ok((await runGpg(fs, [...options, "--list-keys"], "", Infinity, env)).stdout.includes("Alice"));
  assert.equal((await runGpg(fs, ["--list-keys"])).stdout, "");
  const signed = await runGpg(fs, [...options, "--armor", "--detach-sign"], "message", Infinity, env);
  assert.equal(signed.exitCode, 0, signed.stderr);
  assert.ok(signed.stdout.includes("BEGIN PGP SIGNATURE"));
});

test("gpg imports every file and explicit stdin and counts only new keys", async () => {
  const source = createMemoryFuseFileSystem(), fs = createMemoryFuseFileSystem();
  for (const uid of ["Alice", "Bob"]) {
    assert.equal((await runGpg(source, ["--quick-gen-key", uid])).exitCode, 0);
    const exported = await runGpg(source, ["--armor", "--export", uid]);
    await writeFuseFile(fs, "/" + uid, new TextEncoder().encode(exported.stdout));
  }
  const alice = new TextDecoder().decode(await readFuseFile(fs, "/Alice"));
  const result = await runGpg(fs, ["--import", "/Alice", "/Bob", "-"], alice);
  assert.deepEqual(result, {exitCode: 0, stdout: "",
    stderr: "gpg: Total number processed: 3\ngpg:               imported: 2\ngpg:              unchanged: 1\n"});
  const listed = await runGpg(fs, ["--list-keys"]);
  assert.ok(listed.stdout.includes("Alice"));
  assert.ok(listed.stdout.includes("Bob"));
  const duplicate = await runGpg(fs, ["--import"], alice);
  assert.equal(duplicate.exitCode, 0, duplicate.stderr);
  assert.equal(duplicate.stderr, "gpg: Total number processed: 1\ngpg:              unchanged: 1\n");
});

test("gpg bounds every import input, including explicit stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/empty", new TextEncoder().encode("[]"));
  await writeFuseFile(fs, "/large", new Uint8Array(65));
  for (const args of [["--import", "/empty", "/large"], ["--import", "-"]]) {
    const result = await runGpg(fs, args, "x".repeat(65), 64);
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.includes("maximum buffered size of 64 bytes"), result.stderr);
  }
});
