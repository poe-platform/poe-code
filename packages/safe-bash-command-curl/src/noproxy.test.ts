import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { limitsFor } from "safe-bash-network-engine/shared";
import type { HttpTransport, NetworkCommandsOptions } from "safe-bash-network-engine/types";
import { parseArguments } from "./args.js";
import { createCurlCommand } from "./curl.js";

const url = "http://127.0.0.1:8080/1024";
const body = "x".repeat(1024);

async function run(args: string[], options: NetworkCommandsOptions = {}) {
  let stdout = "", stderr = "";
  const result = await createCurlCommand({ limits: { maxUrls: 4, maxBufferBytes: 4096 }, ...options }).execute({
    command: "curl", args, cwd: "/", env: { http_proxy: "http://proxy.test", NO_PROXY: "*" },
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const operand of [["--noproxy", "*"], ["--noproxy=*"]]) {
  test(`curl parses ${operand.join(" ")}`, () => {
    const parsed = parseArguments([...operand, url], limitsFor());
    assert.equal(parsed.noProxy, true);
    assert.deepEqual(parsed.urls, [url]);
  });

  test(`curl ${operand.join(" ")} preserves authorized direct response bytes`, async () => {
    const events: string[] = [];
    const transport = Object.assign<HttpTransport, { direct: true }>(async request => {
      events.push(`request:${request.url}`);
      return { status: 200, statusText: "OK", headers: [], body: toByteSource(body), async dispose() {} };
    }, { direct: true });
    const result = await run(["-fsS", ...operand, url], {
      authorize: request => { events.push(`authorize:${request.url}`); return true; }, transport,
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, body);
    assert.deepEqual(events, [`authorize:${url}`, `request:${url}`]);
  });
}

test("curl noproxy requires an operand and rejects unsupported host lists", () => {
  assert.throws(() => parseArguments([url, "--noproxy"], limitsFor()), { message: "Option requires an argument" });
  assert.throws(() => parseArguments(["--noproxy", "example.test", url], limitsFor()), { message: "Only --noproxy '*' or an empty value is supported" });
});

test("curl noproxy uses the last value and resets at --next", () => {
  const parsed = parseArguments(["--noproxy", "*", "--noproxy=", url, "--next", "--noproxy=*", url, "--next", url], limitsFor());
  assert.equal(parsed.noProxy, false);
  assert.equal(parsed.operations![0]!.noProxy, true);
  assert.equal(parsed.operations![1]!.noProxy, undefined);
});

test("curl refuses noproxy for transports without a direct guarantee, including default Fetch", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected Fetch"); });
  const transport = t.mock.fn<HttpTransport>(async () => { throw new Error("Unexpected transport"); });
  const authorize = t.mock.fn(() => true);
  for (const options of [{ authorize }, { authorize, transport }]) {
    const result = await run(["--noproxy=*", url], options);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stderr, "curl: (2) Transport cannot guarantee direct routing for --noproxy\n");
  }
  assert.equal(authorize.mock.callCount(), 0);
  assert.equal(transport.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test("curl direct routing still denies unauthorized destinations and redirect hops", async () => {
  for (const allowFirst of [false, true]) {
    const events: string[] = [];
    const redirect = "http://redirect.test/next";
    const transport = Object.assign<HttpTransport, { direct: true }>(async request => {
      events.push(`request:${request.url}`);
      return { status: 302, statusText: "Found", headers: [["Location", redirect]], body: toByteSource(""), async dispose() {} };
    }, { direct: true });
    const result = await run(["-fsSL", "--noproxy=*", url], {
      authorize: request => { events.push(`authorize:${request.url}`); return allowFirst && request.url === url; }, transport,
    });
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(events, allowFirst ? [`authorize:${url}`, `request:${url}`, `authorize:${redirect}`] : [`authorize:${url}`]);
  }
});

test("curl empty noproxy leaves the host transport unchanged", async () => {
  const result = await run(["--noproxy=*", "--noproxy=", url], {
    authorize: () => true,
    transport: async () => ({ status: 200, statusText: "OK", headers: [], body: toByteSource(body), async dispose() {} }),
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, body);
});

test("curl help documents explicit direct routing without requiring transport authorization", async () => {
  const result = await run(["--noproxy=*", "--help"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("--noproxy"));
  assert.ok(result.stdout.includes("direct: true"));
});
