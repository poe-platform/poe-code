import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

test("published svgo selects the final string without writing files", async (t) => {
  const fs = createMemoryFuseFileSystem();
  const file = new TextEncoder().encode("<svg><!-- remove --><text>file</text></svg>");
  let stdout = "";
  try {
    await writeFuseFile(fs, "/a.svg", file);
    const write = t.mock.method(fs as typeof fs & Required<Pick<typeof fs, "write">>, "write");
    assert.deepEqual(await createSvgoCommand().execute({
      command: "svgo",
      args: createCommandArguments([
        "-q", "-s", "<svg><text>one</text></svg>",
        "-s", "<svg><!-- remove --><text>two</text></svg>"
      ]).args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource("<svg><text>stdin</text></svg>"),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    }), { exitCode: 0 });
    assert.equal(stdout, "<svg><text>two</text></svg>");
    assert.deepEqual(await readFuseFile(fs, "/a.svg"), file);
    assert.equal(write.mock.callCount(), 0);
  } finally { await fs.destroy(); }
});
