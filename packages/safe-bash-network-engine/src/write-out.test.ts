import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import type { CurlArguments } from "./args.js";
import { createTransferCommand } from "./transfer.js";
import type { NetworkCommandsOptions } from "./types.js";

async function run(args: Partial<CurlArguments>, options: NetworkCommandsOptions = {}, fs: FuseFileSystem = createMemoryFuseFileSystem(), signal = new AbortController().signal, stdin = toByteSource("")) {
  let stdout = "", stderr = "", requests = 0, disposed = 0;
  const command = createTransferCommand({ authorize: () => true, transport: async () => {
    requests++;
    return { status: 200, statusText: "OK", httpVersion: "1.1", headers: [["X-Result", "yes"], ["Content-Length", "4"]],
      body: toByteSource("body"), async dispose() { disposed++; } };
  }, ...options }, {
    name: "curl", help: "", version: "", status: code => code,
    parse: (_context, limits) => ({
      urls: ["https://example.test/input"], data: [], headers: [], include: false, head: false, get: false,
      location: false, remoteName: false, fail: false, failWithBody: false, silent: false,
      showError: false, verbose: false, globoff: true, help: false, version: false,
      retries: 0, retryDelayMs: 0, maxTimeMs: Infinity, maxRedirects: limits.maxRedirects,
      maxFileSize: limits.maxDownloadBytes, ...args,
      outputs: [{ remoteName: args.remoteName ?? false, ...(args.output === undefined ? {} : { output: args.output }) }],
    }),
  });
  const result = await command.execute({
    command: "curl", args: [], cwd: "/", env: {}, fs, stdin,
    signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, requests, disposed, fs };
}

// Recorded curl 8.10.1: file2string removes physical CR, LF and NUL before
// interpreting file/stdin formats. Literal arguments retain those bytes.
for (const source of ["file", "stdin"] as const) {
  for (const chunkSize of [1, 3, 4096]) {
    for (const [name, template, stdout, stderr] of [
      ["trailing LF", "%{http_code}\n", "200", ""],
      ["split directive", "%{http_\r\n\0code}", "200", ""],
      ["mixed terminators", "a\rb\nc\0d\r\n", "abcd", ""],
      ["routing", "%{stderr}\n%{http_code}\r%{stdout}\0%{size_download}", "4", "200"],
      ["spaces and escapes", " \t%{http_code}\\n", " \t200\n", ""],
      ["plain Unicode", "café", "café", ""],
    ]) test(`write-out ${source} normalizes ${name} in ${chunkSize}-byte chunks`, async () => {
      const fs = createMemoryFuseFileSystem();
      const bytes = new TextEncoder().encode(template);
      await writeFuseFile(fs, "/format", bytes);
      const chunkedFs: FuseFileSystem = { ...fs,
        read(ino, fh, offset, size, options) {
          return fs.read(ino, fh, offset, Math.min(size, chunkSize), options);
        },
      };
      const stdin = { async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
      } };
      try {
        const result = await run({ output: "/body", writeOut: source === "file" ? "@/format" : "@-" },
          { limits: { maxBufferBytes: chunkSize === 4096 ? Infinity : 128 } }, chunkedFs, undefined, stdin);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stdout, stdout);
        assert.equal(result.stderr, stderr);
        assert.equal(result.requests, 1);
        assert.equal(result.disposed, 1);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/body")), "body");
        assert.deepEqual(await readFuseFile(fs, "/format"), bytes);
        assert.deepEqual(bytes, new TextEncoder().encode(template));
      } finally { await fs.destroy(); }
    });
  }
}

