import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { createEnvCommand } from "../../src/commands/env/index.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const [command, shebang, name, available] of [
  ["exec ./job", "#!/bin/bash", "/work/job", true],
  ["exec ././job", "#!/bin/bash", "/work/./job", true],
  ["exec .//job", "#!/bin/bash", "/work//job", true],
  ["exec /work/./job", "#!/bin/bash", "/work/./job", true],
  ["PATH=.:/bin; exec job", "#!/bin/bash", "/work/job", true],
  ["exec -a custom ./job", "#!/bin/bash", "/work/job", true],
  ["exec ./job", "#!/usr/bin/env bash", "/work/job", true],
  ["exec ./job", "", "/work/job", true],
  ["./job", "#!/bin/bash", "./job", false],
  ["env ./job", "#!/bin/bash", "./job", false],
  ["exec bash ./job", "#!/bin/bash", "./job", false],
] as const) {
  test(`script path after cd: ${command}, ${shebang || "no shebang"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/job", new TextEncoder().encode(`${shebang}\ncd /; echo "$0"; [[ -f $0 ]] && echo available\n`), { mode: 0o755 });
    const shell = new Shell({ fs, cwd: "/work", env: { PATH: "/bin:/usr/bin" } });
    for (const command of basicCommands()) shell.register(command);
    shell.register(createEnvCommand());
    t.after(() => shell.dispose());
    const result = await shell.exec(command, { stdin: "" });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`${name}\n${available ? "available\n" : ""}`, "", available ? 0 : 1]);
  });
}

test("exec loads adjacent resources from its invocation directory after cd", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/job", new TextEncoder().encode('#!/bin/bash\ncd /; . "${0%/*}/resource"\n'), { mode: 0o755 });
  await writeFuseFile(fs, "/work/resource", new TextEncoder().encode("echo correct\n"));
  await writeFuseFile(fs, "/resource", new TextEncoder().encode("echo wrong\n"));
  const shell = new Shell({ fs, cwd: "/work" });
  for (const command of basicCommands()) shell.register(command);
  t.after(() => shell.dispose());
  const result = await shell.exec("exec ./job; echo unreachable", { stdin: "" });
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["correct\n", "", 0]);
});
