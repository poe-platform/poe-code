import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { streamCommands } from "../../src/commands/streams.js";
import { splitCommands } from "../../src/commands/split/index.js";

for (const filter of [false, true]) test(`published split streams through the shell before EOF, filter=${filter}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(splitCommands());
  if (filter) for (const command of streamCommands()) shell.register(command);
  const observed: Record<string, string> = {};
  const stdin = (async function* () {
    yield Buffer.from("one\ntwo\n");
    await setImmediate();
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      observed[name] = Buffer.from(await readFuseFile(fs, "/" + name)).toString();
    }
    yield Buffer.from("three\nfour");
  })();
  try {
    const result = await shell.exec(filter ? 'split -u -n r/2 --filter=\'cat > "$FILE"\'' : "split -u -n r/2", { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(observed, { xaa: "one\n", xab: "two\n" });
    assert.equal(Buffer.from(await readFuseFile(fs, "/xaa")).toString(), "one\nthree\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/xab")).toString(), "two\nfour");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
