import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/shell.js";
import { lineEndingCommands } from "../../../src/commands/line-endings/index.js";
import type { FuseFileSystem } from "../../../src/contracts/index.js";

for (const command of ["dos2unix", "unix2dos"]) {
  test(`${command} preserves a destination created after the publication precheck`, async () => {
    const memory = createMemoryFuseFileSystem();
    const input = Buffer.from("input\r\n");
    const concurrent = Buffer.from("concurrent writer\n");
    await writeFuseFile(memory, "/in", input);
    let entered!: () => void, release!: () => void;
    const admission = new Promise<void>(resolve => { entered = resolve; });
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const fs: FuseFileSystem = new Proxy(memory, {
      get(target, key) {
        if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
          entered();
          await barrier;
          return await memory.publish!(...args);
        };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const shell = new Shell({ fs }).use(lineEndingCommands());
    const execution = shell.exec(`${command} -q -n /in /out`);
    try {
      await admission;
      await writeFuseFile(memory, "/out", concurrent, { flag: "wx" });
      release();
      const result = await execution;
      assert.deepEqual(Buffer.from(await readFuseFile(memory, "/out")), concurrent);
      assert.equal(result.exitCode, 1);
      assert.deepEqual(Buffer.from(await readFuseFile(memory, "/in")), input);
      assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => Buffer.from(entry.name).toString()).sort(), ["in", "out"]);
    } finally {
      release();
      await execution.catch(() => {});
      await shell.dispose();
    }
  });

  for (const supported of [true, false]) {
    test(`${command} requires native atomic publication: ${supported}`, async () => {
      const memory = createMemoryFuseFileSystem();
      await writeFuseFile(memory, "/in", Buffer.from("input\r\n"));
      let mutations = 0;
      const fs = new Proxy(memory, { get(target, key) {
        if (key === "publish" && !supported) return undefined;
        const value = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (["createAnonymous", "write", "publish"].includes(String(key))) mutations++;
          return Reflect.apply(value, target, args);
        };
      } });
      const shell = new Shell({ fs }).use(lineEndingCommands());
      try {
        const result = await shell.exec(`${command} -q -n /in /out`);
        assert.equal(result.exitCode, supported ? 0 : 1);
        if (supported) assert.equal(Buffer.from(await readFuseFile(memory, "/out")).toString(), command === "dos2unix" ? "input\n" : "input\r\n");
        else { assert.equal(mutations, 0); await assert.rejects(statFusePath(memory, "/out", {followFinal:false}), { code: "ENOENT" }); }
      } finally { await shell.dispose(); }
    });
  }
}
