import { writeFuseFile, readFuseDirectory, readFuseFile, resolveFusePath, type FuseRevision } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createApplyPatchCommand } from "./index.js";

for (const unsupported of ["publish", "identity"] as const) test(`native mutation admission rejects ${unsupported} before creating parents or changing earlier files`, async () => {
  const memory = createMemoryFuseFileSystem(), core = memory;
  await writeFuseFile(memory, "/old", Buffer.from("old\n"));
  const fs: FuseFileSystem = { ...core,
    async getattr(...args) {
      const stat = await core.getattr(...args);
      return unsupported === "identity" ? { ...stat, preserveIdentityPublication: false } : stat;
    },
  };
  if (unsupported === "publish") delete fs.publish;
  let diagnostic = "";
  try {
    const result = await createApplyPatchCommand().execute({
      command: "apply_patch", args: [], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: toByteSource("*** Begin Patch\n*** Add File: nested/new\n+new\n*** Update File: old\n@@\n-old\n+changed\n*** End Patch\n"),
      stdout: { async write() { assert.fail("rejected admission cannot report success"); } },
      stderr: { async write(bytes) { diagnostic += Buffer.from(bytes).toString(); } },
    });
    assert.equal(result.exitCode, 1, diagnostic);
    assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => new TextDecoder().decode(entry.name)), ["old"]);
    assert.equal(Buffer.from(await readFuseFile(memory, "/old")).toString(), "old\n");
  } finally { await core.destroy(); }
});

for (const race of [false, true]) test(`patch validates opaque retained receipts before publication: concurrent write=${race}`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", Buffer.from("old\n"));
  const input = await resolveFusePath(memory, "/file");
  const revisions = new WeakMap<FuseRevision, FuseRevision>();
  let reads = 0, guards = 0, publications = 0, diagnostic = "";
  const fs: FuseFileSystem = { ...memory,
    async getattr(ino, fh, options) {
      const expected = options?.expected;
      const attr = await memory.getattr(ino, fh, { ...options, ...(expected ? { expected: revisions.get(expected) ?? expected } : {}) });
      if (ino !== input.ino || !attr.revision) return attr;
      if (expected) { guards++; assert.equal(revisions.get(expected) ?? expected, input.attr.revision); }
      const revision = {} as FuseRevision;
      revisions.set(revision, attr.revision);
      return { ...attr, revision };
    },
    async read(...args) {
      const bytes = await memory.read(...args);
      if (args[0] === input.ino && ++reads === 1 && race) await writeFuseFile(memory, "/file", Buffer.from("rce\n"));
      return bytes;
    },
    async publish(...args) {
      if (Buffer.from(args[1]).toString() === "file") { publications++; assert.equal(args[3].expected, input.attr.revision); }
      return memory.publish!(...args);
    },
  };
  try {
    const result = await createApplyPatchCommand().execute({ command: "apply_patch", args: [], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource("*** Begin Patch\n*** Update File: file\n@@\n-old\n+new\n*** End Patch\n"),
      stdout: { async write() {} }, stderr: { async write(bytes) { diagnostic += Buffer.from(bytes).toString(); } },
    });
    assert.equal(result.exitCode, race ? 1 : 0, diagnostic);
    assert.ok(guards > 0);
    assert.equal(publications, race ? 0 : 1);
    assert.equal(Buffer.from(await readFuseFile(memory, "/file")).toString(), race ? "rce\n" : "new\n");
  } finally { await input.forget(); await memory.destroy(); }
});
