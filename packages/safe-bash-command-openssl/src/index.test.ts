import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { X509Certificate, verify as nativeVerify, sign as nativeSign, createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts";
import { createOpensslCommand, settings } from "./index.js";

const nativeOpenssl = process.env.OPENSSL_TEST_BINARY ?? (process.platform === "darwin" ? "/opt/homebrew/opt/openssl@3/bin/openssl" : "openssl");
assert.ok(execFileSync(nativeOpenssl, ["version"], { encoding: "utf8" }).startsWith("OpenSSL 3."), "Differential tests require OpenSSL 3 (OPENSSL_TEST_BINARY may select it)");

async function runOpenssl(
  fs: FuseFileSystem,
  args: string[],
  stdinText = "",
  maxBufferedBytes = Infinity,
  env: Record<string, string> = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const cmd = createOpensslCommand({ maxBufferedBytes });
  const stdoutChunks: Uint8Array[] = [];
  const stderrChunks: Uint8Array[] = [];
  const stdinBytes = new TextEncoder().encode(stdinText);
  const ctx = {
    args,
    cwd: "/",
    env,
    fs: fs,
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

test("openssl command definition exports standard contract and settings", () => {
  const def = createOpensslCommand();
  assert.equal(def.name, "openssl");
  assert.equal(typeof def.execute, "function");
  assert.equal(settings().maxBufferedBytes, 16 * 1024 * 1024);
  for (const value of [Infinity, 16]) {
    assert.equal(settings({ maxBufferedBytes: value }).maxBufferedBytes, value);
    assert.equal(settings({ limits: { maxBufferedBytes: value } }).maxBufferedBytes, value);
  }
  for (const value of [-Infinity, NaN, -1, 0, 1.5]) {
    assert.throws(() => settings({ maxBufferedBytes: value }), RangeError);
  }
});

for (const algorithm of ["rsa", "ec"] as const) {
  test(`MD5 ${algorithm} signatures interoperate with OpenSSL and preserve output without entropy`, async t => {
    const pair = algorithm === "rsa"
      ? generateKeyPairSync("rsa", { modulusLength: 1024 })
      : generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const fs = createMemoryFuseFileSystem();
    const message = Buffer.from("signed message\0\xff\n");
    await writeFuseFile(fs, "/key", Buffer.from(pair.privateKey.export({ type: "pkcs8", format: "pem" })));
    await writeFuseFile(fs, "/public", Buffer.from(pair.publicKey.export({ type: "spki", format: "pem" })));
    await writeFuseFile(fs, "/message", message);
    const signed = await runOpenssl(fs, ["dgst", "-md5", "-sign", "/key", "-out", "/signature", "/message"]);
    assert.deepEqual(signed, { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(nativeVerify("md5", message, pair.publicKey, await readFuseFile(fs, "/signature")), true);
    await writeFuseFile(fs, "/signature", nativeSign("md5", message, pair.privateKey));
    for (const [option, key] of [["-verify", "/public"], ["-prverify", "/key"]]) {
      assert.deepEqual(await runOpenssl(fs, ["dgst", "-md5", option!, key!, "-signature", "/signature", "/message"]), {
        exitCode: 0, stdout: "Verified OK\n", stderr: "",
      });
    }
    const signature = await readFuseFile(fs, "/signature");
    t.mock.method(crypto, "getRandomValues", () => { throw new Error("host entropy unavailable"); });
    const failed = await runOpenssl(fs, ["dgst", "-md5", "-sign", "/key", "-out", "/signature", "/message"]);
    assert.equal(failed.exitCode, 1);
    assert.match(failed.stderr, /secure randomness unavailable/);
    assert.deepEqual(await readFuseFile(fs, "/signature"), signature);
    assert.equal((await runOpenssl(fs, ["dgst", "-md5", "-verify", "/public", "-signature", "/signature", "/message"])).exitCode, 0);
  });
}

test("invalid signing keys fail before consuming stdin", async () => {
  const {publicKey} = generateKeyPairSync("ed25519");
  for (const key of ["-----BEGIN PRIVATE KEY-----\nAQID\n-----END PRIVATE KEY-----\n", publicKey.export({type: "spki", format: "pem"})]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/key", Buffer.from(key));
    await writeFuseFile(fs, "/signature", Buffer.from("existing signature"));
    let consumed = false, stderr = "";
    const result = await createOpensslCommand().execute({
      args: ["dgst", "-sign", "/key", "-out", "/signature"], cwd: "/", env: {}, fs: fs,
      signal: new AbortController().signal,
      stdin: (async function* () { consumed = true; yield new Uint8Array(); throw new Error("input must not be read"); })(),
      stdout: {async write() { throw new Error("unexpected output"); }},
      stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }},
    } as unknown as CommandContext);
    assert.equal(result.exitCode, 1);
    assert.equal(consumed, false, stderr);
    assert.match(stderr, /supported key|incompatible key/);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/signature")), "existing signature");
  }
});

for (const [flags, input, stdout] of [
  [["-base64"], "hi\n", "aGkK\n"],
  [["-base64", "-d"], "aGkK\n", "hi\n"],
  [["-a", "-A"], "hi\n", "aGkK"],
  [["-a", "-d", "-A"], "aGkK", "hi\n"],
  [["-base64"], "", ""],
  [["-base64"], "x".repeat(60), "eHh4".repeat(16) + "\n" + "eHh4".repeat(4) + "\n"],
] as const) {
  test(`enc without a cipher ${flags.join(" ")} (${input.length} bytes)`, async () => {
    const fs = createMemoryFuseFileSystem();
    const args = ["enc", ...flags];
    assert.deepEqual(await runOpenssl(fs, args, input), { exitCode: 0, stdout, stderr: "" });
    await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
    assert.deepEqual(await runOpenssl(fs, [...args, "-in", "/input", "-out", "/output"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), stdout);
  });
}

// Deterministic native expectations below were captured from OpenSSL 3.0.13.
for (const [cipher, stdout] of [
  ["aes-128-cbc", "JH/SOsSU/JbqTTBS7ZHtjA==\n"],
  ["aes-256-cbc", "8C8axrIWCYFb6wdKgjAGAQ==\n"],
  ["aes-256-ctr", "o1fDWds5\n"],
] as const) {
  test(`cipher subcommand ${cipher} encrypts stdin and decrypts files like enc`, async () => {
    const fs = createMemoryFuseFileSystem();
    const options = ["-pbkdf2", "-pass", "pass:x", "-S", "0102030405060708", "-a"];
    const encrypted = await runOpenssl(fs, [cipher, ...options], "hello\n");
    assert.deepEqual(encrypted, { exitCode: 0, stdout, stderr: "" });
    assert.deepEqual(encrypted, await runOpenssl(fs, ["enc", `-${cipher}`, ...options], "hello\n"));
    await writeFuseFile(fs, "/encrypted", new TextEncoder().encode(stdout));
    assert.deepEqual(await runOpenssl(fs, [cipher, "-d", "-in", "/encrypted", "-out", "/plain", ...options]), {
      exitCode: 0, stdout: "", stderr: "",
    });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/plain")), "hello\n");
  });
}

test("AES ciphers interoperate with native OpenSSL for raw keys, EVP and PBKDF2", async () => {
  const fs = createMemoryFuseFileSystem();
  const payload = new TextEncoder().encode("payload with binary\u0000\u00ff and more than one AES block\n");
  await writeFuseFile(fs, "/input", payload);
  for (const [cipher, derivation, expectedHex] of [
    ["-aes-128-cbc", ["-K", "abababababababababababababababab", "-iv", "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"], "c209e887f313b55d387db4c4ba1ce13f87b034eadb10667c1c45ffa032dd4566db2605af30d79b9852055e4615b3a3d1bf2852824ef4accfd3bbacf9b900c49f"],
    ["-aes-128-cbc", ["-k", "password", "-nosalt"], "1e5c5cc052108b6c83e5d3d33494adb93eef5ef38ff6ddcfebabb675f5fe969172932ec22edac12dbd02425e01b0313e8eca86f09dbc3a8a3b4d0300c400bd93"],
    ["-aes-128-cbc", ["-pass", "pass:password", "-pbkdf2", "-iter", "25", "-nosalt"], "80197b0f0ac8a38db2aa7d3616c0ed6f08bf9df1457c8a42970eb652447e1bb6b452ecd6b561b1bf4d0813aa91385fc5b0de148d3b32248b0a6d05787c7f9a07"],
    ["-aes-128-cbc", ["-pass", "pass:password", "-S", "1122334455667788"], "7673245ffe040fd62e31250a95dde907b7cdc891e97d0155660251fd2207723ddc200b979eaa52bda5a1e236f2710be8b37c57f1e4fd43a07fe31407b024bc51"],
    ["-aes-256-cbc", ["-K", "abababababababababababababababababababababababababababababababab", "-iv", "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"], "21371dcc52ca6cab10e0ea28eee3c0ebe9eafd4de11556a3e2fd9d8a29ba1b60b688ebb0a388cc6557aa6362f36569929c53951a427a3d6c8d704bcf2bd3f52e"],
    ["-aes-256-cbc", ["-k", "password", "-nosalt"], "beff92ed58bef109d1c07b4939c1d20b43987a1ba7c04c97eaff6eea1f8997907735f88ecc93dec8e7db6baa26a04ed1c7334b0bb308f4de8d40438325190f38"],
    ["-aes-256-cbc", ["-pass", "pass:password", "-pbkdf2", "-iter", "25", "-nosalt"], "a123ce73c3d72eb4a737494afa3f4c377268e8d96586d87868facc42b65742f64ba1d61a439362883988e082ebc8769735e26aafca4c66eeaa775a706ba53286"],
    ["-aes-256-cbc", ["-pass", "pass:password", "-S", "1122334455667788"], "891a6227a407b6d224a37aab122dd1a90f8c4a06f80c4038a8e3f64880730ec9800a1d138b9c1efba673f687c4a171e4b17eb1b104bd3d5e24d7a2ac6a33881e"],
    ["-aes-256-ctr", ["-K", "abababababababababababababababababababababababababababababababab", "-iv", "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"], "5d2782ad35903a11acb3c20eeffc7fe47fbe899aa6d549415749012661ba5461b1c61a4be20ffae42c57ed9c361be596969d82"],
    ["-aes-256-ctr", ["-k", "password", "-nosalt"], "3b20167d7857df0200726d98ec96d84a07cad92651dfc84c510b67098067e76954b6eddaa10c9b0cdcad48b64b23759b3b0cf5"],
    ["-aes-256-ctr", ["-pass", "pass:password", "-pbkdf2", "-iter", "25", "-nosalt"], "e588a78b9a90952e0c06ffc0276fca256abc44fc34b02014b6ca18b8c38a1e56ccd32537067a0475d14a85d2c47e6eb84a3ceb"],
    ["-aes-256-ctr", ["-pass", "pass:password", "-S", "1122334455667788"], "f75c84063a6849b3e0839a85519417f26fb5d0dc667a5ae7efd451b71e6df570ceda30ab121638dbf3742b018aab5167608078"],
  ] as const) {
    const args = ["enc", cipher, ...derivation];
    const expected = Buffer.from(expectedHex, "hex");
    const encoded = await runOpenssl(fs, [...args, "-in", "/input", "-out", "/cipher"]);
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    assert.deepEqual(await readFuseFile(fs, "/cipher"), new Uint8Array(expected), args.join(" "));
    const decoded = await runOpenssl(fs, [...args, "-d", "-in", "/cipher", "-out", "/plain"]);
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(await readFuseFile(fs, "/plain"), payload);
  }
});

test("password sources use the invocation environment, VFS and first stdin line", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/password", new TextEncoder().encode("secret\nignored\n"));
  const base = ["enc", "-aes-256-ctr", "-pbkdf2", "-iter", "2", "-nosalt", "-a", "-A"];
  const expected = await runOpenssl(fs, [...base, "-pass", "pass:secret"], "data");
  for (const spec of ["env:PW", "file:/password", "stdin"]) {
    const result = await runOpenssl(fs, [...base, "-pass", spec], spec === "stdin" ? "secret\ndata" : "data", Infinity, { PW: "secret" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected.stdout);
  }
  const missing = await runOpenssl(fs, [...base, "-pass", "env:ABSENT"], "data");
  assert.equal(missing.exitCode, 1);
});

test("certificate PEM/DER conversion and inspection match native OpenSSL", async () => {
  const fs = createMemoryFuseFileSystem();
  const generated = await runOpenssl(fs, ["req", "-new", "-x509", "-nodes", "-newkey", "ec:prime256v1", "-keyout", "/key", "-subj", "/CN=test.example/O=Test", "-days", "3", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "subjectAltName=DNS:test.example", "-out", "/cert"]);
  assert.equal(generated.exitCode, 0, generated.stderr);
  const bytes = await readFuseFile(fs, "/cert");
  const certificate = new X509Certificate(bytes);
  for (const [flags, expected] of [
    [["-subject"], `subject=${certificate.subject.split("\n").join(", ")}\n`],
    [["-issuer"], `issuer=${certificate.issuer.split("\n").join(", ")}\n`],
    [["-dates"], `notBefore=${certificate.validFrom}\nnotAfter=${certificate.validTo}\n`],
    [["-startdate"], `notBefore=${certificate.validFrom}\n`],
    [["-enddate"], `notAfter=${certificate.validTo}\n`],
    [["-serial"], `serial=${certificate.serialNumber}\n`],
    [["-fingerprint"], `SHA1 Fingerprint=${certificate.fingerprint}\n`],
    [["-fingerprint", "-sha256"], `sha256 Fingerprint=${certificate.fingerprint256}\n`],
    [["-checkend", "1"], "Certificate will not expire\n"],
    [["-checkend", "999999"], "Certificate will expire\n"],
  ] satisfies [string[], string][]) {
    const actual = await runOpenssl(fs, ["x509", "-in", "/cert", "-noout", ...flags]);
    assert.equal(actual.stdout, expected, flags.join(" "));
    assert.equal(actual.exitCode, flags.includes("999999") ? 1 : 0, actual.stderr);
  }
  const ext = await runOpenssl(fs, ["x509", "-in", "/cert", "-noout", "-ext", "subjectAltName,basicConstraints"]);
  assert.equal(ext.exitCode, 0, ext.stderr);
  assert.ok(ext.stdout.includes("test.example"));
  const inspected = await runOpenssl(fs, ["x509", "-in", "/cert", "-noout", "-text"]);
  assert.ok(inspected.stdout.includes("Certificate"));
  assert.equal((await runOpenssl(fs, ["x509", "-in", "/cert", "-outform", "DER", "-out", "/der"])).exitCode, 0);
  const parsed = await runOpenssl(fs, ["x509", "-inform", "DER", "-in", "/der", "-noout", "-subject"]);
  assert.equal(parsed.stdout, "subject=CN=test.example, O=Test\n");
});

test("digest aliases and binary multiple-file output match native OpenSSL", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/one", new TextEncoder().encode("abc"));
  await writeFuseFile(fs, "/two", new TextEncoder().encode("def"));
  for (const [name, flags, expected] of [
    ["md5", [], "MD5(stdin)= 900150983cd24fb0d6963f7d28e17f72\n"],
    ["md5", ["-hex"], "MD5(stdin)= 900150983cd24fb0d6963f7d28e17f72\n"],
    ["md5", ["-r"], "900150983cd24fb0d6963f7d28e17f72 *stdin\n"],
    ["md5", ["-hmac", "secret"], "MD5(stdin)= d9bf7c3a63eae7031c4e6d7c9b78ba93\n"],
    ["sha1", [], "SHA1(stdin)= a9993e364706816aba3e25717850c26c9cd0d89d\n"],
    ["sha1", ["-hex"], "SHA1(stdin)= a9993e364706816aba3e25717850c26c9cd0d89d\n"],
    ["sha1", ["-r"], "a9993e364706816aba3e25717850c26c9cd0d89d *stdin\n"],
    ["sha1", ["-hmac", "secret"], "SHA1(stdin)= 694abd10842d161ddbc54df8a0d57cf64d0dbcc9\n"],
    ["sha256", [], "SHA2-256(stdin)= ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n"],
    ["sha256", ["-hex"], "SHA2-256(stdin)= ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n"],
    ["sha256", ["-r"], "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad *stdin\n"],
    ["sha256", ["-hmac", "secret"], "SHA2-256(stdin)= 9946dad4e00e913fc8be8e5d3f7e110a4a9e832f83fb09c345285d78638d8a0e\n"],
    ["sha384", [], "SHA2-384(stdin)= cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7\n"],
    ["sha384", ["-hex"], "SHA2-384(stdin)= cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7\n"],
    ["sha384", ["-r"], "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7 *stdin\n"],
    ["sha384", ["-hmac", "secret"], "SHA2-384(stdin)= 6990e733fc90a053499f07eaac2d082b9218862226d3ff8f1a72df2b9e5abddaad80c4a2fe2ad5b3e56cab3c5d7adec1\n"],
    ["sha512", [], "SHA2-512(stdin)= ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f\n"],
    ["sha512", ["-hex"], "SHA2-512(stdin)= ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f\n"],
    ["sha512", ["-r"], "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f *stdin\n"],
    ["sha512", ["-hmac", "secret"], "SHA2-512(stdin)= 18c4d2edb7dc012d4ade387e587ab7c52f50a384529f3e368392a1b0b16183f40a62fe814cba2a049d9b0e72b7aac932006a2f6d77fa7b76aede1bd63d888241\n"],
  ] as const) {
    const actual = await runOpenssl(fs, [name, ...flags], "abc");
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stdout, expected);
  }
  const result = await runOpenssl(fs, ["dgst", "-sha256", "-binary", "-out", "/hashes", "/one", "/two"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const expected = Buffer.from("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015adcb8379ac2098aa165029e3938a51da0bcecfc008fd6795f401178647f96c5b34", "hex");
  assert.deepEqual(await readFuseFile(fs, "/hashes"), new Uint8Array(expected));
});

test("binary digests and HMAC preserve padding, long keys and WASM transfer boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["md5", "sha1", "sha256", "sha384", "sha512"]) {
    for (const length of [0, 55, 56, 63, 64, 65, 111, 112, 127, 128, 129, 131073]) {
      const input = Uint8Array.from({length}, (_, i) => (i * 197 + 11) & 255);
      await writeFuseFile(fs, "/input", input);
      for (const key of [undefined, "", "secret", "k".repeat(129)]) {
        const expected = key === undefined ? createHash(name).update(input).digest()
          : createHmac(name, key).update(input).digest();
        const result = await runOpenssl(fs, ["dgst", `-${name}`, "-binary", "-out", "/output",
          ...(key === undefined ? [] : ["-hmac", key]), "/input"]);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output")), expected, `${name}/${length}/${key?.length}`);
      }
      assert.deepEqual(await readFuseFile(fs, "/input"), input);
    }
  }
});

test("EC generation, DER conversion, signature verification and native public keys", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const curve of ["prime256v1", "secp384r1", "secp521r1"]) {
    const generated = await runOpenssl(fs, ["ecparam", "-name", curve, "-genkey", "-noout", "-out", "/key"]);
    assert.equal(generated.exitCode, 0, generated.stderr);
    const key = await readFuseFile(fs, "/key");
    const publicKey = await runOpenssl(fs, ["ec", "-in", "/key", "-pubout"]);
    assert.equal(publicKey.exitCode, 0, publicKey.stderr);
    assert.equal(publicKey.stdout, createPublicKey(Buffer.from(key)).export({ type: "spki", format: "pem" }));
    assert.equal((await runOpenssl(fs, ["pkey", "-in", "/key", "-outform", "DER", "-out", "/key.der"])).exitCode, 0);
    assert.equal((await runOpenssl(fs, ["pkey", "-inform", "DER", "-in", "/key.der", "-pubout"])).stdout, publicKey.stdout);
    await writeFuseFile(fs, "/pub", new TextEncoder().encode(publicKey.stdout));
    assert.equal((await runOpenssl(fs, ["dgst", "-sha256", "-sign", "/key", "-out", "/signature"], "message")).exitCode, 0);
    assert.equal(nativeVerify("sha256", Buffer.from("message"), publicKey.stdout, await readFuseFile(fs, "/signature")), true);
    await writeFuseFile(fs, "/signature", nativeSign("sha256", Buffer.from("message"), Buffer.from(key)));
    const verified = await runOpenssl(fs, ["dgst", "-sha256", "-verify", "/pub", "-signature", "/signature"], "message");
    assert.equal(verified.exitCode, 0, verified.stderr);
    assert.equal(verified.stdout, "Verified OK\n");
    const generatedCert = await runOpenssl(fs, ["x509", "-new", "-key", "/key", "-subj", "/CN=ec.example", "-days", "1"]);
    assert.equal(generatedCert.exitCode, 0, generatedCert.stderr);
    assert.equal(new X509Certificate(generatedCert.stdout).verify(new X509Certificate(generatedCert.stdout).publicKey), true);
  }
});

