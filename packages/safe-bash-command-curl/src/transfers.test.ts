import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, readBytes } from "safe-bash-contracts";
import { createCurlCommand } from "./curl.js";
import type { HttpTransport } from "safe-bash-network-engine/types";

async function run(args: string[], transport: HttpTransport, env: Record<string, string> = {}, fs = createMemoryFuseFileSystem()) {
  let stdout = "", stderr = "";
  const values = createCommandArguments(args);
  const result = await createCurlCommand({ authorize: () => true, transport }).execute({
    command: "curl", args: values.args, argumentValues: values, cwd: "/", env, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}
const response = (body = "ok", status = 200) => ({ status, statusText: "", headers: [], body: toByteSource(body), async dispose() {} });

for (const [target, expected] of [
  ["https://example.test/a/../#fragment", "https://example.test/a/../a.txt"],
  ["https://example.test/a/../?#fragment", "https://example.test/a/../a.txt"],
  ["https://example.test/a/../?q=1#fragment", "https://example.test/a/../?q=1"],
] as const) test(`path-as-is retains dot segments for upload to ${target}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/a.txt", new TextEncoder().encode("upload"));
  const result = await run(["--path-as-is", "-T", "a.txt", target], async request => {
    assert.equal(request.url, expected);
    assert.equal(request.method, "PUT");
    let body = "";
    for await (const bytes of readBytes(request.body!)) body += new TextDecoder().decode(bytes);
    assert.equal(body, "upload");
    return response();
  }, {}, fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a.txt")), "upload");
});

test("empty URL queries preserve POST data and path-as-is through the published engine", async () => {
  const requests: { url: string; method: string; body: string }[] = [];
  let disposals = 0;
  const result = await run(["-q", "-s", "--path-as-is", "--url-query", "", "-d", "x=1", "https://example.test/a/../path?#part"], async request => {
    let body = "";
    for await (const bytes of readBytes(request.body!)) body += new TextDecoder().decode(bytes);
    requests.push({ url: request.url, method: request.method, body });
    return { ...response(), async dispose() { disposals++; } };
  });
  assert.deepEqual(result, { exitCode: 0, stdout: "ok", stderr: "" });
  assert.equal(disposals, 1);
  assert.deepEqual(requests, [{ url: "https://example.test/a/../path", method: "POST", body: "x=1" }]);
});

test("--next resets request options and keeps global fail-early", async () => {
  const requests: string[] = [];
  const transport: HttpTransport = async request => { requests.push(request.method); return response(request.method, requests.length === 1 ? 404 : 200); };
  const result = await run(["-d", "one", "https://example.test/1", "--next", "https://example.test/2"], transport);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "POSTGET");
  requests.length = 0;
  const failed = await run(["--fail-early", "-f", "https://example.test/1", "--next", "https://example.test/2"], transport);
  assert.equal(failed.exitCode, 22, failed.stderr);
  assert.deepEqual(requests, ["GET"]);
});

test("parallel starts overlapping transfers and respects parallel-max", async () => {
  let active = 0, peak = 0;
  let release: (() => void) | undefined;
  const first = new Promise<void>(resolve => { release = resolve; });
  const result = await run(["--parallel", "--parallel-max", "2", "https://example.test/[1-4]"], async () => {
    peak = Math.max(peak, ++active);
    if (active === 2) release!();
    await first;
    active--;
    return response();
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(peak, 2);
  assert.equal(result.stdout, "okokokok");
});

for (const status of [301, 302, 303]) test(`--post${status} retains POST body on redirect`, async () => {
  for (const preserve of [false, true]) {
    const requests: [string, string][] = [];
    const result = await run(["-L", "-d", "payload", ...(preserve ? [`--post${status}`] : []), "https://example.test/"], async request => {
      let body = "";
      if (request.body) for await (const bytes of readBytes(request.body)) body += new TextDecoder().decode(bytes);
      requests.push([request.method, body]);
      return requests.length === 1 ? { ...response("", status), headers: [["Location", "/target"]] } : response();
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(requests, [["POST", "payload"], preserve ? ["POST", "payload"] : ["GET", ""]]);
  }
});

test("automatic curlrc discovery stays in the virtual filesystem and -q disables it", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/.curlrc", new TextEncoder().encode("header = \"X-Config: yes\"\n"));
  for (const disabled of [false, true]) {
    const result = await run([...(disabled ? ["-q"] : []), "https://example.test/"], async request => {
      assert.equal(request.headers.some(([name]) => name === "X-Config"), !disabled);
      return response();
    }, { HOME: "/" }, fs);
    assert.equal(result.exitCode, 0, result.stderr);
  }
});

test("rate spaces transfer starts and limit-rate throttles response bytes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const starts: number[] = [];
  const pending = run(["--rate", "2/s", "--limit-rate", "10", "https://example.test/1", "https://example.test/2"], async () => {
    starts.push(now); return response("x");
  });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(starts, [0]);
  now = 100; t.mock.timers.tick(100);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(starts, [0]);
  now = 500; t.mock.timers.tick(400);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(starts, [0, 500]);
  now = 600; t.mock.timers.tick(100);
  const result = await pending;
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "xx");
});

test("speed-limit cancels a stalled response and disposes it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0, disposed = false;
  t.mock.method(performance, "now", () => now);
  const pending = run(["--speed-limit", "2", "--speed-time", "1", "https://example.test/"], async request => ({
    ...response(),
    body: { async *[Symbol.asyncIterator]() {
      await new Promise<void>((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true }));
      yield new Uint8Array();
    } },
    async dispose() { disposed = true; },
  }));
  await new Promise<void>(resolve => setImmediate(resolve));
  now = 1000; t.mock.timers.tick(1000);
  const result = await pending;
  assert.equal(result.exitCode, 28, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(disposed, true);
});

test("parallel fail-early cancels active transfers and never starts queued URLs", async () => {
  const urls: string[] = [];
  let aborted = false;
  const result = await run(["--parallel", "--parallel-max", "2", "--fail-early", "-f", "https://example.test/[1-3]"], async request => {
    urls.push(request.url);
    if (request.url.endsWith("1")) return response("", 404);
    return new Promise((_, reject) => request.signal.addEventListener("abort", () => { aborted = true; reject(request.signal.reason); }, { once: true }));
  });
  assert.equal(result.exitCode, 22, result.stderr);
  assert.equal(aborted, true);
  assert.deepEqual(urls, ["https://example.test/1", "https://example.test/2"]);
});
