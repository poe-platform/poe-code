import { mkdirFusePath } from "@poe-code/safe-fs";
import { expect, it, onTestFinished, vi } from "vitest";
import type { FuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { descriptorFileSystem } from "../../src/shell/descriptor-filesystem.js";
import { FsError } from "@poe-code/safe-fs/contracts/errors";
import { InputByteBudget } from "safe-bash-contracts/io";
import { createCommandArguments } from "safe-bash-contracts/command";


async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(65, 66));
  const backing = fs;
  onTestFinished(() => backing.destroy());
  const read = vi.fn(async () => Uint8Array.of(65, 66));
  const fuse: FuseFileSystem = { ...backing, read };
  return { fs: fuse, fuse, read };
}


it("routes the shell descriptor namespace around a frozen backing core", async () => {
  const fs = createMemoryFuseFileSystem();
  Object.freeze(fs);
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/dev", { recursive: true });
  await writeFuseFile(fs, "/dev/stdin", Uint8Array.of(88));
  const io = {
    stdin: (async function* () { yield Uint8Array.of(73); })(),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const cleanupFailures: unknown[] = [];
  const view = descriptorFileSystem(fs, io, 10, () => { throw new FsError("EFBIG"); }, cleanupFailures);
  onTestFinished(async () => { await view.destroy(); expect(cleanupFailures).toEqual([]); });
  expect(await readFuseFile(view, "/dev/stdin", { maxBytes: 10 })).toEqual(Uint8Array.of(73));
  expect(view).not.toBe(fs);
});


it("charges native reads cumulatively with other command input and preserves the original core", async () => {
  const { fs, fuse, read } = await fixture();
  await writeFuseFile(fs, "/file", Uint8Array.of(67));
  const observed: number[] = [];
  const budget = new InputByteBudget(3, { maxBytes: 3, check(total) { observed.push(total); } });
  await expect(budget.run({
    command: "probe", args: createCommandArguments([]).args, cwd: "/", env: {}, fs: fuse,
    stdin: (async function* () { yield Uint8Array.of(67); })(), stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal,
  }, async context => {
    const core = context.fs;
    expect(core).toBeDefined();
    expect(core).not.toBe(fuse);
    const { ino } = await core.lookup(core.root, new TextEncoder().encode("file"));
    const fh = await core.open(ino);
    expect(await core.read(ino, fh, 0n, 2)).toEqual(Uint8Array.of(65, 66));
    for await (const bytes of context.stdin) expect(bytes).toEqual(Uint8Array.of(67));
    await expect(core.read(ino, fh, 2n, 2)).rejects.toMatchObject({ code: "EFBIG" });
    await expect(core.read(ino, fh, 4n, 2)).rejects.toMatchObject({ code: "EFBIG" });
    expect(read).toHaveBeenCalledTimes(2);
    expect(fuse.read).toBe(read);
    return { exitCode: 0 };
  })).rejects.toMatchObject({ code: "EFBIG" });
  expect(observed).toEqual([2, 3]);
});
