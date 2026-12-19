import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const size of [10, 128]) {
  test(`pipeline stages do not copy ${size} unchanged declaration attributes`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const session = shell.createSession();
    const setupResult = await session.exec(`declare -i item{1..${size}}`);
    assert.deepEqual([setupResult.stdout, setupResult.stderr, setupResult.exitCode], ["", "", 0]);
    const iterate = Map.prototype[Symbol.iterator];
    let visits = 0;
    Map.prototype[Symbol.iterator] = function (this: Map<string, string>) {
      if (this.get("item1") === "i") visits += this.size;
      return iterate.call(this);
    };
    try {
      for (const [pipeline, repetitions] of [[": | :", 1], [": | :", 8], [": | : | :", 8]] as const) {
        visits = 0;
        const result = await session.exec(`for i in {1..${repetitions}}; do ${pipeline}; done; say "\${item1-unset}"`);
        assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["unset\n", "", 0]);
        assert.equal(visits, 0, `${pipeline}, ${repetitions} repetitions must not walk the declaration table`);
      }
    } finally {
      Map.prototype[Symbol.iterator] = iterate;
    }
  });
}

for (const [declaration, mutation, value, child, parent] of [
  ["declare -i item", "declare +i item", "3+4", "3+4", "7"],
  ["declare item", "declare -i item", "3+4", "7", "3+4"],
  ["declare -u item", "declare +u item; declare -l item", "MiXeD", "mixed", "MIXED"],
  ["declare -i item", "unset item", "3+4", "3+4", "7"],
] as const) {
  test(`pipeline ${mutation} preserves parent and sibling attributes`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`${declaration}
{ ${mutation}; item=${value}; say "$item" >&2; say ready; } | { read -r ready; item=${value}; say "$item"; }
item=${value}; say "$item"`, { stdin: "" });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`${parent}\n${parent}\n`, `${child}\n`, 0]);
  });
}

test("parent declaration changes reach subsequent pipelines", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`declare -i item
: | { item=3+4; say "$item"; }
declare +i item; declare -u item
: | { item=mixed; say "$item"; }
declare +u item; declare -l item
: | { item=MIXED; say "$item"; }`);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["7\nMIXED\nmixed\n", "", 0]);
});

test("lastpipe parent declarations preserve running child attributes", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  let markChanged!: () => void;
  const changed = new Promise<void>(resolve => { markChanged = resolve; });
  shell.register({ name: "wait-change", async execute() { await changed; return { exitCode: 0 }; } });
  shell.register({ name: "changed", execute() { markChanged(); return { exitCode: 0 }; } });
  const result = await shell.exec(`declare -i item
shopt -s lastpipe
{ wait-change; item=3+4; say "$item" >&2; } | { declare +i item; changed; }
item=3+4; say "$item"`, { stdin: "" });
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["3+4\n", "7\n", 0]);
});
