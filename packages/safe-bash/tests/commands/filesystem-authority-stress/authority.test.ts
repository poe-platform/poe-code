import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import { linkFusePath, removeFusePath, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { bytes, command, effects, payload, previous, provider, unchanged } from "./helpers.js";

for (const name of ["cp", "mv"] as const) {
  for (const alias of [false, true]) test(`${name}: retained native authority distinguishes an existing target from an alias`, async () => {
    const { base, fs, events } = await provider({ alias });
    const result = await command(name, ["/source", "/target"], fs);
    assert.equal(result.exitCode, alias ? 1 : 0, result.stderr);
    assert.equal(result.stdout, "");
    if (alias) { assert.match(result.stderr, /same file/u); assert.deepEqual(effects(events), []); }
    else assert.equal(result.stderr, "");
    assert.deepEqual(await bytes(base, "/target"), payload);
    assert.deepEqual(await bytes(base, "/source"), name === "mv" && !alias ? null : payload);
  });

  test(`${name}: a missing target uses the retained source without a comparison method`, async () => {
    const { base, fs } = await provider({ target: false, comparison: "absent" });
    const result = await command(name, ["/source", "/target"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await bytes(base, "/target"), payload);
    assert.deepEqual(await bytes(base, "/source"), name === "mv" ? null : payload);
  });

  for (const comparison of ["absent", "unknown"] as const) test(`${name}: ${comparison} existing identity refuses before effects`, async () => {
    const { base, fs, events } = await provider({ comparison });
    const result = await command(name, ["/source", "/target"], fs);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/u);
    assert.deepEqual(effects(events), []);
    await unchanged(base);
  });

  for (const value of [null, {}, 0, 1, "DISTINCT"]) test(`${name}: malformed native comparison ${JSON.stringify(value)} fails before effects`, async () => {
    const { base, fs, events } = await provider();
    fs.sameInode = async () => value as Awaited<ReturnType<NonNullable<FuseFileSystem["sameInode"]>>>;
    const result = await command(name, ["/source", "/target"], fs);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /EIO/u);
    assert.deepEqual(effects(events), []);
    await unchanged(base);
  });

  for (const code of ["EIO", "ENOENT", "EACCES", "ENOTSUP"] as const) test(`${name}: authority ${code} is not downgraded to unknown`, async () => {
    const { base, fs, events } = await provider();
    const failure = new FsError(code, { syscall: "sameInode", path: "/source" });
    fs.sameInode = async () => { throw failure; };
    const result = await command(name, ["/source", "/target"], fs);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, `${name}: ${failure.message}\n`);
    assert.deepEqual(effects(events), []);
    await unchanged(base);
  });

  for (const reason of [false, null, 0, ""]) for (const rejects of [false, true]) test(`${name}: native authority preserves cancellation ${JSON.stringify(reason)}, rejects=${rejects}`, async () => {
    const { base, fs, events } = await provider();
    const controller = new AbortController();
    fs.sameInode = async (_ino, _other, controls) => {
      assert.equal(controls?.signal, controller.signal);
      controller.abort(reason);
      if (rejects) throw new FsError("EIO");
      return false;
    };
    await assert.rejects(command(name, ["/source", "/target"], fs, controller.signal), error => Object.is(error, reason));
    assert.deepEqual(effects(events), []);
    await unchanged(base);
  });
}

for (const changed of [false, true]) test(`cp -f: retained alias check precedes forced removal, changed=${changed}`, async () => {
  const { base, fs } = await provider();
  const open = fs.open, unlink = fs.unlink!;
  let writes = 0, removals = 0;
  fs.open = async (...args) => {
    if (args[1]?.access !== "read" && ++writes === 1) {
      if (changed) { await removeFusePath(base, "/target"); await linkFusePath(base, "/source", "/target"); }
      throw new FsError("EACCES");
    }
    return open(...args);
  };
  fs.unlink = async (...args) => { removals++; return unlink(...args); };
  const result = await command("cp", ["-f", "/source", "/target"], fs);
  assert.equal(result.exitCode, changed ? 1 : 0, result.stderr);
  if (changed) assert.match(result.stderr, /same file/u);
  assert.equal(removals, changed ? 0 : 1);
  assert.deepEqual(await bytes(base, "/source"), payload);
  assert.deepEqual(await bytes(base, "/target"), payload);
});

test("cp: copied display metadata cannot authorize unknown retained identity", async () => {
  const { base, fs, events } = await provider({ comparison: "unknown" });
  const getattr = fs.getattr;
  fs.getattr = async (...args) => ({ ...await getattr(...args), dev: 1n, inode: 2n });
  const result = await command("cp", ["/source", "/target"], fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.deepEqual(effects(events), []);
  assert.deepEqual(await bytes(base, "/target"), previous);
});
