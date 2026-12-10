import assert from "node:assert/strict";
import test from "node:test";
import { type FuseDirectoryEntry, type FuseStat } from "@poe-code/safe-fs/runtime-core";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { createFixture, metadata as readMetadata } from "./fixture.js";

type Mutable<Value> = { -readonly [Key in keyof Value]: Value[Key] };
type Representation = "prototype-accessors" | "nonenumerable-own";

const optionalFields = ["allocatedBytes", "ioBlockSize", "preferredIoBlockSize", "birthtimeNs", "ino", "dev", "rdevMajor", "rdevMinor", "nlink", "uid", "gid"] as const;

function metadata<Value extends object>(values: Value, representation: Representation) {
  class MetadataView {}
  const view = new MetadataView() as Value;
  const reads = new Map<keyof Value, number>();
  for (const key of Object.keys(values) as (keyof Value)[]) {
    if (representation === "prototype-accessors") {
      Object.defineProperty(MetadataView.prototype, key, {
        get() {
          assert.equal(this, view);
          reads.set(key, (reads.get(key) ?? 0) + 1);
          return values[key];
        },
      });
    } else {
      Object.defineProperty(view, key, { value: values[key], writable: true, enumerable: false });
    }
  }
  Object.defineProperty(view, "adapterState", { value: { mutable: true }, enumerable: true });
  return {
    view,
    reads,
    change<Key extends keyof Value>(key: Key, value: Value[Key]): void {
      values[key] = value;
      if (representation === "nonenumerable-own") assert.equal(Reflect.set(view, key, value), true);
    },
  };
}

function requiredStat(): Mutable<FuseStat> {
  return { type: "file", size: 4n, mode: 0o100755, mtimeNs: 11n, atimeNs: 12n, ctimeNs: 13n };
}

const readonlyAdmission = { conditionalRemoval: false, treeRemoval: false, recursiveRemoval: false, snapshotRmdir: false,
  treeCleanup: false, anonymousFiles: false, atomicPublication: false, preserveIdentityPublication: false };

function fullStat(): Mutable<FuseStat> {
  return { ...requiredStat(), filesystemType: "fixture", changeVersion: 7n, allocatedBytes: 4096n, ioBlockSize: 1024n,
    preferredIoBlockSize: 4096n, birthtimeNs: 10n, identityDomain: {}, ino: 21n, dev: 22n, rdevMajor: 0n,
    rdevMinor: 0n, nlink: 2n, uid: 0, gid: 0 };
}

