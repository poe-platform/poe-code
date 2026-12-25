import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import type { CurlArguments } from "./args.js";
import { createTransferCommand } from "./transfer.js";
import type { NetworkCommandsOptions } from "./types.js";

// GNU Wget 1.x download contract: retain existing names, include URL queries,
// and truncate -O once before concatenating all responses in argument order.
const download = { spider: false, resume: false, noClobber: false, contentDisposition: false };
async function run(args: Partial<CurlArguments>, files: Record<string, string> = {}, options: NetworkCommandsOptions = {}, cookieState = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, content] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(content));
  const requests: string[] = [];
  const command = createTransferCommand({ authorize: () => true, transport: async request => {
    requests.push(request.url);
    return { status: 200, statusText: "OK", headers: [], body: toByteSource(`body${requests.length}`), async dispose() {} };
  }, ...options }, {
    cookieState, name: "wget", help: "", version: "", status: code => code,
    parse: (_context, limits) => ({
      urls: ["https://example.test/file"], data: [], headers: [], include: false, head: false, get: false,
      location: true, remoteName: true, fail: true, failWithBody: false, silent: false, showError: false,
      verbose: false, globoff: true, help: false, version: false, retries: 0, retryDelayMs: 0,
      maxTimeMs: limits.maxTimeMs, maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes,
      directoryIndex: "index.html", download, ...args,
    }),
  });
  let stdout = "", stderr = "";
  const result = await command.execute({ command: "wget", args: [], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, fs, requests };
}

test("ordinary downloads preserve the basename and numbered copies", async () => {
  const result = await run({ urls: ["https://example.test/file", "https://example.test/file"] }, { "/file": "local", "/file.1": "older" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  for (const [name, value] of Object.entries({ file: "local", "file.1": "older", "file.2": "body1", "file.3": "body2" })) {
    assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, `/${name}`)), value);
  }
});

for (const [url, filename] of [
  ["https://example.test/file?x=1#fragment", "file?x=1"],
  ["https://example.test/dir/?x=1", "index.html?x=1"],
  ["https://example.test/file?path=../../other", "file?path=..%2F..%2Fother"],
]) test(`remote filename retains query safely: ${filename}`, async () => {
  const result = await run({ urls: [url!], outputDirectory: "downloads" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, `/downloads/${filename}`)), "body1");
});

