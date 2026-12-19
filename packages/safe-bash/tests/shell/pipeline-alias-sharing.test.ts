import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("inactive alias iteration does not grow with pipeline stages", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const aliases = Object.fromEntries(Array.from({ length: 128 }, (_, index) => [`tool${index}`, "echo"]));
  const iterate = Map.prototype[Symbol.iterator];
  let passes = 0;
  Map.prototype[Symbol.iterator] = function (this: Map<string, string>) {
    if (this.get("tool0") === "echo") passes++;
    return iterate.call(this);
  };
  const counts: number[] = [];
  try {
    for (const [command, repetitions] of [[":", 8], [": | :", 1], [": | :", 8], [": | : | :", 8]]) {
      passes = 0;
      const result = await shell.exec(`for i in {1..${repetitions}}; do ${command}; done`, { state: { cwd: "/", aliases } });
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 0]);
      counts.push(passes);
    }
  } finally {
    Map.prototype[Symbol.iterator] = iterate;
  }
  assert.deepEqual(counts, [counts[0], counts[0], counts[0], counts[0]], "stages must share the unchanged alias table");
});

for (const [mutation, expected] of [
  ["alias tool='echo child'", "child\n"],
  ["unalias tool", "function\n"],
  ["unalias -a", "function\n"],
]) {
  test(`pipeline ${mutation} stays private when expansion is enabled later`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    for (const command of basicCommands()) shell.register(command);
    context.after(() => shell.dispose());
    const result = await shell.exec(`tool() { echo function; }
alias tool='echo parent'
{ ${mutation}; shopt -s expand_aliases; eval 'tool' >&2; echo ready; } | { read -r ready; shopt -s expand_aliases; eval 'tool'; }
shopt -s expand_aliases
tool`, { stdin: "" });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["parent\nparent\n", expected, 0]);
  });
}

test("lastpipe parent mutation preserves the running child's aliases", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  for (const command of basicCommands()) shell.register(command);
  context.after(() => shell.dispose());
  let markChanged!: () => void;
  const changed = new Promise<void>(resolve => { markChanged = resolve; });
  shell.register({ name: "wait-change", async execute() { await changed; return { exitCode: 0 }; } });
  shell.register({ name: "changed", execute() { markChanged(); return { exitCode: 0 }; } });
  const result = await shell.exec(`alias tool='echo original'
shopt -s lastpipe
{ wait-change; shopt -s expand_aliases; eval 'tool' >&2; } | { alias tool='echo updated'; changed; }
shopt -s expand_aliases
tool`, { stdin: "" });
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["updated\n", "original\n", 0]);
});
