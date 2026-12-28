import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { createTransferCommand } from "../dist/transfer.js";
import { createFetchTransport } from "../dist/fetch-transport.js";
import type { CurlArguments } from "./args.js";
import type { NetworkCommandsOptions } from "./types.js";

const bun = "bun" in process.versions;

test("completed resume write-out matches recorded curl on default and Fetch transports", async () => {
  const ranges: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    ranges.push(request.headers.range);
    if (request.url === "/complete") response.writeHead(416, { "Content-Range": "bytes */6", "Content-Length": "0" }).end();
    else if (request.url === "/partial") response.writeHead(206, { "Content-Range": "bytes 3-5/6" }).end("DEF");
    else response.end("ABCDEF");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    // Recorded curl 8.10.1: -sS [-C -] -o out -w FORMAT URL.
    for (const transport of [undefined, createFetchTransport()]) {
      for (const [path, original, writeOut, stdout, stderr] of [
        ["/complete", "ABCDEF", "%{http_code}|%{size_download}\\n", "416|0\n", ""],
        ["/complete", "ABCDEF", "done\\n", "done\n", ""],
        ["/complete", "ABCDEF", "%{stderr}done\\n", "", "done\n"],
        ["/complete", "ABCDEF", "%header{content-range}\\n", "bytes */6\n", ""],
        ["/complete", "ABCDEF", "%{onerror}unexpected\\n", "", ""],
        ["/partial", "ABC", "%{http_code}|%{size_download}\\n", "206|3\n", ""],
        ["/ordinary", "", "%{http_code}|%{size_download}\\n", "200|6\n", ""],
      ] as const) {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/out", new TextEncoder().encode(original));
        let actualStdout = "", actualStderr = "";
        const args: CurlArguments = { urls: [origin + path], data: [], headers: [], include: false, head: false, get: false,
          location: false, remoteName: false, fail: false, failWithBody: false, silent: true, showError: true,
          verbose: false, globoff: true, help: false, version: false, retries: 0, retryDelayMs: 0,
          maxTimeMs: Infinity, maxRedirects: Infinity, maxFileSize: Infinity,
          ...(original ? { continueAt: "auto" as const } : {}), writeOut, outputs: [{ output: "/out", remoteName: false }] };
        const result = await createTransferCommand({ authorize: request => new URL(request.url).origin === origin,
          ...(transport ? { transport } : {}) }, {
          name: "curl", help: "", version: "", parse: () => args, status: code => code,
        }).execute({ command: "curl", args: [], cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { actualStdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { actualStderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, actualStderr);
        assert.equal(actualStdout, stdout, path + " " + writeOut);
        assert.equal(actualStderr, stderr, path + " " + writeOut);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "ABCDEF");
        assert.equal(ranges.pop(), original ? `bytes=${original.length}-` : undefined);
        assert.equal(ranges.length, 0);
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
});

test("default transport preserves GET bodies on Bun and Fetch capability checks elsewhere", async () => {
  const requests: { method: string; body: string; contentType: string | undefined }[] = [];
  const server = createServer((request, response) => {
    void (async () => {
    const body = Buffer.from(await collectBytes(request, { maxBytes: 1024 })).toString();
    requests.push({ method: request.method!, body, contentType: request.headers["content-type"] });
    if (request.url === "/redirect") response.writeHead(307, { Location: "/echo" });
    response.end("received");
    })().catch(() => response.destroy());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/body", new TextEncoder().encode("body"));
  const authorized: string[] = [];
  const run = async (path = "/echo", options: NetworkCommandsOptions = {}, signal = new AbortController().signal) => {
    const args: CurlArguments = { urls: [origin + path], method: "GET", data: [{ kind: "binary", value: "@/body" }],
      headers: [], include: false, head: false, get: false, location: true, remoteName: false, fail: false,
      failWithBody: false, silent: true, showError: true, verbose: false, globoff: false, help: false, version: false,
      retries: 0, retryDelayMs: 0, maxTimeMs: Infinity, maxRedirects: Infinity, maxFileSize: Infinity, outputs: [{ output: "/response", remoteName: false }] };
    let stderr = "";
    const result = await createTransferCommand({ authorize: request => {
      authorized.push(request.url);
      return new URL(request.url).origin === origin;
    }, ...options }, { name: "curl", help: "", version: "", parse: (_context, limits) => ({ ...args, maxFileSize: limits.maxDownloadBytes, maxTimeMs: limits.maxTimeMs, maxRedirects: limits.maxRedirects }), status: code => code }).execute({
      command: "curl", args: [], cwd: "/", env: {}, fs, stdin: toByteSource(""), signal,
      stdout: { async write() { assert.fail("response belongs in the VFS"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stderr };
  };
  try {
    const result = await run();
    if (!bun) {
      assert.equal(result.exitCode, 2);
      assert.ok(result.stderr.includes("Fetch transport cannot send GET/HEAD request bodies"));
      assert.deepEqual(requests, []);
      return;
    }
    assert.equal(result.exitCode, 0, result.stderr);
    // Recorded curl 8.5.0: curl -sS -X GET --data-binary body URL/echo.
    const recorded = { method: "GET", body: "body", contentType: "application/x-www-form-urlencoded" };
    assert.deepEqual(requests, [recorded]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/response")), "received");
    assert.deepEqual(authorized, [origin + "/echo"]);

    requests.length = 0;
    authorized.length = 0;
    assert.equal((await run("/redirect")).exitCode, 0);
    assert.deepEqual(requests, [recorded, recorded]);
    assert.deepEqual(authorized, [origin + "/redirect", origin + "/echo"]);

    requests.length = 0;
    assert.equal((await run("/redirect", { authorize: request => request.url === origin + "/redirect" })).exitCode, 7);
    assert.deepEqual(requests, [recorded]);
    requests.length = 0;
    assert.equal((await run("/echo", { authorize: () => false })).exitCode, 7);
    assert.deepEqual(requests, []);
    assert.equal((await run("/echo", { limits: { maxUploadBytes: 3 } })).exitCode, 63);
    assert.deepEqual(requests, []);
    assert.equal((await run("/echo", { limits: { maxDownloadBytes: 3 } })).exitCode, 63);

    requests.length = 0;
    const portable = await run("/echo", { transport: createFetchTransport() });
    assert.equal(portable.exitCode, 2);
    assert.ok(portable.stderr.includes("Fetch transport cannot send GET/HEAD request bodies"));
    assert.deepEqual(requests, []);
    const reason = new Error("caller canceled");
    await assert.rejects(run("/echo", {}, AbortSignal.abort(reason)), error => error === reason);
    assert.deepEqual(requests, []);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
});
