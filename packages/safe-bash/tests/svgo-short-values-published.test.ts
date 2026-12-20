import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

test("published svgo accepts attached short option values", async () => {
  const fs = createMemoryFuseFileSystem();
  const file = new TextEncoder().encode("<svg><!-- remove --><text>file</text></svg>");
  let stdout = "";
  try {
    await writeFuseFile(fs, "/a.svg", file);
    assert.deepEqual(await createSvgoCommand().execute({
      command: "svgo",
      args: createCommandArguments(["-q", "-ia.svg", "-p2", "-o-"]).args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource("<svg><text>stdin</text></svg>"),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    }), { exitCode: 0 });
    assert.equal(stdout, "<svg><text>file</text></svg>");
    assert.deepEqual(await readFuseFile(fs, "/a.svg"), file);
  } finally { await fs.destroy(); }
});
