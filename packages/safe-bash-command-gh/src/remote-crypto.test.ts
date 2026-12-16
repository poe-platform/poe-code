import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, symlinkFusePath, writeFuseFile } from "safe-bash-contracts/filesystem";
import { createGhCommand, type GhCommandOptions, type GhHttpRequest, type GhHttpResponse, type GhOpenSslProvider } from "./index.js";
import { createHash } from "node:crypto";
import { sealGitHubSecret } from "./remote-crypto.js";

const encoder = new TextEncoder();
const artifact = encoder.encode("sentinel artifact");
const digest = createHash("sha256").update(artifact).digest("hex");
const ref = "1".repeat(40);
const bundle = { dsseEnvelope: { payload: Buffer.from(JSON.stringify({
  predicateType: "https://in-toto.io/attestation/release/v0.1",
  predicate: { tag: "v1", repository: "o/r" },
  subject: [{ digest: { sha1: ref } }, { name: "artifact", digest: { sha256: digest } }],
})).toString("base64"), signatures: [{ sig: "sentinel signature" }] } };
const verified = { verified: true, subjectDigest: digest, repository: "o/r", issuer: "trusted issuer", workflowRef: "o/r/.github/workflows/build.yml@refs/tags/v1" };
const json = (data: unknown, status = 200, headers = {}): GhHttpResponse => ({ status, headers, body: encoder.encode(JSON.stringify(data)) });
function harness(openssl?: Partial<GhOpenSslProvider>, reply: (request: GhHttpRequest) => GhHttpResponse = () => json({ attestations: [{ bundle }] }), limits?: GhCommandOptions["limits"]) {
  const fs = createMemoryFuseFileSystem();
  const requests: GhHttpRequest[] = [];
  const command = createGhCommand({ openssl, limits, http: async request => { requests.push(request); return reply(request); } });
  return { fs, requests, async run(args: string[], stdin = "", signal = new AbortController().signal) {
    let stdout = "", stderr = "";
    const result = await command.execute({ command: "gh", args, fs, cwd: "/", env: { GH_REPO: "o/r" }, signal,
      stdin: (async function* () { yield encoder.encode(stdin); })(), stdout: { async write(data) { stdout += new TextDecoder().decode(data); } }, stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
    return { ...result, stdout, stderr };
  } };
}

for (const args of [["attestation", "verify", "artifact"], ["release", "verify", "v1"], ["release", "verify-asset", "v1", "artifact"]]) {
  test(`${args.slice(0, 2).join(" ")} requires the explicit callback, including partial overrides`, async () => {
    for (const provider of [undefined, {}, { sha256: async () => new Uint8Array(32) }]) {
      const h = harness(provider);
      const result = await h.run(args);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("explicit openssl."), result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(h.requests.length, 0);
    }
  });
}

const recipientPublicKey = Buffer.from("8f40c5adb68f25624ae5b214ea767a6ec94d829d3d7b5e1ad1ba6f3e2138285f", "hex");

test("sealed boxes match independent libsodium known answers for empty, Unicode and binary messages", async t => {
  // System libsodium crypto_box_easy with private keys 00..1f / 20..3f and
  // hashlib.blake2b(ephemeral public || recipient public, digest_size=24).
  // Each fixture was also decrypted with libsodium crypto_box_seal_open.
  const privateKey = await crypto.subtle.importKey("pkcs8", Buffer.concat([
    Buffer.from("302e020100300506032b656e04220420", "hex"),
    Buffer.from(Array.from({ length: 32 }, (_, i) => i + 32)),
  ]), "X25519", false, ["deriveBits"]);
  const publicKey = await crypto.subtle.importKey("raw", Buffer.from("358072d6365880d1aeea329adf9121383851ed21a28e3b75e965d0d2cd166254", "hex"), "X25519", true, []);
  t.mock.method(crypto.subtle, "generateKey", async () => ({ privateKey, publicKey }));
  for (const [message, expected] of [
    [new Uint8Array(), "34812ba338e4d6dbdefc0ba4f846dd5f25e8f510e1076a10a1797a709fe91733"],
    [encoder.encode("sentinel secret 🔒"), "0665cc4b537c211624522da4519986485766c3b82c7c2f1c24d1360502fb0158"],
    [Uint8Array.from({ length: 4096 }, (_, i) => i % 256), "70e1cc890bd8766974c5a6d412d3498f2eb05eadc657f367c0ffbb5f83b2bbb1"],
  ] as const) {
    const sealed = await sealGitHubSecret(message, recipientPublicKey);
    assert.equal(sealed.length, message.length + 48);
    assert.equal(createHash("sha256").update(sealed).digest("hex"), expected);
  }
});

test("HTTP secret set defaults to randomized sealed boxes including partial provider overrides", async () => {
  const ciphertexts: string[] = [];
  for (const provider of [undefined, {}, { sha256: async () => new Uint8Array(32) }]) {
    const h = harness(provider, request => request.method === "GET" ? json({ key: recipientPublicKey.toString("base64"), key_id: "id" }) : json({}, 201));
    const result = await h.run(["secret", "set", "KEY", "-b", "sentinel secret 🔒"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(h.requests.length, 2);
    const body = JSON.parse(new TextDecoder().decode(h.requests[1]!.body));
    assert.equal(body.key_id, "id");
    assert.equal(Buffer.from(body.encrypted_value, "base64").length, 68);
    assert.ok(!new TextDecoder().decode(h.requests[1]!.body).includes("sentinel secret"));
    ciphertexts.push(body.encrypted_value);
  }
  assert.equal(new Set(ciphertexts).size, 3);
});

test("unsupported X25519 fails explicitly without leaking the runtime error or writing", async t => {
  t.mock.method(crypto.subtle, "generateKey", async () => { throw new Error("sentinel PRIVATE KEY and plaintext"); });
  const h = harness(undefined, () => json({ key: recipientPublicKey.toString("base64"), key_id: "id" }));
  const result = await h.run(["secret", "set", "KEY", "-b", "sentinel secret"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("X25519"), result.stderr);
  assert.ok(!result.stderr.includes("sentinel"));
  assert.equal(result.stdout, "");
  assert.equal(h.requests.length, 1);
  const overridden = harness({ encryptSecretForGitHub: async () => ({ encrypted_value: "sealed", key_id: "id" }) }, request => request.method === "GET" ? json({ key: "public", key_id: "id" }) : json({}, 201));
  assert.equal((await overridden.run(["secret", "set", "KEY", "-b", "sentinel secret"])).exitCode, 0);
});

test("key agreement failures cannot echo plaintext or private key material", async t => {
  t.mock.method(crypto.subtle, "deriveBits", async () => { throw new Error("sentinel PRIVATE KEY and plaintext"); });
  const h = harness(undefined, () => json({ key: recipientPublicKey.toString("base64"), key_id: "id" }));
  const result = await h.run(["secret", "set", "KEY", "-b", "sentinel secret"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "gh: secret encryption failed\n");
  assert.equal(result.stdout, "");
  assert.equal(h.requests.length, 1);
});

test("malformed and low-order recipient keys cannot produce a secret write", async () => {
  for (const key of ["invalid", Buffer.alloc(31).toString("base64"), Buffer.alloc(32).toString("base64"), `!${recipientPublicKey.toString("base64")}`]) {
    const h = harness(undefined, () => json({ key, key_id: "id" }));
    const result = await h.run(["secret", "set", "KEY", "-b", "sentinel secret"]);
    assert.equal(result.exitCode, 1);
    assert.ok(!result.stderr.includes("sentinel"));
    assert.equal(result.stdout, "");
    assert.equal(h.requests.length, 1);
  }
});

test("secret set reads the actual key and sends only the explicitly encrypted value", async () => {
  const calls: unknown[] = [];
  const h = harness({ encryptSecretForGitHub: async (...args) => { calls.push(args); return { encrypted_value: "sentinel sealed box", key_id: "key-id" }; } }, request => request.method === "GET" ? json({ key: "actual public key", key_id: "key-id" }) : json({}, 201));
  const result = await h.run(["secret", "set", "KEY", "-b", "sentinel secret"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(calls, [["sentinel secret", "actual public key", "key-id"]]);
  assert.deepEqual(h.requests.map(r => [r.method, new URL(r.url).pathname]), [["GET", "/repos/o/r/actions/secrets/public-key"], ["PUT", "/repos/o/r/actions/secrets/KEY"]]);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(h.requests[1]!.body)), { encrypted_value: "sentinel sealed box", key_id: "key-id" });
  assert.ok(!JSON.stringify(h.requests).includes("sentinel secret"));
  assert.ok(!result.stdout.includes("sentinel sealed box"));
});

test("secret scope, enterprise host, stdin and env-file use the same real protocol", async () => {
  for (const [flags, path] of [
    [["--org", "org"], "/orgs/org/actions/secrets"], [["--env", "production"], "/repos/o/r/environments/production/secrets"],
    [["--user"], "/user/codespaces/secrets"], [["--app", "dependabot"], "/repos/o/r/dependabot/secrets"],
  ] as const) {
    const calls: string[] = [];
    const h = harness({ encryptSecretForGitHub: async value => { calls.push(value); return { encrypted_value: "sealed", key_id: "id" }; } }, request => request.method === "GET" ? json({ key: "public", key_id: "id" }) : json({}, 204));
    await writeFuseFile(h.fs, "/secrets.env", encoder.encode("# comment\nONE=first\nTWO=second=part\n"));
    const result = await h.run(["secret", "set", "--env-file", "secrets.env", "-R", "github.example/o/r", ...flags]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(h.requests[0]!.url, `https://github.example/api/v3${path}/public-key`);
    assert.deepEqual(calls, ["first", "second=part"]);
  }
  const h = harness({ encryptSecretForGitHub: async value => { assert.equal(value, "stdin value"); return { encrypted_value: "sealed", key_id: "id" }; } }, request => request.method === "GET" ? json({ key: "public", key_id: "id" }) : json({}, 204));
  assert.equal((await h.run(["secret", "set", "KEY"], "stdin value\n")).exitCode, 0);
});

test("secret callback errors and malformed results never leak credentials or write", async () => {
  for (const encryptSecretForGitHub of [
    async () => { throw new Error("sentinel PRIVATE KEY and token"); },
    async () => ({ encrypted_value: "", key_id: "id" }),
    async () => ({ encrypted_value: "sealed", key_id: "wrong" }),
  ]) {
    const h = harness({ encryptSecretForGitHub }, () => json({ key: "public", key_id: "id" }));
    const result = await h.run(["secret", "set", "KEY", "-b", "secret"]);
    assert.equal(result.exitCode, 1);
    assert.ok(!result.stderr.includes("PRIVATE KEY"));
    assert.equal(result.stdout, "");
    assert.equal(h.requests.length, 1);
  }
});

test("attestation verification fetches by real file digest and passes the actual bundle", async () => {
  const h = harness({ verifyAttestationSignature: async (input, bytes) => { assert.deepEqual(input, bundle); assert.deepEqual(bytes, artifact); return verified; } });
  await writeFuseFile(h.fs, "/artifact", artifact);
  const result = await h.run(["attestation", "verify", "artifact", "--format", "json"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [verified]);
  assert.equal(new URL(h.requests[0]!.url).pathname, `/repos/o/r/attestations/sha256:${digest}`);
});

test("local bundles and owner policy do not invent remote attestations", async () => {
  const h = harness({ verifyAttestationSignature: async () => verified });
  await writeFuseFile(h.fs, "/artifact", artifact);
  await writeFuseFile(h.fs, "/bundle.json", encoder.encode(JSON.stringify(bundle)));
  const result = await h.run(["attestation", "verify", "artifact", "-b", "bundle.json", "--owner", "o"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(h.requests.length, 0);
  assert.equal((await h.run(["attestation", "verify", "artifact", "-b", "missing"])).exitCode, 1);
  await writeFuseFile(h.fs, "/bundle.json", encoder.encode("invalid JSON"));
  assert.equal((await h.run(["attestation", "verify", "artifact", "-b", "bundle.json"])).exitCode, 1);
});

test("verification rejects provider false, digest/repository/owner mismatch and exceptions", async () => {
  for (const result of [ { ...verified, verified: false }, { ...verified, subjectDigest: "wrong" }, { ...verified, repository: "evil/r" }, { ...verified, issuer: "" } ]) {
    const h = harness({ verifyAttestationSignature: async () => result });
    await writeFuseFile(h.fs, "/artifact", artifact);
    const output = await h.run(["attestation", "verify", "artifact", "-R", "o/r"]);
    assert.equal(output.exitCode, 1);
    assert.equal(output.stdout, "");
  }
  const h = harness({ verifyAttestationSignature: async () => { throw new Error("sentinel PRIVATE KEY and token"); } });
  await writeFuseFile(h.fs, "/artifact", artifact);
  const output = await h.run(["attestation", "verify", "artifact"]);
  assert.equal(output.exitCode, 1);
  assert.ok(output.stderr.includes("provider failed"), output.stderr);
  assert.ok(!output.stderr.includes("PRIVATE KEY"));
});

for (const sub of ["verify", "verify-asset"]) {
  test(`release ${sub} fetches the ref and real signed release bundle`, async () => {
    const h = harness({ verifyAttestationSignature: async (input, bytes) => {
      assert.deepEqual(input, bundle);
      assert.deepEqual(bytes, sub === "verify" ? encoder.encode(ref) : artifact);
      return { ...verified, subjectDigest: sub === "verify" ? `sha1:${ref}` : digest };
    } }, request => request.url.includes("/git/ref/") ? json({ object: { sha: ref } }) : json({ attestations: [{ bundle }] }));
    await writeFuseFile(h.fs, "/artifact", artifact);
    const result = await h.run(["release", sub, "v1", ...(sub === "verify-asset" ? ["artifact"] : [])]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new URL(h.requests[0]!.url).pathname, "/repos/o/r/git/ref/tags%2Fv1");
    assert.equal(new URL(h.requests[1]!.url).pathname, `/repos/o/r/attestations/sha1:${ref}`);
    assert.equal(new URL(h.requests[1]!.url).searchParams.get("predicate_type"), "release");
    assert.ok(result.stdout.includes("Verification succeeded"));
  });
}

test("release verification rejects false provider results and unsigned release metadata", async () => {
  for (const remoteBundle of [bundle, { repository: "o/r", digest }, { dsseEnvelope: { payload: Buffer.from(JSON.stringify({ predicate: { tag: "other" }, subject: [{ digest: { sha1: ref } }] })).toString("base64") } }]) {
    const h = harness({ verifyAttestationSignature: async () => ({ ...verified, verified: false }) }, request => request.url.includes("/git/ref/") ? json({ object: { sha: ref } }) : json({ attestations: [{ bundle: remoteBundle }] }));
    const result = await h.run(["release", "verify", "v1"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
  }
});

test("crypto paths enforce HTTP, file, item budgets and cancellation", async () => {
  for (const limits of [{ maxHttpRequests: 1 }, { maxHttpBytes: 1 }, { maxInputBytes: 1 }]) {
    const h = harness({ verifyAttestationSignature: async () => verified }, () => json({ attestations: [{ bundle_url: "https://bundles.example/bundle" }] }), limits);
    await writeFuseFile(h.fs, "/artifact", artifact);
    assert.equal((await h.run(["attestation", "verify", "artifact"])).exitCode, 1);
  }
  const controller = new AbortController();
  const h = harness({ encryptSecretForGitHub: async () => { controller.abort(); return { encrypted_value: "sealed", key_id: "id" }; } }, () => json({ key: "public", key_id: "id" }));
  await assert.rejects(h.run(["secret", "set", "KEY", "-b", "value"], "", controller.signal), { name: "AbortError" });
  assert.equal(h.requests.length, 1);
});


test("latest release and asset selection retain signed tag/ref/file policy", async () => {
  for (const args of [["release", "verify"], ["release", "verify-asset", "artifact"]]) {
    const h = harness({ verifyAttestationSignature: async () => ({ ...verified, subjectDigest: args[1] === "verify" ? ref : digest }) }, request => request.url.endsWith("/latest") ? json({ tag_name: "v1" }) : request.url.includes("/git/ref/") ? json({ object: { sha: ref } }) : json({ attestations: [{ bundle }] }));
    await writeFuseFile(h.fs, "/artifact", artifact);
    const result = await h.run(args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(h.requests[0]!.url.endsWith("/releases/latest"));
  }
  const statement = JSON.parse(Buffer.from(bundle.dsseEnvelope.payload, "base64").toString());
  for (const changed of [
    { ...statement, predicate: { ...statement.predicate, tag: "other" } },
    { ...statement, predicate: { ...statement.predicate, repository: "evil/r" } },
    { ...statement, subject: [{ digest: { sha1: "2".repeat(40) } }, statement.subject[1]] },
    { ...statement, subject: [statement.subject[0], { digest: { sha256: "wrong" } }] },
    { ...statement, predicateType: "unsigned metadata" },
  ]) {
    let called = false;
    const h = harness({ verifyAttestationSignature: async () => { called = true; return verified; } }, request => request.url.includes("/git/ref/") ? json({ object: { sha: ref } }) : json({ attestations: [{ bundle: { ...bundle, dsseEnvelope: { ...bundle.dsseEnvelope, payload: Buffer.from(JSON.stringify(changed)).toString("base64") } } }] }));
    await writeFuseFile(h.fs, "/artifact", artifact);
    const result = await h.run(["release", "verify-asset", "v1", "artifact"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(called, false);
  }
});

test("owner policy rejects other owners and retrieval uses organization scope", async () => {
  const h = harness({ verifyAttestationSignature: async () => ({ ...verified, repository: "evil/r" }) });
  await writeFuseFile(h.fs, "/artifact", artifact);
  assert.equal((await h.run(["attestation", "verify", "artifact", "--owner", "o"])).exitCode, 1);
  assert.ok(h.requests[0]!.url.includes(`/orgs/o/attestations/sha256:${digest}`));
});

test("JSON bundle URLs and paginated attestations retain HTTP policy and budgets", async () => {
  const h = harness({ verifyAttestationSignature: async () => verified }, request => {
    assert.equal(request.headers.authorization, undefined);
    if (request.url === "https://bundles.example/bundle") return json(bundle);
    if (request.url.includes("page=2")) return json({ attestations: [{ bundle_url: "https://bundles.example/bundle" }] });
    return json({ attestations: [] }, 200, { link: `<https://api.github.com/repos/o/r/attestations/sha256:${digest}?page=2>; rel="next"` });
  });
  await writeFuseFile(h.fs, "/artifact", artifact);
  const result = await h.run(["attestation", "verify", "artifact"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(h.requests.length, 3);
  for (const limits of [{ maxItems: 1 }, { maxFiles: 1 }]) {
    const limited = harness({ verifyAttestationSignature: async () => verified }, () => json({ attestations: [{ bundle }, { bundle }] }), limits);
    await writeFuseFile(limited.fs, "/artifact", artifact);
    await writeFuseFile(limited.fs, "/bundle.json", encoder.encode(JSON.stringify(bundle)));
    assert.equal((await limited.run(["attestation", "verify", "artifact", ...(limits.maxFiles ? ["-b", "bundle.json"] : [])])).exitCode, 1);
  }
});

test("repeated pages, changed origins, missing attestations and HTTP failure cannot succeed", async () => {
  for (const reply of [
    (request: GhHttpRequest) => json({ attestations: [] }, 200, { link: `<${request.url}>; rel="next"` }),
    () => json({ attestations: [] }, 200, { link: '<https://evil.example/page>; rel="next"' }),
    () => json({ attestations: [] }),
    () => json({ message: "sentinel PRIVATE KEY" }, 403),
    () => json({ attestations: [{ repository: "o/r" }] }),
  ]) {
    const h = harness({ verifyAttestationSignature: async () => verified }, reply);
    await writeFuseFile(h.fs, "/artifact", artifact);
    const result = await h.run(["attestation", "verify", "artifact"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(!result.stderr.includes("PRIVATE KEY"));
  }
});

test("release provider rejection is enforced after structurally valid bundle retrieval", async () => {
  for (const verifyAttestationSignature of [
    async () => ({ ...verified, verified: false, subjectDigest: ref }),
    async () => ({ ...verified, subjectDigest: "wrong" }),
    async () => ({ ...verified, subjectDigest: ref, repository: "evil/r" }),
    async () => { throw new Error("sentinel PRIVATE KEY token"); },
  ]) {
    const h = harness({ verifyAttestationSignature }, request => request.url.includes("/git/ref/") ? json({ object: { sha: ref } }) : json({ attestations: [{ bundle }] }));
    const result = await h.run(["release", "verify", "v1"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(!result.stderr.includes("PRIVATE KEY"));
  }
});

test("GitHub Snappy bundle URLs deliver real decoded bundles to the explicit verifier", async () => {
  // Produced by system libsnappy, including literal and back-reference records.
  const compressed = Buffer.from("pgGQeyJkc3NlRW52ZWxvcGUiOnsicGF5bG9hZCI6InNlbnRpbmVsIBETPCwic2lnbmF0dXJlcyI6W3sBDy4oABUeZCJ9XX0sInZlcmlmaWNhdGlvbk1hdGVyaWFsAWIMY2VydAkZBXEUcmF3Qnl0AVIZcjhjZXJ0aWZpY2F0ZSJ9fX0=", "base64");
  const decoded = { dsseEnvelope: { payload: "sentinel payload", signatures: [{ sig: "sentinel signature" }] }, verificationMaterial: { certificate: { rawBytes: "sentinel certificate" } } };
  for (const limits of [undefined, { maxInputBytes: 100 }]) {
    let calls = 0;
    const h = harness({ verifyAttestationSignature: async input => { calls++; assert.deepEqual(input, decoded); return verified; } }, request => request.url.startsWith("https://bundles.example/") ? { status: 200, headers: {}, body: compressed } : json({ attestations: [{ bundle_url: "https://bundles.example/bundle" }] }), limits);
    await writeFuseFile(h.fs, "/artifact", artifact);
    const result = await h.run(["attestation", "verify", "artifact"]);
    assert.equal(result.exitCode, limits ? 1 : 0, result.stderr);
    assert.equal(calls, limits ? 0 : 1);
  }
});

test("malformed compressed bundles cannot invoke the verifier or allocate past limits", async () => {
  for (const body of [Uint8Array.of(255, 255, 255, 255, 127), Uint8Array.of(10, 1, 0), Uint8Array.of(10, 0, 123), Uint8Array.of(1, 3, 255, 255, 255, 255)]) {
    let calls = 0;
    const h = harness({ verifyAttestationSignature: async () => { calls++; return verified; } }, request => request.url.startsWith("https://bundles.example/") ? { status: 200, headers: {}, body } : json({ attestations: [{ bundle_url: "https://bundles.example/bundle" }] }), { maxInputBytes: 200 });
    await writeFuseFile(h.fs, "/artifact", artifact);
    assert.equal((await h.run(["attestation", "verify", "artifact"])).exitCode, 1);
    assert.equal(calls, 0);
  }
});


test("release policy validation also applies to native compressed bundle responses", async () => {
  // libsnappy-compressed version of the release fixture above.
  const compressed = Buffer.from("zwPw7XsiZHNzZUVudmVsb3BlIjp7InBheWxvYWQiOiJleUp3Y21Wa2FXTmhkR1ZVZVhCbElqb2lhSFIwY0hNNkx5OXBiaTEwYjNSdkxtbHZMMkYwZEdWemRHRjBhVzl1TDNKbGJHVmhjMlV2ZGpBdU1TSXNJbkJ5WldScFkyRjBaU0k2ZXlKMFlXY2lPaUoyTVNJc0luSmxjRzl6YVhSdmNua2lPaUp2TDNJaWZTd2ljM1ZpYW1WamRDSTZXM3NpWkdsblpYTjBJanA3SW5Ob1lURWlPaUl4TVRFeE1URXhNVEV4TVRFeE1URXhNVEV4TVRmCACASW4xOUxIc2libUZ0WlNJNkltRnlkR2xtWVdOMElpd2laQmwA8JRJMU5pSTZJamhpWVRRd1pEVTVZbU14TkRaa1l6RXpZVEJtWmpBNE5EVmtPR0V5T1RnNFpHVXdOMkprWVRFMlpUUTNaRFUyTWpaaE5UUmpOR0pqTldNeE1qbG1aVE1pZlgxZGZRPT0iLCJzaWduYXR1cmVzIjpbeyJzaWciOiJzZW50aW5lbCBzaWduYXR1cmUifV19fQ==", "base64");
  const h = harness({ verifyAttestationSignature: async input => { assert.deepEqual(input, bundle); return { ...verified, subjectDigest: ref }; } }, request => request.url.includes("/git/ref/") ? json({ object: { sha: ref } }) : request.url.startsWith("https://bundles.example/") ? { status: 200, headers: {}, body: compressed } : json({ attestations: [{ bundle_url: "https://bundles.example/release" }] }));
  const result = await h.run(["release", "verify", "v1"]);
  assert.equal(result.exitCode, 0, result.stderr);
});

// GitHub CLI v2.67.0 download contract: digest-named JSONL in cwd,
// overwrite existing content, and no signature verification during download.
test("HTTP attestation download writes bundles without a verification provider", async () => {
  const h = harness();
  await writeFuseFile(h.fs, "/artifact", artifact);
  await writeFuseFile(h.fs, `/sha256:${digest}.jsonl`, encoder.encode("old"));
  const result = await h.run(["attestation", "download", "artifact", "-R", "o/r"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, `Wrote attestations to file sha256:${digest}.jsonl.\nAny previous content has been overwritten\n\nThe trusted metadata is now available at sha256:${digest}.jsonl\n`);
  assert.equal(new TextDecoder().decode(await readFuseFile(h.fs, `/sha256:${digest}.jsonl`)), `${JSON.stringify(bundle)}\n`);
  assert.equal(new URL(h.requests[0]!.url).pathname, `/repos/o/r/attestations/sha256:${digest}`);
});

test("HTTP attestation download reports an empty result without creating a file", async () => {
  const h = harness(undefined, () => json({ attestations: [] }));
  await writeFuseFile(h.fs, "/artifact", artifact);
  const result = await h.run(["attestation", "download", "artifact", "--owner", "o"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "No attestations found for artifact\n");
  await assert.rejects(readFuseFile(h.fs, `/sha256:${digest}.jsonl`));
});

test("HTTP trusted-root fails explicitly without claiming to establish trust", async () => {
  const h = harness();
  const result = await h.run(["attestation", "trusted-root"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("TUF"), result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(h.requests.length, 0);
});


test("download uses SHA-512, organization scope, pagination and predicate filtering", async () => {
  const sha = createHash("sha512").update(artifact).digest("hex");
  const h = harness(undefined, request => request.url.includes("page=2")
    ? json({ attestations: [{ bundle }] })
    : json({ attestations: [] }, 200, { link: `<https://api.github.com/orgs/o/attestations/sha512:${sha}?page=2>; rel="next"` }));
  await writeFuseFile(h.fs, "/artifact", artifact);
  const result = await h.run(["attestation", "download", "artifact", "-o", "o", "-d", "sha512", "--predicate-type", "https://in-toto.io/attestation/release/v0.1"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(h.requests.length, 2);
  assert.equal(new URL(h.requests[0]!.url).pathname, `/orgs/o/attestations/sha512:${sha}`);
  assert.equal(new TextDecoder().decode(await readFuseFile(h.fs, `/sha512:${sha}.jsonl`)), `${JSON.stringify(bundle)}\n`);
});

test("download limit stops fetching and downloaded JSONL can be verified offline by the trusted provider", async () => {
  let calls = 0;
  const h = harness({ verifyAttestationSignature: async input => { calls++; assert.deepEqual(input, bundle); return verified; } }, request =>
    json({ attestations: [{ bundle }, { bundle }] }, 200, { link: `<${request.url}&page=2>; rel="next"` }));
  await writeFuseFile(h.fs, "/artifact", artifact);
  assert.equal((await h.run(["attestation", "download", "artifact", "-R", "o/r", "-L", "1"])).exitCode, 0);
  assert.equal(calls, 0);
  assert.equal(h.requests.length, 1);
  const result = await h.run(["attestation", "verify", "artifact", "-b", `sha256:${digest}.jsonl`]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(calls, 1);
  assert.equal(h.requests.length, 1);
});

test("download failures preserve destination contents and never report success", async () => {
  for (const limits of [{ maxOutputBytes: 100 }, { maxItems: 1 }, { maxHttpRequests: 1 }]) {
    const h = harness(undefined, request => request.url.includes("page=2") ? json({ attestations: [{ bundle }] }) :
      json({ attestations: [{ bundle }] }, 200, { link: `<${request.url}&page=2>; rel="next"` }), limits);
    await writeFuseFile(h.fs, "/artifact", artifact);
    await writeFuseFile(h.fs, `/sha256:${digest}.jsonl`, encoder.encode("old"));
    const result = await h.run(["attestation", "download", "artifact", "-R", "o/r"]);
    assert.equal(result.exitCode, 1, JSON.stringify(limits));
    assert.equal(result.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(h.fs, `/sha256:${digest}.jsonl`)), "old");
  }
  const h = harness();
  await writeFuseFile(h.fs, "/artifact", artifact);
  await symlinkFusePath(h.fs, "/artifact", `/sha256:${digest}.jsonl`);
  assert.equal((await h.run(["attestation", "download", "artifact", "-R", "o/r"])).exitCode, 1);
  assert.deepEqual(await readFuseFile(h.fs, "/artifact"), artifact);
});

test("download rejects invalid flags and unsupported OCI retrieval before HTTP", async () => {
  for (const args of [[], ["-o", "o", "-R", "o/r"], ["-R", "o/r", "-L", "0"], ["-R", "o/r", "-d", "md5"]]) {
    const h = harness();
    const result = await h.run(["attestation", "download", "artifact", ...args]);
    assert.equal(result.exitCode, 1);
    assert.equal(h.requests.length, 0);
  }
  const h = harness();
  const result = await h.run(["attestation", "download", "oci://example.com/image", "-R", "o/r"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("OCI registry client"), result.stderr);
  assert.equal(h.requests.length, 0);
});
