import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { CommandRegistry } from "safe-bash-contracts";
import { Shell } from "@poe-platform/safe-bash";
import { readZipArchive } from "safe-bash-zip-engine/zip-format";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { createZipCommand } from "safe-bash-command-zip";
import { createUnzipCommand } from "safe-bash-command-unzip";

for (const accepted of [false, true]) test(`ZIP validates anonymous output through Shell before publication and move (accepted=${accepted})`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/input", new TextEncoder().encode("payload"));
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
      await assert.rejects(statFusePath(backing, "/archive.zip"), { code: "ENOENT" });
      assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input", "log.log"]);
      checked = true;
      return { exitCode: accepted ? 0 : 1 };
      } catch (error) { failure = error; throw error; }
    } },
  ]);
  const shell = new Shell({ fs: backing, commands });
  onTestFinished(() => shell.dispose());
  const result = await shell.exec("zip -q -m -T -TT 'inspect {}' -lf /log -li /archive.zip /input");
  assert.equal(failure, undefined);
  assert.equal(checked, true, result.stdout + result.stderr);
  assert.equal(result.exitCode, accepted ? 0 : 8, result.stderr);
  if (accepted) {
    assert.ok((await readFuseFile(backing, "/archive.zip")).length > 0);
    await assert.rejects(statFusePath(backing, "/input"), { code: "ENOENT" });
  } else {
    await assert.rejects(statFusePath(backing, "/archive.zip"), { code: "ENOENT" });
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/input")), "payload");
  }
  assert.match(new TextDecoder().decode(await readFuseFile(backing, "/log.log")), accepted ? /OK/ : /FAILED/);
});

test("ZIP default virtual unzip validator reads the anonymous archive", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", new TextEncoder().encode("payload"));
  const shell = new Shell({ fs: memory, commands: new CommandRegistry([createZipCommand(), createUnzipCommand()]) });
  onTestFinished(() => shell.dispose());
  const result = await shell.exec("zip -T /archive.zip /input");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /test of.*OK/);
  assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["archive.zip", "input"]);
});
