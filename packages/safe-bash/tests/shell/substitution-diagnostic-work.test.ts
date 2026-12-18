import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const form of ["dollar", "backtick"]) {
  for (const body of [
    `false && ${": && ".repeat(64)}:; say ok`,
    `say ok; exit 0; ${":; ".repeat(64)}`,
  ]) test(`${form} substitution does not rebuild diagnostic maps for skipped commands: ${body.slice(0, 18)}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const substitution = form === "dollar" ? `$(${body})` : `\`${body}\``;
    let writes = 0;
    const set = Map.prototype.set;
    context.mock.method(Map.prototype, "set", function(this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (typeof key === "object" && key !== null && "kind" in key && key.kind === "simple" && typeof value === "number") writes++;
      return set.call(this, key, value);
    });
    const counts: number[] = [];
    for (const iterations of [1, 5]) {
      writes = 0;
      const result = await shell.exec(`for i in {1..${iterations}}; do result=${substitution}; done; say "$result"`);
      counts.push(writes);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "ok\n", ""]);
    }
    assert.equal(counts[1], counts[0], "additional invocations must reuse parsed diagnostic maps");
  });
}

for (const [substitution, relativeLine] of [
  ['$( :\n\n say "$(nul)" )', 3],
  ['` :\n\n say "$(nul)" `', 4],
] as const) test(`nested substitution warnings retain caller offsets: ${substitution}`, async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  commands.register({ name: "nul", async execute({ stdout }) {
    await stdout.write(Uint8Array.of(65, 0, 66));
    return { exitCode: 0 };
  } });
  for (const callerLine of [1, 4]) {
    const result = await shell.exec(`${"\n".repeat(callerLine - 1)}value=${substitution}; say "$value"`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
      0, "AB\n",
      `shell: line ${callerLine + relativeLine}: warning: command substitution: ignored null byte in input\n`,
    ]);
  }
});
