import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const tarball = path.resolve(process.argv[2]);
const manifest = JSON.parse(execFileSync("tar", ["-xOf", tarball, "package/package.json"], { encoding: "utf8" }));
assert.equal(manifest.name, "@poe-platform/tiny-mcp-client");
assert.deepEqual(Object.keys(manifest.dependencies), ["@poe-code/safe-fs"]);
assert.equal(manifest.publishConfig.registry, "https://registry.npmjs.org");
mkdirSync("out", { recursive: true });
const root = mkdtempSync(path.resolve("out/mcp-consumers-"));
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
    for (const forbidden of ["npm.pkg.github.com", 'node_modules/mcp-oauth', 'node_modules/auth-store', '"mcp-oauth":', '"auth-store":']) {
      assert.ok(!lock.includes(forbidden), `Consumer lock includes ${forbidden}`);
    }
    writeFileSync(path.join(directory, "check.mjs"), `
      import assert from 'node:assert/strict';
      import { McpClient, HttpTransport } from '@poe-platform/tiny-mcp-client';
      const methods = [];
      const client = new McpClient({ clientInfo: { name: 'anonymous-consumer', version: '1' } });
      const transport = new HttpTransport({ url: 'https://example.invalid/mcp', fetch: async (_url, init) => {
        const headers = new Headers(init.headers);
        assert.equal(headers.get('authorization'), null);
        assert.equal(headers.get('cookie'), null);
        const request = JSON.parse(init.body);
        methods.push(request.method);
        if (request.method === 'server/discover') return new Response(null, { status: 404 });
        if (request.id === undefined) return new Response(null, { status: 202 });
        const result = request.method === 'initialize'
          ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } }
          : request.method === 'tools/list'
          ? { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }
          : { content: [{ type: 'text', text: 'hello' }] };
        return Response.json({ jsonrpc: '2.0', id: request.id, result });
      }});
      try {
        await client.connect(transport);
        assert.equal((await client.listTools()).tools[0].name, 'echo');
        assert.equal((await client.callTool({ name: 'echo', arguments: {} })).content[0].text, 'hello');
        assert.deepEqual(methods, ['server/discover', 'initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
      } finally { await client.close(); }
    `);
    execFileSync(manager === "npm" ? process.execPath : "bun", ["check.mjs"], { cwd: directory, env, stdio: "inherit" });
    console.log(`Verified anonymous MCP with clean ${manager} install of ${manifest.name}@${manifest.version}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
