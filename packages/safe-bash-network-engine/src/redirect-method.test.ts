import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { createTransferCommand } from "./transfer.js";

// Recorded GNU Wget 1.21.4 behavior: --method=PATCH --body-data=payload
// becomes GET with no body after 303; 307/308 retain the method and body.
for (const [name, status, method, redirectedMethod, redirectedBody, denied] of [
  ["wget", 303, "PATCH", "GET", "", false],
  ["wget", 303, "POST", "GET", "", false],
  ["wget", 303, "HEAD", "HEAD", "", false],
  ["wget", 307, "PATCH", "PATCH", "payload", false],
  ["wget", 308, "PATCH", "PATCH", "payload", false],
  ["curl", 303, "PATCH", "PATCH", "", false],
  ["wget", 303, "PATCH", "GET", "", true],
] as const) test(`${name} ${method} redirect ${status} uses ${redirectedMethod} (denied=${denied})`, async () => {
  const initialUrl = "https://example.test/start";
  const targetUrl = "https://other.test/echo";
  const authorized: { url: string; method: string; redirectFrom: string | undefined }[] = [];
  const sent: { url: string; method: string; body: string }[] = [];
  let disposed = 0, stdout = "", stderr = "";
  const command = createTransferCommand({
    authorize: request => {
      authorized.push({ url: request.url, method: request.method, redirectFrom: request.redirectFrom });
      return !denied || request.url === initialUrl;
    },
    transport: async request => {
      const body = request.body ? new TextDecoder().decode(await collectBytes(request.body, { maxBytes: 1024 })) : "";
      sent.push({ url: request.url, method: request.method, body });
      const redirect = request.url === initialUrl;
      return {
        status: redirect ? status : 200, statusText: "OK",
        headers: redirect ? [["Location", targetUrl]] : [],
        body: toByteSource(method === "HEAD" ? "" : "done"),
        async dispose() { disposed++; },
      };
    },
  }, {
    name, help: "", version: "", status: code => code,
    parse: (_context, limits) => ({
      urls: [initialUrl], method, data: method === "HEAD" ? [] : [{ kind: "raw", value: "payload" }],
      headers: [], output: "-", include: false, head: false, get: false, location: true,
      remoteName: false, fail: false, failWithBody: false, silent: true, showError: true,
      verbose: false, globoff: true, help: false, version: false, retries: 0, retryDelayMs: 0,
      maxTimeMs: limits.maxTimeMs, maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes,
      ...(name === "wget" ? { download: { spider: false, resume: false, noClobber: false, contentDisposition: false } } : {}),
    }),
  });
  const result = await command.execute({
    command: name, args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, denied ? 7 : 0, stderr);
  assert.equal(stdout, denied || method === "HEAD" ? "" : "done");
  assert.deepEqual(authorized, [
    { url: initialUrl, method, redirectFrom: undefined },
    { url: targetUrl, method: redirectedMethod, redirectFrom: initialUrl },
  ]);
  assert.deepEqual(sent, [
    { url: initialUrl, method, body: method === "HEAD" ? "" : "payload" },
    ...denied ? [] : [{ url: targetUrl, method: redirectedMethod, body: redirectedBody }],
  ]);
  assert.equal(disposed, sent.length);
});
