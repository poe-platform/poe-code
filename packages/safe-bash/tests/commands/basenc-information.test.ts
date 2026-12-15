import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { basencCommands } from "../../src/commands/basenc/index.js";
import { Shell } from "../../src/shell/index.js";

// GNU coreutils accepts unique information prefixes before reading input.
// Safe Bash identifies its own implementation in help and version output.
test("basenc information prefixes work through the bundled command", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(basencCommands());
  t.after(() => shell.dispose());
  for (const [option, prefix] of [["--help", "--he"], ["--version", "--vers"]]) {
    const expected = await shell.exec(`basenc ${option}`);
    assert.equal(expected.exitCode, 0);
    assert.equal(expected.stderr, "");
    assert.ok(expected.stdout.startsWith(option === "--help" ? "Usage: basenc " : "basenc (safe-bash virtual implementation)\n"));
    for (const args of [prefix, `--base16 --dec ${option}`]) {
      const result = await shell.exec(`basenc ${args} /missing`, { stdin: "invalid encoded input" });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected.stdout, ""]);
    }
  }
  const decoded = await shell.exec("basenc --base16 --dec", { stdin: "68656C6C6F" });
  assert.deepEqual([decoded.exitCode, decoded.stdout, decoded.stderr], [0, "hello", ""]);
});

test("basenc usage errors preserve stderr and empty redirected output", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(basencCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/result", new TextEncoder().encode("old data"));
  const result = await shell.exec("basenc --base6 > /result", { stdin: "abc" });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "",
    "basenc: option '--base6' is ambiguous; possibilities: '--base64' '--base64url'\nTry 'basenc --help' for more information.\n"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")), "");
  const missing = await shell.exec("basenc");
  assert.deepEqual([missing.exitCode, missing.stdout, missing.stderr], [1, "",
    "basenc: missing encoding type\nTry 'basenc --help' for more information.\n"]);
});
