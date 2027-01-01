import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const kind of ["a", "A"]) {
  const pipelineStatus = kind === "a" ? 'declare -a PIPESTATUS=([0]="0")\n' : "";
  test(`declare -${kind}p excludes unrelated names before sorting`, async t => {
    const { shell, commands } = setup();
    t.after(() => shell.dispose());
    let measuring = false;
    commands.register({ name: "measure", execute({ args }) {
      measuring = args[0] === "start";
      return { exitCode: 0 };
    } });
    let unrelatedNames = 0;
    const sort = Array.prototype.sort;
    t.after(() => { Array.prototype.sort = sort; });
    Array.prototype.sort = function(this: unknown[], ...args: Parameters<typeof sort>) {
      if (measuring) unrelatedNames += this.filter(name => typeof name === "string" && (name.startsWith("unused") || name === "opposite")).length;
      return Reflect.apply(sort, this, args);
    };
    const variables = Object.fromEntries(Array.from({ length: 8000 }, (_, i) => [`unused${i}`, "v"]));
    const result = await shell.exec(`declare -${kind} rows; rows[0]=ok; declare -${kind === "a" ? "A" : "a"} opposite; measure start; for i in {1..3}; do declare -${kind}p; done; measure stop`, { state: { cwd: "/", variables } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${pipelineStatus}declare -${kind} rows=([0]="ok"${kind === "A" ? " " : ""})\n`.repeat(3));
    assert.equal(unrelatedNames, 0, "array listings must sort only matching array names");
  });

  for (const [name, script, stdout] of [
    ["sorted names and empty arrays", `declare -${kind} z; declare -${kind} m=(); declare -${kind} a; declare -${kind}p`, `${pipelineStatus}declare -${kind} a\ndeclare -${kind} m=()\ndeclare -${kind} z\n`],
    ["visible local bindings", `declare -${kind} outer hidden; scalar=value; f() { local hidden=value; local -${kind} scalar inner; declare -${kind}p; }; f; declare -${kind}p`, `${pipelineStatus}declare -${kind} inner\ndeclare -${kind} outer\ndeclare -${kind} scalar\n${pipelineStatus}declare -${kind} hidden\ndeclare -${kind} outer\n`],
    ["local-only listings", `declare -${kind} outer; f() { local -${kind} z a; local scalar=value; local -${kind}p; }; f`, `declare -${kind} a\ndeclare -- scalar="value"\ndeclare -${kind} z\n`],
    ["combined attribute filters", `declare -${kind} ordinary; declare -${kind}r ro; declare -${kind}x ex; declare -${kind}rx both; declare -${kind}rxp`, `declare -${kind}rx both\ndeclare -${kind}x ex\ndeclare -${kind}r ro\n`],
    ["explicit operand order", `declare -${kind} a z; scalar=value; declare -${kind}rp z scalar a`, `declare -${kind} z\ndeclare -- scalar="value"\ndeclare -${kind} a\n`],
  ] as const) {
    test(`declare -${kind}p preserves ${name}`, async t => {
      const { shell } = setup();
      t.after(() => shell.dispose());
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdout);
    });
  }
}

test("combined indexed and associative filters list no arrays", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec("declare -a indexed; declare -A associative; declare -aAp");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "");
});
