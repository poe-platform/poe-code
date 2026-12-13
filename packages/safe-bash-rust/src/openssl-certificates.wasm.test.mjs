import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {createPrivateKey, generateKeyPairSync, X509Certificate} from "node:crypto";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("native OpenSSL issues an independently verifiable certificate with the supplied key", async () => {
  const pair = generateKeyPairSync("ec", {namedCurve: "prime256v1"});
  const key = pair.privateKey.export({type: "pkcs8", format: "pem"});
  const shell = new RustWasmBash({forceNative: true, files: {"/key": key}});
  try {
    const result = await shell.exec("openssl req -new -x509 -key /key -subj /CN=rust.example/O=Test -days 2 -out /certificate");
    assert.equal(result.exitCode, 0, result.stderr);
    const certificate = new X509Certificate(await readFuseFile(shell.fs, "/certificate"));
    assert.equal(certificate.subject, "CN=rust.example\nO=Test");
    assert.equal(certificate.issuer, certificate.subject);
    assert.equal(certificate.verify(pair.publicKey), true);
    assert.equal(certificate.checkPrivateKey(pair.privateKey), true);
    assert.equal(Date.parse(certificate.validTo) - Date.parse(certificate.validFrom), 2 * 86400000);
  } finally { await shell.dispose(); }
});

test("native OpenSSL parses the subject and expiration of an independent certificate", async () => {
  // Native OpenSSL fixture, valid December 5–7, 2026.
  const certificate = `-----BEGIN CERTIFICATE-----
MIIBqjCCAU+gAwIBAgIUfqz+EldUm49cXf66D8ZfqXnf60MwCgYIKoZIzj0EAwIw
KjEXMBUGA1UEAwwOb3JhY2xlLmV4YW1wbGUxDzANBgNVBAoMBk9yYWNsZTAeFw0y
NjEyMDUyMjM2MTJaFw0yNjEyMDcyMjM2MTJaMCoxFzAVBgNVBAMMDm9yYWNsZS5l
eGFtcGxlMQ8wDQYDVQQKDAZPcmFjbGUwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNC
AAQCrjb0Z0UZ+2EBmnj9/PCrNzPWaK/sSOhI9kJVkj4PI4URZ7pJ36/M6AdxQMDn
u5Veag3cjuRllHIdk9rO9V/mo1MwUTAdBgNVHQ4EFgQUIkHJ0eyeWqBWZabaCPl1
L8HQoGMwHwYDVR0jBBgwFoAUIkHJ0eyeWqBWZabaCPl1L8HQoGMwDwYDVR0TAQH/
BAUwAwEB/zAKBggqhkjOPQQDAgNJADBGAiEAh37fFd2TEP/SoRt59F/n41hUk/9w
3GozyoFFYh7GSVACIQCao6rB+OJKUU8o18UZM4ASD3rNo4DYoH7nbryOVurVAg==
-----END CERTIFICATE-----
`;
  const shell = new RustWasmBash({forceNative: true, files: {"/certificate": certificate}});
  try {
    const result = await shell.exec("openssl x509 -in /certificate -noout -subject");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "subject=CN=oracle.example, O=Oracle\n");
    assert.equal((await shell.exec("openssl x509 -in /certificate -noout -enddate")).stdout, "notAfter=Dec  7 22:36:12 2026 GMT\n");
    const identifier = await shell.exec("openssl x509 -in /certificate -noout -ext subjectKeyIdentifier");
    assert.equal(identifier.exitCode, 0, identifier.stderr);
    assert.equal(identifier.stdout.trim().split("\n").at(-1).trim().replaceAll(" ", "").toUpperCase(), "2241C9D1EC9E5AA05665A6DA08F9752FC1D0A063");
  } finally { await shell.dispose(); }
});

test("native OpenSSL rejects malformed certificate bytes without replacing output", async () => {
  const shell = new RustWasmBash({forceNative: true, files: {"/invalid": "not a certificate", "/output": "preserve"}});
  try {
    const result = await shell.exec("openssl x509 -inform DER -in /invalid -out /output");
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.from(await readFuseFile(shell.fs, "/output")).toString(), "preserve");
  } finally { await shell.dispose(); }
});

for (const algorithm of ["rsa", "prime256v1", "secp384r1", "secp521r1", "ed25519"]) {
  test(`native certificates and CSRs support ${algorithm} keys`, async () => {
    const pair = algorithm === "rsa" ? generateKeyPairSync("rsa", {modulusLength: 1024})
      : algorithm === "ed25519" ? generateKeyPairSync("ed25519") : generateKeyPairSync("ec", {namedCurve: algorithm});
    const key = pair.privateKey.export({type: "pkcs8", format: "pem"});
    const shell = new RustWasmBash({forceNative: true, files: {"/key": key}});
    try {
      for (const digest of ["sha1", "sha256", "sha384", "sha512"]) {
        const generated = await shell.exec(`openssl req -new -x509 -key /key -subj /CN=signatures -${digest} -out /certificate`);
        assert.equal(generated.exitCode, 0, generated.stderr);
        const certificate = new X509Certificate(await readFuseFile(shell.fs, "/certificate"));
        assert.equal(certificate.verify(pair.publicKey), true);
        assert.equal(certificate.checkPrivateKey(pair.privateKey), true);
      }
      const request = await shell.exec("openssl req -new -key /key -subj /CN=request -out /request");
      assert.equal(request.exitCode, 0, request.stderr);
      assert.equal((await shell.exec("openssl req -in /request -verify -noout")).exitCode, 0);
      if (algorithm === "rsa" || algorithm === "prime256v1") {
        assert.equal((await shell.exec("openssl req -in /request -outform DER -out /der")).exitCode, 0);
        const altered = await readFuseFile(shell.fs, "/der");
        altered[altered.length - 1] ^= 1;
        await writeFuseFile(shell.fs, "/altered", altered);
        const rejected = await shell.exec("openssl req -inform DER -in /altered -verify -noout");
        assert.equal(rejected.exitCode, 1);
        assert.match(rejected.stderr, /failure/);
      }

    } finally { await shell.dispose(); }
  });
}

