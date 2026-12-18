import assert from "node:assert/strict";
import test from "node:test";
import { FsError, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const command of [
  "echo row >data",
  "echo row 3<>data >&3",
  "echo row 3<>data 4>&3 >&4",
  "{ echo row >&3; } 3<>data",
]) {
  test(`release failure runs recovery before returning: ${command}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const release = fs.release.bind(fs);
    const releases = new Map<Parameters<typeof release>[1], number>();
    let fail = true;
    t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => {
      const handle = args[1];
      releases.set(handle, (releases.get(handle) ?? 0) + 1);
      await release(...args);
      if (fail) {
        fail = false;
        throw new FsError("ENOSPC", { syscall: "release" });
      }
    });
    const shell = new Shell({ fs, cwd: "/" }).register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());

    const result = await shell.exec(`${command} && echo success >flag || echo recovery >flag`);

    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/flag")), "recovery\n");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
    assert.ok(result.stderr.includes("ENOSPC"), result.stderr);
    await shell.dispose();
    assert.equal(releases.size, 3);
    assert.deepEqual([...releases.values()], [1, 1, 1]);
  });
}

test("an unhandled persistent read-write release failure still rejects", async t => {
  const fs = createMemoryFuseFileSystem();
  const release = fs.release.bind(fs);
  const failure = new FsError("ENOSPC", { syscall: "release" });
  const releases = t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => {
    await release(...args);
    throw failure;
  });
  const shell = new Shell({ fs, cwd: "/" }).register(basicCommands().find(command => command.name === "echo")!);
  t.after(() => shell.dispose());

  await assert.rejects(shell.exec("exec 3<>data; echo row >&3"), error => error === failure);
  assert.equal(releases.mock.callCount(), 1);
});
