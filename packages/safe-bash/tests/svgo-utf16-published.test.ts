import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

test("bundled svgo excludes supplementary filenames as two UTF-16 units", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("<svg><!-- remove --><text>é</text></svg>");
  try {
    await mkdirFusePath(fs, "/assets");
    for (const name of ["🐱.svg", "11.svg", "１２.svg", "keep.svg"])
      await writeFuseFile(fs, `/assets/${name}`, original);
    assert.deepEqual(await createSvgoCommand().execute({
      command: "svgo",
      args: createCommandArguments(["-q", "-f", "assets", "--exclude", "^..\\.svg$"]).args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource(""),
      stdout: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    }), { exitCode: 0 });
    for (const name of ["🐱.svg", "11.svg", "１２.svg"])
      assert.deepEqual(await readFuseFile(fs, `/assets/${name}`), original);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/assets/keep.svg")),
      "<svg><text>é</text></svg>");
  } finally { await fs.destroy(); }
});
