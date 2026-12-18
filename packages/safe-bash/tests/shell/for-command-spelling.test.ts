import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { basicCommands } from "../../src/commands/basic.js";

for (const [debug, tracing] of [[false, false], [true, false], [false, true], [true, true]]) {
  for (const count of [32, 64]) {
    test(`for command spelling visits words once with DEBUG=${debug} and xtrace=${tracing}, ${count} words`, async context => {
      const shell = new Shell({ fs: createMemoryFuseFileSystem() });
      context.after(() => shell.dispose());
      for (const command of basicCommands()) shell.register(command);
      const words = Array.from({ length: count }, (_, index) => index + 1).join(" ");
      const map = Array.prototype.map;
      let visits = 0;
      Array.prototype.map = function (this: { plain?: string }[], ...args: Parameters<typeof map>) {
        if (this.length === count && this[0]?.plain === "1") visits += this.length;
        return Reflect.apply(map, this, args);
      };
      let result;
      try {
        result = await shell.exec(`${debug ? "trap ':' DEBUG; " : ""}${tracing ? "set -x; " : ""}for i in ${words}; do :; done; set +x; echo "$i"`);
      } finally {
        Array.prototype.map = map;
      }
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, `${count}\n`);
      assert.equal(visits, debug || tracing ? count : 0);
      assert.equal(result.stderr.split(`+ for i in ${words}\n`).length - 1, tracing ? count : 0);
      if (!tracing) assert.equal(result.stderr, "");
    });
  }
}

test("DEBUG receives the original for spelling on every iteration", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(`trap 'printf "[%s]" "$BASH_COMMAND"' DEBUG; for i in 'one word' "$value" {1..2}; do :; done; trap - DEBUG`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, `[for i in 'one word' "$value" {1..2}][:]`.repeat(4) + "[trap - DEBUG]");
});

test("for spelling follows DEBUG and xtrace toggles inside the loop", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(`for i in 'one' 'two' 'three'; do
    case $i in
      one) trap 'printf "[%s]" "$BASH_COMMAND"' DEBUG; set -x ;;
      two) set +x; trap - DEBUG ;;
      three) : ;;
    esac
  done`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "[set -x][for i in 'one' 'two' 'three'][case $i in ][set +x][trap - DEBUG]");
  assert.equal(result.stderr.split("+ for i in 'one' 'two' 'three'\n").length - 1, 1);
});

test("for command spelling retains implicit positional arguments", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(`set -- a b; trap 'printf "[%s]" "$BASH_COMMAND"' DEBUG; for i; do :; done; trap - DEBUG`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '[for i in "$@"][:][for i in "$@"][:][trap - DEBUG]');
});
