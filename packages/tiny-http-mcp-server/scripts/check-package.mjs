import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const tarball = path.resolve(process.argv[2]);
const manifest = JSON.parse(execFileSync("tar", ["-xOf", tarball, "package/package.json"], { encoding: "utf8" }));
assert.equal(manifest.name, "tiny-http-mcp-server");
mkdirSync("out", { recursive: true });
const root = mkdtempSync(path.resolve("out/http-mcp-consumers-"));
try {
  for (const manager of ["npm", "bun"]) {
    const directory = path.join(root, manager);
    mkdirSync(directory);
    writeFileSync(path.join(directory, "package.json"), JSON.stringify({ private: true, type: "module" }));
    for (const file of [".npmrc", "global.npmrc"]) writeFileSync(path.join(directory, file), "registry=https://registry.npmjs.org\n");
    writeFileSync(path.join(directory, "bunfig.toml"), '[install]\nregistry = "https://registry.npmjs.org"\n');
    const env = {
      PATH: process.env.PATH,
      NPM_CONFIG_USERCONFIG: path.join(directory, ".npmrc"),
      NPM_CONFIG_GLOBALCONFIG: path.join(directory, "global.npmrc"),
      NPM_CONFIG_CACHE: path.join(directory, "npm-cache"),
      BUN_INSTALL_CACHE_DIR: path.join(directory, "bun-cache"),
      BUN_CONFIG_NO_CLEAR_TERMINAL: "1"
    };
    const dependency = `${manifest.name}@file:${tarball}`;
    execFileSync(manager, manager === "npm"
      ? ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--workspaces=false", dependency]
      : ["add", "--ignore-scripts", dependency], { cwd: directory, env, stdio: "inherit" });
    const lock = readFileSync(path.join(directory, manager === "npm" ? "package-lock.json" : "bun.lock"), "utf8");
    assert.ok(!lock.includes("npm.pkg.github.com"), "Consumer requires GitHub Packages");
    writeFileSync(path.join(directory, "check.mjs"), `
      import assert from 'node:assert/strict';
      import { createHttpServer, defineSchema } from 'tiny-http-mcp-server';
      for (const entry of ${JSON.stringify(Object.keys(manifest.exports))}) {
        await import('tiny-http-mcp-server' + (entry === '.' ? '' : entry.slice(1)));
      }
      const server = createHttpServer({ name: 'installed-consumer', version: '1', sessionIdGenerator: undefined, enableJsonResponse: true })
        .tool('echo', 'Echo', defineSchema({ text: { type: 'string' } }), ({ text }) => text);
      const handle = await server.listenHttp({ port: 0, hostname: '127.0.0.1' });
      try {
        const response = await fetch(handle.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'echo' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: { text: 'installed' }, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } } })
        });
        assert.equal(response.status, 200);
        const result = await response.json();
        assert.deepEqual(result.result?.content, [{ type: 'text', text: 'installed' }], JSON.stringify(result));
      } finally { await handle.close(); }
    `);
    const runtime = manager === "npm" ? process.execPath : "bun";
    execFileSync(runtime, ["check.mjs"], { cwd: directory, env, stdio: "inherit" });
    execFileSync(runtime, ["node_modules/tiny-http-mcp-server/dist/cli.js", "--help"], { cwd: directory, env, stdio: "pipe" });
    console.log(`Verified public exports, HTTP tool call and CLI with ${manager}: ${manifest.name}@${manifest.version}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