for (const representation of ["prototype-accessors", "nonenumerable-own"] as const) {
  for (const method of ["lookup", "getattr"] as const) {
    test(`${method} snapshots all named fields from ${representation} without aliases`, async () => {
      const fixture = await createFixture();
      const values = fullStat();
      const expected = { ...values };
      const delegate = metadata(values, representation);
      fixture.state.attr = delegate.view;
      const filesystem = createReadOnlyFuseFileSystem(fixture.filesystem);
      const snapshot = await readMetadata(filesystem, method);
      assert.deepEqual(snapshot, { ...expected, ...readonlyAdmission });
      assert.equal(Object.getPrototypeOf(snapshot), Object.prototype);
      assert.equal(Object.hasOwn(snapshot, "adapterState"), false);
      for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
        const descriptor = Object.getOwnPropertyDescriptor(snapshot, key);
        assert.ok(descriptor);
        assert.equal(descriptor.get, undefined);
        assert.equal(descriptor.value, expected[key]);
        if (representation === "prototype-accessors") assert.equal(delegate.reads.get(key), 1);
      }
      delegate.change("type", "directory");
      delegate.change("filesystemType", "changed-fixture");
      delegate.change("size", 99n);
      delegate.change("mode", 0);
      delegate.change("mtimeNs", 100n);
      delegate.change("atimeNs", 101n);
      delegate.change("ctimeNs", 102n);
      for (const key of optionalFields) {
        if (key === "uid" || key === "gid") delegate.change(key, 103);
        else delegate.change(key, 103n);
      }
      delegate.change("identityDomain", {});
      delegate.change("changeVersion", 8n);
      assert.deepEqual(snapshot, { ...expected, ...readonlyAdmission });
      assert.deepEqual(await readMetadata(filesystem, method), { ...values, ...readonlyAdmission });
      const mutable = snapshot as Mutable<FuseStat>;
      mutable.mode = 0o777;
      mutable.ino = 999n;
      assert.equal(delegate.view.mode, 0);
      assert.equal(delegate.view.ino, 103n);
      for (const key of ["ioBlockSize", "rdevMajor", "rdevMinor"] as const) {
        mutable[key] = 999n;
        assert.equal(delegate.view[key], 103n);
      }
    });

    test(`${method} preserves optional absence for ${representation}`, async () => {
      const fixture = await createFixture();
      const expected = requiredStat();
      fixture.state.attr = metadata(expected, representation).view;
      const snapshot = await readMetadata(createReadOnlyFuseFileSystem(fixture.filesystem), method);
      assert.deepEqual(snapshot, { ...expected, ...readonlyAdmission });
      for (const key of [...optionalFields, "filesystemType", "identityDomain", "changeVersion"] as const) assert.equal(Object.hasOwn(snapshot, key), false);
    });

    test(`${method} preserves all ${2 ** optionalFields.length} optional-field permutations for ${representation}`, async () => {
      const fixture = await createFixture();
      const filesystem = createReadOnlyFuseFileSystem(fixture.filesystem);
      for (let mask = 0; mask < 2 ** optionalFields.length; mask++) {
        const expected = requiredStat();
        optionalFields.forEach((key, index) => {
          if ((mask & (1 << index)) === 0) return;
          if (key === "uid" || key === "gid") expected[key] = 0;
          else expected[key] = 0n;
        });
        fixture.state.attr = metadata(expected, representation).view;
        const snapshot = await readMetadata(filesystem, method);
        assert.deepEqual(snapshot, { ...expected, ...readonlyAdmission });
        for (const key of optionalFields) {
          assert.equal(Object.hasOwn(snapshot, key), Object.hasOwn(expected, key));
        }
      }
    });
  }

  test(`readdir snapshots named fields from ${representation} without aliases`, async () => {
    const fixture = await createFixture();
    const values: Mutable<FuseDirectoryEntry> = { name: Uint8Array.of(102), type: "file", nextOffset: 1n };
    const delegate = metadata(values, representation);
    fixture.filesystem.readdir = async () => ({ entries: [delegate.view], eof: true });
    const filesystem = createReadOnlyFuseFileSystem(fixture.filesystem);
    const dh = await filesystem.opendir(filesystem.root);
    try {
      const snapshots = (await filesystem.readdir(filesystem.root, dh, 0n, 1)).entries;
      const snapshot = snapshots[0]!;
      assert.deepEqual(snapshot, { name: Uint8Array.of(102), type: "file", nextOffset: 1n });
      assert.equal(Object.getPrototypeOf(snapshot), Object.prototype);
      assert.equal(Object.hasOwn(snapshot, "adapterState"), false);
      for (const key of ["name", "type", "nextOffset"] as const) {
        const descriptor = Object.getOwnPropertyDescriptor(snapshot, key);
        assert.ok(descriptor);
        assert.equal(descriptor.get, undefined);
        if (representation === "prototype-accessors") assert.equal(delegate.reads.get(key), 1);
      }
      values.name.fill(1);
      delegate.change("name", Uint8Array.of(114));
      delegate.change("type", "symlink");
      assert.deepEqual(snapshot, { name: Uint8Array.of(102), type: "file", nextOffset: 1n });
      const next = await filesystem.readdir(filesystem.root, dh, 0n, 1);
      assert.deepEqual(next.entries, [{ name: Uint8Array.of(114), type: "symlink", nextOffset: 1n }]);
      snapshot.name.fill(0);
      assert.deepEqual(delegate.view.name, Uint8Array.of(114));
    } finally { await filesystem.releasedir(filesystem.root, dh); }
  });
}
