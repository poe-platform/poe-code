import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { Budget, inspect } from "./shared.js";

test("retained reads preserve raw pathname bytes and input budgets", async t => {
  const fs = createMemoryFuseFileSystem();
  const file = new BytePath(Uint8Array.of(47, 255, 47, 102));
  await mkdirFusePath(fs, "/raw");
  await writeFuseFile(fs, "/raw/f", Buffer.from("abc"));
  const lookup = fs.lookup;
  t.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) => lookup(parent, name.length === 1 && name[0] === 255 ? Buffer.from("raw") : name, options));
  const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal,
  }, { maxInputBytes: 3 });
  try {
    assert.equal((await inspect(budget, file, "follow"))?.type, "file");
    assert.equal(await budget.readDiff(file), "abc");
    await assert.rejects(budget.readDiff(file), /input byte limit exceeded/u);
  } finally { await budget.clearInspected(); await budget.close(); }
});
