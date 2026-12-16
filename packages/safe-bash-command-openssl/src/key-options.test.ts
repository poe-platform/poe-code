import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { createOpensslCommand, type OpensslCommandsOptions } from "./index.js";

async function harness(options: OpensslCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/output", new TextEncoder().encode("untouched"));
  return { fs, async run(args: string[], input = new Uint8Array()) {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const context: CommandContext = { command: "openssl", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () { yield input; })(),
      stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
      stderr: { async write(chunk) { stderr.push(chunk.slice()); } } };
    const { exitCode } = await createOpensslCommand(options).execute(context);
    return { exitCode, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
  } };
}

// OpenSSL 3.0 genpkey/pkey contracts: PKCS#8 private keys and SPKI public keys.
for (const algorithm of ["ED448", "ED25519", "DH"]) {
  test(`genpkey generates an interoperable ${algorithm} key and pkey exports its public part`, async () => {
    const { fs, run } = await harness();
    const generated = await run(["genpkey", "-algorithm", algorithm, ...(algorithm === "DH" ? ["-pkeyopt", "group:ffdhe2048"] : []), "-out", "/key"]);
    assert.equal(generated.exitCode, 0, generated.stderr);
    assert.equal(generated.stdout.length, 0);
    const privateKey = createPrivateKey(Buffer.from(await readFuseFile(fs, "/key")));
    assert.equal(privateKey.asymmetricKeyType, algorithm.toLowerCase());
    const exported = await run(["pkey", "-in", "/key", "-pubout"]);
    assert.equal(exported.exitCode, 0, exported.stderr);
    assert.deepEqual(createPublicKey(exported.stdout).export({ format: "der", type: "spki" }), createPublicKey(privateKey).export({ format: "der", type: "spki" }));
    assert.equal((await run(["pkey", "-in", "/key", "-check", "-noout"])).exitCode, 0);
  });
}

test("DH and EC parameter generation feeds genpkey -paramfile", async () => {
  const { fs, run } = await harness();
  for (const [algorithm, option, type] of [["DH", "group:ffdhe2048", "dh"], ["EC", "ec_paramgen_curve:prime256v1", "ec"]]) {
    const parameters = await run(["genpkey", "-genparam", "-algorithm", algorithm!, "-pkeyopt", option!, "-out", "/parameters"]);
    assert.equal(parameters.exitCode, 0, parameters.stderr);
    assert.equal(parameters.stdout.length, 0);
    const generated = await run(["genpkey", "-paramfile", "/parameters"]);
    assert.equal(generated.exitCode, 0, generated.stderr);
    assert.equal(createPrivateKey(generated.stdout).asymmetricKeyType, type);
    assert.ok((await readFuseFile(fs, "/parameters")).length > 0);
  }
});

test("RSA exponent controls and traditional PEM/DER output retain the key", async () => {
  const { fs, run } = await harness();
  const generated = await run(["genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:512", "-pkeyopt", "rsa_keygen_pubexp:3", "-out", "/key"]);
  assert.equal(generated.exitCode, 0, generated.stderr);
  const original = createPrivateKey(Buffer.from(await readFuseFile(fs, "/key")));
  assert.equal(original.asymmetricKeyDetails?.publicExponent, 3n);
  for (const sub of ["pkey", "rsa"]) {
    const converted = await run([sub, "-in", "/key", "-traditional"]);
    assert.equal(converted.exitCode, 0, converted.stderr);
    assert.equal(converted.stdout.toString(), original.export({ format: "pem", type: "pkcs1" }));
    const binary = await run([sub, "-in", "/key", "-outform", "DER", ...(sub === "pkey" ? ["-traditional"] : [])]);
    assert.equal(binary.exitCode, 0, binary.stderr);
    assert.deepEqual(binary.stdout, original.export({ format: "der", type: "pkcs1" }));
  }
  const alias = await run(["genrsa", "-3", "-traditional", "512"]);
  assert.equal(alias.exitCode, 0, alias.stderr);
  assert.equal(createPrivateKey(alias.stdout).asymmetricKeyDetails?.publicExponent, 3n);
});

test("EC traditional output uses SEC1 with the named curve", async () => {
  const { fs, run } = await harness();
  const generated = await run(["genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-out", "/key"]);
  assert.equal(generated.exitCode, 0, generated.stderr);
  const key = createPrivateKey(Buffer.from(await readFuseFile(fs, "/key")));
  for (const args of [["ec"], ["pkey", "-traditional"]]) {
    const converted = await run([...args, "-in", "/key"]);
    assert.equal(converted.exitCode, 0, converted.stderr);
    assert.equal(converted.stdout.toString(), key.export({ format: "pem", type: "sec1" }));
  }
});

