import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext, type FuseFileSystem, type FuseInode } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

async function fixture(files: number) {
  const native = createMemoryFuseFileSystem();
  await mkdirFusePath(native, "/s");
  const inodes = new Set<FuseInode>();
  for (let index = 0; index < files; index++) {
    await writeFuseFile(native, `/s/f${index}`, new Uint8Array());
    await linkFusePath(native, `/s/f${index}`, `/alias${index}`);
  }
  const work = { lookups: [] as string[], comparisons: 0, writes: 0, references: 0, directories: 0 };
  const fs: FuseFileSystem = { ...native,
    async lookup(...args) {
      work.lookups.push(new TextDecoder().decode(args[1]));
      const entry = await native.lookup(...args);
      work.references++;
      if (entry.attr.type === "file") inodes.add(entry.ino);
      return entry;
    },
    async forget(...args) { work.references -= args[1]; await native.forget(...args); },
    async opendir(...args) { const handle = await native.opendir(...args); work.directories++; return handle; },
    async releasedir(...args) { work.directories--; await native.releasedir(...args); },
    async sameInode(...args) {
      if (!work.writes && args[0] !== args[1] && inodes.has(args[0]) && inodes.has(args[1])) work.comparisons++;
      return native.sameInode!(...args);
    },
    async mkdir(...args) { work.writes++; const entry = await native.mkdir!(...args); work.references++; return entry; },
    async create(...args) { work.writes++; const entry = await native.create!(...args); work.references++; return entry; },
    async publish(...args) { work.writes++; const entry = await native.publish!(...args); work.references++; return entry; },
  };
  const context: CommandContext = {
    command: "cp", args: ["-R", "--preserve=links,timestamps", "/s", "/d"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  };
  return { native, context, work };
}

for (const reason of [new Error("execution budget exhausted"), false, undefined]) {
  test(`cp rejects an exhausted budget before traversal: ${String(reason)}`, async () => {
    const f = await fixture(4);
    let checks = 0;
    try {
      await assert.rejects(async () => createCpCommand().execute({ ...f.context,
        checkBudget() { checks++; throw reason; },
      }), error => error === reason);
      assert.equal(checks, 1);
      assert.deepEqual(f.work, { lookups: [], comparisons: 0, writes: 0, references: 0, directories: 0 });
      assert.equal(f.context.signal.aborted, false);
    } finally { await f.native.destroy(); }
  });
}

for (const files of [4, 8]) {
  test(`cp measures preflight fallback work for ${files} distinct multiply linked files`, async () => {
    const f = await fixture(files);
    try {
      assert.equal((await createCpCommand().execute(f.context)).exitCode, 0);
      assert.equal(f.work.comparisons, files * (files - 1) / 2);
      assert.equal(f.work.references, 0);
      assert.equal(f.work.directories, 0);
    } finally { await f.native.destroy(); }
  });

  for (const cancel of [false, true]) {
    test(`cp stops ${files}-file alias preflight and retires references on ${cancel ? "cancellation" : "budget rejection"}`, async () => {
      const f = await fixture(files), controller = new AbortController();
      const reason = { budget: "stop while comparing f2 against earlier entries" };
      let checks = 0, stoppedAt: typeof f.work | undefined;
      try {
        await assert.rejects(async () => createCpCommand().execute({ ...f.context, signal: controller.signal,
          checkBudget() {
            checks++;
            if (f.work.comparisons === 2) {
              stoppedAt = structuredClone(f.work);
              if (cancel) controller.abort(reason);
              else throw reason;
            }
          },
        }), error => error === reason);
        assert.ok(checks > 2);
        assert.ok(stoppedAt);
        assert.ok(stoppedAt.references > 0, "preflight retained source inodes before interruption");
        assert.deepEqual(f.work.lookups, stoppedAt.lookups);
        assert.equal(f.work.comparisons, 2, "stop before the next comparison in the same alias scan");
        assert.equal(f.work.lookups.includes("f3"), false, "later source entries must not be visited");
        assert.equal(f.work.writes, 0);
        assert.equal(f.work.references, 0);
        assert.equal(f.work.directories, 0);
        assert.equal(controller.signal.aborted, cancel);
        await assert.rejects(statFusePath(f.native, "/d"), { code: "ENOENT" });
      } finally { await f.native.destroy(); }
    });
  }
}

test("cp budget rejection during directory enumeration closes the directory handle", async () => {
  const f = await fixture(4), reason = new Error("directory budget exhausted");
  let stoppedAt: typeof f.work | undefined;
  try {
    await assert.rejects(async () => createCpCommand().execute({ ...f.context,
      checkBudget() {
        if (f.work.directories === 1) { stoppedAt = structuredClone(f.work); throw reason; }
      },
    }), error => error === reason);
    assert.ok(stoppedAt);
    assert.deepEqual(f.work.lookups, stoppedAt.lookups);
    assert.equal(f.work.comparisons, 0);
    assert.equal(f.work.writes, 0);
    assert.equal(f.work.references, 0);
    assert.equal(f.work.directories, 0);
  } finally { await f.native.destroy(); }
});
