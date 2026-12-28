import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, resolveFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const [count, matches] of [[132, 2], [132, 0], [132, 132], [3, 2]] as const) {
  test(`terminal glob retains ${matches} matches from ${count} entries without releasing reservations early`, async context => {
    const { fs, shell, commands } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    // Long names cross the 64 KiB listing cache with only 132 empty in-memory files.
    const names = Array.from({ length: count }, (_, index) => `${String(index).padStart(3, "0")}-${"x".repeat(220)}.${index < matches ? "needle" : "junk"}`);
    for (const directory of ["d0", "d1"]) {
      await mkdirFusePath(fs, `/work/${directory}`, { recursive: true });
      for (const name of names) await writeFuseFile(fs, `/work/${directory}/${name}`, new Uint8Array());
    }
    await symlinkFusePath(fs, "d0", "/work/d2");
    const listings: { entries: unknown[]; disposed: number }[] = [];
    const reservations: { bytes: number; releases: number }[] = [];
    const defineProperty = Object.defineProperty;
    context.mock.method(Object, "defineProperty", function<T>(target: T, key: PropertyKey, descriptor: PropertyDescriptor): T {
      if (Array.isArray(target) && key === Symbol.dispose) {
        const listing = { entries: target, disposed: 0 };
        listings.push(listing);
        const dispose = descriptor.value as () => void;
        descriptor = { ...descriptor, value() { listing.disposed++; dispose(); } };
      }
      return defineProperty(target, key, descriptor);
    });
    const glob = Runtime.prototype.glob;
    context.mock.method(Runtime.prototype, "glob", async function(this: Runtime, ...args: Parameters<Runtime["glob"]>) {
      const budget = this.budget.memoryBudget;
      const reserve = budget.reserve;
      budget.reserve = (bytes: number) => {
        const release = reserve(bytes);
        const reservation = { bytes, releases: 0 };
        reservations.push(reservation);
        return () => { reservation.releases++; release(); };
      };
      try { return await glob.apply(this, args); }
      finally { budget.reserve = reserve; }
    });
    const open = fs.opendir;
    const retainedLengths: number[] = [];
    const opens = context.mock.method(fs, "opendir", async (...args: Parameters<typeof open>) => {
      if (listings.length === 3) {
        retainedLengths.push(listings[1]!.entries.length);
        assert.equal(listings[0]!.entries.length, 3, "the shared prefix listing stays complete");
        assert.ok(listings.every(listing => listing.disposed === 0));
        assert.ok(reservations.every(reservation => reservation.releases === 0));
      }
      return open(...args);
    });
    const closes = context.mock.method(fs, "releasedir");
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    let invocations = 0;
    const bytes = 3 * (128 + 3 * 2) + 2 * names.reduce((sum, name) => sum + 128 + 3 * Buffer.byteLength(name), 0);
    commands.register({ name: "available", async execute(command) {
      assert.ok(reservations.every(reservation => reservation.releases === 1));
      assert.equal(reservations.length, 3 + 2 * count);
      assert.equal(reservations.reduce((sum, reservation) => sum + reservation.bytes, 0), bytes);
      const release = command.memoryBudget!.reserve(bytes);
      release();
      invocations++;
      return { exitCode: 0 };
    } });
    const expected = ["d0", "d1", "d2"].flatMap(directory => names.slice(0, matches).map(name => `${directory}/${name}`)).sort();
    const result = await shell.exec("shopt -s nullglob; args d*/*.needle", { limits: { maxMemoryBytes: bytes } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
    assert.deepEqual(retainedLengths, [count > 3 ? 0 : count],
      "the first transient listing must drop its entries before reading the next directory");
    assert.equal(opens.mock.callCount(), 3, "the symlink alias reuses its selected matches");
    assert.equal(closes.mock.callCount(), 3);
    assert.ok(listings.every(listing => listing.disposed === 1 && listing.entries.length === 0));
    assert.ok(reservations.every(reservation => reservation.releases === 1));
    assert.equal(reservations.length, 3 + 2 * count);
    assert.equal(reservations.reduce((sum, reservation) => sum + reservation.bytes, 0), bytes);
    assert.equal(forget.mock.calls.reduce((sum, call) => sum + call.arguments[1], 0), lookup.mock.callCount());

    listings.length = 0;
    reservations.length = 0;
    const available = await shell.exec("available d*/*.needle", { limits: { maxMemoryBytes: bytes } });
    assert.equal(available.exitCode, 0, available.stderr);
    assert.equal(invocations, 1);
    listings.length = 0;
    reservations.length = 0;
    await assert.rejects(shell.exec("available d*/*.needle", { limits: { maxMemoryBytes: bytes - 1 } }), { limit: "maxMemoryBytes" });
    assert.equal(invocations, 1);
    assert.ok(reservations.every(reservation => reservation.releases === 1));
    assert.ok(listings.every(listing => listing.disposed === 1));
    assert.equal(closes.mock.callCount(), opens.mock.callCount());
    assert.equal(forget.mock.calls.reduce((sum, call) => sum + call.arguments[1], 0), lookup.mock.callCount());
    if (count === 132 && matches === 2) {
      listings.length = 0;
      reservations.length = 0;
      await assert.rejects(shell.exec("available d*/*.needle", { limits: { maxExpansionFields: 5 } }), { limit: "maxExpansionFields" });
      assert.equal(invocations, 1, "reused terminal matches still refuse field overflow before invocation");
      assert.equal(reservations.length, 3 + 2 * count);
      assert.ok(reservations.every(reservation => reservation.releases === 1));
      assert.ok(listings.every(listing => listing.disposed === 1));
      assert.equal(closes.mock.callCount(), opens.mock.callCount());
      assert.equal(forget.mock.calls.reduce((sum, call) => sum + call.arguments[1], 0), lookup.mock.callCount());
    }
  });
}

for (const failure of ["read", "cancel", "cleanup"] as const) {
  test(`transient terminal glob preserves ${failure} precedence and can run again`, async context => {
    const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    for (const directory of ["d0", "d1"]) {
      await mkdirFusePath(fs, `/work/${directory}`, { recursive: true });
      await writeFuseFile(fs, `/work/${directory}/a.needle`, new Uint8Array(2));
      await writeFuseFile(fs, `/work/${directory}/b.needle`, new Uint8Array(1));
    }
    for (let index = 0; index < 132; index++) {
      await writeFuseFile(fs, `/work/d0/${index}-${"x".repeat(220)}.junk`, new Uint8Array());
    }
    // Hold the provider identity while installing faults; no fixture lookup is
    // counted as a lookup acquired by Shell.exec.
    const directory = await resolveFusePath(fs, "/work/d1");
    context.after(() => directory.forget());
    const controller = new AbortController();
    const reason = { cancelled: "later directory" };
    const read = fs.readdir;
    let fault = true;
    context.mock.method(fs, "readdir", async (...args: Parameters<typeof read>) => {
      if (fault && args[0] === directory.ino) {
        if (failure === "read") throw new FsError("EIO", { message: "late listing failed" });
        if (failure === "cancel") {
          const page = await read(...args);
          controller.abort(reason);
          return page;
        }
      }
      return read(...args);
    });
    const forget = fs.forget;
    let forgotten = 0;
    context.mock.method(fs, "forget", async (...args: Parameters<typeof forget>) => {
      await forget(...args);
      forgotten += args[1];
      if (fault && args[0] === directory.ino) throw new FsError("EACCES", { message: "late cleanup failed" });
    });
    const lookup = context.mock.method(fs, "lookup");
    const opens = context.mock.method(fs, "opendir");
    const closes = context.mock.method(fs, "releasedir");
    const pending = shell.exec("args d*/*.needle", { signal: controller.signal });
    if (failure === "cancel") await assert.rejects(pending, error => error === reason);
    else {
      const result = await pending;
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `shell: line 1: ${failure === "read" ? "EIO: late listing failed" : "EACCES: late cleanup failed"}\n`);
    }
    assert.equal(closes.mock.callCount(), opens.mock.callCount());
    assert.equal(forgotten, lookup.mock.callCount());
    fault = false;
    const result = await shell.exec("GLOBSORT=size; args d*/*.needle");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["d0/b.needle", "d1/b.needle", "d0/a.needle", "d1/a.needle"]);
    assert.equal(closes.mock.callCount(), opens.mock.callCount());
    assert.equal(forgotten, lookup.mock.callCount());
  });
}
