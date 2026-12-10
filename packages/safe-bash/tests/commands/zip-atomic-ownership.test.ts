import { mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, scopeFuseFileSystem, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { FsError, Shell, archiveCommands, createMemoryFuseFileSystem } from "../../src/index.js";


async function pathOf(fs: FuseFileSystem, parent: Parameters<FuseFileSystem["lookup"]>[0], name: Uint8Array): Promise<string> {
  const path = new TextDecoder().decode((await fs.getpath!(parent)).bytes());
  return `${path === "/" ? "" : path}/${new TextDecoder().decode(name)}`;
}

test("archive creation and extraction publish under retained native parents", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/source", { recursive: true });
  await writeFuseFile(fs, "/work/source/input", Buffer.from("payload"));
  const core = fs, publish = core.publish!.bind(core), mkdir = core.mkdir!.bind(core);
  const creations = new Set<string>();
  core.publish = async (...args) => { creations.add(await pathOf(core, args[0], args[1])); return publish(...args); };
  core.mkdir = async (...args) => { creations.add(await pathOf(core, args[0], args[1])); return mkdir(...args); };
  const shell = new Shell({ fs: core, cwd: "/work" }).use(archiveCommands());
  context.after(() => shell.dispose());
  const archive = await shell.exec("zip -r archive.zip source");
  assert.equal(archive.exitCode, 0, archive.stderr);
  const extraction = await shell.exec("unzip archive.zip -d recovered");
  assert.equal(extraction.exitCode, 0, extraction.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/recovered/source/input")).toString(), "payload");
  for (const path of ["/work/archive.zip", "/work/recovered", "/work/recovered/source/input"]) assert.ok(creations.has(path), path);
});

for (const command of ["zip", "unzip"]) {
  test(`${command} refuses a destination replaced inside publication and preserves its bytes`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/input", Buffer.from("original payload"));
    const core = fs;
    const shell = new Shell({ fs: core, cwd: "/work" }).use(archiveCommands());
    context.after(() => shell.dispose());
    assert.equal((await shell.exec("zip archive.zip input")).exitCode, 0);
    const destination = command === "zip" ? "/work/archive.zip" : "/work/input";
    let injected = false;
    const publish = core.publish!.bind(core);
    core.publish = async (...args) => {
      if (!injected && await pathOf(core, args[0], args[1]) === destination) {
        injected = true;
        await removeFusePath(fs, destination);
        await writeFuseFile(fs, destination, Buffer.from("replacement owned by another operation"));
      }
      return publish(...args);
    };
    const result = await shell.exec(command === "zip" ? "zip archive.zip input" : "unzip -o archive.zip");
    assert.equal(injected, true);
    assert.notEqual(result.exitCode, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, destination)).toString(), "replacement owned by another operation");
  });

  test(`${command} cleanup never removes a replacement after native publication fails`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/input", Buffer.from("original payload"));
    const core = fs;
    const shell = new Shell({ fs: core, cwd: "/work" }).use(archiveCommands());
    context.after(() => shell.dispose());
    assert.equal((await shell.exec("zip archive.zip input")).exitCode, 0);
    const destination = command === "zip" ? "/work/archive.zip" : "/work/input";
    let injected = false;
    core.publish = async (...args) => {
      assert.equal(await pathOf(core, args[0], args[1]), destination);
      injected = true;
      await removeFusePath(fs, destination);
      await writeFuseFile(fs, destination, Buffer.from("replacement must survive cleanup"));
      throw new FsError("EIO");
    };
    const result = await shell.exec(command === "zip" ? "zip archive.zip input" : "unzip -o archive.zip");
    assert.equal(injected, true);
    assert.notEqual(result.exitCode, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, destination)).toString(), "replacement must survive cleanup");
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), ["archive.zip", "input"]);
  });
}

test("ZIP never claims an archive created after observing an absent destination", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/input", Buffer.from("payload"));
  const core = fs, publish = core.publish!.bind(core);
  let injected = false;
  core.publish = async (...args) => {
    assert.equal(args[3].expected, null);
    injected = true;
    await writeFuseFile(fs, "/work/archive.zip", Buffer.from("foreign archive"));
    return publish(...args);
  };
  const shell = new Shell({ fs: core, cwd: "/work" }).use(archiveCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("zip archive.zip input");
  assert.equal(injected, true);
  assert.notEqual(result.exitCode, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/archive.zip")).toString(), "foreign archive");
});

test("unzip supplies final metadata during native directory and file creation", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/source", { recursive: true });
  await writeFuseFile(fs, "/work/source/input", Buffer.from("payload"));
  const core = fs;
  const setup = new Shell({ fs: scopeFuseFileSystem(core, () => {}, new AbortController().signal), cwd: "/work" }).use(archiveCommands());
  const setupResult = await setup.exec("zip archive.zip source/input");
  assert.equal(setupResult.exitCode, 0, JSON.stringify(setupResult));
  await setup.dispose();
  let creations = 0;
  const source = await statFusePath(fs, "/work/source/input");
  const mkdir = core.mkdir!.bind(core), publish = core.publish!.bind(core);
  core.mkdir = async (...args) => {
    creations++; assert.equal(args[2], 0o755); assert.equal(args[3]?.expected, null);
    return mkdir(...args);
  };
  core.publish = async (...args) => {
    creations++; assert.equal(args[3].mode, source.mode! & 0o777);
    assert.equal(typeof args[3].atimeNs, "bigint"); assert.equal(typeof args[3].mtimeNs, "bigint");
    return publish(...args);
  };
  const shell = new Shell({ fs: core, cwd: "/work" }).use(archiveCommands());
  try {
    const result = await shell.exec("unzip -d output archive.zip");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(creations, 3);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/output/source/input")).toString(), "payload");
  } finally { await shell.dispose(); }
});
