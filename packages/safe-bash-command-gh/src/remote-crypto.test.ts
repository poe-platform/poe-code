import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "safe-bash-contracts/filesystem";
import { createGhCommand, type GhCommandOptions, type GhHttpRequest, type GhHttpResponse, type GhOpenSslProvider } from "./index.js";
import { createHash } from "node:crypto";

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

for (const args of [["secret", "set", "KEY", "-b", "value"], ["attestation", "verify", "artifact"], ["release", "verify", "v1"], ["release", "verify-asset", "v1", "artifact"]]) {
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
