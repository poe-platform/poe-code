import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zgrepCommands } from "../../src/commands/zgrep/index.js";

test("bundled zgrep preserves GNU regex extensions through gzip decoding and shell redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C" } }).use(zgrepCommands());
  t.after(() => shell.dispose());
  const compressed = gzipSync("aa\nfoo\na^b\n*a\nabc ac\n");
  await writeFuseFile(fs, "/input.gz", compressed);
  for (const [options, stdout] of [
    [String.raw`-o '\(a\)\1'`, "aa\n"],
    [String.raw`-o '\bfoo\b'`, "foo\n"],
    ["-o 'a^b'", "a^b\n"],
    ["-o '^*a'", "*a\n"],
    ["-oP '(?>a|ab)c'", "ac\n"],
    ["-o 'missing'", ""],
  ] as const) {
    const result = await shell.exec(`zgrep ${options} /input.gz > /matches`);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      exitCode: stdout ? 0 : 1, stdout: "", stderr: "",
    }, options);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")), stdout, options);
  }
  const invalid = await shell.exec(String.raw`zgrep '\(a\)\2' /input.gz`);
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /backreference/);
  assert.deepEqual(await readFuseFile(fs, "/input.gz"), new Uint8Array(compressed));
});
