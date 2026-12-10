import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {
  Shell, CommandRegistry, agentCommands, createAgentCommands, metadataCommands,
  createMetadataCommands, createMemoryFuseFileSystem, createReadOnlyFuseFileSystem,
  createMountFuseFileSystem, createOverlayFuseFileSystem,
  MockS3Client, createS3FuseFileSystem, type PluginHost,
} from "../../../src/index.js";
import { runMetadata } from "./helpers.js";

test("metadata composition normalizes undefined quotas before constructing truncate", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const result = await runMetadata("truncate", ["-s", "2", "file"], fs, {
    limits: { maxArgumentBytes: undefined, maxArguments: undefined, maxOutputBytes: undefined, maxEntries: undefined },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/file")).size, 2n);
});

test("metadata root API preflights collisions and excludes optional network/runtime plugins", () => {
  assert.deepEqual(createMetadataCommands().map(command => command.name), ["chmod", "stat", "mktemp", "truncate", "install"]);
  const names = createAgentCommands().map(command => command.name);
  for (const name of ["chmod", "stat", "mktemp", "truncate", "install"]) assert.ok(names.includes(name), `${name} must be available in the aggregate`);
  assert.equal(new Set(names).size, names.length);
  assert.equal(names.includes("curl"), false);
  assert.equal(names.includes("safejs"), false);
  const commands = new CommandRegistry([{ name: "stat", execute: () => ({ exitCode: 23 }) }]);
  const host: PluginHost = { commands, use() {}, registerFileSystem() {} };
  const initial = commands.list();
  assert.throws(() => metadataCommands().setup(host), /already registered/u);
  assert.deepEqual(commands.list(), initial);
  metadataCommands({ replace: true }).setup(host);
  assert.equal(commands.list().length, 5);
  assert.notEqual(commands.get("stat"), initial[0]);
  assert.throws(() => createMetadataCommands({ umask: 0o1000 }), /umask/u);
  assert.throws(() => createMetadataCommands({ limits: { maxAttempts: 0 } }), /limit/u);
});

test("aggregate shell uses mktemp, chmod, stat, command substitution and a real pipeline", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tmp");
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const result = await shell.exec("file=$(mktemp); printf payload > \"$file\"; chmod u=rw,go= \"$file\"; env stat -c '%a:%s' \"$file\" | cat");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "600:7\n");
    const entries = await readFuseDirectory(fs, "/tmp");
    assert.equal(entries.length, 1);
    assert.equal(Buffer.from(await readFuseFile(fs, `/tmp/${Buffer.from(entries[0]!.name).toString()}`)).toString(), "payload");
  } finally { await shell.dispose(); }
});

test("metadata options are forwarded through the aggregate without enabling host state", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tmp");
  const shell = new Shell({ fs: fs }).use(agentCommands({ metadata: { umask: 0o200 } }));
  try {
    const result = await shell.exec("file=$(mktemp); stat -c '%a' \"$file\"");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "400\n");
  } finally { await shell.dispose(); }
});

for (const route of ["factory", "plugin"] as const) {
  for (const [umask, chmodModes, temporaryModes] of [
    [undefined, [0o477, 0o775], [0o400, 0o400, 0o600, 0o700]],
    [0o200, [0o577, 0o577], [0o400, 0o500, 0o400, 0o500]],
    [0, [0o777, 0o777], [0o600, 0o700, 0o600, 0o700]],
  ] as const) {
    for (const command of ["chmod", "mktemp"] as const) test(`${command} ${route} masks: configured ${umask ?? "omitted"}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/tmp");
      await writeFuseFile(fs, "/first", Uint8Array.of(1), { mode: 0o400 });
      await writeFuseFile(fs, "/second", Uint8Array.of(2), { mode: 0o400 });
      const options = { metadata: umask === undefined ? {} : { umask } };
      const shell = new Shell({ fs: fs, commands: new CommandRegistry(route === "factory" ? createAgentCommands(options) : []) });
      if (route === "plugin") shell.use(agentCommands(options));
      try {
        const script = command === "chmod"
          ? "umask 0300; chmod +rwx /first; umask 0002; chmod +rwx /second; stat -c %a /first /second"
          : 'umask 0300; f=$(mktemp); d=$(mktemp -d); stat -c %a "$f" "$d"; umask 0002; f=$(mktemp); d=$(mktemp -d); stat -c %a "$f" "$d"';
        const result = await shell.exec(script);
        const expected = command === "chmod" ? chmodModes : temporaryModes;
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected.map(mode => `${mode.toString(8)}\n`).join(""), ""]);
        assert.deepEqual(await readFuseFile(fs, "/first"), Uint8Array.of(1));
        assert.deepEqual(await readFuseFile(fs, "/second"), Uint8Array.of(2));
      } finally { await shell.dispose(); }
    });
  }
}

test("aggregate shell stat filesystem mode reads backend metadata through filesystem wrappers", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  for (const fs of [
    createReadOnlyFuseFileSystem(backing),
    createMountFuseFileSystem([{path:'/',core:backing,readOnly:false}]),
    createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: backing }),
  ]) {
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    try {
      const result = await shell.exec("stat --file-system --format=%T . | cat");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "memory\n");
    } finally { await shell.dispose(); }
  }
});

test("readonly VFS mutation failures do not prevent metadata reads", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  await writeFuseFile(backing, "/work/file", Uint8Array.of(7));
  const fs = createReadOnlyFuseFileSystem(backing);
  const result = await runMetadata("stat", ["-c%s", "file"], fs);
  assert.equal(result.stdout, "1\n");
  assert.equal((await runMetadata("stat", ["-c%a", "file"], fs)).stdout, `${((await statFusePath(backing, "/work/file")).mode! & 0o7777).toString(8)}\n`);
  for (const [name, args] of [["chmod", ["777", "file"]], ["mktemp", ["private.XXXXXX"]]] as const) {
    const mutation = await runMetadata(name, args, fs);
    assert.equal(mutation.exitCode, 1);
    assert.match(mutation.stderr, /EROFS/u);
  }
  assert.deepEqual((await readFuseDirectory(backing, "/work")).map(entry => Buffer.from(entry.name).toString()), ["file"]);
});

test("actual S3 metadata is readable but private-mode creation is not fabricated", async () => {
  const transport = new MockS3Client({ buckets: ["bucket"] });
  const fs = createS3FuseFileSystem({ bucket: "bucket", transport });
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/file", Uint8Array.of(1, 2, 3));
  const read = await runMetadata("stat", ["-c%s:%n", "file"], fs);
  assert.equal(read.exitCode, 0, read.stderr);
  assert.equal(read.stdout, "3:file\n");
  const before = transport.requests.length;
  for (const [name, args] of [["chmod", ["777", "file"]], ["mktemp", ["private.XXXXXX"]]] as const) {
    const result = await runMetadata(name, args, fs);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/u);
  }
  assert.ok(transport.requests.slice(before).every(request => ["headObject", "listObjectsV2"].includes(request.operation)), JSON.stringify(transport.requests.slice(before)));
  assert.deepEqual(await readFuseFile(fs, "/work/file"), Uint8Array.of(1, 2, 3));
});

test("stat awaits output backpressure and remains cancellable", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/file", Uint8Array.of(1));
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const controller = new AbortController();
  const reason = new Error("cancel blocked stat output");
  const result = runMetadata("stat", ["-c%s", "file"], fs, {}, controller.signal, {}, async () => { entered(); await new Promise(() => {}); });
  const rejected = assert.rejects(result, error => error === reason);
  await started;
  controller.abort(reason);
  await rejected;
});
