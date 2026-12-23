import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from 'poe-code/safe-fs';
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as config from "poe-code/config";
import { computeTokenStats, openMemory, startMemoryMcpServer } from "poe-code/memory";
import { FsError } from "poe-code/safe-fs";
import { FsError as PublicFsError } from "@poe-platform/safe-fs/core";

assert.equal(typeof config.createConfigStore, "function");
assert.equal(typeof config.defineScope, "function");
assert.equal("compileConfigSchemaFromEntrypoints" in config, false);
assert.equal("compileConfigSchemaFromSourceTexts" in config, false);
assert.equal(PublicFsError, FsError);
const require = createRequire(import.meta.resolve("poe-code"));
const publicMcp = await import("tiny-mcp-client");
assert.equal(typeof publicMcp.McpClient, "function");
assert.equal(typeof publicMcp.HttpTransport, "function");
for (const name of ["tiny-mcp-client", "mcp-oauth"]) {
  assert.equal(existsSync(new URL("../node_modules/" + name + "/package.json", import.meta.resolve("poe-code"))), false);
}
const { createRgCommand } = await import(pathToFileURL(require.resolve("#poe-code-search")).href);
const fs = createMemoryFuseFileSystem();
const cleanup = [];
await writeFuseFile(fs, "/input", new TextEncoder().encode("hello"));
try {
  let searchOutput = "";
  let searchError = "";
  const search = createRgCommand();
  const context = {
    command: "rg", args: ["-n", "--", "hello", "input"], cwd: "/", fs, env: {},
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { searchOutput += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { searchError += new TextDecoder().decode(bytes); } },
    registerCleanup: callback => cleanup.push(callback)
  };
  const result = await search.execute(context);
  assert.equal(result.exitCode, 0, searchError);
  assert.equal(searchOutput, "1:hello\n");
  assert.equal(searchError, "");
  const wasm = globalThis.WebAssembly;
  try {
    await writeFuseFile(fs, "/binary", Uint8Array.of(255, 104, 101, 108, 108, 111, 10));
    Reflect.set(globalThis, "WebAssembly", undefined);
    searchOutput = "";
    const binary = await search.execute({ ...context, args: ["--json", "--text", "--", "hello", "binary"] });
    assert.equal(binary.exitCode, 0, searchError);
    const match = searchOutput.trim().split("\n").map(line => JSON.parse(line)).find(event => event.type === "match");
    assert.deepEqual(match.data.lines, { bytes: btoa("\xffhello\n") });
  } finally {
    Reflect.set(globalThis, "WebAssembly", wasm);
  }
  const { server } = await startMemoryMcpServer(openMemory({ root: "/notes", fs }), { allowWrites: false });
  const session = server.createMessageSession();
  cleanup.push(() => session.close());
  const initialized = await session.handleMessage("initialize", { protocolVersion: "2025-11-25" });
  assert.equal(initialized.error, undefined);
  assert.equal(initialized.result.serverInfo.name, "poe-code-memory");
  const tools = await session.handleMessage("tools/list");
  assert.equal(tools.error, undefined);
  assert.ok(tools.result.tools.some(tool => tool.name === "list_pages"));
  const pages = await session.handleMessage("tools/call", { name: "list_pages", arguments: {} });
  assert.equal(pages.error, undefined);
  assert.deepEqual(pages.result.structuredContent, { pages: [] });
  await mkdirFusePath(fs, "/notes/pages", { recursive: true });
  await writeFuseFile(fs, "/notes/pages/hello.md", new TextEncoder().encode("hello world"));
  assert.deepEqual(await computeTokenStats("/notes", { fs }), {
    memoryTokens: 2, sourceTokens: 0, reductionRatio: 0, missingSources: []
  });
  assert.equal(existsSync(new URL("../../../tokenfill/package.json", import.meta.resolve("poe-code"))), false);
  await writeFuseFile(fs, "/copy", await readFuseFile(fs, "/input"));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/copy")), "hello");
  await assert.rejects(readFuseFile(fs, "/missing"), error => error instanceof FsError && error.code === "ENOENT" && error.errno < 0);
} finally {
  for (const dispose of cleanup.reverse()) await dispose();
  await fs.destroy();
}
console.log("Direct packed filesystem, search, and MCP smoke passed");
