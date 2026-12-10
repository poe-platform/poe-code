import { writeFuseFile, readFuseFile, mkdirFusePath, statFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError } from "../../../src/index.js";
import type { FusePublicationOptions, FuseStat } from "@poe-code/safe-fs/runtime-core";
import { archive, binary, direct, fixture, member, wrapped } from "./helpers.js";

for (const permissions of [false, true, undefined]) {
  test(`tar native publication honors directory permissions=${permissions}`, async () => {
    const base = createMemoryFuseFileSystem();
    const publications: FusePublicationOptions[] = [];
    const project = (attr: FuseStat): FuseStat => {
      const { permissions: ignored, ...rest } = attr;
      return permissions === undefined ? rest : { ...rest, permissions };
    };
    const filesystem = wrapped(base, {
      async lookup(...args) { const entry = await base.lookup(...args); return { ...entry, attr: project(entry.attr) }; },
      async getattr(...args) { return project(await base.getattr(...args)); },
      async publish(parent, name, source, options) {
        publications.push(options);
        if (permissions === false && options.mode !== undefined) throw new FsError("ENOTSUP");
        return base.publish!(parent, name, source, options);
      },
    });
    const { shell } = await fixture({}, filesystem);
    try {
      await writeFuseFile(base, "/work/image.bin", binary);
      const created = await shell.exec("tar -cf /photos.tar image.bin");
      assert.equal(created.exitCode, 0, created.stderr);
      assert.equal(publications.length, 1);
      assert.equal(publications[0]!.expected, null);
      assert.equal(Object.hasOwn(publications[0]!, "mode"), permissions !== false);
      assert.equal(publications[0]!.mode, permissions === false ? undefined : 0o644);
      const extracted = await shell.exec("tar -xf /photos.tar -C /out");
      assert.equal(extracted.exitCode, 0, extracted.stderr);
      assert.equal(publications.length, 2);
      assert.equal(publications[1]!.mode, permissions === false ? undefined : 0o666);
      assert.equal(Object.hasOwn(publications[1]!, "mode"), permissions !== false);
      assert.equal(publications[1]!.expected, null);
      assert.ok(publications[1]!.signal instanceof AbortSignal);
      assert.deepEqual(await readFuseFile(base, "/out/image.bin"), binary);
    } finally { await shell.dispose(); }
  });
}

for (const permissionless of ["first", "second"]) test(`tar chooses permissions from each extracted parent: ${permissionless}`, async () => {
  const base = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/work/first", { recursive: true });
  await mkdirFusePath(base, "/work/second");
  await writeFuseFile(base, "/work/archive.tar", archive(member("first/file", binary), member("second/file", binary)));
  const directories = new Map<unknown, string>();
  const modes: Array<{ parent: string; mode?: number }> = [];
  const filesystem = wrapped(base, {
    async lookup(...args) {
      const entry = await base.lookup(...args);
      if (entry.attr.type === "directory") directories.set(entry.ino, new TextDecoder().decode(args[1]));
      return entry;
    },
    async getattr(...args) {
      const attr = await base.getattr(...args);
      return directories.get(args[0]) === permissionless ? { ...attr, permissions: false } : attr;
    },
    async publish(parent, name, source, options) {
      modes.push({ parent: directories.get(parent)!, ...(Object.hasOwn(options, "mode") ? { mode: options.mode } : {}) });
      return base.publish!(parent, name, source, options);
    },
  });
  const result = await direct(["xf", "archive.tar"], filesystem);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(modes, ["first", "second"].map(parent => ({ parent, ...(parent === permissionless ? {} : { mode: 0o644 }) })));
});

test("explicit permission policies mask ordinary write bits without enabling special bits", async () => {
  const { fs, shell } = await fixture();
  try {
    await writeFuseFile(fs, "/work/file", binary);
    assert.equal((await shell.exec("tar -cf archive --mode=7777 file")).exitCode, 0);
    for (const [flag, expected] of [["--same-permissions", 0o777], ["--no-same-permissions", 0o755]] as const) {
      const result = await shell.exec(`tar -xf archive -C /out ${flag}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal((await statFusePath(fs, "/out/file")).mode! & 0o7777, expected);
    }
  } finally { await shell.dispose(); }
});

test("explicit permission restoration refuses before directory and publication effects", async () => {
  const base = createMemoryFuseFileSystem();
  let effects = 0;
  const filesystem = wrapped(base, {
    async lookup(...args) { const entry = await base.lookup(...args); return { ...entry, attr: { ...entry.attr, permissions: false } }; },
    async getattr(...args) { return { ...await base.getattr(...args), permissions: false }; },
    async mkdir(...args) { effects++; return base.mkdir!(...args); },
    async publish(...args) { effects++; return base.publish!(...args); },
  });
  const { shell } = await fixture({}, filesystem);
  try {
    await mkdirFusePath(base, "/work/nested");
    await writeFuseFile(base, "/work/nested/file", binary);
    await writeFuseFile(base, "/out/file", Buffer.from("existing"));
    assert.equal((await shell.exec("tar -cf archive nested")).exitCode, 0);
    effects = 0;
    const result = await shell.exec("tar -xf archive -C /out --same-permissions");
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /does not support restoring archive permissions/);
    assert.equal(effects, 0);
    assert.deepEqual((await readFuseDirectory(base, "/out")).map(entry => new TextDecoder().decode(entry.name)), ["file"]);
    assert.equal(Buffer.from(await readFuseFile(base, "/out/file")).toString(), "existing");
  } finally { await shell.dispose(); }
});
