import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { parseMode } from "./mode.js";
import { run, seed } from "./test-helpers.js";

for (const [mode, file, directory, directoryMask] of [
  ["755", 0o755, 0o755, 0o1777],
  ["0755", 0o755, 0o755, 0o1777],
  ["00755", 0o755, 0o755, 0o7777],
  ["=755", 0o755, 0o755, 0o7777],
  ["2755", 0o2755, 0o2755, 0o3777],
  ["4755", 0o4755, 0o4755, 0o5777],
  ["u=rwx,g=rx,o=rx", 0o755, 0o755, 0o1777],
  ["a=rx", 0o555, 0o555, 0o1777],
  ["u=rwx,g=u,o=g", 0o777, 0o777, 0o1777],
  ["u=rwxs,g=rx,o=rx", 0o4755, 0o4755, 0o5777],
  ["u=rwx,g=rxs,o=rx", 0o2755, 0o2755, 0o3777],
  ["u+s,u=rwx,g=rx,o=rx", 0o755, 0o4755, 0o5777],
  ["g+s,u=rwx,g=rx,o=rx", 0o755, 0o2755, 0o3777],
  ["u=rwx,g=rx,o=rx,u-s", 0o755, 0o755, 0o5777],
  ["u=rwx,g=rx,o=rx,g-s", 0o755, 0o755, 0o3777],
  ["u=rwx,g=rx,o=rx,a-s", 0o755, 0o755, 0o7777],
  ["+755", 0o755, 0o755, 0o755],
  ["-6000", 0, 0, 0o6000],
] as const) {
  test(`install mode preserves only unmentioned directory set-ID bits: ${mode}`, async () => {
    assert.deepEqual(parseMode(mode), { file, directory, directoryMask });
    const fs = await seed();
    for (const initial of [0o2775, 0o4775, 0o7775]) {
      const path = `/dir-${initial}`;
      await mkdirFusePath(fs, path, { mode: initial });
      assert.equal((await statFusePath(fs, path)).mode! & 0o7777, initial);
      assert.deepEqual(await run(["-d", "-m", mode, path], fs), { exitCode: 0, stdout: "", stderr: "" });
      assert.equal((await statFusePath(fs, path)).mode! & 0o7777, initial & ~directoryMask | directory);
    }
    assert.deepEqual(await run(["-d", "-m", mode, "new"], fs), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, "/new")).mode! & 0o7777, directory);
    assert.deepEqual(await run(["-m", mode, "source", "target"], fs), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, "/target")).mode! & 0o7777, file);
  });
}
