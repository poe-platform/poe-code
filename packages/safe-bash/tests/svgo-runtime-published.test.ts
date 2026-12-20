import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

// Recorded SVGO 4.0.0 output. Runtime reuse is checked without wall-time assertions.
test("bundled svgo reuses one optimizer heap across four independent inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  const inputs = ["0.svg", "1.svg", "2.svg", "3.svg"];
  let heaps = 0, live = 0;
  try {
    for (const input of inputs) await writeFuseFile(fs, "/" + input,
      new TextEncoder().encode('<svg><!-- remove --><circle r="4"/></svg>'));
    assert.deepEqual(await createSvgoCommand().execute({
      command: "svgo", args: createCommandArguments(["-q", ...inputs]).args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      memoryBudget: { reserve(bytes) {
        if (bytes === 64 * 1024 * 1024) heaps++;
        live += bytes;
        return () => { live -= bytes; };
      } }
    }), { exitCode: 0 });
    for (const input of inputs) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/" + input)),
      '<svg><circle r="4"/></svg>');
    assert.equal(heaps, 1);
    assert.equal(live, 0);
  } finally { await fs.destroy(); }
});
