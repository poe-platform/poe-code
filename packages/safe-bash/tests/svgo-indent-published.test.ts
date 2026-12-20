import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

test("bundled svgo overrides configured indentation only with --pretty", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createSvgoCommand();
  try {
    await writeFuseFile(fs, "/svgo.config.mjs", new TextEncoder().encode(
      'export default {plugins:[],js2svg:{pretty:true,indent:3}}'
    ));
    for (const pretty of [false, true]) {
      await writeFuseFile(fs, "/a.svg", new TextEncoder().encode('<svg><g/></svg>'));
      let stderr = "";
      const result = await command.execute({
        command: "svgo", args: createCommandArguments(["-q", "a.svg", "--indent", "2", ...(pretty ? ["--pretty"] : [])]).args,
        fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a.svg")),
        pretty ? '<svg>\n  <g/>\n</svg>\n' : '<svg>\n   <g/>\n</svg>\n');
    }
  } finally { await fs.destroy(); }
});
