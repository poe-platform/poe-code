import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import type {CommandContext} from "safe-bash-contracts";
import {createOpensslCommand, type OpensslCommandsOptions} from "./index.js";
import {der} from "./io.js";

const fixture = JSON.parse(readFileSync(new URL("../tests/public-key.json", import.meta.url), "utf8"));
const bytes = (value: string): Uint8Array => new Uint8Array(Buffer.from(value, "hex"));
async function harness(options: OpensslCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, value] of Object.entries({key: fixture.rsa.private, public: fixture.rsa.public, alice: fixture.alice.private, bob: fixture.bob.public})) {
    await writeFuseFile(fs, `/${path}`, new TextEncoder().encode(value as string));
  }
  await writeFuseFile(fs, "/der", der(new TextEncoder().encode(fixture.rsa.private), "PEM"));
  await writeFuseFile(fs, "/message", bytes(fixture.message));
  await writeFuseFile(fs, "/digest", bytes(fixture.sha256));
  await writeFuseFile(fs, "/signature", bytes(fixture.signature));
  await writeFuseFile(fs, "/pss", bytes(fixture.pss));
  await writeFuseFile(fs, "/output", new TextEncoder().encode("untouched"));
  return {fs, async run(args: string[], input: Uint8Array = new Uint8Array()) {
    const output: Uint8Array[] = []; let stderr = "";
    const result = await createOpensslCommand(options).execute({
      args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {yield input;})(),
      stdout: {async write(chunk: Uint8Array) {output.push(chunk.slice());}},
      stderr: {async write(chunk: Uint8Array) {stderr += new TextDecoder().decode(chunk);}},
    } as unknown as CommandContext);
    return {exitCode: result.exitCode, stdout: Buffer.concat(output), stderr};
  }};
}

for (const padding of ["pkcs1", "oaep"]) {
  test(`RSA ${padding} decrypts recorded ciphertext and round trips`, async () => {
    const {fs, run} = await harness();
    const controls = ["-pkeyopt", `rsa_padding_mode:${padding}`, ...(padding === "oaep" ? ["-pkeyopt", "rsa_oaep_md:sha256", "-pkeyopt", "rsa_oaep_label:6c6162656c"] : [])];
    await writeFuseFile(fs, "/cipher", bytes(fixture[padding]));
    const decrypted = await run(["pkeyutl", "-decrypt", "-inkey", "/key", "-in", "/cipher", ...controls]);
    assert.equal(decrypted.exitCode, 0, decrypted.stderr);
    assert.deepEqual(decrypted.stdout, Buffer.from(fixture.message, "hex"));
    const encrypted = await run(["pkeyutl", "-encrypt", "-pubin", "-inkey", "/public", "-in", "/message", "-out", "/cipher", ...controls]);
    assert.equal(encrypted.exitCode, 0, encrypted.stderr);
    assert.equal(encrypted.stdout.length, 0);
    const roundtrip = await run(["pkeyutl", "-decrypt", "-inkey", "/key", "-in", "/cipher", ...controls]);
    assert.deepEqual(roundtrip.stdout, decrypted.stdout);
    assert.equal(roundtrip.exitCode, 0, roundtrip.stderr);
  });
}

test("pkeyutl verifies prehashed input and recovers a signed digest", async () => {
  const {run} = await harness();
  const verified = await run(["pkeyutl", "-verify", "-pubin", "-inkey", "/public", "-in", "/digest", "-sigfile", "/signature", "-pkeyopt", "digest:sha256"]);
  assert.equal(verified.exitCode, 0, verified.stderr);
  assert.equal(verified.stdout.toString(), "Signature Verified Successfully\n");
  const recovered = await run(["pkeyutl", "-verifyrecover", "-pubin", "-inkey", "/public", "-in", "/signature", "-pkeyopt", "digest:sha256"]);
  assert.equal(recovered.exitCode, 0, recovered.stderr);
  assert.equal(recovered.stdout.toString("hex"), fixture.sha256);
});

