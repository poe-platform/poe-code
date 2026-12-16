import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createTransferCommand } from "./transfer.js";
import type { NetworkCommandsOptions } from "./types.js";

async function run(url: string, options: NetworkCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  const requests: string[] = [];
  const authorized: string[] = [];
  const command = createTransferCommand({
    authorize: request => { authorized.push(request.url); return true; },
    transport: async request => {
      requests.push(request.url);
      return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), dispose: async () => {} };
    },
    ...options,
  }, {
    name: "curl", help: "", version: "", status: code => code,
    parse: (_context, limits) => ({
      urls: [url], data: [], headers: [], include: false, head: false, get: false,
      location: false, remoteName: false, fail: false, failWithBody: false,
      silent: false, showError: false, verbose: false, globoff: true, help: false,
      version: false, retries: 0, retryDelayMs: 0, maxTimeMs: Infinity,
      maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes,
    }),
  });
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: "curl", args: [url], cwd: "/", env: {}, fs, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  return { ...result, stdout, stderr, requests, authorized };
}

// curl's URL manual: ordinary scheme-less hosts default to HTTP, regardless of port.
for (const [input, expected] of [
  ["example.test", "http://example.test/"],
  ["example.test:443/a/../data?q=1#fragment", "http://example.test:443/data?q=1"],
  ["user:pass@example.test/path?next=https://other.test", "http://example.test/path?next=https://other.test"],
  ["[::1]:8080/data", "http://[::1]:8080/data"],
  ["example.test/%2e%2e/data?url=https://other.test", "http://example.test/%2e%2e/data?url=https://other.test"],
  ["http://example.test/data", "http://example.test/data"],
  ["https://example.test/data", "https://example.test/data"],
]) test(`HTTP transfer resolves ${input}`, async () => {
  const result = await run(input!);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok");
  assert.equal(result.stderr, "");
  assert.deepEqual(result.requests, [expected]);
  assert.deepEqual(result.authorized, [expected]);
});

test("scheme-less HTTP still requires authorization", async () => {
  const result = await run("example.test/data", { authorize: () => false });
  assert.equal(result.exitCode, 7);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.requests, []);
});

for (const input of ["ftp.example.test/data", "imap.example.test", "smtp.example.test", "pop3.example.test", "ldap.example.test", "dict.example.test", "ftp://example.test/data", "sftp://example.test/data", "file:///etc/passwd"]) {
  test(`HTTP transport rejects unsupported protocol for ${input}`, async () => {
    const result = await run(input);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.deepEqual(result.requests, []);
    assert.deepEqual(result.authorized, []);
  });
}

test("inferred HTTP keeps the download quota", async () => {
  const result = await run("example.test/data", { limits: { maxDownloadBytes: 1 } });
  assert.equal(result.exitCode, 63, result.stderr);
  assert.equal(result.stdout, "");
});
