import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, rmdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource } from "safe-bash-contracts";
import { creationUmask } from "safe-bash-contracts/runtime-control";
import { createMkdirCommand, type MkdirCommandsOptions } from "./index.js";

// Encode components losslessly over the memory backend's UTF-8 names.
function fixture(): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    mkdir: (parent, name, mode, options) => memory.mkdir!(parent, key(name), mode, options),
    rmdir: (parent, name, options) => memory.rmdir!(parent, key(name), options),
  };
  delete fs.getpath;
  delete fs.statChild;
  delete fs.statChildren;
  return fs;
}

async function run(fs: FuseFileSystem, args: readonly (string | Uint8Array)[], cwd = "/", options: MkdirCommandsOptions = {}) {
  const values = createCommandArguments(args.map(arg => typeof arg === "string" ? arg : shellValueFromBytes(arg)));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createMkdirCommand(options).execute({
    command: "mkdir", args: values.args, argumentValues: values, fs, cwd, env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

// Recorded GNU mkdir output: traversal through .. never creates an ancestor.
for (const [operand, created, root, children] of [
  ["a/../b", ["a", "a/../b"], ["a", "b"], []],
  ["a/..", ["a"], ["a"], []],
  ["a/..//", ["a"], ["a"], []],
  ["a/b/../../c", ["a", "a/b", "a/b/../../c"], ["a", "c"], ["b"]],
  ["a/b/../..", ["a", "a/b"], ["a"], ["b"]],
  ["a/b", ["a", "a/b"], ["a"], ["b"]],
  ["a/./b", ["a", "a/./b"], ["a"], ["b"]],
  ["a//b/", ["a", "a//b/"], ["a"], ["b"]],
] as const) {
  for (const flags of [["-pv"], ["--parents", "--verbose"]]) {
    for (const existingParent of [false, true]) {
      test(`mkdir verbose ${operand} with ${flags.join(" ")} and existing parent=${existingParent}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        await mkdirFusePath(fs, "/work", { mode: 0o711 });
        if (existingParent) await mkdirFusePath(fs, "/work/a", { mode: 0o700 });
        const args = [...flags, operand];
        assert.deepEqual(await run(fs, args, "/work"), {
          exitCode: 0, stderr: "",
          stdout: created.filter(path => !existingParent || path !== "a")
            .map(path => `mkdir: created directory '${path}'\n`).join(""),
        });
        assert.deepEqual(await run(fs, args, "/work"), { exitCode: 0, stdout: "", stderr: "" });
        assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()).sort(), root);
        assert.deepEqual((await readFuseDirectory(fs, "/work/a")).map(entry => Buffer.from(entry.name).toString()).sort(), children);
        for (const path of ["", ...root, ...children.map(child => `a/${child}`)]) {
          const stat = await statFusePath(fs, `/work/${path}`);
          assert.equal(stat.type, "directory");
          assert.equal(stat.mode! & 0o7777, path === "" ? 0o711 : existingParent && path === "a" ? 0o700 : 0o755);
          if (path !== "" && path !== "a") assert.deepEqual(await readFuseDirectory(fs, `/work/${path}`), []);
        }
      });
    }
  }
}

test("mkdir bounds original argument bytes before creating any operand", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  const name = Buffer.from([120, 255]);
  const result = await run(fs, [name, "ascii"], "/", { limits: { maxArgumentBytes: 6 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /argument byte limit exceeded/u);
  await assert.rejects(statFusePath(fs, new BytePath(name)), { code: "ENOENT" });
  await assert.rejects(statFusePath(fs, "/ascii"), { code: "ENOENT" });
  assert.deepEqual(await run(fs, [name], "/", { limits: { maxArgumentBytes: 2 } }), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await statFusePath(fs, new BytePath(name))).type, "directory");
});

test("mkdir retains textual options, creation masks and explicit directory modes", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  Object.defineProperty(fs, creationUmask, { value: 0o077 });
  assert.deepEqual(await run(fs, ["ordinary"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await statFusePath(fs, "/ordinary")).mode! & 0o7777, 0o700);
  assert.deepEqual(await run(fs, ["-p", "--mode=u+x", "parent/child"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await statFusePath(fs, "/parent/child")).mode! & 0o7777, 0o777);
  assert.equal((await statFusePath(fs, "/parent")).mode! & 0o7777, 0o700);
  assert.equal((await run(fs, [])).exitCode, 2);
});

// Recorded GNU mkdir behavior: reject the selected mode before creating anything.
for (const mode of ["bad", "888", "u+z", "u=rwx,", ""]) {
  for (const option of [["-m", mode], [`--mode=${mode}`]]) {
    test(`mkdir rejects invalid mode ${JSON.stringify(option)} with status 1`, async t => {
      const fs = fixture();
      t.after(() => fs.destroy());
      const result = await run(fs, ["-pv", "first", ...option, "parent/child"]);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /mkdir: invalid mode/u);
      await assert.rejects(statFusePath(fs, "/first"), { code: "ENOENT" });
      await assert.rejects(statFusePath(fs, "/parent"), { code: "ENOENT" });
    });
  }
}

for (const option of [["-m", "750"], ["--mode=u=rwx,g=rx,o="], ["-m", "bad", "--mode=750"]]) {
  test(`mkdir uses the last mode ${JSON.stringify(option)}`, async t => {
    const fs = fixture();
    t.after(() => fs.destroy());
    assert.deepEqual(await run(fs, [...option, "made"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, "/made")).mode! & 0o7777, 0o750);
  });
}

test("mkdir handles help before compiling an invalid mode", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  const result = await run(fs, ["--mode=bad", "--help", "made"]);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /^Usage:/u);
  assert.equal(result.stderr, "");
  await assert.rejects(statFusePath(fs, "/made"), { code: "ENOENT" });
});

// Recorded GNU coreutils expectations: create the exact name, retain its neighbor.
for (const name of [Buffer.from([120, 255]), Buffer.from([120, 254]), Buffer.from("ascii"), Buffer.from("xé")]) {
  for (const neighbor of [false, true]) test(`mkdir preserves ${name.toString("hex")} with neighbor=${neighbor}`, async t => {
    const fs = fixture();
    t.after(() => fs.destroy());
    const path = new BytePath(Buffer.concat([Buffer.from("/"), name]));
    if (neighbor) await mkdirFusePath(fs, "/x�", { mode: 0o711 });
    // Independently prove this provider creates and resolves the requested bytes.
    await mkdirFusePath(fs, path);
    assert.equal((await statFusePath(fs, path)).type, "directory");
    await rmdirFusePath(fs, path);
    assert.deepEqual(await run(fs, ["--", name]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, path)).type, "directory");
    if (neighbor) assert.equal((await statFusePath(fs, "/x�")).mode! & 0o7777, 0o711);
    else await assert.rejects(statFusePath(fs, "/x�"), { code: "ENOENT" });
  });
}

test("mkdir keeps distinct operands with the same decoded text", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  const names = [Buffer.from([120, 255]), Buffer.from([120, 254])];
  assert.deepEqual(await run(fs, names), { exitCode: 0, stdout: "", stderr: "" });
  for (const name of names) assert.equal((await statFusePath(fs, new BytePath(name))).type, "directory");
  await assert.rejects(statFusePath(fs, "/x�"), { code: "ENOENT" });
});

for (const flags of [["-pvm750"], ["--parents", "--mode=u=rwx,g=rx,o=", "--verbose"]]) {
  test(`mkdir preserves byte parents, cwd and modes with ${flags.join(" ")}`, async t => {
    const fs = fixture();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work");
    await mkdirFusePath(fs, "/work/-x�/�", { recursive: true, mode: 0o711 });
    const operand = Buffer.from([45, 120, 255, 47, 254, 47]);
    const parent = new BytePath(Buffer.from([47, 119, 111, 114, 107, 47, 45, 120, 255]));
    const child = new BytePath(Buffer.concat([Buffer.from("/work/"), operand]));
    const result = await run(fs, [...flags, "--", operand], "/work");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.split("\n").filter(Boolean).length, 2);
    assert.equal((await statFusePath(fs, child)).mode! & 0o7777, 0o750);
    assert.equal((await statFusePath(fs, parent)).mode! & 0o7777, 0o755);
    assert.equal((await statFusePath(fs, "/work/-x�/�")).mode! & 0o7777, 0o711);
    assert.deepEqual(await run(fs, ["-pv", "-m700", "--", operand], "/work"), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, child)).mode! & 0o7777, 0o750);
    assert.equal((await run(fs, ["--", operand], "/work")).exitCode, 1);
  });
}
