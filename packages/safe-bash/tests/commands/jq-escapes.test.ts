import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStructuredCommands } from "../../src/commands/structured/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";

for (const [filter, expected] of [
  [String.raw`"aa" | match("(?<x>a)\\k<x>") | [.string, .captures[0].string]`, '["aa","a"]\n'],
  [String.raw`"A" | test("\\x41")`, 'true\n'],
  [String.raw`"aa" | test("(a)\\1")`, 'true\n'],
] as const) test(`jq escapes through shell: ${filter}`, async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createStructuredCommands()) });
  try {
    const result = await shell.exec(`jq -cn '${filter}'`);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  } finally { await shell.dispose(); }
});

test("jq reports undefined named backreferences", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createStructuredCommands()) });
  try {
    const result = await shell.exec(String.raw`jq -cn '"aa" | test("\\k<missing>")'`);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Regex failure: pattern references an undefined or open capture group/);
    assert.equal(result.exitCode, 5);
  } finally { await shell.dispose(); }
});
