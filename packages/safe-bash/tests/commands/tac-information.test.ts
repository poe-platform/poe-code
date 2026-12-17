import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tacCommands } from "../../src/commands/tac/index.js";

test("bundled tac accepts GNU information prefixes without reading input", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(tacCommands());
  t.after(() => shell.dispose());
  for (const [option, abbreviated] of [["--help", "--he"], ["--version", "--ver"]]) {
    const expected = await shell.exec(`tac ${option}`);
    assert.equal(expected.exitCode, 0, expected.stderr);
    assert.equal(expected.stderr, "");
    assert.ok(expected.stdout.startsWith(option === "--help" ? "Usage: tac " : "tac (safe-bash"));
    for (const args of [abbreviated, `--bef ${option}`, `--sep : ${abbreviated}`]) {
      const result = await shell.exec(`tac ${args} /missing`, {
        stdin: { [Symbol.asyncIterator]() { return { async next() { throw new Error("information must not read stdin"); } }; } },
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdoutBytes, expected.stdoutBytes);
    }
  }
  const reversed = await shell.exec("tac --bef --sep :", { stdin: "a:b" });
  assert.equal(reversed.exitCode, 0, reversed.stderr);
  assert.equal(reversed.stderr, "");
  assert.equal(reversed.stdout, ":ba");
  const separator = await shell.exec("tac --sep --help", { stdin: "a--helpb" });
  assert.equal(separator.exitCode, 0, separator.stderr);
  assert.equal(separator.stderr, "");
  assert.equal(separator.stdout, "ba--help");
  const invalid = await shell.exec("tac --bef=yes --help");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.includes("does not take an argument"));
});

test("bundled tac reads information-shaped filenames after POSIX operands or --", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(tacCommands());
  t.after(() => shell.dispose());
  const files = { "/file": "a\nb\n", "/--help": "c\nd\n" };
  for (const [name, contents] of Object.entries(files)) await writeFuseFile(fs, name, new TextEncoder().encode(contents));
  for (const command of ["POSIXLY_CORRECT=1 tac file --help", "POSIXLY_CORRECT= tac file --help", "tac -- file --help"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "b\na\nd\nc\n");
  }
  const help = await shell.exec("tac file --help");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("Usage: tac "));
  for (const [name, contents] of Object.entries(files)) assert.deepEqual(await readFuseFile(fs, name), new TextEncoder().encode(contents));
});
