import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { wgetCommands } from "../../src/commands/wget/index.js";

test("bundled wget stops after 20 default attempts", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fs = createMemoryFuseFileSystem();
  let calls = 0, settled = false;
  const shell = new Shell({ fs }).use(wgetCommands({
    authorize: () => true,
    transport: async () => {
      if (++calls > 20) throw new Error("retry limit exceeded");
      throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
    },
  }));
  t.after(() => shell.dispose());
  const pending = shell.exec("wget -nv -O - https://example.test/file").finally(() => { settled = true; });
  for (let turn = 0; turn < 200 && !settled; turn++) {
    await setImmediate();
    t.mock.timers.tick(600_000);
  }
  assert.equal(settled, true, "bundled retry loop must finish within simulated time");
  const result = await pending;
  assert.equal(result.exitCode, 4, result.stderr);
  assert.equal(calls, 20);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "wget: (4) Network transfer failed\n");
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
