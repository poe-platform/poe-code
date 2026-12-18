import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

test("literal wildcard arguments share a bounded directory listing", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  for (let index = 0; index < 700; index++) {
    await writeFuseFile(fs, `/job${index}.txt`, new Uint8Array());
  }
  const opens = context.mock.method(fs, "opendir");
  const reads = context.mock.method(fs, "readdir");
  const closes = context.mock.method(fs, "releasedir");
  const patterns = Array.from({ length: 100 }, (_, index) => `*.ext${index}`);
  const result = await shell.exec(`shopt -s nullglob; set -- ${patterns.join(" ")}; say "$#"`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0\n");
  assert.equal(opens.mock.callCount(), 1);
  assert.equal(reads.mock.callCount(), 4);
  assert.equal(closes.mock.callCount(), 1);
});

test("literal wildcard arguments preserve word order, duplicates and brace alternatives", async context => {
  const { fs, shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  for (const name of ["b.txt", "a.txt", "c.csv"]) {
    await writeFuseFile(fs, `/${name}`, new Uint8Array());
  }
  const opens = context.mock.method(fs, "opendir");
  const result = await shell.exec("args *.txt *.csv *.{csv,txt} '*.txt' *.txt");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), ["a.txt", "b.txt", "c.csv", "c.csv", "a.txt", "b.txt", "*.txt", "a.txt", "b.txt"]);
  assert.equal(opens.mock.callCount(), 1);
});

for (const mutation of ["$(>f1)", "${missing:-$(>f1)}", '$(( $(>f1; say 0) ))']) {
  test(`argument glob listings expire before ${mutation}`, async context => {
    const { fs, shell } = setup();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/f0", new Uint8Array());
    const result = await shell.exec(`args f* ${mutation} f*; >f2; args f* f*`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    const first = mutation.startsWith("$((") ? ["f0", "0", "f0", "f1"] : ["f0", "f0", "f1"];
    assert.equal(result.stdout, JSON.stringify(first) + '["f0","f1","f2","f0","f1","f2"]');
    await writeFuseFile(fs, "/f3", new Uint8Array());
    assert.equal((await shell.exec("args f* f*")).stdout, '["f0","f1","f2","f3","f0","f1","f2","f3"]');
  });
}

test("argument glob sharing keeps the existing directory cache limit", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  for (let index = 0; index < 900; index++) {
    await writeFuseFile(fs, `/job${index}.txt`, new Uint8Array());
  }
  const opens = context.mock.method(fs, "opendir");
  const closes = context.mock.method(fs, "releasedir");
  const result = await shell.exec("shopt -s nullglob; args *.ext0 *.ext1");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "[]");
  assert.equal(opens.mock.callCount(), 2);
  assert.equal(closes.mock.callCount(), 2);
});
