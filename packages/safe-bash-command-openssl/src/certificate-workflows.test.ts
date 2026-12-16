import "reflect-metadata/lite";
import assert from "node:assert/strict";
import test from "node:test";
import { X509Certificate, createPublicKey } from "node:crypto";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { X509Certificate as ParsedCertificate } from "@peculiar/x509";
import { createOpensslCommand } from "./index.js";

const encoder = new TextEncoder();
function fixture() {
  const fs = createMemoryFuseFileSystem();
  return { fs, async run(args: string[]) {
    let stdout = "", stderr = "";
    const result = await createOpensslCommand().execute({
      args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as unknown as CommandContext);
    return { ...result, stdout, stderr };
  } };
}

test("noninteractive config creates a CSR and CA signs its public key with serial-file control", async () => {
  const {fs, run} = fixture();
  await writeFuseFile(fs, "/req.cnf", encoder.encode(`[req]
prompt = no
distinguished_name = dn
req_extensions = req_ext
[dn]
C = US
O = Example
CN = leaf.example
[req_ext]
subjectAltName = @names
extendedKeyUsage = serverAuth,1.2.3.4
[names]
DNS.1 = leaf.example
DNS.2 = www.example
`));
  const caResult = await run(["req", "-new", "-x509", "-newkey", "ec:prime256v1", "-subj", "/CN=Root", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "subjectKeyIdentifier=hash", "-keyout", "/ca.key", "-out", "/ca.pem"]);
  assert.equal(caResult.exitCode, 0, caResult.stderr);
  const req = await run(["req", "-new", "-batch", "-config", "/req.cnf", "-newkey", "ed25519", "-keyout", "/leaf.key", "-out", "/leaf.csr"]);
  assert.equal(req.exitCode, 0, req.stderr);
  await writeFuseFile(fs, "/extensions.cnf", encoder.encode(`[leaf]
authorityKeyIdentifier = keyid,issuer
certificatePolicies = 1.2.3.5
crlDistributionPoints = URI:https://example.test/root.crl
1.2.3.6 = DER:04:02:CA:FE
`));
  await writeFuseFile(fs, "/ca.srl", encoder.encode("0029\n"));
  const signed = await run(["x509", "-req", "-in", "/leaf.csr", "-CA", "/ca.pem", "-CAkey", "/ca.key", "-CAserial", "/ca.srl", "-copy_extensions", "copy", "-extfile", "/extensions.cnf", "-extensions", "leaf", "-out", "/leaf.pem"]);
  assert.equal(signed.exitCode, 0, signed.stderr);
  const ca = new X509Certificate(await readFuseFile(fs, "/ca.pem"));
  const cert = new X509Certificate(await readFuseFile(fs, "/leaf.pem"));
  assert.ok(cert.verify(ca.publicKey));
  assert.equal(cert.serialNumber, "2A");
  assert.equal(cert.issuer, "CN=Root");
  assert.deepEqual(cert.keyUsage, ["1.3.6.1.5.5.7.3.1", "1.2.3.4"]);
  const parsed = new ParsedCertificate(cert.raw);
  assert.equal(Buffer.from(parsed.getExtension("1.2.3.6")!.value).toString("hex"), "0402cafe");
  assert.equal(Buffer.from(parsed.getExtension("2.5.29.32")!.value).toString("hex"), "3007300506032a0305");
  assert.ok(Buffer.from(parsed.getExtension("2.5.29.31")!.value).includes(Buffer.from("https://example.test/root.crl")));
  const ski = new ParsedCertificate(ca.raw).getExtension("2.5.29.14")!;
  assert.ok(Buffer.from(parsed.getExtension("2.5.29.35")!.value).includes(Buffer.from(ski.value).subarray(2)));
  assert.equal(cert.subjectAltName, "DNS:leaf.example, DNS:www.example");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/ca.srl")), "2A\n");
  const pubkey = await run(["x509", "-in", "/leaf.pem", "-pubkey", "-noout"]);
  assert.equal(pubkey.exitCode, 0, pubkey.stderr);
  assert.deepEqual(createPublicKey(pubkey.stdout).export({type: "spki", format: "der"}), cert.publicKey.export({type: "spki", format: "der"}));
  const names = await run(["x509", "-in", "/leaf.pem", "-noout", "-subject", "-nameopt", "RFC2253"]);
  assert.equal(names.exitCode, 0, names.stderr);
  assert.equal(names.stdout, "subject=CN=leaf.example,O=Example,C=US\n");
  // Recorded OpenSSL 3 name-option output for this DN.
  for (const [mode, expected] of [
    ["compat", "subject=/C=US/O=Example/CN=leaf.example\n"],
    ["oneline", "subject=C = US, O = Example, CN = leaf.example\n"],
    ["multiline", "subject=\n    countryName               = US\n    organizationName          = Example\n    commonName                = leaf.example\n"],
  ]) {
    const shown = await run(["x509", "-in", "/leaf.pem", "-noout", "-subject", "-nameopt", mode!]);
    assert.equal(shown.exitCode, 0, shown.stderr);
    assert.equal(shown.stdout, expected);
  }
});

test("CSR self-signing honors explicit serial and preserves outputs on mismatched CA key", async () => {
  const {fs, run} = fixture();
  for (const name of ["leaf", "other"]) {
    const result = await run(["req", "-new", "-newkey", "ed25519", "-subj", `/CN=${name}`, "-keyout", `/${name}.key`, "-out", `/${name}.csr`]);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const self = await run(["x509", "-req", "-in", "/leaf.csr", "-signkey", "/leaf.key", "-set_serial", "42", "-out", "/ca.pem"]);
  assert.equal(self.exitCode, 0, self.stderr);
  const cert = new X509Certificate(await readFuseFile(fs, "/ca.pem"));
  assert.equal(cert.serialNumber, "2A");
  assert.ok(cert.verify(cert.publicKey));
  await writeFuseFile(fs, "/out", encoder.encode("original"));
  const bad = await run(["x509", "-req", "-in", "/leaf.csr", "-CA", "/ca.pem", "-CAkey", "/other.key", "-CAcreateserial", "-out", "/out"]);
  assert.equal(bad.exitCode, 1);
  assert.match(bad.stderr, /key.*match/i);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "original");
  await assert.rejects(readFuseFile(fs, "/ca.srl"));
});

for (const copy of ["none", "copy", "copyall"]) {
  test(`CSR extension copying ${copy} and CA serial creation`, async () => {
    const {fs, run} = fixture();
    for (const [name, flags] of [["ca", ["-x509"]], ["leaf", ["-addext", "subjectAltName=DNS:request.example"]]] as const) {
      const result = await run(["req", "-new", ...flags, "-newkey", "ed25519", "-subj", `/CN=${name}`, "-keyout", `/${name}.key`, "-out", `/${name}.pem`]);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const result = await run(["x509", "-req", "-in", "/leaf.pem", "-CA", "/ca.pem", "-CAkey", "/ca.key", "-CAcreateserial", "-copy_extensions", copy, "-addext", "subjectAltName=DNS:explicit.example", "-out", "/signed.pem"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const cert = new X509Certificate(await readFuseFile(fs, "/signed.pem"));
    assert.equal(cert.subjectAltName, "DNS:explicit.example");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/ca.srl")).trim(), cert.serialNumber);
  });
}

test("configuration errors preserve files and explicit subject overrides the configured DN", async () => {
  const {fs, run} = fixture();
  await writeFuseFile(fs, "/config", encoder.encode('[req]\nprompt = no\ndistinguished_name = missing\n'));
  await writeFuseFile(fs, "/out", encoder.encode("original"));
  const args = ["req", "-new", "-x509", "-config", "/config", "-newkey", "ed25519", "-out", "/out"];
  const invalid = await run(args);
  assert.equal(invalid.exitCode, 1);
  assert.match(invalid.stderr, /missing configuration section/);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "original");
  const valid = await run([...args, "-subj", "/CN=override", "-set_serial", "0x0102", "-addext", "1.2.3.7=ASN1:UTF8String:hello"]);
  assert.equal(valid.exitCode, 0, valid.stderr);
  const cert = new X509Certificate(await readFuseFile(fs, "/out"));
  assert.equal(cert.subject, "CN=override");
  assert.equal(cert.serialNumber, "0102");
  assert.equal(Buffer.from(new ParsedCertificate(cert.raw).getExtension("1.2.3.7")!.value).toString("hex"), "0c0568656c6c6f");
});

// Recorded with OpenSSL 3.0.13; no native reference tool is needed at test time.
test("subject inspection distinguishes multivalued RDNs, literal plus signs and separate RDNs", async () => {
  const {fs, run} = fixture();
  assert.equal((await run(["ecparam", "-name", "prime256v1", "-genkey", "-out", "/key"])).exitCode, 0);
  const cases = [
    ["/UID=123+CN=Name/O=Example", [
      "O=Example,UID=123+CN=Name",
      "/CN=Name+UID=123/O=Example",
      "CN = Name + UID = 123, O = Example",
      "\n    commonName                = Name + userId                    = 123\n    organizationName          = Example",
    ]],
    [String.raw`/UID=123\+CN=Name/O=Example`, [
      String.raw`O=Example,UID=123\+CN=Name`,
      String.raw`/UID=123\+CN=Name/O=Example`,
      'UID = "123+CN=Name", O = Example',
      "\n    userId                    = 123+CN=Name\n    organizationName          = Example",
    ]],
    ["/UID=123/CN=Name/O=Example", [
      "O=Example,CN=Name,UID=123",
      "/UID=123/CN=Name/O=Example",
      "UID = 123, CN = Name, O = Example",
      "\n    userId                    = 123\n    commonName                = Name\n    organizationName          = Example",
    ]],
    ["/CN=A+CN=B/O=Example", [
      "O=Example,CN=B+CN=A",
      "/CN=A+CN=B/O=Example",
      "CN = A + CN = B, O = Example",
      "\n    commonName                = A + commonName                = B\n    organizationName          = Example",
    ]],
  ] as const;
  const modes = ["RFC2253", "compat", "oneline", "multiline"];
  for (const [subject, expected] of cases) {
    assert.deepEqual(await run(["req", "-new", "-x509", "-key", "/key", "-subj", subject, "-out", "/cert"]),
      {exitCode: 0, stdout: "", stderr: ""});
    const cert = new X509Certificate(await readFuseFile(fs, "/cert"));
    assert.ok(cert.verify(cert.publicKey));
    for (const [index, mode] of modes.entries()) {
      assert.deepEqual(await run(["x509", "-in", "/cert", "-noout", "-subject", "-issuer", "-nameopt", mode]),
        {exitCode: 0, stdout: `subject=${expected[index]}\nissuer=${expected[index]}\n`, stderr: ""}, `${subject}, ${mode}`);
    }
  }
  assert.deepEqual(await run(["req", "-new", "-key", "/key", "-subj", "/UID=123+CN=Name", "-out", "/request"]),
    {exitCode: 0, stdout: "", stderr: ""});
  assert.deepEqual(await run(["req", "-in", "/request", "-noout", "-verify", "-subject", "-nameopt", "RFC2253"]),
    {exitCode: 0, stdout: "subject=UID=123+CN=Name\n", stderr: "Certificate request self-signature verify OK\n"});
});

test("configured distinguished-name values retain literal plus signs", async () => {
  const {fs, run} = fixture();
  await writeFuseFile(fs, "/req.cnf", encoder.encode("[req]\nprompt = no\ndistinguished_name = dn\n[dn]\nCN = A+B\n"));
  const result = await run(["req", "-new", "-x509", "-newkey", "ec:prime256v1", "-config", "/req.cnf", "-out", "/cert"]);
  assert.deepEqual(result, {exitCode: 0, stdout: "", stderr: ""});
  assert.deepEqual(await run(["x509", "-in", "/cert", "-noout", "-subject", "-nameopt", "RFC2253"]),
    {exitCode: 0, stdout: "subject=CN=A\\+B\n", stderr: ""});
});
