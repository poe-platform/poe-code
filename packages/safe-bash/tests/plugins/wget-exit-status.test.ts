import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { toByteSource } from "../../src/contracts/index.js";
import { wgetCommands } from "../../src/commands/wget/index.js";

test("bundled wget preserves failure precedence and successful downloads", async t => {
  const fs = createMemoryFuseFileSystem();
  let disposed = 0;
  const shell = new Shell({ fs }).use(wgetCommands({ authorize: () => true, transport: async request => ({
    status: Number(new URL(request.url).pathname.slice(1)), statusText: "", headers: [],
    body: toByteSource("ok"), async dispose() { disposed++; },
  }) }));
  t.after(() => shell.dispose());
  const result = await shell.exec("wget -nv -O /combined https://example.test/401 https://example.test/403 https://example.test/200");
  assert.equal(result.exitCode, 6, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/combined")), "ok");
  assert.ok(result.stderr.startsWith("wget: (6) HTTP authentication failed\nwget: (8) HTTP response status 403\n"), result.stderr);
  const protocol = await shell.exec("wget -nv -O - https://example.test/99");
  assert.equal(protocol.exitCode, 7, protocol.stderr);
  assert.equal(protocol.stdout, "");
  assert.equal(protocol.stderr, "wget: (7) Invalid HTTP response status\n");
  assert.equal(disposed, 4);
});

test("bundled wget reports redirect exhaustion as a server error", async t => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0, disposed = 0;
  const shell = new Shell({ fs }).use(wgetCommands({ authorize: () => true, transport: async () => {
    calls++;
    return { status: 302, statusText: "Found", headers: [["Location", "/loop"]],
      body: toByteSource(""), async dispose() { disposed++; } };
  } }));
  t.after(() => shell.dispose());
  const result = await shell.exec("wget -nv -O- --max-redirect=2 https://example.test/loop");
  assert.equal(result.exitCode, 8, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "wget: (8) Maximum redirects exceeded\n");
  assert.equal(calls, 3);
  assert.equal(disposed, calls);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
