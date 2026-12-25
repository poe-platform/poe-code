import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { xzCommands } from "../../src/commands/xz/index.js";

test("published xz -dc retains stdout and failure status for a corrupt footer", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xzCommands());
  t.after(() => shell.dispose());
  // XZ Utils 5.4.5 emits the decoded bytes before reporting footer corruption.
  const stdin = Buffer.from("/Td6WFoAAATm1rRGAgAhARYAAAB0L+WjAQAFaGVsbG8KAAAApWCX8ZT2/eAAAR4GwS+kHR+2830BAAABAARZWg==", "base64");
  const result = await shell.exec("xz -dc", { stdin });
  assert.equal(result.stdout, "hello\n");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "xz: invalid compressed data or codec memory limit exceeded\n");
});
