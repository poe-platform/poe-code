import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rgrepCommands } from "../../src/commands/rgrep/index.js";

// GNU grep 3.11, LC_ALL=C: recursive BRE output and exit statuses.
test("bundled rgrep preserves GNU BRE syntax through recursive shell dispatch", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/src/nested", { recursive: true });
  const input = new TextEncoder().encode("aa\nab\nfoo!\n_foo_\n*a\na^b\na$b\nb\n");
  await writeFuseFile(fs, "/src/nested/input", input);
  const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(rgrepCommands());
  t.after(() => shell.dispose());
  const matched = await shell.exec(String.raw`rgrep -e '\(a\)\1' -e '\bfoo\b' -e '^*a' -e 'a^b' -e 'a$b' /src > /matches`);
  assert.deepEqual({ code: matched.exitCode, stdout: matched.stdout, stderr: matched.stderr }, {
    code: 0, stdout: "", stderr: "",
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")),
    "/src/nested/input:aa\n/src/nested/input:foo!\n/src/nested/input:*a\n/src/nested/input:a^b\n/src/nested/input:a$b\n");
  const grouped = await shell.exec(String.raw`rgrep -h '\(^*a$\)\|^b$' /src`);
  assert.deepEqual({ code: grouped.exitCode, stdout: grouped.stdout, stderr: grouped.stderr }, {
    code: 0, stdout: "*a\nb\n", stderr: "",
  });
  const missing = await shell.exec(String.raw`rgrep '^\w\{10\}$' /src`);
  assert.deepEqual({ code: missing.exitCode, stdout: missing.stdout, stderr: missing.stderr }, {
    code: 1, stdout: "", stderr: "",
  });
  const fixed = await shell.exec("rgrep -hF 'a^b' /src");
  assert.deepEqual({ code: fixed.exitCode, stdout: fixed.stdout, stderr: fixed.stderr }, {
    code: 0, stdout: "a^b\n", stderr: "",
  });
  assert.deepEqual(await readFuseFile(fs, "/src/nested/input"), input);
});
