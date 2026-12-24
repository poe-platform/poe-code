import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const exitCode of [0, 7]) {
  test(`array split memoization ends with each execution (exit ${exitCode})`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const value = "first second";
    const split = String.prototype.split;
    let splits = 0;
    context.mock.method(String.prototype, "split", function(this: string, separator: string | RegExp, limit?: number) {
      if (this === value) splits++;
      return Reflect.apply(split, this, [separator, limit]);
    });
    const source = "for i in 1 2 3; do eval 'rows=($x) # execution-split-cache'; done; args \"${rows[@]}\"" + (exitCode ? "; exit 7" : "");
    for (let invocation = 1; invocation <= 2; invocation++) {
      const result = await shell.exec(source, { env: { x: value } });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exitCode, '["first","second"]', ""]);
      assert.equal(splits, invocation, "reuse within an execution, split again in the next execution");
    }
  });
}

test("repeated array assignments split updated values and handle empty inputs", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    for x in 'first second' 'third' '' '  fourth\tfifth\n'; do
      eval 'rows=($x) # updated-split-cache'
      args "\${rows[@]}"
    done
  `);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '["first","second"]["third"][]["fourth","fifth"]', ""]);
});

test("array split fallback does not memoize discarded fields", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const value = Array.from({ length: 1501 }, (_, index) => `field${index}`).join(" ");
  const split = String.prototype.split;
  let splits = 0;
  context.mock.method(String.prototype, "split", function(this: string, separator: string | RegExp, limit?: number) {
    if (this === value) splits++;
    return Reflect.apply(split, this, [separator, limit]);
  });
  const result = await shell.exec("for i in 1 2; do eval 'rows=($x) # discarded-split-cache'; done; say \"${#rows[@]}:${rows[0]}:${rows[1500]}\"", { env: { x: value } });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "1501:field0:field1500\n", ""]);
  assert.ok(splits >= 2, "rejected fast splits must be recomputed, including fallback retries");
});
