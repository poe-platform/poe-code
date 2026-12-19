import { FsError, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const count of [2, 100]) {
  for (const nullglob of [false, true]) {
    test(`${count} missing brace glob alternatives share one parent walk (nullglob=${nullglob})`, async context => {
      const { fs, shell } = setup();
      context.after(() => shell.dispose());
      const parent = "/d".repeat(48);
      await mkdirFusePath(fs, parent, { recursive: true });
      const lookups = context.mock.method(fs, "lookup");
      const forgets = context.mock.method(fs, "forget");
      const opens = context.mock.method(fs, "opendir");
      const suffixes = Array.from({ length: count }, (_, index) => `ext${index}`);
      const result = await shell.exec(`${nullglob ? "shopt -s nullglob; " : ""}args ${parent}/absent/*.{${suffixes.join(",")}}`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), nullglob ? [] : suffixes.map(suffix => `${parent}/absent/*.${suffix}`));
      assert.equal(lookups.mock.callCount(), 49);
      assert.equal(forgets.mock.callCount(), 48);
      assert.equal(opens.mock.callCount(), 0);
    });
  }
}

test("missing brace glob parents retain failglob and expire after failure", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec("shopt -s failglob; args optional/*.{csv,json}");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("no match: optional/*.csv"), result.stderr);
  await mkdirFusePath(fs, "/optional");
  await writeFuseFile(fs, "/optional/data.csv", new Uint8Array());
  await writeFuseFile(fs, "/optional/data.json", new Uint8Array());
  const later = await shell.exec("args optional/*.{csv,json}");
  assert.equal(later.exitCode, 0);
  assert.equal(later.stderr, "");
  assert.equal(later.stdout, '["optional/data.csv","optional/data.json"]');
});

for (const source of [
  "args optional/*.{csv,json}; populate; args optional/*.{csv,json}",
  "args optional/*.{csv,json} $(populate) optional/*.{csv,json}",
  "args optional/*.{csv,$(populate; say json)}",
]) {
  test(`missing glob parents expire before filesystem changes: ${source}`, async context => {
    const { fs, shell } = setup();
    context.after(() => shell.dispose());
    shell.register({ name: "populate", async execute() {
      await mkdirFusePath(fs, "/optional");
      await writeFuseFile(fs, "/optional/data.json", new Uint8Array());
      return { exitCode: 0 };
    } });
    const result = await shell.exec(`shopt -s nullglob; ${source}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, (source.includes("; populate;") ? "[]" : "") + '["optional/data.json"]');
  });
}

for (const code of ["EACCES", "EIO"] as const) {
  test(`glob parent lookup ${code} is not remembered as a missing directory`, async context => {
    const { fs, shell } = setup();
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/optional");
    await writeFuseFile(fs, "/optional/data.csv", new Uint8Array());
    const lookup = fs.lookup.bind(fs);
    let fail = true;
    context.mock.method(fs, "lookup", (...args: Parameters<typeof fs.lookup>) => {
      if (fail) { fail = false; throw new FsError(code); }
      return lookup(...args);
    });
    const result = await shell.exec("args optional/*.{csv,csv}");
    assert.equal(result.exitCode, code === "EIO" ? 1 : 0);
    assert.equal(result.stdout, code === "EIO" ? "" : '["optional/*.csv","optional/data.csv"]');
    if (code === "EIO") assert.ok(result.stderr.includes(code), result.stderr);
    else assert.equal(result.stderr, "");
    assert.equal((await shell.exec("args optional/*.{csv,csv}")).stdout, '["optional/data.csv","optional/data.csv"]');
  });
}

test("missing glob parents share the bounded directory cache", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  const names = Array.from({ length: 160 }, (_, index) => `d${index}${"x".repeat(200)}`);
  const lookups = context.mock.method(fs, "lookup");
  const result = await shell.exec(`shopt -s nullglob; args {${names.join(",")}}/*.{csv,json}`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "[]");
  const probes = lookups.mock.calls.map(call => new TextDecoder().decode(call.arguments[1]));
  assert.equal(probes.filter(name => name === names[0]).length, 1);
  // Early misses fit, but retaining every path would exceed the 64 KiB cache.
  assert.equal(probes.filter(name => name === names.at(-1)).length, 2);
});
