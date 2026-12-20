import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

test("published svgo excludes ASCII digits separately from fullwidth digits", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("<svg><!-- remove --><text>é</text></svg>");
  const optimized = new TextEncoder().encode("<svg><text>é</text></svg>");
  try {
    await mkdirFusePath(fs, "/assets");
    for (const pattern of ["^\\d+", "^\\D+\\.svg$"]) {
      for (const name of ["11.svg", "１２.svg"])
        await writeFuseFile(fs, `/assets/${name}`, original);
      assert.deepEqual(await createSvgoCommand().execute({
        command: "svgo",
        args: createCommandArguments(["-q", "-f", "assets", "--exclude", pattern]).args,
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(""),
        stdout: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      }), { exitCode: 0 });
      assert.deepEqual(await readFuseFile(fs, "/assets/11.svg"), pattern === "^\\d+" ? original : optimized);
      assert.deepEqual(await readFuseFile(fs, "/assets/１２.svg"), pattern === "^\\d+" ? optimized : original);
    }
  } finally { await fs.destroy(); }
});