test("version flags and stdin password hash modes are functional", async () => {
  const fs = createMemoryFuseFileSystem();
  const all = await runOpenssl(fs, ["version", "-a"]);
  for (const flag of ["-v", "-b", "-o", "-f", "-p", "-d"]) {
    const result = await runOpenssl(fs, ["version", flag]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.trim());
    assert.ok(all.stdout.includes(result.stdout.trim()));
  }
  for (const [flag, expected] of [
    ["-1", "$1$salt$qJH7.N4xYta3aEG/dfqo/0\n$1$salt$kwgAPhuTCMNovpx4aiqFi0\n"],
    ["-5", "$5$salt$Gcm6FsVtF/Qa77ZKD.iwsJlCVPY0XSMgLJL0Hnww/c1\n$5$salt$y.CGfSopDvzJb3t/f1vg.r0f1V23n/MB/YP5pbcrzQ0\n"],
    ["-6", "$6$salt$IxDD3jeSOb5eB1CX5LBsqZFVkJdido3OUILO5Ifz5iwMuTS4XMS130MTSuDDl3aCI6WouIL9AjRbLCelDCy.g.\n$6$salt$MEWu8qCU6zP9UOhFoGXQ6WLhWnMn96.3noOd7QjvpnRQ5GBSnM7JKmZIlKnPmavLPaUAqdGqkPgxVNn5kEspV0\n"],
    ["-apr1", "$apr1$salt$Xxd1irWT9ycqoYxGFn4cb.\n$apr1$salt$no8oywA1CrnF2iMOSgZqe0\n"],
  ] as const) {
    const args = ["passwd", flag, "-salt", "salt", "-stdin"];
    const actual = await runOpenssl(fs, args, "password\nsecond\n");
    assert.equal(actual.stdout, expected);
  }
});

