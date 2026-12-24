import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

// Recorded SVGO 4.0.0 behavior: a leading dash selects only stdin.
test("published svgo leaves later files untouched when stdin is selected first", async (t) => {
  const fs = createMemoryFuseFileSystem();
  const file = new TextEncoder().encode("<svg><!-- remove --><text>file</text></svg>");
  let stdout = "";
  try {
    await writeFuseFile(fs, "/a.svg", file);
    const write = t.mock.method(fs as typeof fs & Required<Pick<typeof fs, "write">>, "write");
    assert.deepEqual(await createSvgoCommand().execute({
      command: "svgo", args: createCommandArguments(["-q", "-", "a.svg"]).args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource("<svg><!-- remove --><text>stdin</text></svg>"),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    }), { exitCode: 0 });
    assert.equal(stdout, "<svg><text>stdin</text></svg>");
    assert.deepEqual(await readFuseFile(fs, "/a.svg"), file);
    assert.equal(write.mock.callCount(), 0);
  } finally { await fs.destroy(); }
});
