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
