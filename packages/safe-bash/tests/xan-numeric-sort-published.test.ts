import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { xanCommands } from "../src/commands/xan/index.js";

test("bundled Xan sorts large integer keys through the Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(xanCommands());
  try {
    const original = await shell.exec("xan sort -N -s n <<'INPUT'\nk,n\na,9007199254740993\nb,9007199254740992\na,3\nINPUT");
    assert.equal(original.exitCode, 0, original.stderr);
    assert.equal(original.stderr, "");
    assert.equal(original.stdout, "k,n\na,3\nb,9007199254740992\na,9007199254740993\n");

    for (const sign of ["", "-"]) {
      const lower = sign ? "-9007199254740993" : "9007199254740992";
      const higher = sign ? "-9007199254740992" : "9007199254740993";
      const first = `first,${higher}\n`, second = `second,${higher}\n`, last = `lower,${lower}\n`;
      for (const reverse of [false, true]) {
        const input = new TextEncoder().encode("id,n\n" + (reverse ? last + first + second : first + second + last));
        await writeFuseFile(fs, "/input.csv", input);
        const result = await shell.exec(`xan sort -N -s n ${reverse ? "-R " : ""}input.csv`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "id,n\n" + (reverse ? first + second + last : last + first + second));
        assert.deepEqual(await readFuseFile(fs, "/input.csv"), input);
      }
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
