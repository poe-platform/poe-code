import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { svgoCommands } from "../../src/commands/svgo/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled svgo reads a later dash filename and sends its optimized content to stdout", async () => {
  const fs = createMemoryFuseFileSystem();
  const dash = "<svg><!-- comment --><text>-</text></svg>";
  await writeFuseFile(fs, "/a.svg", new TextEncoder().encode("<svg><!-- comment --><text>a.svg</text></svg>"));
  await writeFuseFile(fs, "/-", new TextEncoder().encode(dash));
  const shell = new Shell({ fs, cwd: "/" }).use(svgoCommands());
  try {
    const result = await shell.exec("svgo -q a.svg -", { stdin: "<svg><text>stdin</text></svg>" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "<svg><text>-</text></svg>");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a.svg")), "<svg><text>a.svg</text></svg>");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/-")), dash);
  } finally {
    await shell.dispose();
  }
});
