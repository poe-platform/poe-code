import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { canonicalizeReadlinkMissing } from "./commands/readlink-missing.js";

// GNU coreutils 9.10 CAN_MISSING keeps components when filesystem probes fail.
for (const operation of ["lookup", "readlink"] as const) {
  for (const code of ["EACCES", "EPERM", "EIO", "ENAMETOOLONG", "EINVAL", "ENOENT", "ENOTDIR", "ELOOP"] as const) {
    test(`canonicalize missing tolerates ${code} from ${operation}`, async () => {
      const backing = createMemoryFuseFileSystem();
      await symlinkFusePath(backing, "/target", "/blocked");
      const fs = { ...backing, [operation]: async () => { throw new FsError(code); } };
      const context: CommandContext = {
        fs, command: "readlink", args: [], cwd: "/", env: {},
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write() {} },
      };
      try {
        assert.equal(await canonicalizeReadlinkMissing(context, "/blocked/child/../leaf"), "/blocked/leaf");
      } finally { await backing.destroy(); }
    });
  }
}

for (const failure of [new FsError("EFBIG"), new Error("unexpected failure"), false]) {
  test(`canonicalize missing preserves ${String(failure)}`, async () => {
    const backing = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const context: CommandContext = {
      fs: { ...backing, async lookup() {
        if (failure === false) controller.abort(failure);
        throw failure;
      } },
      command: "readlink", args: [], cwd: "/", env: {},
      signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} },
    };
    try {
      await assert.rejects(canonicalizeReadlinkMissing(context, "/blocked"), error => failure instanceof FsError ? error instanceof FsError && error.code === failure.code : error === failure);
    } finally { await backing.destroy(); }
  });
}
