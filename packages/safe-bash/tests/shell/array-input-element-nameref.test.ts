import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";
import { readExtension } from "../../src/shell/extensions/read/index.js";
import { mapfileExtension } from "../../src/shell/extensions/mapfile/index.js";

// Recorded GNU Bash 5.2.21 behavior: read consumes one record before rejecting
// an element destination; mapfile/readarray reject it without consuming input.
for (const extension of [false, true]) {
  for (const command of ["read -a", "mapfile -t", "readarray -t"]) {
    for (const chained of [false, true]) {
      test(`${command} rejects an element nameref (extension=${extension}, chained=${chained})`, async context => {
        const { shell } = setup({ extensions: extension ? [readExtension(), mapfileExtension()] : [] });
        context.after(() => shell.dispose());
        for (const definition of basicCommands()) shell.register(definition);
        const result = await shell.exec(`a=(one two); declare -n ref='a[0]'; ${chained ? "declare -n outer=ref;" : ""} ${command} ${chained ? "outer" : "ref"}; echo "$? \${a[@]} $ref"; read -r next; echo "next=$next"; read -r ref <<< replacement; echo "$? \${a[@]} $ref"`, { stdin: "x y\nz\n" });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, `1 one two one\nnext=${command === "read -a" ? "z" : "x y"}\n0 replacement two replacement\n`);
        assert.equal(result.stderr, `shell: line 1: ${command.split(" ")[0]}: \`a[0]': not a valid identifier\n`);
      });
    }
  }
}

test("read -a rejects an element nameref with an explicit input descriptor", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (const definition of basicCommands()) shell.register(definition);
  const result = await shell.exec('a=(one two); declare -n ref="a[0]"; read -u 0 -a ref; status=$?; read -r next; echo "$status ${a[@]} $ref $next"; exit "$status"', { stdin: "x y\nz\n" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "1 one two one z\n");
  assert.equal(result.stderr, "shell: line 1: read: `a[0]': not a valid identifier\n");
});
