import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

test("published svgo excludes escaped draft names case-sensitively", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("<svg><!-- remove --><text>é</text></svg>");
  const optimized = new TextEncoder().encode("<svg><text>é</text></svg>");
  try {
    await mkdirFusePath(fs, "/assets");
    for (const pattern of ["^draft", "^\\x64raft", "^\\u0064raft"]) {
      for (const name of ["draft.svg", "DRAFT.SVG"])
        await writeFuseFile(fs, `/assets/${name}`, original);
      assert.deepEqual(await createSvgoCommand().execute({
        command: "svgo",
        args: createCommandArguments(["-q", "-f", "assets", "--exclude", pattern]).args,
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(""),
        stdout: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      }), { exitCode: 0 });
      assert.deepEqual(await readFuseFile(fs, "/assets/draft.svg"), original, pattern);
      assert.deepEqual(await readFuseFile(fs, "/assets/DRAFT.SVG"), optimized, pattern);
    }
  } finally { await fs.destroy(); }
});