test("invalid key options and key limits preserve output files", async () => {
  const { fs, run } = await harness({ limits: { maxKeyBits: 1024 } });
  for (const args of [
    ["genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048"],
    ["genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_pubexp:2"],
    ["genpkey", "-algorithm", "EC", "-pkeyopt", "rsa_keygen_bits:512"],
    ["genpkey", "-algorithm", "ED448", "-genparam"],
    ["genpkey", "-algorithm", "DH", "-pkeyopt", "group:ffdhe2048"],
    ["genpkey", "-algorithm", "ED448", "-outform", "invalid"],
  ]) {
    const result = await run([...args, "-out", "/output"]);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout.length, 0);
    assert.notEqual(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "untouched");
  }
});

const reference: { parameters: {args: string[]; text: string}[]; dsaParameters: string; cases: {algorithm: string; args: string[]; key: string; text: string}[] } = JSON.parse(readFileSync(new URL("key-output-cases.json", import.meta.url), "utf8"));

for (const fixture of reference.cases) {
  test(`${fixture.algorithm} ${fixture.args.join(" ")} matches recorded OpenSSL text`, async () => {
    const { run } = await harness();
    const result = await run(fixture.args, new TextEncoder().encode(fixture.key));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.toString(), fixture.text);
  });
}

test("DSA parameter files generate interoperable keys and traditional output", async () => {
  const { fs, run } = await harness();
  await writeFuseFile(fs, "/params", new TextEncoder().encode(reference.dsaParameters));
  const generated = await run(["genpkey", "-paramfile", "/params", "-out", "/key"]);
  assert.equal(generated.exitCode, 0, generated.stderr);
  const key = createPrivateKey(Buffer.from(await readFuseFile(fs, "/key")));
  assert.equal(key.asymmetricKeyType, "dsa");
  const publicKey = await run(["pkey", "-in", "/key", "-pubout"]);
  assert.equal(publicKey.exitCode, 0, publicKey.stderr);
  assert.deepEqual(createPublicKey(publicKey.stdout).export({format: "der", type: "spki"}), createPublicKey(key).export({format: "der", type: "spki"}));
  const traditional = await run(["pkey", "-in", "/key", "-traditional"]);
  assert.equal(traditional.exitCode, 0, traditional.stderr);
  assert.ok(traditional.stdout.toString().startsWith("-----BEGIN DSA PRIVATE KEY-----"));
  assert.deepEqual(createPrivateKey(traditional.stdout).export({format: "der", type: "pkcs8"}), key.export({format: "der", type: "pkcs8"}));
});

test("DSA parameter generation has a bounded search", async () => {
  const { fs, run } = await harness({limits: {maxIterations: 1}});
  const result = await run(["genpkey", "-genparam", "-algorithm", "DSA", "-pkeyopt", "dsa_paramgen_bits:1024", "-out", "/output"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /work limit/);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "untouched");
});

for (const fixture of ["rsa-large-exponent", "rsa-multiprime", "ec-attributes", "rsa-4104"]) {
  test(`pkey still imports ${fixture} while generation limits remain separate`, async () => {
    const { run } = await harness({limits: {maxKeyBits: 512}});
    const bytes = readFileSync(new URL(`../tests/${fixture}.pem`, import.meta.url));
    const result = await run(["pkey", "-pubout"], bytes);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(createPublicKey(result.stdout).export({format: "der", type: "spki"}), createPublicKey(bytes).export({format: "der", type: "spki"}));
  });
}

test("DSA genparam produces reusable parameters with the requested subgroup size", async () => {
  const { fs, run } = await harness();
  const parameters = await run(["genpkey", "-genparam", "-algorithm", "DSA", "-pkeyopt", "dsa_paramgen_bits:512", "-pkeyopt", "dsa_paramgen_q_bits:160", "-out", "/parameters"]);
  assert.equal(parameters.exitCode, 0, parameters.stderr);
  assert.equal(parameters.stdout.length, 0);
  const key = await run(["genpkey", "-paramfile", "/parameters"]);
  assert.equal(key.exitCode, 0, key.stderr);
  const parsed = createPrivateKey(key.stdout);
  assert.equal(parsed.asymmetricKeyType, "dsa");
  assert.equal(parsed.asymmetricKeyDetails?.modulusLength, 512);
  assert.equal(parsed.asymmetricKeyDetails?.divisorLength, 160);
  assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/parameters")).startsWith("-----BEGIN DSA PARAMETERS-----"));
});


for (const fixture of reference.parameters) {
  test(`parameter text order matches OpenSSL: ${fixture.args.join(" ")}`, async () => {
    const {run} = await harness();
    const result = await run(fixture.args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.toString(), fixture.text);
  });
}

test("pkey writes key encoding before its text description", async () => {
  const {run} = await harness();
  for (const fixture of reference.cases) {
    const result = await run(fixture.args.filter(arg => arg !== "-noout"), new TextEncoder().encode(fixture.key));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.toString(), fixture.key + fixture.text);
  }
});
