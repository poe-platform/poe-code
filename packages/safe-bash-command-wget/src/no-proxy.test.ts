import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import type { HttpRequest } from "safe-bash-network-engine/types";
import { createWgetCommand, type WgetCommandsOptions } from "./index.js";

async function run(args: string[], options: WgetCommandsOptions = {}) {
  let stdout = "", stderr = "";
  const result = await createWgetCommand({ limits: { maxUrls: 2, maxBufferBytes: 4096 }, ...options }).execute({
    command: "wget", args, cwd: "/", env: { http_proxy: "http://proxy.test:8080" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("--no-proxy preserves an explicitly direct transport and authorizes every redirect first", async () => {
  const events: string[] = [];
  const transport = Object.assign(async ({ url }: HttpRequest) => {
    events.push(`transport ${url}`);
    return { status: url.endsWith("/start") ? 302 : 200, statusText: "OK",
      headers: url.endsWith("/start") ? [["Location", "/file"]] as [string, string][] : [],
      body: toByteSource("x".repeat(1024)), async dispose() {} };
  }, { direct: true as const });
  const result = await run(["-q", "--no-proxy", "-O", "-", "http://example.test/start"], {
    authorize: ({ url }) => { events.push(`authorize ${url}`); return true; }, transport,
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "x".repeat(1024));
  assert.equal(result.stderr, "");
  assert.deepEqual(events, ["authorize http://example.test/start", "transport http://example.test/start",
    "authorize http://example.test/file", "transport http://example.test/file"]);
});

test("--no-proxy never transports a denied redirect", async () => {
  const authorized: string[] = [], requested: string[] = [];
  const result = await run(["--no-proxy", "-O-", "http://example.test/start"], {
    authorize: ({ url }) => { authorized.push(url); return url.endsWith("/start"); },
    transport: Object.assign(async ({ url }: HttpRequest) => {
      requested.push(url);
      return { status: 302, statusText: "Found", headers: [["Location", "/denied"]] as [string, string][],
        body: toByteSource(""), async dispose() {} };
    }, { direct: true as const }),
  });
  assert.notEqual(result.exitCode, 0);
  assert.deepEqual(authorized, ["http://example.test/start", "http://example.test/denied"]);
  assert.deepEqual(requested, ["http://example.test/start"]);
  assert.equal(result.stdout, "");
});

test("--no-proxy still denies requests without an authorizer", async () => {
  let calls = 0;
  const result = await run(["--no-proxy", "http://example.test/file"], {
    transport: Object.assign(async () => { calls++; throw new Error("Unexpected transport"); }, { direct: true as const }),
  });
  assert.notEqual(result.exitCode, 0);
  assert.equal(calls, 0);
});

test("ordinary downloads preserve a host transport that requires a proxy", async () => {
  const result = await run(["-q", "-O-", "http://example.test/file"], {
    authorize: () => true,
    transport: async () => ({ status: 200, statusText: "OK", headers: [],
      body: toByteSource("proxied"), async dispose() {} }),
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "proxied");
});

test("--no-proxy refuses unguaranteed routing before authorization or transport", async () => {
  let calls = 0;
  const result = await run(["--no-proxy", "-O-", "http://example.test/file"], {
    authorize: () => { calls++; return true; },
    transport: async () => { calls++; throw new Error("Unexpected transport"); },
  });
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("Transport cannot guarantee direct routing"), result.stderr);
  assert.equal(calls, 0);
});

test("default Fetch does not claim control of host proxy policy", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected fetch"); });
  const result = await run(["--no-proxy", "-O-", "http://example.test/file"], { authorize: () => true });
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("Transport cannot guarantee direct routing"), result.stderr);
  assert.equal(fetch.mock.callCount(), 0);
});

test("--no-proxy is documented and does not gate help on transport policy", async () => {
  const result = await run(["--no-proxy", "--help"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("--no-proxy"));
  assert.ok(result.stdout.includes("guaranteed direct transport"));
});

test("--no-proxy rejects an operand before authorization", async () => {
  let calls = 0;
  const result = await run(["--no-proxy=yes", "http://example.test/file"], { authorize: () => { calls++; return true; } });
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("Unsupported option: --no-proxy=yes"), result.stderr);
  assert.equal(calls, 0);
});
