import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const expression of ["sum+=v", "sum+=a[0]", "sum+=a[i++ % 2]"]) {
  test(`arithmetic keeps cwd operations constant: ${expression}`, async context => {
    const { fs, shell } = setup();
    context.after(() => shell.dispose());
    let paths = 0;
    const { getpath } = fs;
    fs.getpath = async (...args) => { paths++; return getpath!(...args); };
    const counts: number[] = [];
    for (const iterations of [1, 16, 64]) {
      paths = 0;
      const result = await shell.exec(`sum=0; i=0; v=1; a=(1 1); for n in {1..${iterations}}; do ((${expression})); done; say "$sum:$i"`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${iterations}:${expression.includes("i++") ? iterations : 0}\n`, ""]);
      counts.push(paths);
    }
    assert.deepEqual(counts, [counts[0], counts[0], counts[0]]);
  });
}

for (const [source, stdout] of [
  ['a=(3 5); i=0; ((sum=a[i++]+a[i++])); say "$sum:$i"', "8:2\n"],
  ['a=(3 5); i=0; ((sum=(a[0]+=i++,a[0])+a[i++])); say "$sum:$i:${a[*]}"', "8:2:3 5\n"],
  ['a=(3 5); i=0; ((sum=0 && a[i++])); ((sum=1 ? a[i++] : a[i++])); say "$sum:$i"', "3:1\n"],
  ['a=(3 5); i=0; ((i++,a[0]/=0)); say "$?:$i:${a[*]}"', "1:1:3 5\n"],
] as const) test(`arithmetic evaluates array effects once and in order: ${source}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(source);
  assert.deepEqual([result.exitCode, result.stdout], [0, stdout]);
  if (source.includes("/=0")) assert.match(result.stderr, /division by 0/);
  else assert.equal(result.stderr, "");
});

for (const expression of [
  'sum+=$(<value)',
  'sum+=a[$(<index)]',
  'sum+=indirect',
  'sum+=named[$(<key)]',
]) test(`arithmetic expansions follow the retained cwd after rename: ${expression}`, async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  for (const directory of ["/work", "/replacement"]) {
    await mkdirFusePath(fs, directory);
    for (const [name, value] of [["value", directory === "/work" ? "7" : "99"], ["index", directory === "/work" ? "0" : "1"], ["key", directory === "/work" ? "yes" : "no"]]) {
      await writeFuseFile(fs, `${directory}/${name}`, new TextEncoder().encode(value));
    }
  }
  let moves = 0;
  shell.commands.register({ name: "relocate", async execute() {
    moves++;
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
    return { exitCode: 0 };
  } });
  const result = await shell.exec(`sum=0; a=(7 99); indirect='a[$(<index)]'; declare -A named=([yes]=7 [no]=99); relocate; ((${expression})); say "$sum"`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "7\n", ""]);
  assert.equal(moves, 1);
});
