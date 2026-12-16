import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl sends mixed data, upload globs and nested MIME without Node globals", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => new Response(JSON.stringify({
      url: request.url, type: request.headers.get("Content-Type"), body: await request.text(),
    }) + "\\n");
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export * from "./src/commands/network/index.ts";
  `);
  const fs = api.createMemoryFuseFileSystem();
  for (const value of ["a", "b"]) await writeFuseFile(fs, `/${value}.txt`, new TextEncoder().encode(value));
  const shell = new api.Shell({ fs }).use(api.networkCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  const result = await shell.exec(`curl -q -d a --json b https://example.test/data --next -T '/{a,b}.txt' https://example.test/ --next -F 'outer=(' -F '=nested' -F '=)' https://example.test/form`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const requests = result.stdout.trim().split("\n").map(line => JSON.parse(line) as { url: string; type: string; body: string });
  assert.equal(requests.length, 4);
  assert.equal(requests[0]!.body, "ab");
  assert.equal(requests[0]!.type, "application/json");
  assert.deepEqual(requests.slice(1, 3).map(({ url, body }) => [url, body]), [["https://example.test/a.txt", "a"], ["https://example.test/b.txt", "b"]]);
  assert.ok(requests[3]!.body.includes("Content-Type: multipart/mixed; boundary="));
  assert.ok(requests[3]!.body.includes("\r\n\r\nnested\r\n"));
});