test("dgst accepts DER keys and PSS controls, retaining PKCS1 signatures", async () => {
  const {fs, run} = await harness();
  const pss = ["-sigopt", "rsa_padding_mode:pss", "-sigopt", "rsa_pss_saltlen:20"];
  const verified = await run(["dgst", "-sha256", "-verify", "/public", "-signature", "/pss", ...pss, "/message"]);
  assert.equal(verified.exitCode, 0, verified.stderr);
  assert.equal(verified.stdout.toString(), "Verified OK\n");
  const signed = await run(["dgst", "-sha256", "-keyform", "DER", "-sign", "/der", ...pss, "-out", "/pss", "/message"]);
  assert.equal(signed.exitCode, 0, signed.stderr);
  assert.equal((await run(["dgst", "-verify", "/public", "-signature", "/pss", ...pss, "/message"])).exitCode, 0);
  const existing = await run(["dgst", "-sha256", "-sign", "/key", "-out", "/output", "/message"]);
  assert.equal(existing.exitCode, 0, existing.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString("hex"), fixture.signature);
});

test("pkeyutl derives an ECDH shared secret", async () => {
  const {run} = await harness();
  const result = await run(["pkeyutl", "-derive", "-inkey", "/alice", "-peerkey", "/bob"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString("hex"), fixture.shared);
});

test("pkeyutl HKDF matches RFC 5869 case 1", async () => {
  const {run} = await harness();
  const result = await run(["pkeyutl", "-kdf", "HKDF", "-kdflen", "42", "-pkeyopt", "md:sha256", "-pkeyopt", `hexkey:${"0b".repeat(22)}`, "-pkeyopt", "hexsalt:000102030405060708090a0b0c", "-pkeyopt", "hexinfo:f0f1f2f3f4f5f6f7f8f9"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString("hex"), "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");
});

test("public-key failures preserve output and enforce budgets", async () => {
  const {fs, run} = await harness();
  for (const args of [
    ["-decrypt", "-pubin", "-inkey", "/public"],
    ["-decrypt", "-inkey", "/key", "-pkeyopt", "rsa_padding_mode:oaep"],
    ["-sign", "-inkey", "/key", "-pkeyopt", "rsa_padding_mode:invented"],
    ["-kdf", "HKDF", "-kdflen", "999999999", "-pkeyopt", "md:sha256"],
  ]) {
    const result = await run(["pkeyutl", ...args, "-in", "/message", "-out", "/output"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.notEqual(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "untouched");
  }
  const limited = await harness({maxBufferedBytes: 20});
  const result = await limited.run(["pkeyutl", "-encrypt", "-pubin", "-inkey", "/public", "-in", "/message"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maximum buffered size/);
});

test("OAEP accepts independent MGF1 digests and binary labels", async () => {
  const {fs, run} = await harness();
  const controls = ["-pkeyopt", "rsa_padding_mode:oaep", "-pkeyopt", "rsa_oaep_md:sha256", "-pkeyopt", "rsa_mgf1_md:sha1", "-pkeyopt", "rsa_oaep_label:00ff80"];
  const result = await run(["pkeyutl", "-decrypt", "-inkey", "/key", ...controls], bytes(fixture.oaepMixed));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString("hex"), fixture.message);
  for (const corrupt of [bytes(fixture.oaepMixed).subarray(1), new Uint8Array(128)]) {
    const result = await run(["pkeyutl", "-decrypt", "-inkey", "/key", ...controls, "-out", "/output"], corrupt);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "untouched");
  }
});

test("PSS zero salt and independent MGF1 match recorded signatures; auto detects salt", async () => {
  const {fs, run} = await harness();
  const controls = ["-sigopt", "rsa_padding_mode:pss", "-sigopt", "rsa_mgf1_md:sha384", "-sigopt", "rsa_pss_saltlen:0"];
  const signed = await run(["dgst", "-sign", "/key", ...controls, "/message"]);
  assert.equal(signed.exitCode, 0, signed.stderr);
  assert.equal(signed.stdout.toString("hex"), fixture.pssZero);
  await writeFuseFile(fs, "/signature", bytes(fixture.pssZero));
  const verify = ["dgst", "-verify", "/public", "-signature", "/signature", ...controls];
  for (const length of ["auto", "0"]) {
    const result = await run([...verify, "-sigopt", `rsa_pss_saltlen:${length}`, "/message"]);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  for (const controls of [["-sigopt", "rsa_pss_saltlen:1"], ["-sigopt", "rsa_mgf1_md:sha256"]]) {
    const result = await run([...verify, ...controls, "/message"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.toString(), "Verification Failure\n");
  }
  for (const length of ["digest", "max", "auto"]) {
    const signed = await run(["dgst", "-sign", "/key", "-sigopt", "rsa_padding_mode:pss", "-sigopt", `rsa_pss_saltlen:${length}`, "-out", "/signature", "/message"]);
    assert.equal(signed.exitCode, 0, signed.stderr);
    assert.equal((await run(["dgst", "-verify", "/public", "-signature", "/signature", "-sigopt", "rsa_padding_mode:pss", "/message"])).exitCode, 0);
  }
});

test("RSA without padding preserves full-width leading zeroes", async () => {
  const {run} = await harness();
  const controls = ["-pkeyopt", "rsa_padding_mode:none"];
  const encrypted = await run(["pkeyutl", "-encrypt", "-pubin", "-inkey", "/public", ...controls], bytes(fixture.rawInput));
  assert.equal(encrypted.exitCode, 0, encrypted.stderr);
  assert.equal(encrypted.stdout.toString("hex"), fixture.rawCipher);
  const decrypted = await run(["pkeyutl", "-decrypt", "-inkey", "/key", ...controls], encrypted.stdout);
  assert.equal(decrypted.exitCode, 0, decrypted.stderr);
  assert.equal(decrypted.stdout.toString("hex"), fixture.rawInput);
});

for (const digest of ["sha256", "md5-sha1"]) {
  test(`TLS1-PRF ${digest} matches recorded OpenSSL output`, async () => {
    const {run} = await harness();
    const result = await run(["pkeyutl", "-kdf", "TLS1-PRF", "-kdflen", "48", "-pkeyopt", `md:${digest}`, "-pkeyopt", "secret:secret", "-pkeyopt", "seed:label", "-pkeyopt", "seed:seed"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.toString("hex"), fixture.tls[digest]);
  });
}

test("HKDF extract/expand modes and work limits", async () => {
  const {run} = await harness();
  const base = ["pkeyutl", "-kdf", "HKDF", "-pkeyopt", "md:sha256"];
  const extracted = await run([...base, "-kdflen", "32", "-pkeyopt", "mode:EXTRACT_ONLY", "-pkeyopt", `hexkey:${"0b".repeat(22)}`, "-pkeyopt", "hexsalt:000102030405060708090a0b0c"]);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.equal(extracted.stdout.toString("hex"), "077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5");
  const expanded = await run([...base, "-kdflen", "42", "-pkeyopt", "mode:EXPAND_ONLY", "-pkeyopt", `hexkey:${extracted.stdout.toString("hex")}`, "-pkeyopt", "hexinfo:f0f1f2f3f4f5f6f7f8f9"]);
  assert.equal(expanded.exitCode, 0, expanded.stderr);
  assert.equal(expanded.stdout.toString("hex"), "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");
  const limited = await harness({limits: {maxIterations: 1}});
  const rejected = await limited.run([...base, "-kdflen", "33", "-pkeyopt", "key:secret"]);
  assert.equal(rejected.exitCode, 1);
  assert.match(rejected.stderr, /work limit/);
});
