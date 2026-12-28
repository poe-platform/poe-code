import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { nprocCommands } from "../../src/commands/nproc/index.js";

test("published nproc accepts GNU options through the shell adapter", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(nprocCommands({ processors: 8 }));
  try {
    for (const [source, stdout] of [["nproc --a", "8\n"], ["nproc --i=$(nproc --a)", "1\n"]] as const) {
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, "");
    }
    const help = await shell.exec("nproc operand --help");
    assert.equal(help.exitCode, 0);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.startsWith("Usage: nproc "));
    assert.ok(help.stdout.endsWith("Full documentation <https://www.gnu.org/software/coreutils/nproc>\nor available locally via: info '(coreutils) nproc invocation'\n"));
    const operand = await shell.exec("nproc -- --help");
    assert.equal(operand.exitCode, 1);
    assert.equal(operand.stdout, "");
    assert.equal(operand.stderr, "nproc: extra operand '--help'\nTry 'nproc --help' for more information.\n");
  } finally {
    await shell.dispose();
  }
});

test("published nproc preserves large counts through shell assignments", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(nprocCommands());
  try {
    for (const [source, stdout] of [
      ["nproc --ignore=9007199254740992", "1\n"],
      ["OMP_NUM_THREADS=9007199254740993 nproc --ignore=9007199254740991", "2\n"],
      ["OMP_NUM_THREADS=+8 nproc", "4\n"],
    ] as const) {
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, "");
    }
  } finally {
    await shell.dispose();
  }
});

test("published nproc rejects Unicode whitespace in quoted ignore values", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(nprocCommands());
  try {
    for (const option of ["--ignore=", "--ignore "]) {
      for (const [value, accepted] of [["\u00a02", false], ["\ufeff+2", false], [" \t+2", true]] as const) {
        const result = await shell.exec(`OMP_NUM_THREADS=7 nproc ${option}'${value}'`);
        assert.equal(result.exitCode, accepted ? 0 : 1);
        assert.equal(result.stdout, accepted ? "5\n" : "");
        assert.equal(result.stderr, accepted ? "" : `nproc: invalid number: '${value}'\n`);
      }
    }
  } finally {
    await shell.dispose();
  }
});
