import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import type { CurlArguments } from "./args.js";
import { createTransferCommand } from "./transfer.js";

// Recorded curl 8.10.1 loopback request targets, methods and bodies.
const cases: [string, string, Partial<CurlArguments>, string, string][] = [
  ["/path?", "/path", {}, "GET", ""],
  ["/path", "/path", {}, "GET", ""],
  ["/?", "/", {}, "GET", ""],
  ["?", "/", {}, "GET", ""],
  ["/path?#part", "/path", {}, "GET", ""],
  ["/path?name=", "/path?name=", {}, "GET", ""],
  ["/path?name=x", "/path?name=x", {}, "GET", ""],
  ["/path?", "/path", { data: [{ kind: "data", value: "x=1" }] }, "POST", "x=1"],
  ["/path", "/path", { query: [{ kind: "urlencode", value: "" }] }, "GET", ""],
  ["/path?", "/path", { pathAsIs: true }, "GET", ""],
];

// Also protect upload filename completion and literal path/query spelling.
cases.push(
  ["/upload/?", "/upload/a.txt", { upload: "a.txt" }, "PUT", "alpha\n"],
  ["/a/../?", "/a/../a.txt", { upload: "a.txt", pathAsIs: true }, "PUT", "alpha\n"],
  ["/a/../path?", "/a/../path", { pathAsIs: true }, "GET", ""],
  ["/%2e%2e//path?#part", "/%2e%2e//path", {}, "GET", ""],
  ["/path??", "/path??", {}, "GET", ""],
  ["/path?name=%2f?#part", "/path?name=%2f?", {}, "GET", ""],
);

for (const [input, target, options, method, body] of cases) {
  test(`URL query target: ${method} ${input} ${JSON.stringify(options)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/a.txt", new TextEncoder().encode("alpha\n"));
    const files = await readFuseDirectory(fs, "/");
    const requests: { url: string; method: string; body: string }[] = [];
    const authorized: string[] = [];
    let stdout = "", stderr = "", disposals = 0;
    const command = createTransferCommand({
      authorize: request => { authorized.push(request.url); return true; },
      transport: async request => {
        requests.push({ url: request.url, method: request.method, body: request.body
          ? new TextDecoder().decode(await collectBytes(request.body, { maxBytes: 4096 })) : "" });
        return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok\n"), async dispose() { disposals++; } };
      },
    }, { name: "curl", help: "", version: "", status: code => code, parse: () => ({
      urls: [`http://fixture.test${input}`], data: [], headers: [], include: false, head: false, get: false,
      location: false, remoteName: false, fail: false, failWithBody: false, silent: true, showError: false,
      verbose: false, globoff: true, help: false, version: false, retries: 0, retryDelayMs: 0,
      maxTimeMs: Infinity, maxRedirects: Infinity, maxFileSize: Infinity, ...options,
    }) });
    const result = await command.execute({ command: "curl", args: [], cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(stdout, "ok\n");
    assert.equal(disposals, 1);
    assert.deepEqual(await readFuseDirectory(fs, "/"), files);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a.txt")), "alpha\n");
    assert.deepEqual(requests, [{ url: `http://fixture.test${target}`, method, body }]);
    assert.deepEqual(authorized, [`http://fixture.test${target}`]);
  });
}
