import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { nlCommands } from "../../src/commands/nl/index.js";

test("bundled nl accepts information prefixes without reading input", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(nlCommands());
  try {
    for (const [option, abbreviated] of [["--help", "--hel"], ["--version", "--vers"]]) {
      const expected = await shell.exec(`nl ${option}`);
      assert.equal(expected.exitCode, 0, expected.stderr);
      assert.equal(expected.stderr, "");
      assert.ok(expected.stdout.startsWith(option === "--help" ? "Usage: nl " : "nl (safe-bash"));
      for (const args of [abbreviated, `--body=a ${option}`, `--body a ${abbreviated}`, `--no-r ${abbreviated}`]) {
        const result = await shell.exec(`nl ${args} /missing`, {
          stdin: { [Symbol.asyncIterator]() { return { async next() { throw new Error("information must not read stdin"); } }; } },
        });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.stdoutBytes, expected.stdoutBytes);
      }
    }
    const numbered = await shell.exec("nl --body=a -w1 -s'|'", { stdin: "row\n\n" });
    assert.equal(numbered.exitCode, 0, numbered.stderr);
    assert.equal(numbered.stderr, "");
    assert.equal(numbered.stdout, "1|row\n2|\n");
    const ambiguousHelp = await shell.exec("nl --number --help");
    assert.equal(ambiguousHelp.exitCode, 0);
    assert.equal(ambiguousHelp.stdout, (await shell.exec("nl --help")).stdout);
    assert.match(ambiguousHelp.stderr, /option '--number' is ambiguous/);
    for (const args of ["--h", "--hel=yes", "-- --hel"]) {
      const result = await shell.exec(`nl ${args}`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.startsWith("nl:"));
    }
  } finally { await shell.dispose(); }
});
