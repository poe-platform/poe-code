import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, removeFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { PathLookup } from "../../src/shell/path-lookup.js";
import { Shell } from "../../src/shell/index.js";

const probe = `bash -c 'echo "\${OLDPWD-unset}"'`;

test("unchanged inherited OLDPWD needs one walk for 100 child shells", async context => {
  const fs = createMemoryFuseFileSystem();
  const path = "/d".repeat(48);
  await mkdirFusePath(fs, path, { recursive: true });
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  const shell = new Shell({ fs }).use(standardCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec(`export OLDPWD=${path}; for i in {1..100}; do bash -c '[[ -n $OLDPWD ]]' || exit 1; done; echo "$i"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "100\n");
  assert.equal(result.stderr, "");
  assert.equal(lookup.mock.callCount(), 48);
  assert.equal(forget.mock.callCount(), 48);
});

test("OLDPWD validation observes replacement between children and invocations", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/old");
  const commands = new CommandRegistry();
  commands.register({ name: "replace", async execute() {
    await removeFusePath(fs, "/old", { recursive: true });
    await writeFuseFile(fs, "/old", new Uint8Array());
    return { exitCode: 0 };
  } });
  const shell = new Shell({ fs, commands }).use(standardCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec(`export OLDPWD=/old; ${probe}; ${probe}; replace; ${probe}; echo "$OLDPWD"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/old\n/old\nunset\n/old\n");
  assert.equal(result.stderr, "");
  await removeFusePath(fs, "/old");
  await mkdirFusePath(fs, "/old");
  assert.equal((await shell.exec(`export OLDPWD=/old; ${probe}`)).stdout, "/old\n");
  await removeFusePath(fs, "/old", { recursive: true });
  assert.equal((await shell.exec(`export OLDPWD=/old; ${probe}`)).stdout, "unset\n");
});

test("relative OLDPWD is validated against the child's current directory", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/first/old", { recursive: true });
  await mkdirFusePath(fs, "/second");
  await writeFuseFile(fs, "/second/old", new Uint8Array());
  const shell = new Shell({ fs }).use(standardCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec(`cd /first; export OLDPWD=old; ${probe}; cd /second; export OLDPWD=old; ${probe}`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "old\nunset\n");
  assert.equal(result.stderr, "");
});

test("OLDPWD validation stays fresh during concurrent opaque mutation", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/old");
  let observed!: () => void;
  const observation = new Promise<void>(resolve => { observed = resolve; });
  let replaced!: () => void;
  const replacement = new Promise<void>(resolve => { replaced = resolve; });
  const commands = new CommandRegistry();
  commands.register({ name: "observe", async execute(command) {
    await command.invoke!("bash", ["-c", 'echo "${OLDPWD-unset}"']);
    observed();
    await replacement;
    return command.invoke!("bash", ["-c", 'echo "${OLDPWD-unset}"']);
  } });
  commands.register({ name: "replace", async execute() {
    await observation;
    await removeFusePath(fs, "/old", { recursive: true });
    await writeFuseFile(fs, "/old", new Uint8Array());
    replaced();
    return { exitCode: 0 };
  } });
  const shell = new Shell({ fs, commands }).use(standardCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec(`export OLDPWD=/old; ${probe}; replace | observe; ${probe}`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/old\n/old\nunset\nunset\n");
  assert.equal(result.stderr, "");
});

test("directory validation does not reuse another filesystem's result or PATH file metadata", async () => {
  const first = createMemoryFuseFileSystem();
  const second = createMemoryFuseFileSystem();
  await mkdirFusePath(first, "/old");
  await writeFuseFile(second, "/old", new Uint8Array());
  const lookup = new PathLookup();
  const signal = new AbortController().signal;
  assert.equal(await lookup.isFile(first, "/old", signal), false);
  assert.equal(await lookup.isDirectory(first, "/old", signal), true);
  assert.equal(await lookup.isDirectory(second, "/old", signal), false);
  assert.equal(await lookup.isFile(first, "/old", signal), false);
});

for (const suspended of [false, true]) {
  test(`directory validation discards a result spanning ${suspended ? "opaque" : "synchronous"} mutation`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/old");
    const lookup = new PathLookup();
    const signal = new AbortController().signal;
    let observed!: () => void;
    const observation = new Promise<void>(resolve => { observed = resolve; });
    let finish!: () => void;
    const completion = new Promise<void>(resolve => { finish = resolve; });
    const forget = fs.forget;
    context.mock.method(fs, "forget", async (...args: Parameters<typeof forget>) => {
      observed();
      await completion;
      return forget(...args);
    }, { times: 1 });
    const pending = lookup.isDirectory(fs, "/old", signal);
    await observation;
    const resume = suspended ? lookup.suspend() : undefined;
    if (!suspended) lookup.invalidateSync();
    await removeFusePath(fs, "/old", { recursive: true });
    await writeFuseFile(fs, "/old", new Uint8Array());
    resume?.();
    finish();
    assert.equal(await pending, true);
    assert.equal(await lookup.isDirectory(fs, "/old", signal), false);
  });
}

test("cached directory validation still honors cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/old");
  const lookup = new PathLookup();
  const controller = new AbortController();
  assert.equal(await lookup.isDirectory(fs, "/old", controller.signal), true);
  const reason = new Error("cancelled");
  controller.abort(reason);
  await assert.rejects(lookup.isDirectory(fs, "/old", controller.signal), error => error === reason);
});
