import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

const bytes = text => new TextEncoder().encode(text);

async function check(fs, path, expected, nlink) {
  assert.deepEqual(await readFuseFile(fs, path), bytes(expected), path);
  const stat = await statFusePath(fs, path);
  assert.equal(stat.nlink, BigInt(nlink), path);
  assert.equal(stat.type, "file", path);
}

for (const flags of ["--backup=simple", "--backup=existing"]) {
  test(`cp ${flags} replaces a distinct source hard link with the old destination`, async () => {
    const shell = new RustWasmBash({cwd: "/", forceNative: true});
    try {
      for (const payload of ["PAYLOAD", "A\0B\n", ""]) {
        for (let repeat = 0; repeat < 3; repeat++) {
          await writeFuseFile(shell.fs, "/a", bytes(payload));
          const setup = await shell.exec("printf OLD > b; ln a b~");
          assert.equal(setup.exitCode, 0, setup.stderr);
          const result = await shell.exec(`cp ${flags} a b`);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
          await check(shell.fs, "/a", payload, 1);
          await check(shell.fs, "/b", payload, 1);
          await check(shell.fs, "/b~", "OLD", 1);
          assert.equal((await shell.exec("rm a b b~")).exitCode, 0);
          await assert.rejects(statFusePath(shell.fs, "/a"), {code: "ENOENT"});
        }
      }
    } finally {
      await shell.dispose();
    }
  });
}

test("cp backup retains source binding and destination alias guards", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [setup, command, error, links] of [
      ["ln a b~", "cp -b b~ b", "backup would destroy source", [2, 1, 2]],
      ["ln a b~; ln -s / alias", "cp -b alias/b~ b", "backup would destroy source", [2, 1, 2]],
      ["ln b b~", "cp -b a b", "backup aliases the destination", [1, 2, 2]],
      ["ln a b~", "cp a b~", "same file", [2, 1, 2]],
      ["ln a b~; ln -s b~ alias", "cp -b alias b", "backup would destroy source", [2, 1, 2]],
    ]) {
      const seeded = await shell.exec(`printf PAYLOAD > a; printf OLD > b; ${setup}`);
      assert.equal(seeded.exitCode, 0, seeded.stderr);
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1, command);
      assert.ok(result.stderr.includes(error), result.stderr);
      await check(shell.fs, "/a", "PAYLOAD", links[0]);
      await check(shell.fs, "/b", "OLD", links[1]);
      await check(shell.fs, "/b~", links[0] === 2 ? "PAYLOAD" : "OLD", links[2]);
      assert.equal((await shell.exec("rm -f a b b~ alias")).exitCode, 0);
    }
    const numbered = await shell.exec("printf PAYLOAD > a; printf OLD > b; ln a b~; cp --backup=numbered a b");
    assert.deepEqual([numbered.exitCode, numbered.stdout, numbered.stderr], [0, "", ""]);
    await check(shell.fs, "/a", "PAYLOAD", 2);
    await check(shell.fs, "/b", "PAYLOAD", 1);
    await check(shell.fs, "/b~", "PAYLOAD", 2);
    await check(shell.fs, "/b.~1~", "OLD", 1);
  } finally {
    await shell.dispose();
  }
});

for (const failure of ["read", "source revision"]) {
  test(`cp backup source alias rolls back on ${failure} failure and permits retry`, {skip: !WebAssembly.Suspending}, async () => {
    const memory = createMemoryFuseFileSystem();
    let armed = false, injected = false;
    const fs = new Proxy(memory, {get(target, key) {
      if (key === "read" && failure === "read") return async (...args) => {
        if (armed) {
          injected = true;
          throw new Error("injected copy read failure");
        }
        return target.read(...args);
      };
      if (key === "release" && failure === "source revision") return async (...args) => {
        await target.release(...args);
        if (armed) {
          armed = false;
          injected = true;
          await writeFuseFile(memory, "/a", bytes("CHANGED"));
        }
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    const shell = new RustWasmBash({fs, cwd: "/", forceNative: true});
    try {
      const setup = await shell.exec("printf PAYLOAD > a; printf OLD > b; ln a b~");
      assert.equal(setup.exitCode, 0, setup.stderr);
      armed = true;
      const result = await shell.exec("cp -b a b");
      armed = false;
      assert.equal(injected, true);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(failure === "read" ? "EIO" : "EAGAIN"), result.stderr);
      const payload = failure === "read" ? "PAYLOAD" : "CHANGED";
      await check(memory, "/a", payload, 2);
      await check(memory, "/b", "OLD", 1);
      await check(memory, "/b~", payload, 2);
      const retry = await shell.exec("cp -b a b");
      assert.deepEqual([retry.exitCode, retry.stdout, retry.stderr], [0, "", ""]);
      await check(memory, "/a", payload, 1);
      await check(memory, "/b", payload, 1);
      await check(memory, "/b~", "OLD", 1);
    } finally {
      await shell.dispose();
      await memory.destroy();
    }
  });
}
