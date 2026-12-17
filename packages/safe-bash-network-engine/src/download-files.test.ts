import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import type { CurlArguments } from "./args.js";
import { createTransferCommand } from "./transfer.js";
import type { NetworkCommandsOptions } from "./types.js";

// GNU Wget 1.x download contract: retain existing names, include URL queries,
// and truncate -O once before concatenating all responses in argument order.
const download = { spider: false, resume: false, noClobber: false, contentDisposition: false };
async function run(args: Partial<CurlArguments>, files: Record<string, string> = {}, options: NetworkCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, content] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(content));
  const requests: string[] = [];
  const command = createTransferCommand({ authorize: () => true, transport: async request => {
    requests.push(request.url);
    return { status: 200, statusText: "OK", headers: [], body: toByteSource(`body${requests.length}`), async dispose() {} };
  }, ...options }, {
    name: "wget", help: "", version: "", status: code => code,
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
