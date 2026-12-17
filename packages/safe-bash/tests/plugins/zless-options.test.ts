import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zlessCommands } from "../../src/commands/zless/index.js";

// The noninteractive pager contract rejects unsupported behavior before input,
// and parses LESS defaults before command-line overrides.
test("bundled zless rejects unsupported options and commands before opening input", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(zlessCommands());
  try {
    for (const [options, diagnostic] of [
      ["--unknown", "unsupported option: --unknown"],
      ["-Y", "unsupported option: -Y"],
      ["+q", "unsupported command: +q"],
    ] as const) {
      const result = await shell.exec(`zless ${options} /missing.gz`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `less: ${diagnostic}\n`);
    }
    const defaults = await shell.exec("LESS=--unknown zless /missing.gz");
    assert.equal(defaults.exitCode, 1);
    assert.equal(defaults.stdout, "");
    assert.equal(defaults.stderr, "less: unsupported option: --unknown\n");
  } finally { await shell.dispose(); }
});

test("bundled zless applies LESS defaults and command-line overrides to gzip input", async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = gzipSync("skip\nmatch\ntail\n");
  await writeFuseFile(fs, "/input.gz", compressed);
  const shell = new Shell({ fs }).use(zlessCommands());
  try {
    for (const [command, stdout] of [
      ["zless +2 /input.gz", "match\ntail\n"],
      ["LESS=N zless +2 /input.gz", "     2  match\n     3  tail\n"],
      ["LESS=N zless -n +2 /input.gz", "match\ntail\n"],
      ["LESS='-pmatch$ -N' zless -n /input.gz", "match\ntail\n"],
    ] as const) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/input.gz"), new Uint8Array(compressed));
    }
  } finally { await shell.dispose(); }
});
