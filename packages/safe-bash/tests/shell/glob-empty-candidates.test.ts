import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const dotglob of [false, true]) test(`empty glob candidates stop matcher preparation (dotglob=${dotglob})`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  // The matcher tokenizes each prepared segment with Array.from, including
  // the separate leading-dot matcher when dotglob is disabled.
  const tokenize = context.mock.method(Array, "from");
  for (const length of [1, 128, 300]) {
    const segments = ["missing*", ...Array.from({ length }, (_, index) => `part${index}[0-9]*`), "*.csv"];
    tokenize.mock.resetCalls();
    const result = await shell.exec(`shopt -s nullglob ${dotglob ? "dotglob" : ""}; for i in 1 2 3; do set -- ${segments.join("/")}; done; say "$i $#"`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "3 0\n", ""]);
    const prepared = tokenize.mock.calls.map(call => call.arguments[0]).filter(value => typeof value === "string" && segments.includes(value));
    assert.deepEqual(prepared, Array<string>(dotglob ? 3 : 6).fill("missing*"), `${length} suffix segments`);
  }
});

for (const option of ["", "nullglob", "failglob", "nullglob failglob"]) test(`empty glob candidates retain ${option || "literal fallback"}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const pattern = "missing*/part[0-9]*/literal/*.csv/";
  const result = await shell.exec(`${option ? `shopt -s ${option}; ` : ""}args ${pattern}`);
  if (option.includes("failglob")) {
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`no match: ${pattern}`), result.stderr);
  } else {
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, JSON.stringify(option ? [] : [pattern]), ""]);
  }
});

test("ordinary multi-segment globs retain successful candidates and ordering", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  for (const directory of ["part2/sub3", "part1/sub2", "part1/empty"]) {
    await mkdirFusePath(fs, `/${directory}`, { recursive: true });
  }
  for (const file of ["part2/sub3/b.csv", "part1/sub2/a.csv", "part1/sub2/skip.txt"]) {
    await writeFuseFile(fs, `/${file}`, new Uint8Array());
  }
  const result = await shell.exec("args part*/sub[0-9]/*.csv part*/sub[0-9]/ part*/missing*/literal/*.csv");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, JSON.stringify([
    "part1/sub2/a.csv", "part2/sub3/b.csv", "part1/sub2/", "part2/sub3/", "part*/missing*/literal/*.csv",
  ]), ""]);
});
