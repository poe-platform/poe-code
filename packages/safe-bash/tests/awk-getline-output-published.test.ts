import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { awkCommands } from "../src/commands/awk/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

// GNU Awk 5.2.1, LC_ALL=C: getline observes existing file bytes; only an
// explicit publication boundary makes these small output records visible.
for (const redirect of [">", ">>"]) for (const initial of ["", "old\n"]) {
  for (const boundary of ["", "fflush(out);"]) {
    test(`bundled awk getline: ${redirect}, initial=${JSON.stringify(initial)}, boundary=${boundary || "none"}`, async t => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
      t.after(async () => { await shell.dispose(); await fs.destroy(); });
      await writeFuseFile(fs, "/out", Buffer.from(initial));
      const result = await shell.exec(`awk -v out=out 'BEGIN { print "a" ${redirect} out; ${boundary} print (getline x < out),x }'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        [0, redirect === ">>" && initial ? "1 old\n" : boundary ? "1 a\n" : "0 \n", ""]);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), `${redirect === ">>" ? initial : ""}a\n`);
    });
  }
}

test("bundled awk append leaves its new record buffered and preserves the EOF target", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/out", Buffer.from("old\n"));
  const result = await shell.exec(`awk -v out=out 'BEGIN { print "a" >> out; print (getline x < out),x; print (getline x < out),x }'`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "1 old\n0 old\n", ""]);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "old\na\n");
});
