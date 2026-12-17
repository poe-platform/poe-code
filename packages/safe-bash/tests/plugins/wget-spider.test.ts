import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { toByteSource } from "../../src/contracts/index.js";
import { wgetCommands } from "../../src/commands/wget/index.js";

test("bundled wget spider falls back to GET without downloading", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fs = createMemoryFuseFileSystem();
  const methods: string[] = [];
  const shell = new Shell({ fs }).use(wgetCommands({ authorize: () => true, transport: async request => {
    methods.push(request.method);
    return { status: request.method === "HEAD" ? 501 : 200, statusText: "", headers: [],
      body: toByteSource("download"), async dispose() {},
    };
  } }));
  t.after(() => shell.dispose());
  let settled = false;
  const pending = shell.exec("wget --spider --tries=2 https://example.test/file").finally(() => { settled = true; });
  for (let turn = 0; turn < 100 && !settled; turn++) {
    await setImmediate();
    t.mock.timers.tick(1000);
  }
  assert.equal(settled, true);
  const result = await pending;
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(methods, ["HEAD", "GET"]);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("Remote file exists:"), result.stderr);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
