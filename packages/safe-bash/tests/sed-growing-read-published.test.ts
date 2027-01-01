import assert from "node:assert/strict";
import test from "node:test";
import { sedCommands } from "../src/commands/sed/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";

// Recorded GNU sed 4.9 output, exercised through the bundled command.
for (const writer of ["w", "W"]) for (const separator of ["\n", "\0"]) {
  for (const terminated of [false, true]) for (const named of [false, true]) {
    test(`bundled sed R observes ${writer}: separator=${JSON.stringify(separator)}, terminated=${terminated}, named=${named}`, async t => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(sedCommands());
      t.after(async () => { await shell.dispose(); await fs.destroy(); });
      const input = `a${separator}b${terminated ? separator : ""}`;
      await writeFuseFile(fs, "/input", Buffer.from(input));
      const result = await shell.exec(`sed -nu ${separator === "\0" ? "-z " : ""}-e '${writer} out' -e 'R out'${named ? " input" : ""}`, { stdin: named ? "" : input });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, input);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), input);
      assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), input);
    });
  }
}
