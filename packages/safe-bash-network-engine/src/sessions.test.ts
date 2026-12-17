import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import type { CurlArguments } from "./args.js";
import { createTransferCommand } from "./transfer.js";
import type { HttpHeaders, NetworkCommandsOptions } from "./types.js";

async function run(args: Partial<CurlArguments>, options: NetworkCommandsOptions, files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, content] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(content));
  const command = createTransferCommand({ authorize: () => true, ...options }, {
    name: "wget", help: "", version: "", status: code => code,
    parse: (_context, limits) => ({
      urls: ["https://example.test/private"], data: [], headers: [], include: false, head: false, get: false,
      location: true, remoteName: false, fail: true, failWithBody: false, silent: false, showError: false,
      verbose: false, globoff: true, help: false, version: false, retries: 0, retryDelayMs: 0,
      maxTimeMs: limits.maxTimeMs, maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes, ...args,
    }),
  });
  let stdout = "", stderr = "";
  const result = await command.execute({ command: "wget", args: [], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, fs };
}

// GNU Wget's documented HTTP behavior: credentials follow a Basic challenge;
// --auth-no-challenge sends them on the first request. No live reference process.
for (const authChallenge of [true, false, undefined]) test(`Basic authentication challenge=${authChallenge}`, async () => {
  const sent: HttpHeaders[] = [];
  const bodies: string[] = [];
  let disposed = 0;
  const result = await run({ user: "alice:secret", ...(authChallenge === undefined ? {} : { authChallenge }),
    data: [{ kind: "raw", value: "payload" }], cookies: [] }, { transport: async request => {
    sent.push(request.headers);
    let body = "";
    for await (const chunk of request.body!) body += new TextDecoder().decode(chunk);
    bodies.push(body);
    const authenticated = request.headers.some(([name, value]) => name === "Authorization" && value === "Basic YWxpY2U6c2VjcmV0");
    return { status: authenticated ? 200 : 401, statusText: "", headers: authenticated ? [] : [
      ["WWW-Authenticate", 'Digest realm="private, Basic fake", nonce="n", Basic realm="private"'], ["Set-Cookie", "session=challenge; Path=/"],
    ], body: toByteSource(authenticated ? "private data" : "unauthorized"), async dispose() { disposed++; } };
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "private data");
  assert.equal(result.stderr, "");
  assert.equal(sent.length, authChallenge ? 2 : 1);
  assert.equal(disposed, sent.length);
  assert.deepEqual(bodies, Array(sent.length).fill("payload"));
  if (authChallenge) {
    assert.ok(!sent[0]!.some(([name]) => name === "Authorization"));
    assert.ok(sent[1]!.some(([name, value]) => name === "Cookie" && value === "session=challenge"));
  }
});

for (const challenge of ['Basic realm="private"', 'Digest realm="Basic fake", nonce="x"']) test(`authentication failure is bounded: ${challenge}`, async () => {
  let calls = 0;
  const result = await run({ user: "alice:wrong", authChallenge: true }, { transport: async () => {
    calls++;
    return { status: 401, statusText: "Unauthorized", headers: [["WWW-Authenticate", challenge]], body: toByteSource("secret"), async dispose() {} };
  } });
  assert.equal(result.exitCode, 67, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(calls, challenge.startsWith("Basic") ? 2 : 1);
});

test("a cross-origin challenge never receives original credentials", async () => {
  const sent: HttpHeaders[] = [];
  const result = await run({ user: "alice:secret", authChallenge: true }, { transport: async request => {
    sent.push(request.headers);
    return { status: sent.length === 1 ? 302 : 401, statusText: "", headers: sent.length === 1
      ? [["Location", "https://other.test/private"]] : [["WWW-Authenticate", 'Basic realm="private"']],
    body: toByteSource(""), async dispose() {} };
  } });
  assert.equal(result.exitCode, 67, result.stderr);
  assert.equal(sent.length, 2);
  assert.ok(sent.every(headers => headers.every(([name]) => name !== "Authorization")));
});

test("host authorization runs again before sending challenged credentials", async () => {
  let calls = 0;
  let authorized = 0;
  const result = await run({ user: "alice:secret", authChallenge: true }, {
    authorize: request => { authorized++; return !request.headers?.some(([name]) => name === "Authorization"); },
    transport: async () => { calls++; return { status: 401, statusText: "", headers: [["WWW-Authenticate", "Basic"]], body: toByteSource(""), async dispose() {} }; },
  });
  assert.equal(result.exitCode, 7, result.stderr);
  assert.equal(calls, 1);
  assert.equal(authorized, 2);
});

for (const filename of ["jar=input", "-"]) test(`cookie file is a literal virtual filename: ${filename}`, async () => {
  const result = await run({ cookieFile: filename, cookieJar: "/saved", keepSessionCookies: false }, { transport: async request => {
    assert.ok(request.headers.some(([name, value]) => name === "Cookie" && value === "loaded=value"));
    return { status: 200, statusText: "OK", headers: [["Set-Cookie", "persistent=p; Path=/; Expires=Fri, 01 Jan 2100 00:00:00 GMT"]],
      body: toByteSource("ok"), async dispose() {} };
  } }, { [`/${filename}`]: "example.test\tFALSE\t/\tTRUE\t0\tloaded\tvalue\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/saved")),
    "# Netscape HTTP Cookie File\nexample.test\tFALSE\t/\tFALSE\t4102444800\tpersistent\tp\n");
});

test("cookie file loading respects host buffer limits before network access", async () => {
  let calls = 0;
  const result = await run({ cookieFile: "/jar" }, { limits: { maxBufferBytes: 64 },
    transport: async () => { calls++; throw new Error("unexpected transport"); },
  }, { "/jar": "#".repeat(65) });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(calls, 0);
});
