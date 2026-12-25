import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createApplyPatchCommand, createApplyPatchCommands } from "./index.js";
import { fixture, run } from "./helpers.test-support.js";
import { PathIndex } from "./path-index.js";
import { Work } from "./shared.js";

const additions = (count: number) => `*** Begin Patch\n${Array.from({ length: count }, (_, index) =>
  `*** Add File: f${String(index).padStart(4, "0")}\n+new\n`).join("")}*** End Patch\n`;

test("independent targets require linear work at fixed path length", async t => {
  let units = 0;
  const step = Work.prototype.step;
  t.mock.method(Work.prototype, "step", function(this: Work, amount = 1) {
    step.call(this, amount);
    units += amount;
  });
  let previous = 0;
  for (const count of [32, 64, 128]) {
    const fs = await fixture();
    try {
      units = 0;
      const result = await run("apply_patch", [additions(count)], { fs, commands: createApplyPatchCommands(), stdin: "" });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(units < count * 600, `${count} independent targets consumed ${units} work units`);
      if (previous) assert.ok(units < previous * 2.1, `doubling targets grew work from ${previous} to ${units}`);
      previous = units;
    } finally { await fs.destroy(); }
  }
});

test("1,000 independent additions fit a finite linear budget", async () => {
  const fs = await fixture();
  try {
    const result = await run("apply_patch", [additions(1000)], {
      fs, commands: createApplyPatchCommands({ limits: { maxWork: 600_000 } }), stdin: "",
    });
    assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: "Success. Updated the following files:\n"
      + Array.from({ length: 1000 }, (_, index) => `A f${String(index).padStart(4, "0")}\n`).join("") });
    for (let index = 0; index < 1000; index++) {
      assert.equal(Buffer.from(await readFuseFile(fs, `/work/f${String(index).padStart(4, "0")}`)).toString(), "new\n");
    }
  } finally { await fs.destroy(); }
});

for (const [first, second] of [["a", "ab"], ["α", "αβ"]]) {
  test(`component prefixes ${first}/${second} stay in the same preflight group`, async () => {
    const fs = await fixture({ [second!]: "present\n" });
    try {
      const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(), stdin:
        `*** Begin Patch\n*** Add File: ${first}\n+new\n*** Update File: ${second}\n@@\n-absent\n+new\n*** End Patch\n` });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /expected context not found/);
      assert.equal(result.stdout, "");
      await assert.rejects(readFuseFile(fs, `/work/${first}`), { code: "ENOENT" });
      assert.equal(Buffer.from(await readFuseFile(fs, `/work/${second}`)).toString(), "present\n");
      const added = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(), stdin:
        `*** Begin Patch\n*** Add File: ${first}\n+new\n*** Add File: ${second}\n+new\n*** End Patch\n` });
      assert.deepEqual(added, { exitCode: 0, stdout: `Success. Updated the following files:\nA ${first}\nA ${second}\n`, stderr: "" });
      for (const path of [first, second]) assert.equal(Buffer.from(await readFuseFile(fs, `/work/${path}`)).toString(), "new\n");
    } finally { await fs.destroy(); }
  });
}

test("a previous descendant ends the group at the first overlap", async () => {
  const fs = await fixture();
  try {
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(), stdin:
      "*** Begin Patch\n*** Add File: a/child\n+first\n*** Add File: a\n+second\n*** Add File: later\n+third\n*** End Patch\n" });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /operation 2; prior changes may remain: target is not a regular file: a/);
    assert.equal(result.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/a/child")).toString(), "first\n");
    await assert.rejects(readFuseFile(fs, "/work/later"), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});

for (const operation of ["add", "overlaps"] as const) for (const failure of ["budget", "cancel", "yield"] as const) {
  test(`path index ${operation} stops before preflight on ${failure}`, async t => {
    const memory = await fixture();
    const controller = new AbortController(), reason = new Error("cancel path indexing");
    const directory = "d/".repeat(32), name = "x".repeat(8192);
    const second = `/work/${directory}${name}2`;
    let indexing = false, indexedUnits = 0, armed = false, fsCalls = 0, stdout = "", stderr = "";
    const handles = new Set<unknown>();
    const fs = { ...memory,
      async lookup(...args: Parameters<typeof memory.lookup>) { fsCalls++; return memory.lookup(...args); },
      async createAnonymous(...args: Parameters<NonNullable<typeof memory.createAnonymous>>) {
        const entry = await memory.createAnonymous!(...args);
        handles.add(entry.fh);
        return entry;
      },
      async release(...args: Parameters<typeof memory.release>) { handles.delete(args[1]); await memory.release(...args); },
    };
    const original: (this: PathIndex, path: string) => Promise<boolean | void> = PathIndex.prototype[operation];
    t.mock.method(PathIndex.prototype, operation, async function(this: PathIndex, path: string) {
      // The second lookup walks the common prefix already retained by the first add.
      indexing = operation === "add" || path === second;
      try { return await original.call(this, path); }
      finally { indexing = false; }
    });
    const step = Work.prototype.step;
    t.mock.method(Work.prototype, "step", function(this: Work, amount = 1) {
      if (indexing && !armed) {
        armed = true;
        if (failure === "budget") step.call(this, this.limits.maxWork - Reflect.get(this, "units") - 32);
        if (failure === "yield") {
          Reflect.set(this, "nextYield", Reflect.get(this, "units") + 32);
          setImmediate(() => controller.abort(reason));
        }
      }
      step.call(this, amount);
      if (indexing) {
        indexedUnits += amount;
        if (failure === "cancel" && indexedUnits >= 32) controller.abort(reason);
      }
    });
    try {
      const result = Promise.resolve(createApplyPatchCommand({ limits: { maxWork: 10_000_000 } }).execute({
        command: "apply_patch", args: [`*** Begin Patch\n*** Add File: ${directory}${name}1\n+new\n*** Add File: ${directory}${name}2\n+new\n*** End Patch\n`],
        cwd: "/work", env: {}, fs, signal: controller.signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += Buffer.from(bytes); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes); } },
      }));
      if (failure === "budget") {
        assert.equal((await result).exitCode, 1);
        assert.match(stderr, /maxWork limit exceeded/);
      } else await assert.rejects(result, error => error === reason);
      assert.equal(armed, true);
      assert.ok(indexedUnits > 0 && indexedUnits <= 64, `stopped after ${indexedUnits} index work units`);
      assert.equal(fsCalls, 0, "interrupted grouping must not inspect or publish targets");
      assert.equal(stdout, "");
      assert.equal(handles.size, 0, "release staged storage on interruption");
      assert.deepEqual(await readFuseDirectory(memory, "/work"), []);
    } finally { await memory.destroy(); }
  });
}
