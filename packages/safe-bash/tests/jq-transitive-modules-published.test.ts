import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { agentCommands } from "../src/plugins/index.js";

// Native jq 1.7 returns 42 for both finite module chains.
for (const include of [false, true]) {
  test(`bundled jq evaluates transitive ${include ? "includes" : "imports"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(agentCommands());
    const files = include ? {
      "first.jq": 'include "second"; def first: second;',
      "second.jq": 'include "third"; def second: third;',
      "third.jq": 'def third: 42;',
    } : {
      "first.jq": 'import "second" as middle; def value: middle::value;',
      "second.jq": 'import "third" as leaf; def value: leaf::value;',
      "third.jq": 'def value: 42;',
    };
    try {
      await mkdirFusePath(fs, "/lib");
      for (const [path, source] of Object.entries(files)) await writeFuseFile(fs, `/lib/${path}`, Buffer.from(source));
      const filter = include ? 'include "first"; first' : 'import "first" as app; app::value';
      for (const script of [`jq -L lib -nc '${filter}'`, "jq -nc '6*7'"]) {
        const result = await shell.exec(script);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "42\n");
      }
      for (const [path, source] of Object.entries(files)) assert.equal(Buffer.from(await readFuseFile(fs, `/lib/${path}`)).toString(), source);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
