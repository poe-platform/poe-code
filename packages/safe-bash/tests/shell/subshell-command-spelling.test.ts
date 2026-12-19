import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { basicCommands } from "../../src/commands/basic.js";

for (const iterations of [1, 8]) {
  test(`subshell spelling visits skipped words once across ${iterations} invocations`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const count = 64;
    const map = Array.prototype.map;
    let visits = 0;
    Array.prototype.map = new Proxy(map, { apply(target, receiver, args) {
      if (receiver.length === count + 1 && receiver[1]?.plain === "record") visits += count;
      return Reflect.apply(target, receiver, args);
    } });
    let result;
    try {
      result = await shell.exec(`for i in {1..${iterations}}; do (if false; then : ${"record ".repeat(count)}; fi); done; echo "$i"`);
    } finally {
      Array.prototype.map = map;
    }
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `${iterations}\n`);
    assert.equal(result.stderr, "");
    assert.equal(visits, count);
  });
}

test("repeated subshells publish original redirections and preserve spelling inside ERR traps", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(`
    trap 'printf "[%s:%s]" "$?" "$BASH_COMMAND"; (:); printf "[%s]" "$BASH_COMMAND"' ERR
    for i in one two; do
      :
      (exit 7) 2>"/$i" 3>&2
    done
  `);
  const spelling = '( exit 7 ) 2> "/$i" 3>& 2';
  assert.equal(result.exitCode, 7);
  assert.equal(result.stdout, `[7:${spelling}][${spelling}]`.repeat(2));
  assert.equal(result.stderr, "");
});

test("cached subshell spelling remains visible during redirection without traps", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec('for i in one two; do :; (printf "%s" "$i") >>"$BASH_COMMAND"; done');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  const output = await readFuseFile(fs, '/( printf "%s" "$i" ) >> "$BASH_COMMAND"');
  assert.equal(new TextDecoder().decode(output), "onetwo");
});
