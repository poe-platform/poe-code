import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { agentCommands, createAgentCommands, CommandRegistry, createMemoryFuseFileSystem, Shell } from "../../src/index.js";

for (const route of ["factory", "plugin"] as const) {
  test(`numfmt default ${route} supports direct, nested, pipeline and VFS workflows`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/numbers", new TextEncoder().encode("1024\n1048576\n"));
    await writeFuseFile(fs, "/table", new TextEncoder().encode("name,bytes\nalpha,1000\nbeta,2500000\n"));
    await writeFuseFile(fs, "/convert.sh", new TextEncoder().encode("numfmt --header --delimiter=, --field=2 --to=si < /table > /formatted\ncat /formatted\n"));
    const shell = new Shell({ fs: fs, env: { LC_ALL: "C" }, commands: new CommandRegistry(route === "factory" ? createAgentCommands() : []) });
    if (route === "plugin") shell.use(agentCommands());
    try {
      for (const [script, stdout] of [
        ["numfmt --version", "numfmt (safe-bash; GNU coreutils 9.7 target)\n"],
        ["numfmt --to=si 1000 2500000", "1.0k\n2.5M\n"],
        ["cat /numbers | numfmt --to=iec", "1.0K\n1.0M\n"],
        ["env numfmt --from=iec-i 1Ki 2Mi", "1024\n2097152\n"],
        ["printf '1000 2000' | xargs numfmt --to=si", "1.0k\n2.0k\n"],
        ["printf '3.5k\\n-8.5ki\\n' | numfmt --from=auto > /converted; cat /converted", "3500\n-8704\n"],
        ["sh /convert.sh", "name,bytes\nalpha,1.0k\nbeta,2.5M\n"],
      ] as const) {
        const result = await shell.exec(script);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], script);
      }
      assert.equal(shell.commands.list().filter(command => command.name === "numfmt").length, 1);
    } finally { await shell.dispose(); }
  });
}

test("numfmt public registration preserves rounding, raw field bytes and partial failures", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { LC_ALL: "C" } }).use(agentCommands());
  try {
    const rounded = await shell.exec("numfmt --round=nearest --format=%.1f -- 1.25 -1.25");
    assert.deepEqual([rounded.exitCode, rounded.stdout, rounded.stderr], [0, "1.3\n-1.3\n", ""]);
    const raw = await shell.exec("numfmt --delimiter=, --field=2 --to=si", { stdin: Uint8Array.of(255, 44, 49, 48, 48, 48, 10) });
    assert.deepEqual([raw.exitCode, Buffer.from(raw.stdoutBytes), raw.stderr], [0, Buffer.from([255, 44, 49, 46, 48, 107, 10]), ""]);
    const invalid = await shell.exec("numfmt --from=iec-i 1Ki invalid 2Mi");
    assert.deepEqual([invalid.exitCode, invalid.stdout, invalid.stderr], [2, "1024\n", "numfmt: invalid number: 'invalid'\n"]);
  } finally { await shell.dispose(); }
});

test("numfmt registration forwards numeric locale settings to the published command", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_MESSAGES: "C" } }).use(agentCommands());
  try {
    const converted = await shell.exec("LC_NUMERIC=de_DE.UTF-8 numfmt --from=si 1,5K");
    assert.deepEqual([converted.exitCode, converted.stdout, converted.stderr], [0, "1500\n", ""]);
    const invalid = await shell.exec("LC_ALL=C numfmt 1,234");
    assert.deepEqual([invalid.exitCode, invalid.stdout, invalid.stderr], [2, "", "numfmt: invalid suffix in input: '1,234'\n"]);
  } finally { await shell.dispose(); }
});
