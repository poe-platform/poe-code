import assert from "node:assert/strict";
import test from "node:test";
import { predicateCommands } from "../../src/commands/predicates.js";
import { setup } from "./helpers.js";

for (const mode of ["conditional", "command", "middleware"] as const) {
  test(`option predicates have bounded accessor construction (${mode})`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    for (const command of predicateCommands()) shell.register(command);
    if (mode === "middleware") shell.use((_context, next) => next());
    const predicate = mode === "conditional" ? "[[ -o history ]]" : "test -o history";
    const originalSet = Map.prototype.set;
    let entries = 0;
    Map.prototype.set = function (key, value) {
      if (value && typeof value === "object" && Object.getOwnPropertyDescriptor(value, "enabled")?.get) entries++;
      return originalSet.call(this, key, value);
    };
    try {
      const counts: number[] = [];
      for (const count of [1, 20]) {
        entries = 0;
        const result = await shell.exec(`set -o history; for ((i=0;i<${count};i++)); do ${Array(10).fill(predicate).join(" && ")} || break; done; say "$i"`);
        assert.equal(result.stdout, `${count}\n`);
        assert.equal(result.stderr, "");
        assert.equal(result.exitCode, 0);
        counts.push(entries);
      }
      assert.equal(counts[1], counts[0], `accessor entries grew from ${counts[0]} to ${counts[1]}`);
    } finally {
      Map.prototype.set = originalSet;
    }
  });
}

test("conditional options read live values, defaults and only known set options", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    [[ -o braceexpand && -o hashall && ! -o nounset && ! -o history ]]; say "$?"
    set -u -o history; [[ -o nounset && -o history ]]; say "$?"
    set +u +o history; [[ ! -o nounset && ! -o history ]]; say "$?"
    set +B +h; [[ ! -o braceexpand && ! -o hashall ]]; say "$?"
    set -B -h; [[ -o braceexpand && -o hashall ]]; say "$?"
    shopt -s nullglob; [[ ! -o nullglob && ! -o sourcepath && ! -o cwd && ! -o constructor && ! -o __proto__ && ! -o missing ]]; say "$?"
    (set -u +B; [[ -o nounset && ! -o braceexpand ]]; say "$?")
    [[ ! -o nounset && -o braceexpand ]]; say "$?"
    f() { local -; set -u +h; [[ -o nounset && ! -o hashall ]]; say "$?"; }
    f; [[ ! -o nounset && -o hashall ]]; say "$?"
  `);
  assert.equal(result.stdout, "0\n".repeat(10));
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("extension options override defaults and remain isolated in subshells", async context => {
  const { shell } = setup({ extensions: [{ name: "options", create: () => ({
    builtins: [],
    options: [{ name: "braceexpand", enabled: false }, { name: "custom", enabled: true }],
  }) }] });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    [[ ! -o braceexpand && -o custom ]]; say "$?"
    set -o braceexpand +o custom; [[ -o braceexpand && ! -o custom ]]; say "$?"
    (set +o braceexpand -o custom; [[ ! -o braceexpand && -o custom ]]; say "$?")
    [[ -o braceexpand && ! -o custom ]]; say "$?"
  `);
  assert.equal(result.stdout, "0\n".repeat(4));
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});
