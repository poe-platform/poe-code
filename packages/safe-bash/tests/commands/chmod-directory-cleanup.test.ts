import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { chmodCommands } from "../../src/commands/chmod/index.js";

test("bundled chmod preserves the depth limit when directory cleanup fails", async t => {
  const owner = createMemoryFuseFileSystem();
  await mkdirFusePath(owner, "/tree", { mode: 0o755 });
  await writeFuseFile(owner, "/tree/file", new Uint8Array(), { mode: 0o600 });
  await writeFuseFile(owner, "/other", new Uint8Array(), { mode: 0o600 });
  let releases = 0;
  const fs = new Proxy(owner, { get(target, key) {
    if (key === "releasedir") return async (...args: Parameters<typeof owner.releasedir>) => {
      releases++;
      await owner.releasedir(...args);
      throw new FsError("EIO", { syscall: "releasedir" });
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const shell = new Shell({ fs }).use(chmodCommands({ limits: { maxDepth: 0 } }));
  t.after(() => shell.dispose());
  const result = await shell.exec("chmod -R 755 /tree /other");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("EFBIG"), result.stderr);
  assert.equal(result.stderr.includes("EIO"), false);
  assert.equal((await statFusePath(owner, "/other")).mode! & 0o777, 0o600);
  assert.equal(releases, 1);
});