test("native-compatible digests and crypt password hashes", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [args, expected] of [
    [["md5"], "MD5(stdin)= 900150983cd24fb0d6963f7d28e17f72\n"],
    [["dgst", "-md5", "-hmac", "secret"], "MD5(stdin)= d9bf7c3a63eae7031c4e6d7c9b78ba93\n"],
    [["passwd", "-1", "-salt", "salt", "password"], "$1$salt$qJH7.N4xYta3aEG/dfqo/0\n"],
    [["passwd", "-apr1", "-salt", "salt", "password"], "$apr1$salt$Xxd1irWT9ycqoYxGFn4cb.\n"],
    [["passwd", "-5", "-salt", "salt", "password"], "$5$salt$Gcm6FsVtF/Qa77ZKD.iwsJlCVPY0XSMgLJL0Hnww/c1\n"],
    [["passwd", "-6", "-salt", "salt", "password"], "$6$salt$IxDD3jeSOb5eB1CX5LBsqZFVkJdido3OUILO5Ifz5iwMuTS4XMS130MTSuDDl3aCI6WouIL9AjRbLCelDCy.g.\n"],
  ] satisfies [string[], string][]) {
    const actual = await runOpenssl(fs, args, "abc");
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stdout, expected, args.join(" "));
  }
});

