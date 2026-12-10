import { readFuseFile, writeFuseFile, resolveFusePath, symlinkFusePath, type FuseRevision } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

for (const args of [["-i", "s/old/new/", "/file"], ["s/old/new/w /written", "/file"]]) {
  test(`sed edits files through native inode operations: ${args.join(" ")}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", new TextEncoder().encode("old\n"));
    const fs = memory;
    let stderr = "";
    try {
      const result = await createSedCommand().execute({ command: "sed", args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(memory, args[0] === "-i" ? "/file" : "/written")), "new\n");
    } finally { await fs.destroy(); }
  });
}

for (const link of [false, true]) test(`sed accepts opaque input receipts and preserves the original publication guard: symlink=${link}`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new TextEncoder().encode("old\n"));
  if (link) await symlinkFusePath(memory, "/file", "/link");
  const input = await resolveFusePath(memory, "/file");
  const output = await resolveFusePath(memory, link ? "/link" : "/file", { followFinal: false });
  const revisions = new WeakMap<FuseRevision, FuseRevision>();
  let guarded = 0, published = 0, stderr = "";
  const fs = { ...memory,
    async getattr(...args: Parameters<typeof memory.getattr>) {
      const [ino, fh, options] = args, expected = options?.expected;
      const attr = await memory.getattr(ino, fh, { ...options, ...(expected ? { expected: revisions.get(expected) ?? expected } : {}) });
      if (ino !== input.ino || !attr.revision) return attr;
      if (expected) { guarded++; assert.equal(revisions.get(expected) ?? expected, input.attr.revision); }
      const revision = {} as FuseRevision;
      revisions.set(revision, attr.revision);
      return { ...attr, revision };
    },
    async publish(...args: Parameters<NonNullable<typeof memory.publish>>) {
      published++;
      assert.equal(args[3].expected, output.attr.revision);
      return memory.publish!(...args);
    },
  };
  try {
    const result = await createSedCommand().execute({ command: "sed", args: ["-i", "s/old/new/", link ? "/link" : "/file"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(guarded > 0);
    assert.equal(published, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, link ? "/link" : "/file")), "new\n");
    if (link) assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/file")), "old\n");
  } finally { await input.forget(); await output.forget(); await memory.destroy(); }
});
