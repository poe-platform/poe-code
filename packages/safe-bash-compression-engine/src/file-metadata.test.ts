import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { FsError, toByteSource, type CommandContext, type FuseFileSystem, type FuseStat } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { runOperand } from "./operand.js";
import { parseOptions } from "./options.js";
import { DecodedBudget } from "./stream.js";

const input = new TextEncoder().encode("metadata survives compression\n");
const metadata = { mode: 0o7640, atimeNs: 123456789000000000n, mtimeNs: 987654321000000000n };

async function run(fs: FuseFileSystem, args: readonly string[]) {
  const context: CommandContext = {
    command: "bzip2", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } }, signal: new AbortController().signal,
  };
  const options = parseOptions("bzip2", args);
  const plans = await planOperands(context, options);
  try { return await runOperand(context, plans[0]!, options, new DecodedBudget()); }
  finally { await Promise.all(plans.map(plan => plan.release())); }
}

// bzip2 1.0.8 documents preservation of file dates, permissions and ownership
// where possible. Unlike stdout mode, file output replaces the source by default.
test("bzip2 file compression and decompression preserve dates and all permission bits", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", input);
  await setattrFusePath(fs, "/input", metadata);
  const source = await statFusePath(fs, "/input");
  assert.equal(await run(fs, ["-k", "/input"]), false);
  const compressed = await statFusePath(fs, "/input.bz2");
  for (const key of ["atimeNs", "mtimeNs", "mode", "uid", "gid"] as const) assert.equal(compressed[key], source[key], key);
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
  assert.equal(await run(fs, ["-df", "/input.bz2"]), false);
  const restored = await statFusePath(fs, "/input");
  for (const key of ["atimeNs", "mtimeNs", "mode", "uid", "gid"] as const) assert.equal(restored[key], source[key], key);
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
  await assert.rejects(statFusePath(fs, "/input.bz2"), { code: "ENOENT" });
});

for (const failure of [undefined, "EPERM", "EACCES", "ENOTSUP", "EIO", "EAGAIN"] as const) {
  test(`bzip2 restores ownership through the retained output inode: ${failure ?? "supported"}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", input);
    const source = await memory.lookup(memory.root, new TextEncoder().encode("input"));
    let output: typeof source | undefined;
    let owner = { uid: 0, gid: 0 };
    const sourceOwner = { uid: 123, gid: 456 };
    const attr = (ino: typeof source.ino, stat: FuseStat) => ({ ...stat, ...(ino === source.ino ? sourceOwner : ino === output?.ino ? owner : {}) });
    let attempts = 0;
    const fs: FuseFileSystem = { ...memory,
      async lookup(...args) { const entry = await memory.lookup(...args); return { ...entry, attr: attr(entry.ino, entry.attr) }; },
      async getattr(...args) { return attr(args[0], await memory.getattr(...args)); },
      async publish(...args) { output = await memory.publish!(...args); return output; },
      async setattr(ino, changes, fh, options) {
        assert.equal(ino, output?.ino);
        assert.equal(options?.expected, output?.attr.revision);
        attempts++;
        if (failure) throw new FsError(failure);
        const { uid, gid, ...rest } = changes;
        assert.deepEqual({ uid, gid }, sourceOwner);
        owner = { uid: uid!, gid: gid! };
        return attr(ino, await memory.setattr!(ino, rest, fh, options));
      },
    };
    if (failure === "EIO" || failure === "EAGAIN") {
      await assert.rejects(run(fs, ["/input"]), { code: failure });
      assert.deepEqual(await readFuseFile(memory, "/input"), input);
    } else {
      assert.equal(await run(fs, ["/input"]), false);
      await assert.rejects(statFusePath(memory, "/input"), { code: "ENOENT" });
      assert.deepEqual(owner, failure ? { uid: 0, gid: 0 } : sourceOwner);
    }
    assert.equal(attempts, 1);
    await memory.forget(source.ino, 1);
  });
}
