import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { base64Commands } from "../../src/commands/base64/index.js";
import { Shell } from "../../src/shell/index.js";

// GNU coreutils accepts unique long-option prefixes with status 0 and no stderr.
// Safe Bash deliberately identifies its own implementation in help/version text.
test("Base64 information prefixes work through the bundled command", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(base64Commands());
  try {
    for (const [option, prefix] of [["--help", "--he"], ["--version", "--ver"]]) {
      const expected = await shell.exec(`base64 ${option}`);
      assert.equal(expected.exitCode, 0);
      assert.equal(expected.stderr, "");
      assert.ok(expected.stdout.startsWith(option === "--help" ? "Usage: base64 " : "base64 (safe-bash virtual implementation)\n"));
      for (const args of [prefix, `--dec ${option}`]) {
        const result = await shell.exec(`base64 ${args}`, { stdin: "invalid encoded input" });
        assert.equal(result.exitCode, 0, `${args}: ${result.stderr}`);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected.stdout);
      }
    }
    const decoded = await shell.exec("base64 --dec", { stdin: "aGVsbG8=" });
    assert.equal(decoded.exitCode, 0);
    assert.equal(decoded.stdout, "hello");
    assert.equal(decoded.stderr, "");
  } finally {
    await shell.dispose();
  }
});
