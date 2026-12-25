import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { createSshKeygenCommand } from "./index.js";

const fixture: { privateKey: string; files: Record<string, string>; signatures: Record<string, Record<string, string>> } = JSON.parse(readFileSync(new URL("../tests/fixtures/sshsig-signing.json", import.meta.url), "utf8"));
const encoder = new TextEncoder(), decoder = new TextDecoder();

async function run(fs: FuseFileSystem, args: string[], stdin = "", maxBufferedBytes?: number) {
  let stdout = "", stderr = "";
  const result = await createSshKeygenCommand(maxBufferedBytes === undefined ? {} : { maxBufferedBytes }).execute({
    fs, args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () { yield encoder.encode(stdin); })(),
    stdout: { async write(bytes: Uint8Array) { stdout += decoder.decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += decoder.decode(bytes); } },
  } as unknown as CommandContext);
  return { ...result, stdout, stderr };
}

async function setup() {
  const fs = createMemoryFuseFileSystem();
  for (const [path, content] of Object.entries({ key: fixture.privateKey, ...fixture.files })) {
    await writeFuseFile(fs, "/" + path, encoder.encode(content));
  }
  return fs;
}

for (const algorithm of [undefined, "sha256", "sha512"]) test(`SSHSIG signs every operand with ${algorithm ?? "default sha512"}`, async () => {
  const fs = await setup();
  const args = ["-Y", "sign", "-f", "/key", "-n", "file"];
  if (algorithm) args.push("-O", "hashalg=" + algorithm);
  const result = await run(fs, [...args, "a", "b"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "Signing file a\nWrite signature to a.sig\nSigning file b\nWrite signature to b.sig\n" });
  for (const name of ["a", "b"]) {
    assert.equal(decoder.decode(await readFuseFile(fs, `/${name}.sig`)), fixture.signatures[algorithm ?? "sha512"]![name]);
    const verified = await run(fs, ["-Y", "check-novalidate", "-n", "file", "-s", `/${name}.sig`], fixture.files[name]);
    assert.equal(verified.exitCode, 0, verified.stderr);
  }
});

test("SSHSIG requires a nonempty namespace and key before writing signatures", async () => {
  for (const [options, missing] of [[[], "namespace"], [["-n", ""], "namespace"], [["-n", "file"], "key"]] as const) {
    const fs = await setup();
    const args = ["-Y", "sign", ...options];
    if (missing === "namespace") args.push("-f", "/key");
    const result = await run(fs, [...args, "a", "b"]);
    assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: `Too few arguments for sign: missing ${missing}\n` });
    await assert.rejects(readFuseFile(fs, "/a.sig"));
    await assert.rejects(readFuseFile(fs, "/b.sig"));
  }
});

test("SSHSIG stops on a missing later operand and retains earlier signatures", async () => {
  const fs = await setup();
  const result = await run(fs, ["-Y", "sign", "-f", "/key", "-n", "file", "a", "missing", "b"]);
  assert.deepEqual(result, { exitCode: 255, stdout: "", stderr: "Signing file a\nWrite signature to a.sig\nCannot open missing for signing: No such file or directory\n" });
  assert.equal(decoder.decode(await readFuseFile(fs, "/a.sig")), fixture.signatures.sha512!.a);
  await assert.rejects(readFuseFile(fs, "/b.sig"));
});

test("SSHSIG accepts stdin alone and rejects mixing it with paths", async () => {
  const fs = await setup();
  for (const operands of [[], ["-"]]) {
    const result = await run(fs, ["-Y", "sign", "-f", "/key", "-n", "file", ...operands], fixture.files.a);
    assert.deepEqual(result, { exitCode: 0, stdout: fixture.signatures.sha512!.a, stderr: "Signing data on standard input\n" });
  }
  const mixed = await run(fs, ["-Y", "sign", "-f", "/key", "-n", "file", "a", "-"], "stdin");
  assert.deepEqual(mixed, { exitCode: 255, stdout: "", stderr: "Cannot sign mix of paths and standard input\n" });
  await assert.rejects(readFuseFile(fs, "/a.sig"));
});