test("native OpenSSL verifies a recorded CSR and rejects an altered signature", async () => {
  // OpenSSL 3.0.13: req -new -key <Ed25519 test key> -subj /CN=recorded.example.
  const request = `-----BEGIN CERTIFICATE REQUEST-----
MIGaME4CAQAwGzEZMBcGA1UEAwwQcmVjb3JkZWQuZXhhbXBsZTAqMAUGAytlcAMh
AEuAvfmGaH3DmwBhh0IgdhTAqxmWtqKV+XSkLfwacf4xoAAwBQYDK2VwA0EALVSc
GZSvKqsPyHPBE1EyCtLqD7DlEdAbJwOnKgXC+k97jASDRxodEO+W9AZHrft0TyHt
4MoWKsrtfRhF3ellCA==
-----END CERTIFICATE REQUEST-----
`;
  const shell = new RustWasmBash({forceNative: true, files: {"/request": request}});
  try {
    const verified = await shell.exec("openssl req -in /request -verify -noout");
    assert.equal(verified.exitCode, 0, verified.stderr);
    assert.equal((await shell.exec("openssl req -in /request -outform DER -out /der")).exitCode, 0);
    const altered = await readFuseFile(shell.fs, "/der");
    altered[altered.length - 1] ^= 1;
    await writeFuseFile(shell.fs, "/altered", altered);
    for (const output of ["-noout", "-outform DER -out /verified"]) {
      const rejected = await shell.exec(`openssl req -inform DER -in /altered -verify ${output}`);
      assert.equal(rejected.exitCode, 1);
      assert.match(rejected.stderr, /failure/);
    }
  } finally { await shell.dispose(); }
});

test("native certificate key generation and supported extensions interoperate", async () => {
  const shell = new RustWasmBash({forceNative: true});
  try {
    for (const algorithm of ["rsa:1024", "ec:prime256v1", "ec:secp384r1", "ec:secp521r1", "ed25519"]) {
      const result = await shell.exec(`openssl req -new -x509 -newkey ${algorithm} -keyout /key -out /cert -subj /CN=ca.example/O=Test -days 2 -addext basicConstraints=critical,CA:TRUE,pathlen:256 -addext subjectAltName=DNS:ca.example,IP:127.0.0.1,IP:::1,email:user@example.com,URI:https://example.com,RID:1.2.3.4 -addext keyUsage=critical,digitalSignature,keyCertSign -addext extendedKeyUsage=serverAuth,clientAuth -addext subjectKeyIdentifier=hash`);
      assert.equal(result.exitCode, 0, result.stderr);
      const certificate = new X509Certificate(await readFuseFile(shell.fs, "/cert"));
      assert.equal(certificate.ca, true);
      assert.match(certificate.subjectAltName, /DNS:ca.example/);
      assert.equal(certificate.checkPrivateKey(createPrivateKey(Buffer.from(await readFuseFile(shell.fs, "/key")).toString())), true);
      assert.deepEqual(certificate.keyUsage, ["1.3.6.1.5.5.7.3.1", "1.3.6.1.5.5.7.3.2"]);
      const inspection = await shell.exec("openssl x509 -in /cert -noout -ext subjectAltName,basicConstraints,keyUsage,extendedKeyUsage,subjectKeyIdentifier");
      assert.equal(inspection.exitCode, 0, inspection.stderr);
      for (const value of ["DNS: ca.example", "IP: 127.0.0.1", "Path Length: 256", "digitalSignature", "server authentication", "Subject Key Identifier"]) assert.ok(inspection.stdout.includes(value), value);

    }
  } finally { await shell.dispose(); }
});

test("native certificate failures preserve both certificate and private-key outputs", async t => {
  const shell = new RustWasmBash({forceNative: true, files: {"/key": "preserve key", "/cert": "preserve certificate", "/invalid": "bad key"}});
  try {
    for (const options of ["-key /invalid", "-newkey ec:prime256v1 -addext subjectAltName=IP:invalid", "-newkey ec:prime256v1 -outform INVALID"]) {
      const result = await shell.exec(`openssl req -new -x509 ${options} -subj /CN=test -keyout /key -out /cert`);
      assert.equal(result.exitCode, 1);
      assert.equal(Buffer.from(await readFuseFile(shell.fs, "/key")).toString(), "preserve key");
      assert.equal(Buffer.from(await readFuseFile(shell.fs, "/cert")).toString(), "preserve certificate");
    }
    t.mock.method(globalThis.crypto, "getRandomValues", () => { throw new Error("entropy unavailable"); });
    assert.equal((await shell.exec("openssl req -new -x509 -newkey ec:prime256v1 -subj /CN=test -keyout /key -out /cert")).exitCode, 1);
    assert.equal(Buffer.from(await readFuseFile(shell.fs, "/key")).toString(), "preserve key");
    assert.equal(Buffer.from(await readFuseFile(shell.fs, "/cert")).toString(), "preserve certificate");
  } finally { await shell.dispose(); }
});
