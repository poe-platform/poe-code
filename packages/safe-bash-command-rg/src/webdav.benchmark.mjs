// Opt-in: node --import tsx --test packages/safe-bash-command-rg/src/webdav.benchmark.mjs
// Real loopback HTTP, 2 ms and 20 ms server delays, body bytes (excluding headers).
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout } from "node:timers/promises";
import test from "node:test";
import { createWebDavFuseFileSystem } from "../../safe-fs/src/fs/webdav/webdav.ts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { MockDav } from "../../safe-fs/tests/migration/fs/webdav/mock.ts";
import { toByteSource } from "safe-bash-contracts";
import { createFindCommand } from "../../safe-bash-command-find/src/index.ts";
import { createGrepCommand } from "../../safe-bash-command-grep/src/index.ts";
import { createRgCommand } from "./index.ts";

const encode = value => new TextEncoder().encode(value);
const commands = [
  ["find", createFindCommand(), ["/tree", "-type", "f"]],
  ["rg --files", createRgCommand(), ["--files", "/tree"]],
  ["grep -r", createGrepCommand(), ["-r", "needle", "/tree"]],
  ["rg", createRgCommand(), ["needle", "/tree"]],
  ["rg -q", createRgCommand(), ["-q", "needle", "/tree"]],
];

async function execute(fs, command, args) {
  let stdout = "", stderr = "", firstMatchMs = null;
  const started = performance.now();
  const result = await command.execute({ command: command.name, args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(chunk) {
      if (chunk.length && firstMatchMs === null) firstMatchMs = performance.now() - started;
      stdout += new TextDecoder().decode(chunk);
    } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  return { stdout, stderr, exitCode: result.exitCode, firstMatchMs, totalMs: performance.now() - started };
}

function parity(actual, expected) {
  assert.equal(expected.exitCode, 0, expected.stderr);
  assert.equal(expected.stderr, "");
  assert.equal(actual.exitCode, expected.exitCode, actual.stderr);
  assert.equal(actual.stderr, expected.stderr);
  assert.deepEqual(actual.stdout.trim().split("\n").sort(), expected.stdout.trim().split("\n").sort());
}

for (const delayMs of [2, 20]) test(`WebDAV search at ${delayMs} ms: cold/warm benchmark and edit/rename parity`, async () => {
  const mock = new MockDav();
  mock.files.set("/tree", null);
  for (let directory = 0; directory < 3; directory++) {
    mock.files.set(`/tree/d${directory}`, null);
    for (let file = 0; file < 8; file++) {
      mock.files.set(`/tree/d${directory}/file${file}.txt`, encode(`needle ${directory}/${file}\n${"padding\n".repeat(128)}`));
    }
  }
  const original = new Map(mock.files);
  let metrics;
  const reset = () => { metrics = { requests: {}, requestBytes: 0, responseBytes: 0, peakGets: 0 }; };
  reset();
  let activeGets = 0;
  const server = createServer(async (request, response) => {
    const requestMetrics = metrics;
    if (request.method === "GET") {
      activeGets++;
      requestMetrics.peakGets = Math.max(requestMetrics.peakGets, activeGets);
    }
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const key = `${request.method}/${request.headers.depth ?? "-"}`;
      requestMetrics.requests[key] = (requestMetrics.requests[key] ?? 0) + 1;
      requestMetrics.requestBytes += body.length;
      await setTimeout(delayMs);
      const result = await mock.fetch(`http://${request.headers.host}${request.url}`, {
        method: request.method, headers: request.headers, ...(body.length ? { body } : {}),
      });
      const bytes = new Uint8Array(await result.arrayBuffer());
      requestMetrics.responseBytes += bytes.length;
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(bytes);
    } catch (error) { response.writeHead(500); response.end(String(error)); }
    finally { if (request.method === "GET") activeGets--; }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}/dav/`;
  try {
    for (const [name, command, args] of commands) {
      for (let trial = 1; trial <= 3; trial++) {
        mock.files.clear();
        for (const [path, value] of original) mock.files.set(path, value);
        const memory = createMemoryFuseFileSystem();
        const remote = createWebDavFuseFileSystem({ baseUrl, fetch, requestStreamSupport: true });
        try {
          for (const [path, value] of original) {
            if (path === "/") continue;
            if (value === null) await mkdirFusePath(memory, path);
            else await writeFuseFile(memory, path, value);
          }
          for (const phase of ["cold", "warm", "edit", "rename"]) {
            if (phase === "edit") {
              for (const fs of [remote, memory]) await writeFuseFile(fs, "/tree/d0/file0.txt", encode("edited without the search token\n"));
            } else if (phase === "rename") {
              for (const fs of [remote, memory]) await renameFusePath(fs, "/tree/d1/file1.txt", "/tree/d2/renamed.txt");
            }
            const expected = await execute(memory, command, args);
            reset();
            const actual = await execute(remote, command, args);
            parity(actual, expected);
            console.log(JSON.stringify({ command: name, delayMs, trial, phase, ...metrics, parity: true,
              firstMatchMs: actual.firstMatchMs, totalMs: actual.totalMs }));
          }
        } finally { await remote.destroy(); await memory.destroy(); }
      }
    }
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