test("literal write-out retains physical CR, LF and NUL", async () => {
  const result = await run({ output: "/body", writeOut: " \t%{http_code}\r\n\0\\n" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, " \t200\r\n\0\n");
  assert.equal(result.stderr, "");
});

for (const source of ["file", "stdin"] as const) test(`write-out ${source} counts removed bytes against the input limit`, async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode("\r\n\0".repeat(64));
  await writeFuseFile(fs, "/format", bytes);
  try {
    const result = await run({ writeOut: source === "file" ? "@/format" : "@-" },
      { limits: { maxBufferBytes: 128 } }, fs, undefined, toByteSource(bytes));
    assert.equal(result.exitCode, 26);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "curl: (26) Failed reading write-out format\n");
    assert.equal(result.requests, 0);
    assert.deepEqual(await readFuseFile(fs, "/format"), bytes);
  } finally { await fs.destroy(); }
});

test("write-out stdin preserves cancellation while collecting removed bytes", async () => {
  const controller = new AbortController();
  const reason = new Error("caller canceled");
  let closed = false;
  const stdin = { async *[Symbol.asyncIterator]() {
    try {
      yield new Uint8Array([13, 10, 0]);
      controller.abort(reason);
      yield new Uint8Array([13, 10, 0]);
    } finally { closed = true; }
  } };
  await assert.rejects(run({ writeOut: "@-" }, {}, undefined, controller.signal, stdin), error => error === reason);
  assert.equal(closed, true);
});

