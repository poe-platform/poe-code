import assert from "node:assert/strict";
import test from "node:test";
import { symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { fixture, run } from "./helpers.js";

for (const [command, flags] of [["readlink", ["-f"]], ["realpath", []], ["realpath", ["-E"]]] as const) {
  test(`${command} ${flags.join(" ")} resolves dangling symlink chains`, async () => {
    const fs = await fixture({ "sub/present": "content" });
    await symlinkFusePath(fs, "sub/missing.txt", "/work/link1");
    await symlinkFusePath(fs, "link1", "/work/link2");
    await symlinkFusePath(fs, "/work/link2", "/work/absolute");
    for (const operand of ["link1", "link1/", "link2", "absolute"]) {
      const result = await run(command, [...flags, operand], { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "/work/sub/missing.txt\n");
    }
    await symlinkFusePath(fs, "absent/missing", "/work/bad");
    await symlinkFusePath(fs, "cycle", "/work/cycle");
    for (const operand of ["bad", "cycle", "sub/present/child", "link1/.."])
      assert.equal((await run(command, [...flags, operand], { fs })).exitCode, 1, operand);
    assert.equal((await run(command, ["-e", "link1"], { fs })).exitCode, 1);
  });
}
