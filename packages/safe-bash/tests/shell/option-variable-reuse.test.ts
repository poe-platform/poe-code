import assert from "node:assert/strict";
import test from "node:test";
import type { ShellExtensionInstance } from "../../src/shell/extensions.js";
import { setup } from "./helpers.js";

for (const [variable, expected] of [
  ["SHELLOPTS", "braceexpand:hashall"],
  ["BASHOPTS", "globskipdots:patsub_replacement:sourcepath"],
] as const) {
  test(`${variable} reuses serialization within words and across unchanged commands`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const sort = Array.prototype.sort;
    let sorts = 0;
    context.after(() => { Array.prototype.sort = sort; });
    Array.prototype.sort = function (compare) {
      if (this.includes(expected.split(":")[0])) sorts++;
      return sort.call(this, compare);
    };
    const counts: number[] = [];
    for (const iterations of [1, 20]) {
      sorts = 0;
      const result = await shell.exec(`
        saved=$${variable}
        for ((i=0;i<${iterations};i++)); do
          value=${`$${variable}:`.repeat(8)}
          : "$${variable}"
        done
        say "$i|$saved|$value"
      `);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${iterations}|${expected}|${`${expected}:`.repeat(8)}\n`);
      counts.push(sorts);
    }
    assert.equal(counts[1], counts[0], `serialization sorts grew from ${counts[0]} to ${counts[1]}`);
  });
}

test("cached option variables follow flags, local restoration and subshell transitions", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    say "$SHELLOPTS"
    set -uC; say "$SHELLOPTS"
    f() { local -; set +u -f; say "$SHELLOPTS"; }
    f; say "$SHELLOPTS"
    (say "$SHELLOPTS"; set +C -o pipefail; say "$SHELLOPTS")
    say "$SHELLOPTS"
    value=$(set +uC; say "$SHELLOPTS"); say "$value|$SHELLOPTS"
    set +uC; set +Bh; say "<$SHELLOPTS>"
    set -Bh; say "$SHELLOPTS"
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, [
    "braceexpand:hashall",
    "braceexpand:hashall:noclobber:nounset",
    "braceexpand:hashall:noclobber:noglob",
    "braceexpand:hashall:noclobber:nounset",
    "braceexpand:hashall:noclobber:nounset",
    "braceexpand:hashall:nounset:pipefail",
    "braceexpand:hashall:noclobber:nounset",
    "braceexpand:hashall|braceexpand:hashall:noclobber:nounset",
    "<>",
    "braceexpand:hashall",
    "",
  ].join("\n"));
});

test("cached extension options preserve overrides, sorted output and scope restoration", async context => {
  const { shell } = setup({ extensions: [{ name: "options", create: () => ({
    builtins: [],
    options: [{ name: "zeta", enabled: true }, { name: "braceexpand", enabled: false }, { name: "alpha", enabled: false }],
    shoptOptions: [{ name: "zeta", enabled: true }, { name: "alpha", enabled: false }],
    fork(): ShellExtensionInstance {
      return { ...this, options: this.options!.map(option => ({ ...option })), shoptOptions: this.shoptOptions!.map(option => ({ ...option })) };
    },
  }) }] });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    say "$SHELLOPTS|$BASHOPTS"
    set +o zeta -o alpha -o braceexpand; shopt -u zeta; shopt -s alpha sourcepath
    say "$SHELLOPTS|$BASHOPTS"
    f() { local -; set +o alpha +o braceexpand -o zeta; say "$SHELLOPTS"; }
    f; say "$SHELLOPTS"
    (set +o alpha; shopt -u alpha sourcepath; say "$SHELLOPTS|$BASHOPTS")
    say "$SHELLOPTS|$BASHOPTS"
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, [
    "hashall:zeta|globskipdots:patsub_replacement:sourcepath:zeta",
    "alpha:braceexpand:hashall|alpha:globskipdots:patsub_replacement:sourcepath",
    "hashall:zeta",
    "alpha:braceexpand:hashall",
    "braceexpand:hashall|globskipdots:patsub_replacement",
    "alpha:braceexpand:hashall|alpha:globskipdots:patsub_replacement:sourcepath",
    "",
  ].join("\n"));
});
