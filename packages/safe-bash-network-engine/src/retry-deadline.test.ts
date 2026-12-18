import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createTransferCommand } from "./transfer.js";

// curl --max-time: the timeout counter resets for each retry; retry delays
// belong to --retry-max-time. Host quotas remain independent upper bounds.
for (const scenario of [
  { name: "HTTP retry gets a fresh timeout after its delay", retries: 1, first: 60, code: 0, calls: 2 },
  { name: "timed out transfer can retry", retries: 1, first: 150, code: 0, calls: 2 },
  { name: "retried transfer still has its own deadline", retries: 1, first: 60, second: 150, code: 28, calls: 2 },
  { name: "transport retry excludes the retry delay", retries: 1, first: 60, transportError: true, code: 0, calls: 2 },
  { name: "Fetch cause ECONNREFUSED can retry", retries: 1, first: 60, transportError: true, transportCode: "ECONNREFUSED", nested: true, code: 0, calls: 2 },
  { name: "Fetch cause ECONNRESET can retry", retries: 1, first: 60, transportError: true, transportCode: "ECONNRESET", nested: true, code: 0, calls: 2 },
  { name: "Fetch cause ETIMEDOUT can retry", retries: 1, first: 60, transportError: true, transportCode: "ETIMEDOUT", nested: true, code: 0, calls: 2 },
  { name: "Fetch cause EPIPE can retry", retries: 1, first: 60, transportError: true, transportCode: "EPIPE", nested: true, code: 0, calls: 2 },
  { name: "single transfer still times out", retries: 0, first: 150, code: 28, calls: 1 },
  { name: "redirects share the attempt deadline", retries: 0, first: 60, redirect: true, code: 28, calls: 2 },
  { name: "host total deadline includes retry delays", retries: 1, first: 60, limits: { maxTotalTimeMs: 150 }, code: 28, calls: 1 },
  { name: "host transfer deadline includes retry delays", retries: 1, first: 60, limits: { maxTimeMs: 150 }, code: 28, calls: 1 },
  { name: "retry budget prevents another attempt", retries: 1, first: 60, retryMaxTimeMs: 150, code: 0, calls: 1 },
]) test(scenario.name, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  let calls = 0, disposed = 0;
  const authorized: number[] = [];
  const fs = createMemoryFuseFileSystem();
  const command = createTransferCommand({
    ...(scenario.limits === undefined ? {} : { limits: scenario.limits }),
    authorize: request => { authorized.push(request.attempt); return true; },
    transport: async () => {
      const first = ++calls === 1;
      await new Promise(resolve => setTimeout(resolve, first ? scenario.first : scenario.second ?? 60));
      if (first && scenario.transportError) {
        const error = Object.assign(new Error("transport failed"), { code: "transportCode" in scenario ? scenario.transportCode : "ECONNREFUSED" });
        throw "nested" in scenario ? new TypeError("fetch failed", { cause: error }) : error;
      }
      return {
        status: first ? scenario.redirect ? 302 : 503 : 200, statusText: "",
        headers: first && scenario.redirect ? [["Location", "/next"] as [string, string]] : [],
        body: toByteSource(first ? "unavailable" : "ok"),
        async dispose() { disposed++; },
      };
    },
  }, {
    name: "curl", help: "", version: "", status: code => code,
    parse: (_context, limits) => ({
      urls: ["https://example.test/"], data: [], headers: [], include: false, head: false, get: false,
      location: true, remoteName: false, fail: false, failWithBody: false,
      silent: false, showError: false, verbose: false, globoff: true, help: false, version: false,
      retryConnrefused: true, retryTransport: true, retries: scenario.retries, retryDelayMs: 200, maxTimeMs: 100,
      ...(scenario.retryMaxTimeMs === undefined ? {} : { retryMaxTimeMs: scenario.retryMaxTimeMs }),
      maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes,
      outputs: [{ output: "/response", remoteName: false }],
    }),
  });
  let stdout = "", stderr = "", settled = false;
  const pending = Promise.resolve(command.execute({
    command: "curl", args: [], cwd: "/", env: {}, fs, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  })).finally(() => { settled = true; });
  for (let turn = 0; turn < 100 && !settled; turn++) {
    await setImmediate();
    now += 10;
    t.mock.timers.tick(10);
  }
  assert.equal(settled, true, "transfer must settle within the simulated deadline");
  assert.equal((await pending).exitCode, scenario.code, stderr);
  assert.equal(stdout, "");
  assert.equal(calls, scenario.calls);
  assert.deepEqual(authorized, scenario.calls === 1 ? [0] : [0, scenario.redirect ? 0 : 1]);
  if (scenario.code === 0) {
    assert.equal(stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/response")), scenario.calls === 2 ? "ok" : "unavailable");
  } else assert.match(stderr, /Operation timed out/);
  now += 200;
  t.mock.timers.tick(200);
  await setImmediate();
  assert.equal(disposed, calls - (scenario.transportError ? 1 : 0), "including responses arriving after their attempt timed out");
});
