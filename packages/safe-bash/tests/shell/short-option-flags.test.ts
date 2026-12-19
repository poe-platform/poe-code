import assert from "node:assert/strict";
import test from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";
import { setOptionFlags } from "../../src/shell/options.js";

test("$- preserves flag order and observes default-on option changes", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    echo "$-"
    set -f; echo "$-"
    set +h; echo "$-"
    set +B; echo "$-"
    set +f; echo "[$-]"
    set -uCfa; echo "$-"
    set +afuC; set -Bh; echo "$-"
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "hB\nfhB\nfB\nf\n[]\nafuC\nhB\n");
});

test("repeated $- expansions reuse the static flag table while options change", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  context.after(() => shell.dispose());
  const entries = context.mock.method(Object, "entries");
  for (const repetitions of [1, 8]) {
    const result = await shell.exec(`
      for i in 1 2 3 4; do
        if ((i % 2)); then set -f; else set +f; fi
        x="${"$-".repeat(repetitions)}"
        echo "$x"
      done
    `);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${"fhB".repeat(repetitions)}\n${"hB".repeat(repetitions)}\n`.repeat(2));
  }
  assert.equal(entries.mock.calls.filter(call => call.arguments[0] === setOptionFlags).length, 0);
});
