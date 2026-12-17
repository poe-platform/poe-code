import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zegrepCommands } from "../../src/commands/zegrep/index.js";

// Recorded GNU grep ERE results, also covered by the shared grep engine tests.
// Exercise the bundled default matcher through compressed input and shell env.
test("bundled zegrep supports GNU ERE and locale-sensitive matching", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C.UTF-8" } }).use(zegrepCommands());
  t.after(() => shell.dispose());
  const compressed = gzipSync("aa\nab\nÉé\néa\naé\na\n");
  await writeFuseFile(fs, "/input.gz", compressed);
  for (const [options, stdout] of [
    [String.raw`'(a)\1'`, "aa\n"],
    ["-x '[[.a.]]'", "a\n"],
    ["-x '[[=a=]]'", "a\n"],
    ["-iob '[é]'", "6:É\n8:é\n11:é\n16:é\n"],
    ["-o '[[:alpha:]]+'", "aa\nab\nÉé\néa\naé\na\n"],
    ["-w a", "a\n"],
    ["-x 'aa|ab'", "aa\nab\n"],
    ["'[ç]'", ""],
  ] as const) {
    const result = await shell.exec(`zegrep ${options} /input.gz`);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      exitCode: stdout ? 0 : 1, stdout, stderr: "",
    }, options);
  }
  const result = await shell.exec("LC_ALL=C zegrep -w a /input.gz > /matches");
  assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
    exitCode: 0, stdout: "", stderr: "",
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")), "éa\naé\na\n");
  assert.deepEqual(await readFuseFile(fs, "/input.gz"), new Uint8Array(compressed));
});
