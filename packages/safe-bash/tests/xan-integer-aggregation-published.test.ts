import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, xanCommands } from "../src/index.js";

test("bundled Xan aggregates signed 64-bit integers through the public Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(xanCommands());
  try {
    for (const [values, expected] of [
      ["9007199254740993\n2", "9007199254740995"],
      ["-9007199254740993\n-2", "-9007199254740995"],
      ["9007199254740993\n-9007199254740992\n7", "8"],
      ["9223372036854775807\n-9223372036854775808", "-1"],
      ["1.25\n2\n3e-1", "3.55"],
    ]) {
      const result = await shell.exec(`xan agg 'sum(n)' <<'INPUT'\nn\n${values}\nINPUT`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `sum(n)\n${expected}\n`, ""]);
    }
    const input = new TextEncoder().encode("n\n9007199254740993\n9007199254740992\n");
    await writeFuseFile(fs, "/input.csv", input);
    const result = await shell.exec("xan agg 'min(n) as lo, max(n) as hi, sum(n+0) as total' input.csv > result.csv");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result.csv")),
      "lo,hi,total\n9007199254740992,9007199254740993,18014398509481985\n");
    assert.deepEqual(await readFuseFile(fs, "/input.csv"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
