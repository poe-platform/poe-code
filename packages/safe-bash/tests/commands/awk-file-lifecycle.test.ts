import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk exits after a regex record without draining stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  let closed = false;
  try {
    const result = await shell.exec(`awk -v RS='::' '{ print $0, RT; exit 7 }'`, {
      stdin: {
        async *[Symbol.asyncIterator]() {
          try {
            yield new TextEncoder().encode("first:");
            yield new TextEncoder().encode(":");
            throw new Error("producer read past completed record");
          } finally { closed = true; }
        },
      },
    });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [7, "first ::\n", ""]);
    assert.equal(closed, true);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("published awk runs file hooks and preserves record terminators through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  try {
    for (const [path, text] of Object.entries({ "/first": "a,,b:c", "/empty": "", "/last": "z:" })) {
      await writeFuseFile(fs, path, new TextEncoder().encode(text));
    }
    const result = await shell.exec(`awk -v RS='[,:]+' '
      BEGINFILE { print "open", ARGIND, FNR > "/events" }
      { printf "[%s][%s]", $0, RT }
      ENDFILE { print "close", ARGIND, FNR > "/events" }
    ' /first /empty /last`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "[a][,,][b][:][c][][z][:]", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/events")),
      "open 1 0\nclose 1 3\nopen 2 0\nclose 2 0\nopen 3 0\nclose 3 1\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
