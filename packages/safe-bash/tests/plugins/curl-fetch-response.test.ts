import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl preserves Fetch metadata and raw-body failures without Node globals", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async () => new Response("hello\\n", {
      statusText: "OK", headers: { "content-encoding": "gzip", "content-length": "26" },
    });
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export * from "./src/commands/network/index.ts";
  `);
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.networkCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  const decoded = await shell.exec("curl --compressed -i -w 'version=%{http_version};size=%{size_download}' https://example.test/");
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.ok(decoded.stdout.startsWith("HTTP 200 OK\r\n"));
  assert.ok(decoded.stdout.endsWith("hello\nversion=;size=26"));
  const raw = await shell.exec("curl --raw https://example.test/");
  assert.equal(raw.exitCode, 61, raw.stderr);
  assert.equal(raw.stdout, "");
  assert.match(raw.stderr, /cannot preserve encoded response bytes/);
});

test("bundled curl rejects unsupported Fetch uploads before sending a request", async context => {
  const { api } = await portableRuntime(`
    let calls = 0;
    globalThis.fetch = async request => new Response(++calls + ":" + await request.text());
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { networkCommands } from "./src/commands/network/index.ts";
  `);
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.networkCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  const rejected = await shell.exec("curl -X GET -d upload https://example.test/");
  assert.equal(rejected.exitCode, 2, rejected.stderr);
  assert.equal(rejected.stdout, "");
  assert.equal(rejected.stderr, "curl: (2) Fetch transport cannot send GET/HEAD request bodies\n");
  const accepted = await shell.exec("curl -d upload https://example.test/");
  assert.equal(accepted.exitCode, 0, accepted.stderr);
  assert.equal(accepted.stdout, "1:upload");
  assert.equal(accepted.stderr, "");
});