test("SSHSIG quiet mode suppresses progress but keeps stdin armor", async () => {
  for (const args of [["-q", "-Y", "sign", "-f", "/key", "-n", "file"], ["-qYsign", "-f/key", "-nfile", "--"]]) {
    const fs = await setup();
    assert.deepEqual(await run(fs, [...args, "a", "b"]), { exitCode: 0, stdout: "", stderr: "" });
    for (const name of ["a", "b"]) assert.equal(decoder.decode(await readFuseFile(fs, `/${name}.sig`)), fixture.signatures.sha512![name]);
    assert.deepEqual(await run(fs, args, fixture.files.a), { exitCode: 0, stdout: fixture.signatures.sha512!.a, stderr: "" });
  }
});

test("SSHSIG applies the input limit to later files without writing their signatures", async () => {
  const fs = await setup();
  await writeFuseFile(fs, "/large", new Uint8Array(513));
  const result = await run(fs, ["-Y", "sign", "-f", "/key", "-n", "file", "a", "large", "b"], "", 512);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("maximum buffered size of 512 bytes"));
  assert.equal(decoder.decode(await readFuseFile(fs, "/a.sig")), fixture.signatures.sha512!.a);
  await assert.rejects(readFuseFile(fs, "/large.sig"));
  await assert.rejects(readFuseFile(fs, "/b.sig"));
});

const softwareKeys: Record<string, { privateKey: string; publicKey: string; signature: string }> = JSON.parse(readFileSync(new URL("../tests/fixtures/sshsig-software-keys.json", import.meta.url), "utf8"));
for (const [type, key] of Object.entries(softwareKeys)) test(`SSHSIG signs and verifies OpenSSH ${type} keys`, async () => {
  const fs = await setup();
  await writeFuseFile(fs, "/key", encoder.encode(key.privateKey));
  await writeFuseFile(fs, "/allowed", encoder.encode(`alice ${key.publicKey}`));
  await writeFuseFile(fs, "/reference.sig", encoder.encode(key.signature));
  const args = ["-Y", "verify", "-n", "file", "-I", "alice", "-f", "/allowed", "-s"];
  const verified = await run(fs, [...args, "/reference.sig"], fixture.files.a);
  assert.equal(verified.exitCode, 0, verified.stderr);
  assert.equal((await run(fs, [...args, "/reference.sig"], "tampered")).exitCode, 1);
  const signed = await run(fs, ["-Y", "sign", "-n", "file", "-f", "/key", "a", "b"]);
  assert.equal(signed.exitCode, 0, signed.stderr);
  for (const name of ["a", "b"]) {
    const result = await run(fs, [...args, `/${name}.sig`], fixture.files[name]);
    assert.equal(result.exitCode, 0, result.stderr);
  }
});

test("SSHSIG enforces allowed signer validity windows at the requested verification time", async () => {
  const fs = await setup();
  const pub = await run(fs, ["-y", "-f", "/key"]);
  await writeFuseFile(fs, "/a.sig", encoder.encode(fixture.signatures.sha512!.a!));
  await writeFuseFile(fs, "/allowed", encoder.encode(`alice namespaces="file",valid-after="20300101000000Z",valid-before="20310101000000Z" ${pub.stdout}`));
  for (const [time, status] of [["20291231235959Z", 1], ["20300101000000Z", 0], ["20310101000000Z", 0], ["20310101000001Z", 1]] as const) {
    const result = await run(fs, ["-Y", "verify", "-n", "file", "-I", "alice", "-f", "/allowed", "-s", "/a.sig", "-O", `verify-time=${time}`], fixture.files.a);
    assert.equal(result.exitCode, status, result.stderr);
    assert.equal(result.stdout.startsWith('Good "file" signature'), status === 0);
  }
});

