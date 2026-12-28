import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import type { CurlArguments } from "./args.js";
import { createTransferCommand } from "./transfer.js";

// Recorded curl 8.10.1: -q -sS -C - -o out -w '%{http_code}|%{size_download}\n'
// with out=ABCDEF and an HTTP 200 Content-Length: 6 response succeeds with
// stdout "200|0\n", no stderr and unchanged output, even when Range is ignored.
for (const scenario of [
  { name: "automatic offset", args: {} },
  { name: "explicit offset", args: { continueAt: 6 } },
  { name: "fail", args: { fail: true } },
  { name: "fail-with-body", args: { failWithBody: true } },
  { name: "incomplete file", file: "ABC", code: 33, args: {} },
  { name: "longer representation", length: "7", code: 33, args: {} },
  { name: "shorter representation", length: "5", code: 33, args: {} },
  { name: "unknown length", length: "", code: 33, args: {} },
  { name: "invalid length", length: "6x", code: 33, args: {} },
  { name: "HEAD", code: 33, args: { head: true } },
  { name: "custom method", code: 33, args: { method: "POST" } },
  { name: "HTTP error", status: 404, code: 33, args: {} },
  { name: "partial append", file: "ABC", status: 206, length: "3", body: "DEF", downloaded: 3, args: {} },
  { name: "zero offset", downloaded: 6, args: { continueAt: 0 } },
] satisfies { name: string; file?: string; length?: string; status?: number; body?: string; code?: number; downloaded?: number; args: Partial<CurlArguments> }[]) {
  test(`curl resume: ${scenario.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const file = scenario.file ?? "ABCDEF";
    await writeFuseFile(fs, "/out", new TextEncoder().encode(file));
    let requests = 0, disposed = 0, reads = 0;
    let stdout = "", stderr = "";
    const status = scenario.status ?? 200;
    const command = createTransferCommand({ authorize: () => true, transport: async request => {
      requests++;
      assert.equal(request.headers.find(([name]) => name === "Range")?.[1],
        scenario.args.continueAt === 0 ? undefined : `bytes=${file.length}-`);
      return { status, statusText: "", headers: [
        ...((scenario.length ?? "6") ? [["Content-Length", scenario.length ?? "6"] as [string, string]] : []),
        ...(status === 206 ? [["Content-Range", "bytes 3-5/6"] as [string, string]] : []),
      ], body: { async *[Symbol.asyncIterator]() { reads++; yield new TextEncoder().encode(scenario.body ?? "ABCDEF"); } },
      async dispose() { disposed++; } };
    } }, { name: "curl", help: "", version: "", status: code => code, parse: (_context, limits) => ({
      urls: ["https://example.test/data"], data: [], headers: [], include: false, head: false, get: false,
      location: false, remoteName: false, fail: false, failWithBody: false, silent: true, showError: true,
      verbose: false, globoff: true, help: false, version: false, retries: 0, retryDelayMs: 0,
      maxTimeMs: limits.maxTimeMs, maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes,
      outputs: [{ output: "out", remoteName: false }], continueAt: "auto", writeOut: "%{http_code}|%{size_download}|%{exitcode}%{onerror}|error\n",
      ...scenario.args,
    }) });
    const result = await command.execute({ command: "curl", args: [], cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, scenario.code ?? 0, stderr);
    assert.equal(stdout, `${status}|${scenario.downloaded ?? 0}|${scenario.code ?? 0}${scenario.code ? "|error\n" : ""}`);
    assert.equal(stderr, scenario.code ? "curl: (33) Server does not support resuming this transfer\n" : "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), scenario.code ? file : "ABCDEF");
    assert.equal(requests, 1);
    assert.equal(disposed, 1);
    assert.equal(reads, scenario.downloaded ? 1 : 0, "completed downloads must dispose without reading the body");
  });
}
