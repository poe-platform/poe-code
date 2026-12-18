import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

for (const maxGlobstarEntries of [Infinity, 12]) test(`globstar wildcard suffix enumerates each directory once with entry limit ${maxGlobstarEntries}`, async context => {
  const { shell, fs } = setup({ cwd: "/work" });
  for (let index = 0; index < 6; index++) {
    await mkdirFusePath(fs, `/work/d${index}`, { recursive: true });
    await writeFuseFile(fs, `/work/d${index}/data.txt`, new Uint8Array());
  }
  const opendir = context.mock.method(fs, "opendir");
  const readdir = context.mock.method(fs, "readdir");
  const releasedir = context.mock.method(fs, "releasedir");
  try {
    for (const [pattern, expected] of [
      ["**/*.absent", []],
      ["**/*.txt", Array.from({ length: 6 }, (_, index) => `d${index}/data.txt`)],
      ["**/**/data.?xt", Array.from({ length: 6 }, (_, index) => `d${index}/data.txt`)],
    ] as const) {
      for (const probe of [opendir, readdir, releasedir]) probe.mock.resetCalls();
      const result = await shell.exec(`shopt -s globstar nullglob; args ${pattern}`, { limits: { maxGlobstarEntries } });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), expected);
      assert.equal(opendir.mock.callCount(), 7);
      assert.equal(readdir.mock.callCount(), 7);
      assert.equal(releasedir.mock.callCount(), 7);
    }
    await assert.rejects(shell.exec("shopt -s globstar nullglob; args **/*.absent", { limits: { maxGlobstarEntries: 11 } }), error => error instanceof FsError && error.code === "EFBIG");
  } finally { await shell.dispose(); }
});

test("globstar suffix preserves hidden matches, symlink boundaries and ordering", async () => {
  const { shell, fs } = setup({ cwd: "/work" });
  for (const directory of ["a/deep", ".hidden"]) await mkdirFusePath(fs, `/work/${directory}`, { recursive: true });
  for (const file of ["z.txt", ".root.txt", "a/one.txt", "a/.local.txt", "a/deep/two.txt", ".hidden/secret.txt"]) {
    await writeFuseFile(fs, `/work/${file}`, new Uint8Array());
  }
  await symlinkFusePath(fs, "a", "/work/alias");
  await symlinkFusePath(fs, "deep", "/work/a/link");
  await symlinkFusePath(fs, "missing", "/work/broken.txt");
  const cases: readonly [string, string[]][] = [
    ["args **/*.txt", ["a/deep/two.txt", "a/one.txt", "broken.txt", "z.txt"]],
    ["args ./**/*.txt", ["./a/deep/two.txt", "./a/link/two.txt", "./a/one.txt", "./alias/one.txt", "./broken.txt", "./z.txt"]],
    ["args **/.*.txt", [".root.txt", "a/.local.txt"]],
    ["shopt -s dotglob; args **/*.txt", [".hidden/secret.txt", ".root.txt", "a/.local.txt", "a/deep/two.txt", "a/one.txt", "broken.txt", "z.txt"]],
    ["args **/a*/", ["a/", "alias/"]],
    ["args **/d*/*.txt", ["a/deep/two.txt"]],
    ["args **/d*/**/*.txt", ["a/deep/two.txt"]],
    ["shopt -u globskipdots; args **/.[.]", ["..", "a/..", "a/deep/.."]],
    ["shopt -s nocaseglob extglob; eval 'args **/@(ONE|TWO).TXT'", ["a/deep/two.txt", "a/one.txt"]],
  ];
  try {
    for (const [script, expected] of cases) {
      const result = await shell.exec(`shopt -s globstar; ${script}`);
      assert.equal(result.exitCode, 0, script);
      assert.equal(result.stderr, "", script);
      assert.deepEqual(JSON.parse(result.stdout), expected, script);
    }
  } finally { await shell.dispose(); }
});
