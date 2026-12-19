import assert from "node:assert/strict";
import test from "node:test";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { setup } from "./helpers.js";

for (const prefix of ["", "other=prefix "]) {
  test(`plain locals do not scan empty callers (${prefix || "no prefix"})`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const counts: number[] = [];
    for (const depth of [0, 40]) {
      const get = Map.prototype.get;
      const has = Map.prototype.has;
      let lookups = 0;
      Map.prototype.get = function (key) {
        if (this.size === 0 && typeof key === "string" && key.startsWith("probe")) lookups++;
        return get.call(this, key);
      };
      Map.prototype.has = function (key) {
        if (this.size === 0 && typeof key === "string" && key.startsWith("probe")) lookups++;
        return has.call(this, key);
      };
      try {
        const result = await shell.exec(`
          recurse() { if (( $1 )); then recurse "$(($1-1))"; else for i in {1..4}; do leaf; done; fi; }
          leaf() { local probe{1..24}; }
          ${prefix}recurse ${depth}
          say "$i \${probe1-unset}"
        `);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "4 unset\n");
      } finally {
        Map.prototype.get = get;
        Map.prototype.has = has;
      }
      counts.push(lookups);
    }
    assert.equal(counts[1], counts[0], `empty-map lookups at depths 0 and 40: ${counts}`);
  });
}

for (const extensions of [[], [arraysExtension()]]) {
  test(`nested locals preserve prefixes through subshells and clean up on return (arrays=${extensions.length})`, async context => {
    const { shell } = setup({ extensions });
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      probe=global
      leaf() { local probe; say "\${probe-unset}"; }
      inner() { local probe; leaf; return 7; }
      outer() {
        local probe
        leaf
        (probe=child inner; leaf)
        say "$probe"
        probe=inner inner
        say "$?:$probe"
        inner
        say "$?:$probe"
      }
      probe=prefix outer
      leaf
      say "$probe"
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "prefix\nchild\nprefix\nprefix\ninner\n7:prefix\nprefix\n7:prefix\nunset\nglobal\n");
  });

  test(`removing a function prefix stops local inheritance (arrays=${extensions.length})`, async context => {
    const { shell } = setup({ extensions });
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      probe=global
      leaf() { local probe; say "\${probe-unset}"; }
      outer() { leaf; unset probe; leaf; say "$probe"; }
      probe=prefix outer
      leaf
      say "$probe"
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "prefix\nunset\nglobal\nunset\nglobal\n");
  });
}
