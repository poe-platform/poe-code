import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { agentCommands, createAgentCommands, CommandRegistry, createMemoryFuseFileSystem, createReadOnlyFuseFileSystem, evaluateCommandSupport, Shell } from "../../src/index.js";

test("truncate support declares retained setattr and preserves unknown inode permissions", () => {
  const command = createAgentCommands().find(definition => definition.name === "truncate");
  assert.ok(command);
  const fs = createMemoryFuseFileSystem();
  assert.equal(evaluateCommandSupport(command, fs).status, "partial");
  const restricted = new Proxy(fs, { get(target, key) { return key === "setattr" ? undefined : Reflect.get(target, key); } });
  assert.equal(evaluateCommandSupport(command, restricted).status, "unsupported");
});

for (const route of ["factory", "plugin"] as const) {
  for (const [umask, expected] of [
    [undefined, [0o600, 0o664]], [0o027, [0o640, 0o640]], [0, [0o666, 0o666]],
  ] as const) test(`truncate ${route} creation masks: configured ${umask ?? "omitted"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const options = { metadata: umask === undefined ? {} : { umask } };
    const shell = new Shell({ fs: fs, commands: new CommandRegistry(route === "factory" ? createAgentCommands(options) : []) });
    if (route === "plugin") shell.use(agentCommands(options));
    try {
      const result = await shell.exec("umask 0077; truncate -s0 /first; umask 0002; truncate -s0 /second");
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.deepEqual([(await statFusePath(fs, "/first")).mode! & 0o777, (await statFusePath(fs, "/second")).mode! & 0o777], expected);
    } finally { await shell.dispose(); }
  });
  test(`truncate ${route} uses configured modes through direct, nested and VFS script workflows`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/existing", Uint8Array.of(1, 2, 3, 4, 5, 6), { mode: 0o620 });
    await writeFuseFile(fs, "/reference", Uint8Array.of(7, 8, 9));
    await writeFuseFile(fs, "/resize.sh", new TextEncoder().encode("truncate -r /reference /script-output\nstat -c '%a:%s' /script-output\n"));
    const options = { metadata: { umask: 0o027 } };
    const shell = new Shell({ fs: fs, env: { LC_ALL: "C" }, commands: new CommandRegistry(route === "factory" ? createAgentCommands(options) : []) });
    if (route === "plugin") shell.use(agentCommands(options));
    try {
      const initial = await shell.exec("truncate -s9 /existing /new");
      assert.deepEqual([initial.exitCode, initial.stdout, initial.stderr], [0, "", ""]);
      assert.deepEqual(await readFuseFile(fs, "/existing"), Uint8Array.of(1, 2, 3, 4, 5, 6, 0, 0, 0));
      assert.deepEqual(await readFuseFile(fs, "/new"), new Uint8Array(9));
      assert.equal((await statFusePath(fs, "/existing")).mode! & 0o777, 0o620);
      assert.equal((await statFusePath(fs, "/new")).mode! & 0o777, 0o640);
      for (const [script, stdout] of [
        ["env truncate -s2 /existing; stat -c '%a:%s' /existing | cat", "620:2\n"],
        ["printf /new | xargs truncate -s+1; stat -c '%a:%s' /new", "640:10\n"],
        ["sh /resize.sh", "640:3\n"],
      ] as const) {
        const result = await shell.exec(script);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], script);
      }
      assert.deepEqual(await readFuseFile(fs, "/script-output"), new Uint8Array(3));
      assert.equal(shell.commands.list().filter(command => command.name === "truncate").length, 1);
    } finally { await shell.dispose(); }
  });
}

test("truncate aggregate forwards target and argument admission limits before later effects", async () => {
  for (const [limits, command, firstSize] of [
    [{ maxEntries: 1 }, "truncate -s0 /first /second", 0],
    [{ maxArgumentBytes: 4 }, "truncate -s0 /first", 3],
  ] as const) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/first", Uint8Array.of(1, 2, 3));
    await writeFuseFile(fs, "/second", Uint8Array.of(4, 5, 6));
    const shell = new Shell({ fs: fs }).use(agentCommands({ metadata: { limits } }));
    try {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1, result.stderr);
      assert.ok(result.stderr.startsWith("truncate: "), result.stderr);
      assert.ok(result.stderr.includes("limit"), result.stderr);
      assert.equal((await statFusePath(fs, "/first")).size, BigInt(firstSize));
      assert.deepEqual(await readFuseFile(fs, "/second"), Uint8Array.of(4, 5, 6));
    } finally { await shell.dispose(); }
  }
});

test("truncate aggregate forwards the configured output limit", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands({ metadata: { limits: { maxOutputBytes: 12 } } }));
  try {
    const result = await shell.exec("truncate --help");
    assert.equal(result.exitCode, 1);
    assert.ok(result.stdoutBytes.byteLength + result.stderrBytes.byteLength <= 12);
  } finally { await shell.dispose(); }
});

test("truncate aggregate preserves explicit readonly policy and the original bytes", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(1, 2, 3));
  const shell = new Shell({ fs: (createReadOnlyFuseFileSystem(backing)), env: { LC_ALL: "C" } }).use(agentCommands());
  try {
    const result = await shell.exec("truncate -s0 /file");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "truncate: cannot open '/file' for writing: Read-only file system\n"]);
    assert.deepEqual(await readFuseFile(backing, "/file"), Uint8Array.of(1, 2, 3));
  } finally { await shell.dispose(); }
});
