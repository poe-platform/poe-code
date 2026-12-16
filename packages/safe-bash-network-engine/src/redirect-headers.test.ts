import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createTransferCommand } from "./transfer.js";
import type { HttpHeaders } from "./types.js";

// curl --header documents forwarding custom headers with --location, except
// Authorization and Cookie when the redirect leaves the credential scope.
for (const denied of [false, true]) test(`redirects retain ordinary headers and scope credentials (denied=${denied})`, async () => {
  const urls = [
    "https://example.test/start", "https://example.test/next",
    "https://other.test/target", "https://example.test/return",
  ];
  const authorized: { url: string; headers: HttpHeaders }[] = [];
  const sent: { url: string; headers: HttpHeaders }[] = [];
  let disposed = 0, stdout = "", stderr = "";
  const command = createTransferCommand({
    authorize: request => {
      assert.ok(request.headers);
      authorized.push({ url: request.url, headers: request.headers });
      return !denied || request.url !== urls[2];
    },
    transport: async request => {
      sent.push({ url: request.url, headers: request.headers });
      const location = urls[sent.length];
      return {
        status: location ? 302 : 200, statusText: "OK",
        headers: location ? [["Location", location] as [string, string]] : [],
        body: toByteSource(location ? "redirect body" : "done"),
        async dispose() { disposed++; },
      };
    },
  }, {
    name: "curl", help: "", version: "", status: code => code,
    parse: (_context, limits) => ({
      urls: [urls[0]!], data: [],
      headers: [["X-Trace", "first"], ["X-Trace", "second"], ["Accept", "application/custom"],
        ["User-Agent", null], ["X-Empty", ""], ["aUtHoRiZaTiOn", "Bearer secret"], ["cOoKiE", "session=secret"]],
      user: "user:password", cookies: ["fallback=secret"],
      include: false, head: false, get: false, location: true, remoteName: false,
      fail: false, failWithBody: false, silent: false, showError: false, verbose: false,
      globoff: true, help: false, version: false, retries: 0, retryDelayMs: 0,
      maxTimeMs: limits.maxTimeMs, maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes,
    }),
  });
  const result = await command.execute({
    command: "curl", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, denied ? 7 : 0, stderr);
  assert.equal(stdout, denied ? "" : "done");
  if (denied) assert.match(stderr, /Network access denied by host policy/);
  else assert.equal(stderr, "");
  assert.deepEqual(authorized.map(request => request.url), denied ? urls.slice(0, 3) : urls);
  assert.deepEqual(sent, denied ? authorized.slice(0, 2) : authorized);
  assert.equal(disposed, sent.length);
  for (const [hop, request] of authorized.entries()) {
    assert.deepEqual(request.headers, [
      ["Accept-Encoding", "identity"], ["X-Trace", "first"], ["X-Trace", "second"],
      ["Accept", "application/custom"], ["X-Empty", ""],
      ...(hop < 2 ? [["aUtHoRiZaTiOn", "Bearer secret"], ["cOoKiE", "session=secret"]] : []),
    ], request.url);
  }
});
