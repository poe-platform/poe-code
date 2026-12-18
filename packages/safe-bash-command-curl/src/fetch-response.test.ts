import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createFetchTransport } from "safe-bash-network-engine/fetch-transport";
import { createCurlCommand } from "./index.js";

async function run(command: CommandDefinition, args: string[], fs = createMemoryFuseFileSystem()) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: "curl", args: values.args, argumentValues: values, cwd: "/", env: {}, fs, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

test("curl's Fetch entry point reports unknown protocol and encoded download size", async () => {
  const command = createCurlCommand({ authorize: () => true, transport: createFetchTransport({ fetch: async input => {
    assert.equal((input as Request).headers.get("accept-encoding"), "gzip, deflate");
    return new Response("hello\n", { statusText: "OK", headers: { "content-encoding": "gzip", "content-length": "26" } });
  } }) });
  const result = await run(command, ["--compressed", "-i", "-w", "version=%{http_version};size=%{size_download}", "https://example.test/"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.startsWith("HTTP 200 OK\r\n"));
  assert.ok(result.stdout.endsWith("hello\nversion=;size=26"));
  assert.equal(result.stderr, "");
});

test("curl forwards write-out routing and remote-header output to its pinned engine", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createCurlCommand({ authorize: () => true, transport: createFetchTransport({ fetch: async () => new Response("hello\n", {
    headers: { "content-disposition": 'attachment; filename="result.txt"', "x-result": "ready" },
  }) }) });
  const result = await run(command, ["-OJ", "--output-dir", "/downloads", "--create-dirs", "--trace-ascii", "/trace", "-w", "%{stderr}%header{x-result}%{stdout}%{json}", "https://example.test/download"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "ready");
  const values = JSON.parse(result.stdout);
  assert.equal(values.http_code, 200);
  assert.equal(values.filename_effective, "/downloads/result.txt");
  assert.equal(values.time_connect, null);
  assert.equal(values.remote_ip, null);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/downloads/result.txt")), "hello\n");
  assert.match(new TextDecoder().decode(await readFuseFile(fs, "/trace")), /<= Recv data, 6 bytes/);
});

test("curl rejects unavailable raw bytes without truncating an output file", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/response", new TextEncoder().encode("original"));
  const command = createCurlCommand({ authorize: () => true, transport: createFetchTransport({ fetch: async () => new Response("hello\n", {
    headers: { "content-encoding": "gzip", "content-length": "26" },
  }) }) });
  const result = await run(command, ["--raw", "-o", "/response", "https://example.test/"], fs);
  assert.equal(result.exitCode, 61, result.stderr);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /cannot preserve encoded response bytes/);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/response")), "original");
});

for (const maxDownloadBytes of [2, 1]) test(`curl max-filesize suffix respects a ${maxDownloadBytes}-byte host cap`, async () => {
  let requests = 0;
  const command = createCurlCommand({ authorize: () => true, limits: { maxDownloadBytes },
    transport: createFetchTransport({ fetch: async () => {
      requests++;
      return new Response("ok", { headers: { "content-length": "2" } });
    } }),
  });
  const result = await run(command, ["--max-filesize", "1K", "https://example.test/a"]);
  assert.equal(result.exitCode, maxDownloadBytes === 2 ? 0 : 63, result.stderr);
  assert.equal(result.stdout, maxDownloadBytes === 2 ? "ok" : "");
  assert.equal(requests, 1);
});