test("req produces a real signed certificate using the requested key, validity and extensions", async () => {
  const fs = createMemoryFuseFileSystem();
  assert.equal((await runOpenssl(fs, ["genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:1024", "-out", "/key"])).exitCode, 0);
  const result = await runOpenssl(fs, ["req", "-new", "-x509", "-key", "/key", "-days", "2", "-subj", "/CN=example.test/O=Test", "-addext", "subjectAltName=DNS:example.test,DNS:www.example.test", "-out", "/cert"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const cert = new X509Certificate(await readFuseFile(fs, "/cert"));
  assert.equal(cert.verify(cert.publicKey), true);
  assert.equal(Date.parse(cert.validTo) - Date.parse(cert.validFrom), 2 * 86400000);
  assert.equal(cert.subjectAltName, "DNS:example.test, DNS:www.example.test");
  const csr = await runOpenssl(fs, ["req", "-new", "-key", "/key", "-subj", "/CN=example.test"]);
  assert.equal(csr.exitCode, 0, csr.stderr);
  assert.ok(csr.stdout.includes("BEGIN CERTIFICATE REQUEST"));
  assert.ok(execFileSync(nativeOpenssl, ["req", "-verify", "-noout"], { input: csr.stdout, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }) !== undefined);
});

for (const fixture of ["rsa-large-exponent", "rsa-multiprime", "ec-attributes", "rsa-4104"]) {
  test(`certificate generation preserves ${fixture} input compatibility`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/key", readFileSync(new URL(`../tests/${fixture}.pem`, import.meta.url)));
    const certificate = await runOpenssl(fs, ["req", "-new", "-x509", "-key", "/key", "-subj", "/CN=test.example/O=Test", "-days", "2",
      "-addext", "basicConstraints=critical,CA:TRUE,pathlen:256", "-addext", "subjectAltName=DNS:test.example,IP:127.0.0.1"]);
    assert.equal(certificate.exitCode, 0, certificate.stderr);
    const parsed = new X509Certificate(certificate.stdout);
    assert.equal(parsed.verify(parsed.publicKey), true);
    assert.equal(parsed.subjectAltName, "DNS:test.example, IP Address:127.0.0.1");
    assert.equal(Date.parse(parsed.validTo) - Date.parse(parsed.validFrom), 2 * 86400000);
    const request = await runOpenssl(fs, ["req", "-new", "-key", "/key", "-subj", "/CN=test.example"]);
    assert.equal(request.exitCode, 0, request.stderr);
    execFileSync(nativeOpenssl, ["req", "-verify", "-noout"], {input: request.stdout, stdio: ["pipe", "pipe", "pipe"]});
  });
}

for (const hash of ["sha1", "sha256", "sha384", "sha512"]) {
  test(`new RSA certificates and requests use ${hash} consistently`, async () => {
    for (const certificate of [false, true]) {
      const result = await runOpenssl(createMemoryFuseFileSystem(), ["req", "-new", ...(certificate ? ["-x509"] : []),
        "-newkey", "rsa:1024", "-subj", "/CN=digest", `-${hash}`]);
      assert.equal(result.exitCode, 0, result.stderr);
      if (certificate) {
        const parsed = new X509Certificate(result.stdout);
        assert.equal(parsed.verify(parsed.publicKey), true);
        assert.equal(parsed.signatureAlgorithm, `${hash}WithRSAEncryption`);
      } else {
        const text = execFileSync(nativeOpenssl, ["req", "-text", "-noout", "-verify"],
          {input: result.stdout, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"]});
        assert.ok(text.includes(`Signature Algorithm: ${hash}WithRSAEncryption`), text);
      }
    }
  });
}

test("openssl dgst, rand, base64, enc -aes-256-cbc -pbkdf2, genpkey/pkey, and req/x509", async () => {
  const fs = createMemoryFuseFileSystem();

  const ver = await runOpenssl(fs, ["version"]);
  assert.equal(ver.exitCode, 0);
  assert.ok(ver.stdout.includes("OpenSSL compatible safe-bash toolkit"));

  const randHex = await runOpenssl(fs, ["rand", "-hex", "16"]);
  assert.equal(randHex.exitCode, 0);
  assert.equal(randHex.stdout.trim().length, 32);

  await writeFuseFile(fs, "/msg.txt", new TextEncoder().encode("abc"));
  const dgst = await runOpenssl(fs, ["dgst", "-sha256", "/msg.txt"]);
  assert.equal(dgst.exitCode, 0);
  assert.match(dgst.stdout, /ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad/);

  const hmac = await runOpenssl(fs, ["dgst", "-sha256", "-hmac", "secret", "/msg.txt"]);
  assert.equal(hmac.exitCode, 0);
  assert.match(hmac.stdout, /SHA2-256/);

  await writeFuseFile(fs, "/plain.txt", new TextEncoder().encode("top secret payload 12345\n"));
  const enc = await runOpenssl(fs, [
    "enc",
    "-aes-256-cbc",
    "-pbkdf2",
    "-pass",
    "pass:my-secret-pw",
    "-in",
    "/plain.txt",
    "-out",
    "/cipher.enc",
    "-a",
  ]);
  assert.equal(enc.exitCode, 0);

  const dec = await runOpenssl(fs, [
    "enc",
    "-aes-256-cbc",
    "-d",
    "-pbkdf2",
    "-pass",
    "pass:my-secret-pw",
    "-in",
    "/cipher.enc",
    "-out",
    "/decrypted.txt",
    "-a",
  ]);
  assert.equal(dec.exitCode, 0);
  assert.equal(
    new TextDecoder().decode(await readFuseFile(fs, "/decrypted.txt")),
    "top secret payload 12345\n",
  );

  const gen = await runOpenssl(fs, ["genpkey", "-algorithm", "ED25519", "-out", "/ed25519.pem"]);
  assert.equal(gen.exitCode, 0);
  const pub = await runOpenssl(fs, ["pkey", "-in", "/ed25519.pem", "-pubout", "-out", "/ed25519.pub.pem"]);
  assert.equal(pub.exitCode, 0);
  const pubText = new TextDecoder().decode(await readFuseFile(fs, "/ed25519.pub.pem"));
  assert.match(pubText, /-----BEGIN PUBLIC KEY-----/);

  const reqRes = await runOpenssl(fs, [
    "req",
    "-x509",
    "-keyout",
    "/tls.key",
    "-out",
    "/tls.crt",
    "-subj",
    "/CN=git.example.com",
  ]);
  assert.equal(reqRes.exitCode, 0);
  const x509Res = await runOpenssl(fs, [
    "x509",
    "-in",
    "/tls.crt",
    "-noout",
    "-subject",
    "-issuer",
    "-fingerprint",
  ]);
  assert.equal(x509Res.exitCode, 0);
  assert.ok(x509Res.stdout.includes("subject=CN=git.example.com"));
  assert.ok(x509Res.stdout.includes("SHA1 Fingerprint="));
});


test("openssl rand fills multiple Web Crypto chunks", async () => {
  const result = await runOpenssl(createMemoryFuseFileSystem(), ["rand", "-hex", "131073"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.trim().length, 262146);
});

test("openssl bounds pkey and x509 file inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/large", new Uint8Array(65));
  for (const command of ["pkey", "x509"]) {
    const result = await runOpenssl(fs, [command, "-in", "/large"], "", 64);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("maximum buffered size of 64 bytes"), result.stderr);
    assert.equal(result.stdout, "");
  }
});

test("openssl supports RSA-2048 genpkey/genrsa, pkey -pubout/-check, and dgst -sign/-verify", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/dossier.pdf", new TextEncoder().encode("%PDF-1.7 signed payload\n"));

  const genRsa = await runOpenssl(fs, [
    "genpkey",
    "-algorithm",
    "RSA",
    "-pkeyopt",
    "rsa_keygen_bits:2048",
    "-out",
    "/rsa-priv.pem",
  ]);
  assert.equal(genRsa.exitCode, 0, genRsa.stderr);
  const privPem = new TextDecoder().decode(await readFuseFile(fs, "/rsa-priv.pem"));
  assert.match(privPem, /-----BEGIN PRIVATE KEY-----/);
  assert.ok(privPem.length > 1200, "RSA-2048 PKCS#8 PEM must be > 1200 bytes");

  const checkKey = await runOpenssl(fs, ["pkey", "-in", "/rsa-priv.pem", "-check", "-noout"]);
  assert.equal(checkKey.exitCode, 0, checkKey.stderr);
  assert.match(checkKey.stdout, /Key is valid/);

  const pubRsa = await runOpenssl(fs, ["pkey", "-in", "/rsa-priv.pem", "-pubout", "-out", "/rsa-pub.pem"]);
  assert.equal(pubRsa.exitCode, 0, pubRsa.stderr);
  const pubPem = new TextDecoder().decode(await readFuseFile(fs, "/rsa-pub.pem"));
  assert.match(pubPem, /-----BEGIN PUBLIC KEY-----/);
  assert.ok(pubPem.length > 400, "RSA-2048 SPKI PEM must be > 400 bytes");

  const signRes = await runOpenssl(fs, [
    "dgst",
    "-sha256",
    "-sign",
    "/rsa-priv.pem",
    "-out",
    "/dossier.pdf.sig",
    "/dossier.pdf",
  ]);
  assert.equal(signRes.exitCode, 0, signRes.stderr);
  const sigBytes = await readFuseFile(fs, "/dossier.pdf.sig");
  assert.equal(sigBytes.byteLength, 256, "RSA-2048 signature must be 256 bytes");
  assert.equal(nativeVerify("sha256", Buffer.from("%PDF-1.7 signed payload\n"), pubPem, sigBytes), true);
  const modulus = await runOpenssl(fs, ["rsa", "-in", "/rsa-priv.pem", "-noout", "-modulus"]);
  assert.equal(modulus.stdout, `Modulus=${Buffer.from(createPrivateKey(privPem).export({ format: "jwk" }).n!, "base64url").toString("hex").toUpperCase()}\n`);
  const description = await runOpenssl(fs, ["rsa", "-in", "/rsa-priv.pem", "-noout", "-text"]);
  assert.equal(description.exitCode, 0, description.stderr);
  assert.ok(description.stdout.includes("Private-Key: (2048 bit, 2 primes)"));
  assert.ok(description.stdout.includes("modulus:"));

  const verifyOk = await runOpenssl(fs, [
    "dgst",
    "-sha256",
    "-verify",
    "/rsa-pub.pem",
    "-signature",
    "/dossier.pdf.sig",
    "/dossier.pdf",
  ]);
  assert.equal(verifyOk.exitCode, 0, verifyOk.stderr);
  assert.match(verifyOk.stdout, /Verified OK/);

  await writeFuseFile(fs, "/dossier-tampered.pdf", new TextEncoder().encode("%PDF-1.7 tampered payload\n"));
  const verifyFail = await runOpenssl(fs, [
    "dgst",
    "-sha256",
    "-verify",
    "/rsa-pub.pem",
    "-signature",
    "/dossier.pdf.sig",
    "/dossier-tampered.pdf",
  ]);
  assert.equal(verifyFail.exitCode, 1);
  assert.match(verifyFail.stdout + verifyFail.stderr, /Verification Failure/);
});


