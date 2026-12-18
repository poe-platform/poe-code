import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { chmodCommands } from "../../src/commands/chmod/index.js";

for (const quiet of [false, true]) {
  test(`bundled chmod descends after a denied directory mode change${quiet ? " with -f" : ""}`, async t => {
    const owner = createMemoryFuseFileSystem();
    await mkdirFusePath(owner, "/tree", { mode: 0o755 });
    await writeFuseFile(owner, "/tree/file", Uint8Array.of(1), { mode: 0o600 });
    const fs = new Proxy(owner, { get(target, key) {
      if (key === "setattr") return async (...args: Parameters<NonNullable<typeof owner.setattr>>) => {
        if ((await owner.getattr(args[0])).type === "directory") throw new FsError("EPERM", { syscall: "chmod", path: "/tree" });
        return owner.setattr!(...args);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const shell = new Shell({ fs }).use(chmodCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`chmod -R ${quiet ? "-f " : ""}a+w /tree`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    if (quiet) assert.equal(result.stderr, "");
    else assert.ok(result.stderr.includes("EPERM"), result.stderr);
    assert.equal((await statFusePath(owner, "/tree")).mode! & 0o777, 0o755);
    assert.equal((await statFusePath(owner, "/tree/file")).mode! & 0o777, 0o622);
  });
}
