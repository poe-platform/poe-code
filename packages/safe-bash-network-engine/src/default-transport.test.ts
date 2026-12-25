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