test("openssl supports Ed25519 signing and verification with pkeyutl", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/payload.txt", new TextEncoder().encode("forensics payload\n"));
  await writeFuseFile(fs, "/tampered.txt", new TextEncoder().encode("tampered payload\n"));

  const gen = await runOpenssl(fs, ["genpkey", "-algorithm", "Ed25519", "-out", "/ed-priv.pem"]);
  assert.equal(gen.exitCode, 0, gen.stderr);

  const pub = await runOpenssl(fs, ["pkey", "-in", "/ed-priv.pem", "-pubout", "-out", "/ed-pub.pem"]);
  assert.equal(pub.exitCode, 0, pub.stderr);

  const sign = await runOpenssl(fs, [
    "pkeyutl",
    "-sign",
    "-rawin",
    "-inkey",
    "/ed-priv.pem",
    "-in",
    "/payload.txt",
    "-out",
    "/payload.sig",
  ]);
  assert.equal(sign.exitCode, 0, sign.stderr);

  const verifyOk = await runOpenssl(fs, [
    "pkeyutl",
    "-verify",
    "-rawin",
    "-pubin",
    "-inkey",
    "/ed-pub.pem",
    "-in",
    "/payload.txt",
    "-sigfile",
    "/payload.sig",
  ]);
  assert.equal(verifyOk.exitCode, 0, verifyOk.stderr);
  assert.match(verifyOk.stdout, /Signature Verified Successfully/);

  const verifyFail = await runOpenssl(fs, [
    "pkeyutl",
    "-verify",
    "-rawin",
    "-pubin",
    "-inkey",
    "/ed-pub.pem",
    "-in",
    "/tampered.txt",
    "-sigfile",
    "/payload.sig",
  ]);
  assert.equal(verifyFail.exitCode, 1);
  assert.match(verifyFail.stdout + verifyFail.stderr, /Signature Verification Failure/);
});

test("openssl encodes binary Base64 without host btoa across transfer boundaries", async t => {
  t.mock.method(globalThis, "btoa", () => { throw new Error("btoa unavailable"); });
  const fs = createMemoryFuseFileSystem();
  for (const length of [0, 1, 2, 3, 47, 48, 49, 65535, 65536, 65537]) {
    const bytes = Uint8Array.from({length}, (_, index) => index & 255);
    await writeFuseFile(fs, "/input", bytes);
    const expected = Buffer.from(bytes).toString("base64");
    const lines: string[] = [];
    for (let offset = 0; offset < expected.length; offset += 64) lines.push(expected.slice(offset, offset + 64));
    for (const [args, output] of [
      [["base64", "-A"], expected],
      [["base64"], lines.join("\n") + (length ? "\n" : "")],
      [["enc", "-base64", "-A"], expected],
    ] as const) {
      const result = await runOpenssl(fs, [...args, "-in", "/input"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, output);
    }
  }
});
