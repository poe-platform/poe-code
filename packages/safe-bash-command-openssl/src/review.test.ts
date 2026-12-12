import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts";
import { createOpensslCommand, type OpensslCommandsOptions } from "./index.js";

const openssl = process.env.OPENSSL_TEST_BINARY ?? (process.platform === "darwin" ? "/opt/homebrew/opt/openssl@3/bin/openssl" : "openssl");

async function run(args: string[], input: Uint8Array = new Uint8Array(), options: OpensslCommandsOptions = {}, fs = createMemoryFuseFileSystem()) {
  const chunks: Uint8Array[] = [];
  const errors: Uint8Array[] = [];
  const context = {
    args, cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
    stdin: (async function* () { yield input; })(),
    stdout: { async write(chunk: Uint8Array) { chunks.push(new Uint8Array(chunk)); } },
    stderr: { async write(chunk: Uint8Array) { errors.push(new Uint8Array(chunk)); } },
  } as unknown as CommandContext;
  const result = await createOpensslCommand(options).execute(context);
  return { exitCode: result.exitCode, output: Buffer.concat(chunks), error: Buffer.concat(errors).toString() };
}

for (const args of [["genrsa", "-traditional", "512"], ["ecparam", "-name", "prime256v1", "-genkey", "-noout"]]) {
  test(`review: reads native private DER from ${args[0]}`, async () => {
    const pem = execFileSync(openssl, args, { stdio: ["pipe", "pipe", "pipe"] });
    const der = Buffer.from(pem.toString().split("\n").filter(line => !line.startsWith("---")).join(""), "base64");
    const actual = await run(["pkey", "-inform", "DER", "-pubout"], der);
    assert.equal(actual.exitCode, 0, `${args.join(" ")}: ${actual.error}`);
    assert.deepEqual(actual.output, execFileSync(openssl, ["pkey", "-inform", "DER", "-pubout"], { input: der }));
  });
}

test("review: encryption interoperates with native for supported AES modes and password sources", async () => {
  const message = Buffer.from("secret message\n");
  // Deterministic native expectations captured from OpenSSL 3.0.13.
  for (const [cipher, derivation, expectedHex] of [
    ["-aes-128-cbc", [], "c26f96d0676c44c62ae8e4ce9c53adc1"],
    ["-aes-128-cbc", ["-pbkdf2", "-iter", "100"], "c12062d17410508e22de771182426500"],
    ["-aes-256-cbc", [], "58a6b58884d42765516eee6cb37e3afe"],
    ["-aes-256-cbc", ["-pbkdf2", "-iter", "100"], "e4f27963460aa7c64f03486502f1b91d"],
    ["-aes-256-ctr", [], "17ffe2cdeb8f096a18aaec3fa72aee"],
    ["-aes-256-ctr", ["-pbkdf2", "-iter", "100"], "b98c0b5676edc1a752e878777466b7"],
  ] as const) {
    const args = ["enc", cipher, "-S", "0123456789abcdef", "-pass", "pass:secret", ...derivation];
    const expected = Buffer.from(expectedHex, "hex");
    const encrypted = await run(args, message);
    assert.equal(encrypted.exitCode, 0, encrypted.error);
    assert.deepEqual(encrypted.output, expected);
    const decrypted = await run([...args, "-d"], expected);
    assert.equal(decrypted.exitCode, 0, decrypted.error);
    assert.deepEqual(decrypted.output, message);
  }
  const encrypted = await run(["enc", "-aes-256-cbc", "-pass", "stdin"], Buffer.from("secret\nsecret message\n"));
  assert.equal(encrypted.exitCode, 0, encrypted.error);
  assert.deepEqual(execFileSync(openssl, ["enc", "-d", "-aes-256-cbc", "-pass", "pass:secret"], { input: encrypted.output, stdio: ["pipe", "pipe", "pipe"] }), message);
});

test("review: encryption enforces configured password limit", async () => {
  const actual = await run(["enc", "-aes-256-cbc", "-pass", "pass:12345"], Buffer.from("data"), { limits: { maxPasswordBytes: 4 } });
  assert.equal(actual.exitCode, 1);
  assert.match(actual.error, /password.*size/);
});

test("review: password hashes match native for empty and UTF8 passwords", async () => {
  for (const [mode, password, expected] of [
    ["-1", "", "$1$salt$UsdFqFVB.FsuinRDK5eE..\n"],
    ["-1", "ąßé", "$1$salt$/u9nKjTxHdILkyh1NSQLD1\n"],
    ["-apr1", "", "$apr1$salt$AnXM5PAEa9T4ruYbwPoUh/\n"],
    ["-apr1", "ąßé", "$apr1$salt$8DOTn8CCSCauUzWZ5CMmh1\n"],
    ["-5", "ąßé", "$5$salt$Z5Icmkeb7SRBFozkd5oPUtSi5OjrHY/045Fcrkgzbb4\n"],
    ["-6", "ąßé", "$6$salt$oQdd.V5w3nWacDmBrDS1aVQUO5svbdZKas8OyQWpA7tpIj5jN3BL0ElJD2C83BgGJtScoRKNE054WDHFzNtnj1\n"],
  ] as const) {
    const args = ["passwd", mode, "-salt", "salt", password];
    const actual = await run(args);
    assert.equal(actual.exitCode, 0, actual.error);
    assert.deepEqual(actual.output, Buffer.from(expected));
  }
});

test("review: ECDSA rejects negative and noncanonical signature integers", async () => {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/key", Buffer.from(publicKey.export({ type: "spki", format: "pem" })));
  for (const encoded of ["3006020180020101", "300702020001020101", "30050200020101"]) {
    await writeFuseFile(fs, "/signature", Buffer.from(encoded, "hex"));
    const result = await run(["dgst", "-verify", "/key", "-signature", "/signature"], Buffer.from("message"), {}, fs);
    assert.equal(result.exitCode, 1);
    assert.equal(result.output.toString(), "Verification Failure\n");
  }
});

test("review: passwd honors SHA crypt rounds salt prefix", async () => {
  const args = ["passwd", "-5", "-salt", "rounds=1000$salt", "password"];
  const actual = await run(args);
  assert.equal(actual.exitCode, 0, actual.error);
  assert.deepEqual(actual.output, Buffer.from("$5$rounds=1000$salt$p.wiWs2zrZ7irikO2AL64QDIJo00A3KDq2xWHpLJGgB\n"));
});
