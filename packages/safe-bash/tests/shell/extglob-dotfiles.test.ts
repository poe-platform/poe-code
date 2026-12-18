import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const recursive of [false, true]) {
  for (const [pattern, names] of [
    ["@(.totals|items)", [".totals", "items"]],
    ["@(@(.totals)|items)", [".totals", "items"]],
    ["@(\\.totals|items)", [".totals", "items"]],
    ["@('.totals'|items)", [".totals", "items"]],
    ["?(.totals|items)", [".totals", "items"]],
    ["*(.totals|items)", [".totals", "items"]],
    ["+(.totals|items)", [".totals", "items"]],
    ["?(missing).totals", [".totals"]],
    ["@(totals|items)", ["items"]],
    ["@([.]totals|items)", ["items"]],
    ["@(.missing|*)", ["items"]],
    ["!(missing)", ["items"]],
  ] as const) {
    test(`extglob explicit dot: ${pattern}, recursive=${recursive}`, async context => {
      const { shell, fs } = setup({ cwd: "/work" });
      context.after(() => shell.dispose());
      await mkdirFusePath(fs, "/work");
      for (const name of [".totals", ".other", "items"]) {
        await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
      }
      const result = await shell.exec(`shopt -s extglob globstar\nargs ${recursive ? "**/" : ""}${pattern}`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.deepEqual(JSON.parse(result.stdout), names);
    });
  }

  test(`extglob explicit dot in directory components, recursive=${recursive}`, async context => {
    const { shell, fs } = setup({ cwd: "/work" });
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/work");
    for (const directory of [".totals", ".other", "items"]) {
      await mkdirFusePath(fs, `/work/${directory}`);
      await writeFuseFile(fs, `/work/${directory}/data`, new Uint8Array());
    }
    const prefix = recursive ? "**/" : "";
    for (const [pattern, names] of [
      ["@(.totals|items)/data", [".totals/data", "items/data"]],
      ["@(totals|items)/data", ["items/data"]],
      ["@(.missing|*)/data", ["items/data"]],
    ] as const) {
      const result = await shell.exec(`shopt -s extglob globstar\nargs ${prefix}${pattern}`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.deepEqual(JSON.parse(result.stdout), names);
    }
  });

  test(`dotglob permits implicit dots in extglob alternatives, recursive=${recursive}`, async context => {
    const { shell, fs } = setup({ cwd: "/work" });
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/work");
    for (const name of [".totals", ".other", "items"]) {
      await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
    }
    const result = await shell.exec(`shopt -s extglob globstar dotglob\nargs ${recursive ? "**/" : ""}@(.totals|*)`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.deepEqual(JSON.parse(result.stdout), [".other", ".totals", "items"]);
  });
}
