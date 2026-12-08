import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry } from "safe-bash-contracts";
import { Shell } from "../../safe-bash/src/shell/index.js";
import { readZipArchive } from "safe-bash-zip-engine/zip-format";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { createZipCommand } from "./index.js";
import { createUnzipCommand } from "../../safe-bash-command-unzip/src/index.js";

for (const accepted of [false, true]) test(`ZIP validates anonymous output through Shell before publication and move (accepted=${accepted})`, async t => {
  const backing = createMemoryFileSystem();
  await backing.writeFile("/input", new TextEncoder().encode("payload"));
  let checked = false;
  let failure: unknown;
  const commands = new CommandRegistry([
    createZipCommand(),
    { name: "inspect", async execute(context) {
      try {
      assert.equal(context.args[0], "/dev/fd/2147483647");
      const bytes = await readFuseFile(context.fs, context.args[0]!, { signal: context.signal });
      const archive = await readZipArchive(bytes, settings({}), context.signal);
      assert.deepEqual(archive.entries.map(entry => entry.name), ["input"]);
      await assert.rejects(backing.stat("/archive.zip"), { code: "ENOENT" });
      assert.deepEqual((await backing.readdir("/")).map(entry => entry.name).sort(), ["input", "log.log"]);
      checked = true;
      return { exitCode: accepted ? 0 : 1 };
      } catch (error) { failure = error; throw error; }
    } },
  ]);
  const shell = new Shell({ fs: backing.fuse!, commands });
  t.after(() => shell.dispose());
  const result = await shell.exec("zip -q -m -T -TT 'inspect {}' -lf /log -li /archive.zip /input");
  assert.equal(failure, undefined);
  assert.equal(checked, true, result.stdout + result.stderr);
  assert.equal(result.exitCode, accepted ? 0 : 8, result.stderr);
  if (accepted) {
    assert.ok((await backing.readFile("/archive.zip")).length > 0);
    await assert.rejects(backing.stat("/input"), { code: "ENOENT" });
  } else {
    await assert.rejects(backing.stat("/archive.zip"), { code: "ENOENT" });
    assert.equal(new TextDecoder().decode(await backing.readFile("/input")), "payload");
  }
  assert.match(new TextDecoder().decode(await backing.readFile("/log.log")), accepted ? /OK/ : /FAILED/);
});

test("ZIP default virtual unzip validator reads the anonymous archive", async t => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/input", new TextEncoder().encode("payload"));
  const shell = new Shell({ fs: memory.fuse!, commands: new CommandRegistry([createZipCommand(), createUnzipCommand()]) });
  t.after(() => shell.dispose());
  const result = await shell.exec("zip -T /archive.zip /input");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /test of.*OK/);
  assert.deepEqual((await memory.readdir("/")).map(entry => entry.name).sort(), ["archive.zip", "input"]);
});
