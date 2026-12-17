import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createApplyPatchCommands } from "./index.js";
import { fixture, limitDocumentCache, run } from "./helpers.test-support.js";

for (const mode of ["delete", "move", "overwrite"] as const) test(`${mode} snapshots do not spill unused short-line indexes`, async t => {
  limitDocumentCache(t, 32);
  const input = "a\n".repeat(32768);
  const fs = await fixture({ input, ...(mode === "overwrite" ? { dest: "z\n".repeat(32768) } : {}) });
  const scratch = t.mock.method(fs as Required<typeof fs>, "createAnonymous");
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: `*** Begin Patch\n${mode === "delete" ? "*** Delete File: input" : "*** Update File: input\n*** Move to: dest"}\n*** End Patch\n` });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(scratch.mock.callCount(), 0, "byte snapshots fit the shared cache without line-index scratch I/O");
  await assert.rejects(readFuseFile(fs, "/work/input"), { code: "ENOENT" });
  if (mode !== "delete") assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/dest")), input);
});

for (const mode of ["delete", "move", "overwrite"] as const) {
  for (const fault of ["none", "changed", "abort", "short"] as const) test(`${mode} byte snapshot: ${fault}`, async () => {
    const input = Buffer.alloc(32769, Buffer.from([255, 0, 13, 10, 65]));
    const dest = Buffer.alloc(input.length, 120);
    const fs = await fixture({ input, ...(mode === "overwrite" ? { dest } : {}) });
    const parent = await fs.lookup(fs.root, new TextEncoder().encode("work"));
    const target = await fs.lookup(parent.ino, new TextEncoder().encode(mode === "overwrite" ? "dest" : "input"));
    const controller = new AbortController();
    const reason = new Error("cancel byte snapshot");
    let seen = 0, opens = 0, closes = 0;
    const view: typeof fs = { ...fs,
      async open(...args) { opens++; return fs.open(...args); },
      async release(...args) { closes++; return fs.release(...args); },
      async read(ino, handle, position, length, options) {
        if (ino === target.ino) {
          if (position === 0n) seen++;
          if (fault === "abort" && seen === 1) controller.abort(reason);
          if (fault === "short") length = Math.min(length, 2047);
        }
        const bytes = await fs.read(ino, handle, position, length, options);
        if (ino === target.ino && fault === "changed" && seen === 2 && position === 0n) {
          const changed = bytes.slice();
          changed[0] = changed[0]! ^ 1;
          return changed;
        }
        return bytes;
      },
    };
    let stderr = "";
    const operation = Promise.resolve(createApplyPatchCommands()[0]!.execute({
      command: "apply_patch", args: [], cwd: "/work", env: {}, fs: view, signal: controller.signal,
      stdin: toByteSource(`*** Begin Patch\n${mode === "delete" ? "*** Delete File: input" : "*** Update File: input\n*** Move to: dest"}\n*** End Patch\n`),
      stdout: { async write() { assert.ok(fault !== "changed" && fault !== "abort"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    }));
    if (fault === "abort") await assert.rejects(operation, error => error === reason);
    else assert.equal((await operation).exitCode, fault === "changed" ? 1 : 0, stderr);
    assert.equal(closes, opens);
    if (fault === "changed" || fault === "abort") {
      if (fault === "changed") assert.match(stderr, /target bytes changed since preflight/u);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/input")), input);
      if (mode === "overwrite") assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/dest")), dest);
    } else {
      await assert.rejects(readFuseFile(fs, "/work/input"), { code: "ENOENT" });
      if (mode !== "delete") assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/dest")), input);
    }
    await fs.forget(target.ino, 1);
    await fs.forget(parent.ino, 1);
    await fs.destroy();
  });
}
