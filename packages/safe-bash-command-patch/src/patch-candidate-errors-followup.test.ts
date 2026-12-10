import { readFuseDirectory, readlinkFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "safe-bash-contracts";
import { contents, filesystem, replacement, run } from "./helpers.test.js";

for (const atomic of [false, true]) for (const dryRun of [false, true]) {
  for (const parent of [false, true]) {
    test(`followup unused looping candidate parent=${parent}, atomic=${atomic}, dryRun=${dryRun}`, async () => {
      const fs = await filesystem({ a: "old\n", sentinel: "untouched\n" });
      await symlinkFusePath(fs, "unused-long-name", "/work/unused-long-name");
      const link = await statFusePath(fs, "/work/unused-long-name", { followFinal: false });
      const input = replacement.replace("--- target", "--- a").replace("+++ target", `+++ unused-long-name${parent ? "/child" : ""}`);
      const result = await run("patch", ["--batch", "-p0", ...(atomic ? ["--atomic"] : []), ...(dryRun ? ["--dry-run"] : [])], { fs, input });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(await contents(fs, "a"), dryRun ? "old\n" : "new\n");
      assert.equal(await contents(fs, "sentinel"), "untouched\n");
      assert.equal(await readlinkFusePath(fs, "/work/unused-long-name"), "unused-long-name");
      assert.deepEqual(await statFusePath(fs, "/work/unused-long-name", { followFinal: false }), link);
      assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["a", "sentinel", "unused-long-name"]);
    });
  }
  test(`followup selected looping candidate remains forbidden, atomic=${atomic}, dryRun=${dryRun}`, async () => {
    const fs = await filesystem({ sentinel: "untouched\n" });
    await symlinkFusePath(fs, "target", "/work/target");
    const result = await run("patch", [...(atomic ? ["--atomic"] : []), ...(dryRun ? ["--dry-run"] : [])], { fs, input: replacement });
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /symlink/u);
    assert.equal(await readlinkFusePath(fs, "/work/target"), "target");
    assert.equal(await contents(fs, "sentinel"), "untouched\n");
  });
}

test("followup candidate I/O failures are not mistaken for nonexistent paths", async () => {
  const backing = await filesystem({ a: "old\n" });
  const core = backing;
  const fuse = new Proxy(core, {
    get(target, key) {
      if (key === "lookup") return async (...args: Parameters<typeof core.lookup>) => {
        if (new TextDecoder().decode(args[1]) === "unused-long-name") throw new FsError("EIO");
        return target.lookup(...args);
      };
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const result = await run("patch", [], { fs: backing, fuse, input: replacement.replace("--- target", "--- a").replace("+++ target", "+++ unused-long-name") });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /EIO/u);
  assert.equal(await contents(backing, "a"), "old\n");
});
