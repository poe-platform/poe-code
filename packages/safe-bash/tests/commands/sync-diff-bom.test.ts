import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { standardCommands } from "../../src/commands/index.js";
import { evalSyncDiff } from "safe-bash-command-diff/sync";
import { diffPatchCommands } from "../../src/commands/diff-patch/index.js";

test("bundled diff preserves a leading UTF-8 BOM", async () => {
  const fs = createMemoryFuseFileSystem();
  const files: Record<string, Uint8Array> = { "/a": new TextEncoder().encode("\ufeffa\n"), "/b": new TextEncoder().encode("a\n") };
  for (const [path, bytes] of Object.entries(files)) await writeFuseFile(fs, path, bytes);
  assert.equal(evalSyncDiff(undefined, ["-i", "-s", "/a", "/b"], path => files[path]), undefined);
  const shell = new Shell({ fs }).use(standardCommands()).use(diffPatchCommands());
  const result = await shell.exec('result=$(diff -i -s /a /b); code=$?; printf "%s:%s" "$code" "$result"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "1:1c1\n< \ufeffa\n---\n> a");
});
