import assert from "node:assert/strict";
import test from "node:test";
import { LocalVariables } from "../../src/shell/runtime.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { setup } from "./helpers.js";

for (const depth of [1, 40]) {
  test(`global declaration batches bound local-frame probes at depth ${depth}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const has = LocalVariables.prototype.has;
    const keys = LocalVariables.prototype.keys;
    let probes = 0;
    LocalVariables.prototype.has = function (name) { probes++; return has.call(this, name); };
    LocalVariables.prototype.keys = function () { probes += this.size; return keys.call(this); };
    try {
      const names = Array.from({ length: 100 }, (_, index) => `probe${index}=ok`).join(" ");
      const result = await shell.exec(`
        declare -i num=1
        recurse() {
          local level=$1
          if (( $1 )); then recurse "$(($1-1))"
          else for j in {1..3}; do declare -g ${names}; done; fi
        }
        recurse ${depth}
        say "$probe0 $probe99"
      `);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "ok ok\n");
    } finally {
      LocalVariables.prototype.has = has;
      LocalVariables.prototype.keys = keys;
    }
    assert.ok(probes <= 600 + 10 * (depth + 1), `${probes} local-frame probes for 300 global assignments`);
  });
}

for (const extensions of [[], [arraysExtension()]]) {
  test(`global declarations refresh saved bindings across scopes (arrays=${extensions.length})`, async context => {
    const { shell } = setup({ extensions });
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      value=global
      inner() {
        declare -g value=before
        local value=inner
        declare -g value=changed value+=_again
        say "$value"
        unset value
        declare -g value=removed
        say "\${value-unset}"
        local value=new_local
        declare -g value=final
        say "$value"
      }
      outer() {
        local value=outer
        inner
        say "$value"
        (declare -g value=child; say "$value")
        say "$value"
      }
      outer
      say "$value"
      declare -g value=after
      say "$value"
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "inner\nunset\nnew_local\nouter\nouter\nouter\nfinal\nafter\n");
  });

  test(`global declarations preserve temporary assignment ordering (arrays=${extensions.length})`, async context => {
    const { shell } = setup({ extensions });
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      value=global
      inner() {
        local value=inner
        value=temporary declare -g value=changed value+=_again
        say "$value"
      }
      outer() { local value=outer; value=prefix inner; say "$value"; }
      value=caller outer
      say "$value"
      value=temporary declare -g value=after
      say "$value"
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "inner\nouter\nchanged_again\nafter\n");
  });
}