test("explicit output truncates once and concatenates multiple responses", async () => {
  const result = await run({ remoteName: false, output: "combined", urls: ["https://example.test/one", "https://example.test/two"] }, { "/combined": "old content" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/combined")), "body1body2");
});

test("explicit output is truncated even when every request fails", async () => {
  const result = await run({ remoteName: false, output: "combined" }, { "/combined": "old content" }, { transport: async () => ({
    status: 404, statusText: "Not Found", headers: [], body: toByteSource("missing"), async dispose() {},
  }) });
  assert.equal(result.exitCode, 22);
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/combined")), "");
});

test("stdout output already concatenates responses", async () => {
  const result = await run({ remoteName: false, output: "-", urls: ["https://example.test/one", "https://example.test/two"] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "body1body2");
});

test("no-clobber skips existing files before transport", async () => {
  const result = await run({ download: { ...download, noClobber: true } }, { "/file": "local" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, []);
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/file")), "local");
});

test("resume appends a matching partial response to the original file", async () => {
  const result = await run({ download: { ...download, resume: true } }, { "/file": "part" }, { transport: async request => {
    assert.ok(request.headers.some(([name, value]) => name === "Range" && value === "bytes=4-"));
    return { status: 206, statusText: "Partial Content", headers: [["Content-Range", "bytes 4-7/8"]], body: toByteSource("rest"), async dispose() {} };
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/file")), "partrest");
});

// Recorded GNU Wget 1.21.4: --tries=1 -O - rejects bytes 1-3/8
// with status 4 and empty stdout, even with --header='Range: bytes=1-3'.
// A response beginning at zero succeeds, including Range: bytes=0-3.
// The transfer engine's status 56 maps to Wget's network failure status 4.
for (const scenario of [
  { name: "unsolicited nonzero offset", range: "bytes 1-3/8", body: "lph", code: 56 },
  { name: "explicit nonzero range", request: "bytes=1-3", range: "bytes 1-3/8", body: "lph", code: 56 },
  { name: "explicit zero range", request: "bytes=0-3", range: "bytes 0-3/8", body: "alph", code: 0 },
  { name: "unsolicited zero offset", range: "bytes 0-3/8", body: "alph", code: 0 },
]) test(`download partial response: ${scenario.name}`, async () => {
  let disposed = false, read = false;
  const result = await run({ remoteName: false, output: "-", download: { ...download, verbose: true },
    headers: scenario.request ? [["Range", scenario.request]] : [],
  }, {}, { transport: async request => {
    assert.equal(request.headers.find(([name]) => name === "Range")?.[1], scenario.request);
    return { status: 206, statusText: "Partial Content", headers: [["Content-Range", scenario.range], ["Content-Length", String(scenario.body.length)]],
      body: { async *[Symbol.asyncIterator]() { read = true; yield new TextEncoder().encode(scenario.body); } },
      async dispose() { disposed = true; },
    };
  } });
  assert.equal(result.exitCode, scenario.code, result.stderr);
  assert.equal(result.stdout, scenario.code ? "" : scenario.body);
  assert.equal(read, scenario.code === 0, "reject the offset before consuming the body");
  assert.equal(disposed, true);
  assert.equal(result.stderr.includes("saved"), scenario.code === 0);
});

test("content-disposition names also preserve existing downloads", async () => {
  const result = await run({ download: { ...download, contentDisposition: true } }, { "/report": "local" }, { transport: async () => ({
    status: 200, statusText: "OK", headers: [["Content-Disposition", 'attachment; filename="report"']], body: toByteSource("new"), async dispose() {},
  }) });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/report")), "local");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/report.1")), "new");
});

test("numbered downloads still enforce the host byte limit", async () => {
  const result = await run({}, { "/file": "local" }, { limits: { maxDownloadBytes: 3 } });
  assert.equal(result.exitCode, 63);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/file")), "local");
});

for (const existing of [false, true]) test(`explicit no-clobber output ${existing ? "preserves an existing file" : "concatenates into a new file"}`, async () => {
  const result = await run({ remoteName: false, output: "combined", download: { ...download, noClobber: true },
    urls: ["https://example.test/one", "https://example.test/two"] }, existing ? { "/combined": "local" } : {});
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/combined")), existing ? "local" : "body1body2");
  assert.equal(result.requests.length, existing ? 0 : 2);
});

// Recorded with GNU Wget 1.21.4 --spider --tries=2 --waitretry=0:
// HEAD 500/501 then GET 200 succeeds; HEAD 200 needs no GET; HEAD 404/405
// fails without GET. --tries=1 prevents fallback. Bodies are never saved.
for (const scenario of [
  { name: "500 falls back to GET", head: 500, methods: ["HEAD", "GET"], code: 0 },
  { name: "501 falls back to GET", head: 501, methods: ["HEAD", "GET"], code: 0 },
  { name: "successful HEAD needs no fallback", head: 200, methods: ["HEAD"], code: 0 },
  { name: "missing URL remains missing", head: 404, methods: ["HEAD"], code: 22 },
  { name: "405 remains an HTTP error", head: 405, methods: ["HEAD"], code: 22 },
  { name: "failed GET remains an HTTP error", head: 501, get: 404, methods: ["HEAD", "GET"], code: 22 },
  { name: "fallback consumes a retry", head: 501, retries: 0, methods: ["HEAD"], code: 22 },
  { name: "fallback requires GET authorization", head: 501, denyGet: true, methods: ["HEAD"], code: 7 },
  { name: "fallback redirects still require authorization", head: 501, redirect: true, methods: ["HEAD", "GET"], code: 7 },
]) test(`spider ${scenario.name}`, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const methods: string[] = [];
  const authorized: string[] = [];
  let disposed = 0, settled = false;
  const pending = run({ download: { ...download, spider: true }, retries: scenario.retries ?? 1 }, {}, {
    authorize: request => {
      authorized.push(`${request.attempt} ${request.method} ${request.url}`);
      return !(scenario.denyGet && request.method === "GET") && request.url === "https://example.test/file";
    },
    transport: async request => {
      assert.equal(disposed, methods.length, "dispose each response before the next request");
      methods.push(request.method);
      assert.equal(request.responseBodyMode, "omit");
      return {
        status: request.method === "HEAD" ? scenario.head : scenario.redirect ? 302 : scenario.get ?? 200,
        statusText: "", headers: scenario.redirect && request.method === "GET" ? [["Location", "https://other.test/file"]] : [],
        body: { async *[Symbol.asyncIterator]() { yield assert.fail("spider must not read response bodies"); } },
        async dispose() { disposed++; },
      };
    },
  }).finally(() => { settled = true; });
  for (let turn = 0; turn < 100 && !settled; turn++) {
    await setImmediate();
    t.mock.timers.tick(1000);
  }
  assert.equal(settled, true, "spider must finish within bounded simulated time");
  const result = await pending;
  assert.equal(result.exitCode, scenario.code, result.stderr);
  assert.deepEqual(methods, scenario.methods);
  assert.equal(disposed, methods.length);
  assert.deepEqual(authorized, [
    "0 HEAD https://example.test/file",
    ...(scenario.methods.length > 1 || scenario.denyGet ? ["1 GET https://example.test/file"] : []),
    ...(scenario.redirect ? ["1 GET https://other.test/file"] : []),
  ]);
  assert.equal(result.stdout, "");
  assert.deepEqual(await readFuseDirectory(result.fs, "/"), []);
  if (scenario.code === 0) assert.equal(result.stderr, "");
  else assert.ok(result.stderr.includes(scenario.code === 7 ? "Network access denied by host policy" : "HTTP response status"), result.stderr);
});

test("mirror outputs preserve cached files on 304 and replace on 200", async () => {
  const args = { remoteName: false, output: "cached", download: { ...download, overwrite: true } };
  const cached = await run(args, { "/cached": "cached page" }, { transport: async () => ({ status: 304, statusText: "Not Modified", headers: [], body: toByteSource(""), async dispose() {} }) });
  assert.equal(cached.exitCode, 0, cached.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(cached.fs, "/cached")), "cached page");
  const refreshed = await run(args, { "/cached": "old page" });
  assert.equal(refreshed.exitCode, 0, refreshed.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(refreshed.fs, "/cached")), "body1");
});


test("transfer sessions carry scoped cookies across discovered URLs", async () => {
  const state = {};
  const first = await run({ cookies: [] }, {}, { transport: async () => ({ status: 200, statusText: "OK", headers: [["Set-Cookie", "session=yes; Path=/"]], body: toByteSource("page"), async dispose() {} }) }, state);
  assert.equal(first.exitCode, 0, first.stderr);
  const second = await run({ cookies: [] }, {}, { transport: async request => {
    assert.ok(request.headers.some(([name, value]) => name === "Cookie" && value === "session=yes"));
    return { status: 200, statusText: "OK", headers: [], body: toByteSource("next"), async dispose() {} };
  } }, state);
  assert.equal(second.exitCode, 0, second.stderr);
});

// Wget reports progress on stderr; curl-style transfers remain quiet by default.
for (const verbose of [true, false]) test(`download reporting with verbose=${verbose}`, async () => {
  const result = await run({ download: { ...download, verbose, serverResponse: true } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("  HTTP 200 OK\n"), result.stderr);
  assert.ok(result.stderr.includes(verbose ? "100% 5 bytes" : 'URL:https://example.test/file [5] -> "file"'), result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/file")), "body1");
});

test("quiet downloads suppress progress and response headers", async () => {
  const result = await run({ silent: true, download: { ...download, verbose: true, serverResponse: true } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
});

for (const append of [true, false]) test(`download log append=${append}`, async () => {
  const result = await run({ logFile: "/log", appendLog: append, download: { ...download, verbose: false } }, { "/log": "old\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/log")), `${append ? "old\n" : ""}URL:https://example.test/file [5] -> "file"\n`);
});

test("HTTP failures go to the log without success progress", async () => {
  const result = await run({ logFile: "/log", download: { ...download, verbose: true } }, {}, { transport: async () => ({
    status: 404, statusText: "Not Found", headers: [], body: toByteSource("missing"), async dispose() {},
  }) });
  assert.equal(result.exitCode, 22);
  assert.equal(result.stderr, "");
  const log = new TextDecoder().decode(await readFuseFile(result.fs, "/log"));
  assert.ok(log.includes("HTTP response status 404"), log);
  assert.ok(!log.includes("100%"), log);
});
