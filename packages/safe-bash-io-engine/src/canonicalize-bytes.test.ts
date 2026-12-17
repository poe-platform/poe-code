import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { canonicalizePath, readlinkBytes } from "./commands/canonicalize-existing-parent.js";

// Recorded GNU readlink behavior: ff and fe are names, never replacement characters.
test("byte canonicalization resolves targets before dotdot and distinguishes missing modes", async () => {
  const backing = createMemoryFuseFileSystem();
  await symlinkFusePath(backing, "target", "/link");
  await writeFuseFile(backing, "/target", new Uint8Array());
  const fs = {
    ...backing,
    async lookup(parent: Parameters<typeof backing.lookup>[0], name: Uint8Array, options?: Parameters<typeof backing.lookup>[2]) {
      const translated = name.length === 1 && name[0] === 0xff ? "link" : name.length === 1 && name[0] === 0xfe ? "target" : undefined;
      if (name.length === 1 && name[0] === 0xfd) throw new FsError("ENOENT");
      return backing.lookup(parent, translated ? new TextEncoder().encode(translated) : name, options);
    },
    async readlink() { return Uint8Array.of(0xfe); },
  };
  const context: CommandContext = {
    fs, command: "readlink", args: [], cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  try {
    assert.deepEqual(await readlinkBytes(context, new BytePath(Uint8Array.of(47, 0xff))), Uint8Array.of(0xfe));
    for (const mode of ["f", "e", "m"] as const) {
      assert.deepEqual(await canonicalizePath(context, new BytePath(Uint8Array.of(47, 0xff)), mode), Uint8Array.of(47, 0xfe));
    }
    const absent = new BytePath(Uint8Array.of(47, 0xfd));
    assert.deepEqual(await canonicalizePath(context, absent, "f"), absent.bytes());
    await assert.rejects(canonicalizePath(context, absent, "e"), { code: "ENOENT" });
    assert.deepEqual(await canonicalizePath(context, new BytePath(Uint8Array.of(47, 0xfd, 47, 46, 46, 47, 0xfe)), "m"), Uint8Array.of(47, 0xfe));
    await assert.rejects(canonicalizePath(context, new BytePath(Uint8Array.of(47, 0xff, 47, 46, 46)), "e"), { code: "ENOTDIR" });
  } finally { await backing.destroy(); }
});
