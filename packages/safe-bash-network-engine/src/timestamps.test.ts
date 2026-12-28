import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { statFusePath, readFuseFile } from "safe-bash-contracts/filesystem";
import { toByteSource } from "safe-bash-contracts";
import { createTransferCommand } from "./transfer.js";
import type { CurlArguments } from "./args.js";

for (const mode of ["curl", "wget", "partial", "redirect", "empty"]) test(`server timestamps: ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const before = BigInt(Date.now()) * 1_000_000n;
  let disposed = 0;
  const args: CurlArguments = {
    urls: ["https://example.test/file"], data: [], headers: [], include: false, head: false, get: false,
    location: true, remoteName: false, output: "file", outputs: [{ output: "file", remoteName: false }], fail: true, failWithBody: false, silent: true, showError: false,
    verbose: false, globoff: false, help: false, version: false, retries: 0, retryDelayMs: 0,
    maxTimeMs: Infinity, maxRedirects: 10, maxFileSize: Infinity,
    ...(mode === "curl" ? {} : { download: { spider: false, resume: false, noClobber: false, contentDisposition: false } }),
  };
  const command = createTransferCommand({ authorize: () => true, transport: async request => ({
    status: mode === "redirect" && request.url.endsWith("/file") ? 302 : 200, statusText: "OK",
    headers: [
      ["Last-Modified", request.url.endsWith("/final") ? "not-a-date" : "Wed, 01 Jan 2020 00:00:00 GMT"],
      ["Content-Length", mode === "partial" ? "2" : mode === "empty" ? "0" : "1"],
      ["Location", "/final"],
    ],
    body: toByteSource(mode === "empty" ? "" : "A"), async dispose() { disposed++; },
  }) }, { name: "curl", help: "", version: "", status: code => code, parse: () => args });
  try {
    const result = await command.execute({ command: "curl", args: [], fs, cwd: "/", env: {}, stdin: toByteSource(""),
      signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write() {} },
    });
    assert.equal(result.exitCode, mode === "partial" ? 18 : 0);
    assert.equal(disposed, mode === "redirect" ? 2 : 1);
    if (mode === "partial") return; // Failed output is aborted; no timestamp may be applied.
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), mode === "empty" ? "" : "A");
    const actual = (await statFusePath(fs, "/file")).mtimeNs;
    if (mode === "wget" || mode === "empty") assert.equal(actual, 1577836800000000000n);
    else assert(actual !== undefined && actual >= before, "curl and responses without a valid final timestamp retain local time");
  } finally { await fs.destroy(); }
});
