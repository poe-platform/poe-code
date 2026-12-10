import assert from "node:assert/strict";
import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import test from "node:test";
import { Exclusions } from "../../src/commands/archive/options.js";
import { execute, fixture } from "./zip-standard-flags.helpers.js";

test("archive exclusions have no omitted work quota and honor explicit work", () => {
  assert.equal(new Exclusions(["*"]).maxWork, Infinity);
  assert.throws(() => new Exclusions(["*"], 1).matches("ab"), /work limit/);
});

test("ZIP anonymous staging ignores named collisions and honors explicit member limits", async () => {
  const fs = await fixture();
  for (let index = 1; index <= 65; index++) await mkdirFusePath(fs, `/work/.zip-${index}`);
  for (const options of [{}, { limits: { maxMembers: 1 } }, { limits: { maxTextBytes: 1000 } }]) {
    const result = await execute("zip", fs, ["out.zip", "binary"], options);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  assert.equal((await readFuseDirectory(fs, "/work")).filter(entry => new TextDecoder().decode(entry.name).startsWith(".zip-")).length, 65);
});
