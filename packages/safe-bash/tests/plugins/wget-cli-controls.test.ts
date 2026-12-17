import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { toByteSource } from "../../src/contracts/index.js";
import { wgetCommands } from "../../src/commands/wget/index.js";

test("bundled wget applies virtual settings and common CLI reporting controls", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/wgetrc", new TextEncoder().encode("user_agent=configured\nverbose=off\n"));
  const requests: string[] = [];
  const shell = new Shell({ fs }).use(wgetCommands({ authorize: () => true, transport: async request => {
    requests.push(request.url);
    assert.equal(request.headers.find(([name]) => name.toLowerCase() === "user-agent")?.[1], "script");
    return { status: requests.length === 1 ? 302 : 200, statusText: requests.length === 1 ? "Found" : "OK",
      headers: requests.length === 1 ? [["Location", "/final"]] : [["Content-Type", "text/plain"]],
      body: toByteSource("payload"), async dispose() {},
    };
  } }));
  t.after(() => shell.dispose());
  const result = await shell.exec("wget --config=/wgetrc -U script -S --max-redirect=1 -o /log -O /payload https://example.test/file");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(requests, ["https://example.test/file", "https://example.test/final"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/payload")), "payload");
  const log = new TextDecoder().decode(await readFuseFile(fs, "/log"));
  assert.ok(log.includes("HTTP 302 Found"), log);
  assert.ok(log.includes("HTTP 200 OK"), log);
  assert.ok(log.includes('URL:https://example.test/final [7] -> "/payload"'), log);
});

test("bundled wget refuses unsupported TLS controls before transport", async t => {
  let calls = 0;
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(wgetCommands({ authorize: () => true, transport: async () => {
    calls++;
    throw new Error("unexpected request");
  } }));
  t.after(() => shell.dispose());
  const result = await shell.exec("wget --no-check-certificate https://example.test/file");
  assert.equal(result.exitCode, 2, result.stderr);
  assert.equal(calls, 0);
  assert.ok(result.stderr.includes("Transport cannot disable TLS verification"), result.stderr);
});
