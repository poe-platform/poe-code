import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command} from "./index.js";

for (const command of [".once", ".output", ".out"]) {
  for (const operand of ['""', "''", "", "stdout"]) {
    const empty = operand === '""' || operand === "''";
    for (const prior of empty ? ["", ".output /previous\n.print before\n", ".once /previous\n"] : [""]) {
      test(`${command} ${operand} after ${JSON.stringify(prior)}`, async () => {
        const fs = createMemoryFuseFileSystem();
        let stdout = "", stderr = "";
        const result = await createSqlite3Command().execute({
          command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {}, fs: fs,
          stdin: toByteSource(`${prior}${command} ${operand}\n.print x\n.print y\n`),
          signal: new AbortController().signal,
          stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
          stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
        });
        assert.equal(result.exitCode, empty ? 1 : 0);
        assert.equal(stderr, empty ? 'Error: cannot open ""\nError: cannot write to ""\n' : "");
        assert.equal(stdout, "x\ny\n");
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), prior ? ["previous"] : []);
        if (prior) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/previous")), prior.includes("before") ? "before\n" : "");
      });
    }
  }
}
