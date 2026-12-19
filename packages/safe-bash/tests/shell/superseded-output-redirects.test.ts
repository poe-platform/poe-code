import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const depth of [1, 32]) for (const count of [1, 50, 200]) {
  test(`${count} output redirects at depth ${depth} keep bounded live handles`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    let directory = "";
    for (let level = 0; level < depth; level++) {
      directory += "/d";
      await mkdirFusePath(fs, directory);
    }
    const create = fs.create!.bind(fs);
    const release = fs.release.bind(fs);
    const write = fs.write!.bind(fs);
    const live = new Set<Parameters<typeof release>[1]>();
    const released: Parameters<typeof release>[1][] = [];
    const created: Parameters<typeof release>[1][] = [];
    const atWrite: number[] = [];
    let peak = 0;
    t.mock.method(fs as Required<Pick<typeof fs, "create">>, "create", async (...args: Parameters<typeof create>) => {
      const entry = await create(...args);
      created.push(entry.fh);
      live.add(entry.fh);
      peak = Math.max(peak, live.size);
      return entry;
    });
    t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => {
      released.push(args[1]);
      live.delete(args[1]);
      await release(...args);
    });
    t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write", async (...args: Parameters<typeof write>) => {
      atWrite.push(live.size);
      return write(...args);
    });
    const names = Array.from({ length: count }, (_, index) => `${directory}/log${index}`);
    const result = await shell.exec(`say done${names.map(path => ` >${path}`).join("")}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(live.size, 0);
    assert.equal(released.length, created.length);
    for (const [index, handle] of created.entries()) assert.equal(released[index], handle, "each created handle is released once, in redirect order");
    assert.equal(created.length, count);
    assert.ok(peak <= 2, `peak live handles: ${peak}`);
    assert.deepEqual(atWrite, [1]);
    for (const path of names) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), path === names.at(-1) ? "done\n" : "");
    }
  });
}

for (const failure of ["open", "flush", "release"] as const) {
  test(`superseded outputs release each handle once on ${failure} failure`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const create = t.mock.method(fs as Required<Pick<typeof fs, "create">>, "create", fs.create!.bind(fs));
    if (failure !== "open") {
      const original = fs[failure]!.bind(fs);
      let failed = false;
      t.mock.method(fs as Required<Pick<typeof fs, "flush" | "release">>, failure, async (...args: Parameters<typeof fs.release>) => {
        await original(...args);
        if (!failed) {
          failed = true;
          throw new FsError("ENOSPC", { syscall: failure });
        }
      });
    }
    const release = t.mock.method(fs, "release", fs.release.bind(fs));
    const result = await shell.exec(`say unexpected >first >second >${failure === "open" ? "missing/third" : "third"} || say recovered`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "recovered\n");
    assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
    assert.ok(result.stderr.includes(failure === "open" ? "No such file or directory" : "No space left on device"), result.stderr);
    const created = create.mock.calls.map(call => call.result);
    assert.equal(created.length, 2, "stop opening files when retirement fails");
    assert.equal(release.mock.callCount(), created.length);
    for (const [index, entry] of (await Promise.all(created)).entries()) {
      assert.ok(entry);
      assert.equal(release.mock.calls[index]!.arguments[1], entry.fh);
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/first")), "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/second")), "");
  });
}

for (const [script, first, second] of [
  ["both >first 2>&1 >second", "err\n", "out\n"],
  ["both &>first >second", "err\n", "out\n"],
  ["say done >first 3>&1- >second >&3", "done\n", ""],
  ["say done >first 3>&1 1>&- >second >&3", "done\n", ""],
  ["exec 3>first; say temporary 3>second; say retained >&3", "retained\n", ""],
  ["say temporary {fd}>first >second; say retained >&$fd", "retained\n", "temporary\n"],
  ["say done >>first >second >first", "done\n", ""],
] as const) {
  test(`superseding outputs preserves aliases and truncation: ${script}`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    await writeFuseFile(fs, "/first", new TextEncoder().encode("old\n"));
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/first")), first);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/second")), second);
  });
}
