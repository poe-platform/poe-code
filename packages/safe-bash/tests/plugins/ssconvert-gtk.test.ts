import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ssconvertCommands } from "../../src/commands/ssconvert/index.js";

test("published ssconvert accepts headless GTK options and retains nonfatal module messages", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ssconvertCommands());
  try {
    await writeFuseFile(fs, "/in.csv", new TextEncoder().encode("a,b\n1,2\n"));
    const version = await shell.exec("ssconvert --version");
    assert.equal(version.exitCode, 0, version.stderr);
    assert.equal(version.stderr, "");
    const missing = await shell.exec("ssconvert --gtk-module=missing --g-fatal-warnings --version");
    assert.equal(missing.exitCode, 0, missing.stderr);
    assert.equal(missing.stdout, version.stdout);
    assert.equal(missing.stderr, 'Gtk-Message: Failed to load module "missing"\n');
    const result = await shell.exec("ssconvert --display=:999 --gtk-class=sheet --name=convert --g-fatal-warnings --gtk-module=missing /in.csv /out.csv");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, missing.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.csv")), "a,b\n1,2\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/in.csv")), "a,b\n1,2\n");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["in.csv", "out.csv"]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
