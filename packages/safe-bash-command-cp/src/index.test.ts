import { mkdirFusePath, linkFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { statFusePath, readFuseFile, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { CommandRegistry, commandRuntimeIdentity, createCommandArguments, getCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { createCpCommand, createCpCommands, cpCommands } from "./index.js";

async function context(args: string[]): Promise<CommandContext> {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/source/nested", { recursive: true });
  await writeFuseFile(fs, "/source/nested/file", new Uint8Array([255, 0, 254]));
  const carrier = createCommandArguments(args);
  return { command: "cp", args: carrier.args, argumentValues: carrier, fs: fs, cwd: "/", env: {},
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal };
}

test("private factory retains canonical contracts and copies bytes", async () => {
  const invocation = await context(["/source/nested/file", "/copy"]);
  const definition = createCpCommand();
  assert.equal(definition.runtimeIdentity, commandRuntimeIdentity);
  assert.equal(getCommandArguments(invocation), invocation.argumentValues);
  assert.equal((await definition.execute(invocation)).exitCode, 0);
  assert.deepEqual(await readFuseFile(invocation.fs, "/copy"), new Uint8Array([255, 0, 254]));
});

{
  test("cp masks creation permissions on the inode core", async () => {
    const invocation = await context(["/source/nested/file", "/copy"]);
    const fs = invocation.fs;
    await setattrFusePath(fs, "/source/nested/file", { mode: 0o666 });
    Object.defineProperty(fs, creationUmask, { value: 0o027 });
    assert.equal((await createCpCommand().execute(invocation)).exitCode, 0);
    assert.equal((await statFusePath(fs, "/copy")).mode! & 0o777, 0o640);
    assert.deepEqual(await readFuseFile(fs, "/copy"), new Uint8Array([255, 0, 254]));
  });
}

test("cp plugin rejects collisions and permits explicit replacement", () => {
  const commands = new CommandRegistry();
  const host = { commands, use() {}, registerFileSystem() {} };
  cpCommands().setup(host);
  const original = commands.get("cp");
  assert.throws(() => cpCommands().setup(host), /already registered/);
  assert.equal(commands.get("cp"), original);
  cpCommands({ replace: true }).setup(host);
  assert.notEqual(commands.get("cp"), original);
  assert.deepEqual(createCpCommands().map(command => command.name), ["cp"]);
});

for (const limits of [{ maxDirectoryEntries: 0 }, { maxRecursiveDirectoryDepth: 0 }]) {
  test(`cp enforces explicit limits before copying: ${JSON.stringify(limits)}`, async () => {
    const invocation = await context(["-R", "/source", "/copy"]);
    assert.equal((await createCpCommand({ limits }).execute(invocation)).exitCode, 1);
    await assert.rejects(statFusePath(invocation.fs, "/copy/nested/file"));
  });
}
for (const limit of [-1, 0.5, NaN]) test(`cp rejects invalid limit ${limit}`, () => {
  assert.throws(() => createCpCommand({ limits: { maxDirectoryEntries: limit } }), RangeError);
  assert.throws(() => createCpCommand({ limits: { maxRecursiveDirectoryDepth: limit } }), RangeError);
});

test("cp preserves cancellation reason identity", async () => {
  const invocation = await context(["/source/nested/file", "/copy"]);
  const controller = new AbortController();
  const reason = new Error("cancel cp");
  controller.abort(reason);
  await assert.rejects(async () => createCpCommand().execute({ ...invocation, signal: controller.signal }), error => error === reason);
});

for (const files of [12, 180]) test(`cp releases recursive lookup references while traversing ${files} files`, async () => {
  const invocation = await context(["-R", "/source", "/copy"]);
  const native = invocation.fs;
  for (let index = 0; index < files; index++) await writeFuseFile(native, `/source/file-${index}`, Uint8Array.of(index));
  let outstanding = 0, highWater = 0;
  const fs = new Proxy(native, { get(target, key) {
    if (key === "lookup") return async (...args: Parameters<typeof native.lookup>) => {
      const entry = await native.lookup(...args); outstanding++; highWater = Math.max(highWater, outstanding); return entry;
    };
    if (key === "create") return async (...args: Parameters<NonNullable<typeof native.create>>) => {
      const entry = await native.create!(...args); outstanding++; highWater = Math.max(highWater, outstanding); return entry;
    };
    if (key === "mkdir") return async (...args: Parameters<NonNullable<typeof native.mkdir>>) => {
      const entry = await native.mkdir!(...args); outstanding++; highWater = Math.max(highWater, outstanding); return entry;
    };
    if (key === "forget") return async (...args: Parameters<typeof native.forget>) => { outstanding -= args[1]; return native.forget(...args); };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await createCpCommand().execute({ ...invocation, fs });
  assert.equal(result.exitCode, 0);
  assert.equal(outstanding, 0);
  assert.ok(highWater < 40, `retained ${highWater} lookup references for a shallow tree`);
  assert.deepEqual(await readFuseFile(native, `/copy/file-${files - 1}`), Uint8Array.of(files - 1));
});

test("cp keeps the retained hard-link identity through preflight and publication", async () => {
  const owner = createMemoryFuseFileSystem();
  await mkdirFusePath(owner, "/source");
  await writeFuseFile(owner, "/source/first", Uint8Array.of(7));
  await linkFusePath(owner, "/source/first", "/source/second");
  const values = createCommandArguments(["-R", "--preserve=links", "/source", "/copy"]);
  const result = await createCpCommand().execute({ command: "cp", args: values.args, argumentValues: values, cwd: "/", env: {}, fs: owner,
    stdin: toByteSource(""), signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 0);
  assert.equal((await statFusePath(owner, "/copy/first")).ino, (await statFusePath(owner, "/copy/second")).ino);
  assert.notEqual((await statFusePath(owner, "/copy/first")).ino, (await statFusePath(owner, "/source/first")).ino);
  assert.deepEqual(await readFuseFile(owner, "/copy/second"), Uint8Array.of(7));
});

test("backup copy replaces the named symlink and keeps its original inode", async () => {
  const invocation = await context(["-b", "/file~", "/alias"]), fs = invocation.fs;
  await writeFuseFile(fs, "/file~", Uint8Array.of(1));
  await writeFuseFile(fs, "/file", Uint8Array.of(9));
  await symlinkFusePath(fs, "file", "/alias");
  const original = await fs.lookup(fs.root, new TextEncoder().encode("alias"));
  try {
    assert.equal((await createCpCommand().execute(invocation)).exitCode, 0);
    const saved = await fs.lookup(fs.root, new TextEncoder().encode("alias~"));
    try {
      assert.equal(await fs.sameInode!(original.ino, saved.ino), true);
      assert.equal(new TextDecoder().decode(await fs.readlink(saved.ino)), "file");
    } finally { await fs.forget(saved.ino, 1); }
    assert.deepEqual(await readFuseFile(fs, "/alias"), Uint8Array.of(1));
    assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(9));
  } finally { await fs.forget(original.ino, 1); await fs.destroy(); }
});

for (const alias of ["source", "destination"] as const) test(`backup refuses a slot hardlinked to the ${alias}`, async () => {
  const invocation = await context(["-b", "/input", "/output"]), fs = invocation.fs;
  try {
    await writeFuseFile(fs, "/input", Uint8Array.of(1));
    await writeFuseFile(fs, "/output", Uint8Array.of(9));
    const old = alias === "source" ? "/input" : "/output";
    await linkFusePath(fs, old, "/output~");
    assert.equal((await createCpCommand().execute(invocation)).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/output"), Uint8Array.of(9));
    assert.deepEqual(await readFuseFile(fs, "/output~"), await readFuseFile(fs, old));
  } finally { await fs.destroy(); }
});

test("backup publication keeps a numbered slot created while reading the source", async () => {
  const invocation = await context(["--backup=numbered", "/input", "/output"]), fs = invocation.fs;
  await writeFuseFile(fs, "/input", Uint8Array.of(1));
  await writeFuseFile(fs, "/output", Uint8Array.of(9));
  const publish = fs.publish!;
  fs.publish = (parent, name, source, options) => publish(parent, name, (async function* () {
    for await (const block of source) {
      assert.deepEqual(await readFuseFile(fs, "/output"), Uint8Array.of(9));
      await writeFuseFile(fs, "/output.~1~", Uint8Array.of(7));
      yield block;
    }
  })(), options);
  try {
    assert.equal((await createCpCommand().execute(invocation)).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/output"), Uint8Array.of(9));
    assert.deepEqual(await readFuseFile(fs, "/output.~1~"), Uint8Array.of(7));
  } finally { await fs.destroy(); }
});

for (const options of [[], ["-n"], ["--update=none"]]) test(`cp ${options.join(" ")} preserves an independently created missing destination`, async () => {
  const invocation = await context([...options, "/source/nested/file", "/output"]), fs = invocation.fs;
  const create = fs.create!;
  let intercepted = false;
  fs.create = async (parent, name, request) => {
    if (!intercepted && new TextDecoder().decode(name) === "output") {
      intercepted = true;
      await writeFuseFile(fs, "/output", Uint8Array.of(77));
    }
    return create(parent, name, request);
  };
  try {
    assert.equal((await createCpCommand().execute(invocation)).exitCode, options.length ? 0 : 1);
    assert.equal(intercepted, true);
    assert.deepEqual(await readFuseFile(fs, "/output"), Uint8Array.of(77));
  } finally { await fs.destroy(); }
});
