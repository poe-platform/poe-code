import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

test("intermediate extglobs match only possible directories as regular siblings grow", async context => {
  const { fs, shell } = setup({ cwd: "/data", env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  for (const name of ["dir1", "dir2"]) {
    await mkdirFusePath(fs, `/data/${name}`, { recursive: true });
    await writeFuseFile(fs, `/data/${name}/job`, new Uint8Array());
  }
  await symlinkFusePath(fs, "dir1", "/data/link");
  const names = new Set(["dir1", "dir2", "link"]);
  const matched: string[] = [];
  const from = Array.from;
  // Each extglob evaluation projects its candidate into characters once.
  context.mock.method(Array, "from", function(...args: Parameters<typeof Array.from>) {
    if (typeof args[0] === "string" && names.has(args[0])) matched.push(args[0]);
    return Reflect.apply(from, Array, args);
  });
  for (const siblings of [0, 100]) {
    for (let index = 0; index < siblings; index++) {
      const name = `report-${index}-2026.csv`;
      await writeFuseFile(fs, `/data/${name}`, new Uint8Array());
      names.add(name);
    }
    for (const alternatives of [1, 48]) {
      const pattern = `@(dir*|link*|${Array.from({ length: alternatives }, (_, index) => `report-*-${1900 + index}.csv`).join("|")})`;
      matched.length = 0;
      const result = await shell.exec(`shopt -s extglob nullglob\nargs ${pattern}/job`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '["dir1/job","dir2/job","link/job"]');
      assert.deepEqual(matched.toSorted(), ["dir1", "dir2", "link"], `${siblings} files, ${alternatives} alternatives`);
    }
  }
  matched.length = 0;
  const terminal = await shell.exec("shopt -s extglob\nargs @(dir*|link*|report-*-2026.csv)");
  assert.equal(terminal.exitCode, 0);
  assert.equal(terminal.stderr, "");
  assert.deepEqual(JSON.parse(terminal.stdout), [...names].toSorted());
  assert.deepEqual(matched.toSorted(), [...names].toSorted());
});
