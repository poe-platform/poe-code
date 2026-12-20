import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

test("bundled svgo shares config state within a command and resets it on the next", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createSvgoCommand();
  const source = '<svg><circle r="1"/></svg>';
  try {
    await writeFuseFile(fs, "/svgo.config.mjs", new TextEncoder().encode(
      'let serial = 0; export default {plugins: [{name: "number", fn(root) {root.children[0].attributes["data-index"] = String(++serial);}}]};'
    ));
    for (const name of ["a", "b"]) await writeFuseFile(fs, `/${name}.svg`, new TextEncoder().encode(source));
    for (const files of [["a.svg", "b.svg"], ["a.svg"]]) {
      let stderr = "";
      const result = await command.execute({
        command: "svgo", args: createCommandArguments(["-q", ...files]).args,
        fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const outputs = await Promise.all(files.map(async file => new TextDecoder().decode(await readFuseFile(fs, "/" + file))));
      assert.deepEqual(outputs, files.map((_, index) => `<svg data-index="${index + 1}"><circle r="1"/></svg>`));
    }
  } finally { await fs.destroy(); }
});
