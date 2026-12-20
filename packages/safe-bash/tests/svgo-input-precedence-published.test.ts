import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

// Recorded SVGO 4.0.0 behavior: file and stdin operands override --string.
for (const input of ["a.svg", "-"]) {
  test(`published svgo selects ${input} over string input`, async () => {
    const fs = createMemoryFuseFileSystem();
    const file = "<svg><!-- remove --><text>file</text></svg>";
    let stdout = "";
    try {
      await writeFuseFile(fs, "/a.svg", new TextEncoder().encode(file));
      assert.deepEqual(await createSvgoCommand().execute({
        command: "svgo",
        args: createCommandArguments(["-q", input, "-s", "<svg><!-- remove --><text>literal</text></svg>"]).args,
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource("<svg><!-- remove --><text>stdin</text></svg>"),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      }), { exitCode: 0 });
      assert.equal(stdout, input === "-" ? "<svg><text>stdin</text></svg>" : "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a.svg")),
        input === "-" ? file : "<svg><text>file</text></svg>");
    } finally { await fs.destroy(); }
  });
}
