import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { xmllintCommands, evalSyncXmllint } from "../../src/commands/xmllint/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { Shell } from "../../src/shell/index.js";

for (const [input, matches] of [["<a><b>x</b></a>", false], ["<a>x<b>y</b></a>", true]] as const) {
  test(`published xmllint text predicate through shell: ${input}`, async () => {
    const bytes = new TextEncoder().encode(`<r>${input}</r>`);
    assert.equal(evalSyncXmllint(bytes, ["--xpath", 'count(/r/a[text()="x"])']), matches ? "1\n" : "0\n");
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xml", bytes);
    const shell = new Shell({ fs }).use(xmllintCommands()).use(printfCommands());
    try {
      const command = `xmllint --xpath '/r/a[text()="x"]' /input.xml`;
      const direct = await shell.exec(command);
      assert.equal(direct.exitCode, matches ? 0 : 11);
      assert.equal(direct.stdout, matches ? input + "\n" : "");
      assert.equal(direct.stderr, matches ? "" : "xmllint: XPath set is empty\n");
      const substitution = await shell.exec(`value="$(${command})"; status=$?; printf '%s' "$value"; exit "$status"`);
      assert.equal(substitution.exitCode, direct.exitCode);
      assert.equal(substitution.stdout, matches ? input : "");
      assert.equal(substitution.stderr, direct.stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.xml"), bytes);
    } finally {
      await shell.dispose();
    }
  });
}