const certificate: Record<string, string> = JSON.parse(readFileSync(new URL("../tests/fixtures/sshsig-certificate.json", import.meta.url), "utf8"));
const certVerify = ["-Y", "verify", "-n", "file", "-I", "alice", "-f", "/allowed", "-s", "/signature", "-O", "verify-time=20300601000000Z"];
test("SSHSIG accepts a certificate only for an authorized CA and principal during its validity", async () => {
  const fs = await setup();
  await writeFuseFile(fs, "/signature", encoder.encode(certificate["signature-key-cert-pub"]!));
  await writeFuseFile(fs, "/allowed", encoder.encode(`alice cert-authority,namespaces="file" ${certificate["ca.pub"]}`));
  const good = await run(fs, certVerify, fixture.files.a);
  assert.equal(good.exitCode, 0, good.stderr);
  assert.ok(good.stdout.startsWith('Good "file" signature for alice'));
  const principals = await run(fs, ["-Y", "find-principals", "-f", "/allowed", "-s", "/signature", "-O", "verify-time=20300601000000Z"]);
  assert.equal(principals.stdout, "alice\n");
  for (const time of ["20291231235959Z", "20310101000000Z"]) {
    assert.equal((await run(fs, [...certVerify.slice(0, -1), "verify-time=" + time], fixture.files.a)).exitCode, 1);
  }
  for (const [principals, ca] of [["bob", certificate["ca.pub"]], ["alice", softwareKeys.rsa!.publicKey]]) {
    await writeFuseFile(fs, "/allowed", encoder.encode(`${principals} cert-authority ${ca}`));
    assert.equal((await run(fs, certVerify, fixture.files.a)).exitCode, 1);
  }
});

test("SSHSIG honors text and binary key revocations without rejecting unrelated keys", async () => {
  const fs = await setup();
  await writeFuseFile(fs, "/signature", encoder.encode(certificate["signature-key-cert-pub"]!));
  await writeFuseFile(fs, "/allowed", encoder.encode(`alice cert-authority ${certificate["ca.pub"]}`));
  for (const [contents, status] of [
    [encoder.encode(certificate["key.pub"]!), 1],
    [encoder.encode(certificate["ca.pub"]!), 1],
    [encoder.encode(softwareKeys.rsa!.publicKey), 0],
    [Buffer.from(certificate.revokedKrl!, "base64"), 1],
    [Buffer.from(certificate.otherKrl!, "base64"), 0],
    [encoder.encode("invalid revocation list"), 1],
  ] as const) {
    await writeFuseFile(fs, "/revoked", contents);
    const result = await run(fs, [...certVerify, "-r", "/revoked"], fixture.files.a);
    assert.equal(result.exitCode, status, result.stderr);
  }
});

test("SSHSIG signs through a certificate file using its matching private key", async () => {
  const fs = await setup();
  await writeFuseFile(fs, "/key-cert.pub", encoder.encode(certificate["key-cert.pub"]!));
  await writeFuseFile(fs, "/allowed", encoder.encode(`alice cert-authority ${certificate["ca.pub"]}`));
  const result = await run(fs, ["-Y", "sign", "-f", "/key-cert.pub", "-n", "file"], fixture.files.a);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, certificate["signature-key-cert-pub"]);
  await writeFuseFile(fs, "/signature", encoder.encode(result.stdout));
  assert.equal((await run(fs, certVerify, fixture.files.a)).exitCode, 0);
});

test("SSHSIG rejects forged certificates even when the payload signature is unchanged", async () => {
  const fs = await setup();
  const raw = Buffer.from(certificate["signature-key-cert-pub"]!.split("\n").filter(line => !line.startsWith("-----")).join(""), "base64");
  const lastCertificateByte = 14 + raw.readUInt32BE(10) - 1;
  raw[lastCertificateByte]! ^= 1;
  await writeFuseFile(fs, "/signature", encoder.encode(`-----BEGIN SSH SIGNATURE-----\n${raw.toString("base64")}\n-----END SSH SIGNATURE-----\n`));
  await writeFuseFile(fs, "/allowed", encoder.encode(`alice cert-authority ${certificate["ca.pub"]}`));
  const result = await run(fs, certVerify, fixture.files.a);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "Could not verify signature.\n");
});

test("SSHSIG rejects invalid signing options and preserves existing signatures", async () => {
  const fs = await setup();
  for (const option of ["hashalg=md5", "hashalg=", "unknown-option"]) {
    const result = await run(fs, ["-Y", "sign", "-f", "/key", "-n", "file", "-O", option, "a", "b"]);
    assert.equal(result.exitCode, 255);
    assert.equal(result.stdout, "");
    await assert.rejects(readFuseFile(fs, "/a.sig"));
  }
  await writeFuseFile(fs, "/a.sig", encoder.encode("existing signature"));
  const result = await run(fs, ["-Y", "sign", "-f", "/key", "-n", "file", "a", "b"]);
  assert.equal(result.exitCode, 1);
  assert.equal(decoder.decode(await readFuseFile(fs, "/a.sig")), "existing signature");
  await assert.rejects(readFuseFile(fs, "/b.sig"));
});
