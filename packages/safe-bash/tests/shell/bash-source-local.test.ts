import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded with Bash 5.2.21, LC_ALL=C, sourcing /dev/stdin.
const cases: { cmd: string; stdin: string; stdout: string; stderr: string; status: number }[] =
  JSON.parse(readFileSync(new URL("./bash-source-local-cases.json", import.meta.url), "utf8"));

for (const middleware of [false, true]) {
  for (const expected of cases) {
    test(`BASH_SOURCE local recovery: ${expected.stdin.trim()}, middleware=${middleware}`, async t => {
      const { shell } = setup({ cwd: "/", env: { LC_ALL: "C" } });
      for (const command of basicCommands()) shell.register(command);
      t.after(() => shell.dispose());
      if (middleware) shell.use((_context, next) => next());
      const result = await shell.exec(expected.cmd, { stdin: expected.stdin });
      assert.equal(result.stdout, expected.stdout);
      assert.equal(result.stderr, expected.stderr);
      assert.equal(result.exitCode, expected.status);
    });
  }
}