// curl's documented write-out contract: routing changes only write-out output;
// %header is case-insensitive and missing headers are empty. Fetch-only values
// deliberately remain unavailable rather than claiming socket measurements.
test("write-out routes common values and response headers after the body", async () => {
  const result = await run({ writeOut: "|%{http_code}|%{time_connect}|%{remote_ip}|%{size_header}|%header{x-result}|%header{missing}%{stderr}err:%{size_download}%{stdout}|%%|\\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "body|200|||53|yes||%|\n");
  assert.equal(result.stderr, "err:4");
  assert.equal(result.requests, 1);
  assert.equal(result.disposed, 1);
});

test("JSON write-out retains numeric types and unavailable measurements", async () => {
  const result = await run({ output: "/body", writeOut: "%{json}" });
  assert.equal(result.exitCode, 0, result.stderr);
  const values = JSON.parse(result.stdout);
  assert.equal(values.http_code, 200);
  assert.equal(values.size_download, 4);
  assert.equal(values.size_header, 53);
  assert.equal(values.time_connect, null);
  assert.equal(values.remote_ip, null);
  assert.equal(values.filename_effective, "/body");
  assert.equal(values.url_effective, "https://example.test/input");
  assert.ok(values.time_total >= values.time_starttransfer);
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/body")), "body");
});

test("unknown write-out variables warn without cancelling the request", async () => {
  const result = await run({ writeOut: "%{not_real}|%{response_code}" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "body|200");
  assert.equal(result.stderr, "curl: unknown --write-out variable: 'not_real'\n");
  assert.equal(result.requests, 1);
});

test("onerror writes failure information and skips success tails", async () => {
  const success = await run({ writeOut: "%{onerror}failure:%{exitcode}" });
  assert.equal(success.stdout, "body");
  const failure = await run({ silent: true, writeOut: "%{onerror}%{stderr}%{exitcode}:%{errormsg}" }, { authorize: () => false });
  assert.equal(failure.exitCode, 7);
  assert.equal(failure.stdout, "");
  assert.equal(failure.stderr, "7:Network access denied by host policy");
  assert.equal(failure.requests, 0);
});

// Recorded curl 8.10.1: -sS -C - -o out -w FORMAT with out=ABCDEF
// and HTTP 416, Content-Range: bytes */6. The completed resume succeeds.
for (const [writeOut, stdout, stderr] of [
  ["%{http_code}|%{size_download}\\n", "416|0\n", ""],
  ["done\\n", "done\n", ""],
  ["%{stderr}done\\n", "", "done\n"],
  ["%header{content-range}\\n", "bytes */6\n", ""],
  ["%{onerror}unexpected\\n", "", ""],
] as const) test(`completed resume finalizes write-out ${writeOut}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/out", new TextEncoder().encode("ABCDEF"));
  let disposed = 0;
  const result = await run({ continueAt: "auto", output: "/out", writeOut }, { transport: async request => {
    assert.ok(request.headers.some(([name, value]) => name.toLowerCase() === "range" && value === "bytes=6-"));
    return { status: 416, statusText: "Range Not Satisfiable", headers: [["Content-Range", "bytes */6"]],
      body: { async *[Symbol.asyncIterator]() { assert.fail("completed resume must not read the response body"); yield new Uint8Array(); } },
      async dispose() { disposed++; } };
  } }, fs);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "ABCDEF");
  assert.equal(disposed, 1);
});

test("completed resume preserves caller cancellation during response cleanup", async () => {
  const controller = new AbortController();
  const reason = new Error("caller canceled");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/out", new TextEncoder().encode("ABCDEF"));
  await assert.rejects(run({ continueAt: "auto", output: "/out", writeOut: "done\\n" }, {
    transport: async () => ({ status: 416, statusText: "Range Not Satisfiable", headers: [["Content-Range", "bytes */6"]],
      body: toByteSource(""), async dispose() { controller.abort(reason); } }),
  }, fs, controller.signal), error => error === reason);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "ABCDEF");
});

test("write-out expansion shares one byte limit across stdout and stderr", async () => {
  const result = await run({ writeOut: "%{url_effective}%{stderr}%{url_effective}" }, { limits: { maxBufferBytes: 50 } });
  assert.equal(result.exitCode, 63);
  assert.equal(result.stdout, "body");
  assert.match(result.stderr, /Write-out exceeds host buffer limit/);
});

test("trace uses virtual files, redacts request headers, and retains body bytes", async () => {
  const result = await run({ trace: "/trace", headers: [["Authorization", "secret"]] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "body");
  const trace = new TextDecoder().decode(await readFuseFile(result.fs, "/trace"));
  assert.match(trace, /=> Send header/);
  assert.match(trace, /<= Recv header/);
  assert.match(trace, /<= Recv data, 4 bytes/);
  assert.match(trace, /62 6f 64 79/);
  assert.ok(!trace.includes("secret"));
});

test("ASCII trace can route to stderr with timestamps", async () => {
  const result = await run({ trace: "%", traceAscii: true, traceTime: true });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "body");
  assert.match(result.stderr, /\d\d:\d\d:\d\d\.\d{6} <= Recv data, 4 bytes/);
  assert.match(result.stderr, /0000: body/);
});

for (const silent of [false, true]) test(`progress bar respects silent=${silent}`, async () => {
  const result = await run({ progressBar: true, silent });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "body");
  if (silent) assert.equal(result.stderr, "");
  else assert.match(result.stderr, /100\.0%/);
});

test("unknown-length progress counts bytes without claiming a percentage", async () => {
  const result = await run({ progressMeter: true }, { transport: async () => ({ status: 200, statusText: "OK", headers: [], body: toByteSource("abc"), async dispose() {} }) });
  assert.equal(result.exitCode, 0);
  assert.match(result.stderr, /3 bytes received/);
  assert.ok(!result.stderr.includes("100"));
});

test("remote header names stay in the output directory and refuse overwrites", async () => {
  const fs = createMemoryFuseFileSystem();
  const options: NetworkCommandsOptions = { transport: async () => ({ status: 200, statusText: "OK",
    headers: [["Content-Disposition", 'attachment; filename="../../saved.txt"']],
    body: toByteSource("saved"), async dispose() {} }) };
  const args = { remoteName: true, remoteHeaderName: true, writeOut: "%{filename_effective}" };
  const first = await run(args, options, fs);
  assert.equal(first.exitCode, 0, first.stderr);
  assert.equal(first.stdout, "saved.txt");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/saved.txt")), "saved");
  await writeFuseFile(fs, "/saved.txt", new TextEncoder().encode("original"));
  const second = await run(args, options, fs);
  assert.equal(second.exitCode, 23);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/saved.txt")), "original");
});
