import test from "node:test";
import assert from "node:assert/strict";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { astGrepCommands } from "../../src/commands/ast-grep/index.js";

test("bundled ast-grep exposes contextual, strictness and kind matchers", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(astGrepCommands());
  try {
    const contextual = await shell.exec(
      "ast-grep --stdin -lts -p 'const x = f($X)' --selector call_expression --strictness signature --json=compact",
      { stdin: "f(a); g(b);" }
    );
    assert.equal(contextual.exitCode, 0, contextual.stderr);
    assert.equal(contextual.stderr, "");
    assert.deepEqual(JSON.parse(contextual.stdout).map((row: { text: string }) => row.text), ["f(a)", "g(b)"]);
    const kinds = await shell.exec("sg --stdin -lts -kcall_expression --json=compact", { stdin: "f(a); g(b);" });
    assert.equal(kinds.exitCode, 0, kinds.stderr);
    assert.equal(kinds.stderr, "");
    assert.deepEqual(JSON.parse(kinds.stdout).map((row: { text: string }) => row.text), ["f(a)", "g(b)"]);
    const plain = await shell.exec("sg --stdin -lts -p 'f($X)' --json=compact", { stdin: "g(b);" });
    assert.equal(plain.exitCode, 1, plain.stderr);
    assert.equal(plain.stderr, "");
    assert.deepEqual(JSON.parse(plain.stdout), []);
    const invalid = await shell.exec("sg --stdin -lts -kcall_expression -p 'f($X)'", { stdin: "f(a);" });
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "sg: --kind cannot be combined with --pattern, --selector or --strictness\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
