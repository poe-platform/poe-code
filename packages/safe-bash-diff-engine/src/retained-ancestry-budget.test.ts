import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { Budget, inspect } from "./shared.js";

for (const depth of [0, 1, 3]) {
  const ancestors = depth + 1;
  const passWork = ancestors * (ancestors + 1) / 2;
  for (let available = 0; available < 2 * passWork; available++) {
    test(`retained ancestry admits traversal before filesystem work: depth ${depth}, work ${available}`, async () => {
      const fs = createMemoryFuseFileSystem();
      let directory = "";
      for (let index = 0; index < depth; index++) {
        directory += "/a";
        await mkdirFusePath(fs, directory);
      }
      const path = `${directory}/file`;
      await writeFuseFile(fs, path, new Uint8Array());
      let roots = 0, lookups = 0, opened = 0, closed = 0;
      const view: FuseFileSystem = {
        ...fs,
        async getattr(...args) {
          if (args[0] === fs.root) roots++;
          return fs.getattr(...args);
        },
        async lookup(...args) {
          if (args[0] === fs.root) roots++;
          lookups++;
          return fs.lookup(...args);
        },
        async open(...args) { opened++; return fs.open(...args); },
        async release(...args) { closed++; return fs.release(...args); },
      };
      const budget = new Budget({
        command: "diff", args: [], cwd: "/", env: {}, fs: view,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write() {} },
      }, { maxWork: depth + 2 + available });
      try {
        await inspect(budget, path);
        assert.equal(budget.remainingWork, available);
        roots = 0; lookups = 0;
        await assert.rejects(budget.readDiff(path), /work limit exceeded/u);
        const completedPasses = Math.floor(available / passWork);
        let remainder = available % passWork, admitted = 0;
        while (remainder >= admitted + 1) remainder -= ++admitted;
        assert.equal(roots, completedPasses * (ancestors + 1) + admitted);
        assert.equal(lookups, completedPasses * (depth * (depth + 1) / 2 + ancestors)
          + admitted * (admitted - 1) / 2);
        assert.equal(opened, completedPasses);
        assert.equal(closed, opened);
      } finally { await budget.clearInspected(); await budget.close(); }
    });
  }
}

for (const depth of [0, 1, 3]) for (const pass of [1, 2]) {
  test(`retained ancestry checkpoints preserve cancellation: depth ${depth}, pass ${pass}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let directory = "";
    for (let index = 0; index < depth; index++) {
      directory += "/a";
      await mkdirFusePath(fs, directory);
    }
    const path = `${directory}/file`;
    await writeFuseFile(fs, path, new Uint8Array());
    const controller = new AbortController();
    const reason = { cancelled: "ancestry verification" };
    let roots = 0, closed = 0;
    const view: FuseFileSystem = {
      ...fs,
      async getattr(...args) {
        if (args[0] === fs.root) roots++;
        return fs.getattr(...args);
      },
      async lookup(...args) {
        if (args[0] === fs.root) roots++;
        return fs.lookup(...args);
      },
      async release(...args) { closed++; return fs.release(...args); },
    };
    const budget = new Budget({
      command: "diff", args: [], cwd: "/", env: {}, fs: view,
      stdin: toByteSource(""), signal: controller.signal,
      stdout: { async write() {} }, stderr: { async write() {} },
    }, {});
    await inspect(budget, path);
    const passWork = (depth + 1) * (depth + 2) / 2;
    budget.step(4096 - (depth + 2) - (pass - 1) * passWork - 1);
    roots = 0;
    const turn = setImmediate(() => controller.abort(reason));
    try {
      await assert.rejects(budget.readDiff(path), error => error === reason);
      assert.equal(roots, pass === 1 ? 0 : depth + 2);
      assert.equal(closed, pass - 1);
    } finally {
      clearImmediate(turn);
      await budget.clearInspected();
      await budget.close();
    }
  });
}

for (const scenario of ["empty", "short", "stale-before", "stale-open"] as const) {
  test(`budgeted ancestry retains identity checks and closes exactly once: ${scenario}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/a");
    await writeFuseFile(fs, "/a/file", Buffer.from(scenario === "empty" ? "" : "abc"));
    const replaceAncestor = async () => {
      await renameFusePath(fs, "/a", "/old");
      await mkdirFusePath(fs, "/a");
    };
    let opened = 0, closed = 0, reads = 0, guards = 0;
    const view: FuseFileSystem = {
      ...fs,
      async open(...args) {
        const handle = await fs.open(...args);
        opened++;
        if (scenario === "stale-open") await replaceAncestor();
        return handle;
      },
      async getattr(...args) {
        if (args[2]?.expected) guards++;
        return fs.getattr(...args);
      },
      async read(ino, fh, position, length, options) {
        reads++;
        return fs.read(ino, fh, position, Math.min(length, 1), options);
      },
      async release(...args) { closed++; return fs.release(...args); },
    };
    const budget = new Budget({
      command: "diff", args: [], cwd: "/", env: {}, fs: view,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write() {} },
    }, { maxWork: scenario === "empty" ? 9 : 12 });
    try {
      await inspect(budget, "/a/file");
      if (scenario === "stale-before") await replaceAncestor();
      if (scenario.startsWith("stale-")) {
        await assert.rejects(budget.readDiff("/a/file"), /diff input ancestry changed/u);
        assert.equal(reads, 0);
      } else {
        assert.equal(await budget.readDiff("/a/file"), scenario === "empty" ? "" : "abc");
        assert.equal(reads, scenario === "empty" ? 0 : 3);
        assert.equal(guards, 2);
        assert.equal(budget.remainingWork, 0);
      }
      assert.equal(opened, scenario === "stale-before" ? 0 : 1);
      assert.equal(closed, opened);
    } finally { await budget.clearInspected(); await budget.close(); }
  });
}
