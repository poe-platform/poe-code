import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import type { NetworkCommandsOptions } from "safe-bash-network-engine/types";
import { createWgetCommand } from "./index.js";

async function run(status: number, args: string[], options: NetworkCommandsOptions = {}) {
  const authorized: string[] = [];
  const requests: { method: string; body: number[]; contentType: string | undefined }[] = [];
  let disposed = 0, stdout = "", stderr = "";
  const command = createWgetCommand({
    ...options,
    authorize: request => {
      authorized.push(request.url);
      return options.authorize?.(request) ?? true;
    },
    transport: async request => {
      requests.push({
        method: request.method,
        body: request.body ? [...await collectBytes(request.body, { maxBytes: 1024 })] : [],
        contentType: request.headers.find(([name]) => name.toLowerCase() === "content-type")?.[1],
      });
      const redirect = requests.length === 1;
      return {
        status: redirect ? status : 200, statusText: "",
        headers: redirect ? [["Location", "/echo"] as [string, string]] : [],
        body: toByteSource(redirect ? "" : "done"), async dispose() { disposed++; },
      };
    },
  });
  const result = await command.execute({
    command: "wget", args: ["--tries=1", ...args, "-O", "-", "https://example.test/start"],
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, authorized, requests, disposed, stdout, stderr };
}

// Recorded GNU Wget 1.21.4: --method=PATCH --body-data=payload keeps
// PATCH, payload and application/x-www-form-urlencoded through 301/302/307/308.
// Ordinary --post-data becomes GET without a body or content type on 301/302/303.
for (const scenario of [
  { status: 301, patch: true }, { status: 302, patch: true },
  { status: 307, patch: true }, { status: 308, patch: true },
  { status: 301, patch: false }, { status: 302, patch: false }, { status: 303, patch: false },
]) test(`wget ${scenario.patch ? "PATCH" : "POST"} body through ${scenario.status}`, async () => {
  const result = await run(scenario.status, scenario.patch
    ? ["--method=PATCH", "--body-data=payload"] : ["--post-data=payload"]);
  const original = {
    method: scenario.patch ? "PATCH" : "POST",
    body: [...new TextEncoder().encode("payload")], contentType: "application/x-www-form-urlencoded",
  };
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "done");
  assert.deepEqual(result.requests, [original, scenario.patch ? original : { method: "GET", body: [], contentType: undefined }]);
  assert.deepEqual(result.authorized, ["https://example.test/start", "https://example.test/echo"]);
  assert.equal(result.disposed, 2);
});

test("wget PATCH redirects still require authorization and obey host quotas", async () => {
  const args = ["--method=PATCH", "--body-data=payload"];
  const denied = await run(301, args, { authorize: request => request.redirectFrom === undefined });
  assert.equal(denied.exitCode, 4, denied.stderr);
  assert.deepEqual(denied.authorized, ["https://example.test/start", "https://example.test/echo"]);
  assert.equal(denied.requests.length, 1);
  assert.equal(denied.disposed, 1);
  const capped = await run(302, args, { limits: { maxRedirects: 0 } });
  assert.equal(capped.exitCode, 8, capped.stderr);
  assert.equal(capped.requests.length, 1);
  assert.equal(capped.disposed, 1);
  const upload = await run(301, args, { limits: { maxUploadBytes: 6 } });
  assert.notEqual(upload.exitCode, 0);
  assert.equal(upload.requests.length, 0);
  assert.equal(upload.stdout, "");
});
